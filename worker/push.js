// Notificaciones push (Web Push) sin librerías: cifrado RFC 8291 (aes128gcm) y firma VAPID RFC 8292,
// todo con WebCrypto. Las claves VAPID se generan solas la primera vez y se guardan en D1.

const enc = new TextEncoder();

export const b64url = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)))
  .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
export const unb64url = (s) => {
  const b = s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4);
  return Uint8Array.from(atob(b), (c) => c.charCodeAt(0));
};

function concat(...parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

async function hkdf(salt, ikm, info, length) {
  const key = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, length * 8));
}

// ---------------------------------------------------------------------------
// CLAVES VAPID (se crean una vez y se guardan en la tabla app_keys)
// ---------------------------------------------------------------------------

let vapidCache = null;
export async function getVapid(db) {
  if (vapidCache) return vapidCache;
  let row = await db.prepare("SELECT value FROM app_keys WHERE name = 'vapid'").first();
  if (!row) {
    const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
    const jwk = await crypto.subtle.exportKey('jwk', pair.privateKey);
    const pub = b64url(await crypto.subtle.exportKey('raw', pair.publicKey));
    const value = JSON.stringify({ jwk, pub });
    // Si dos peticiones las crean a la vez, se queda la primera.
    await db.prepare("INSERT OR IGNORE INTO app_keys (name, value) VALUES ('vapid', ?)").bind(value).run();
    row = await db.prepare("SELECT value FROM app_keys WHERE name = 'vapid'").first();
  }
  const { jwk, pub } = JSON.parse(row.value);
  const key = await crypto.subtle.importKey('jwk', jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  vapidCache = { key, publicKey: pub };
  return vapidCache;
}

async function vapidHeader(vapid, endpoint, subject) {
  const aud = new URL(endpoint).origin;
  const header = b64url(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const claims = b64url(enc.encode(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: subject })));
  const unsigned = `${header}.${claims}`;
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, vapid.key, enc.encode(unsigned));
  return `vapid t=${unsigned}.${b64url(sig)}, k=${vapid.publicKey}`;
}

// ---------------------------------------------------------------------------
// CIFRADO DEL MENSAJE (RFC 8291, una sola parte)
// ---------------------------------------------------------------------------

export async function encryptPayload(payload, p256dh, auth) {
  const uaPublic = unb64url(p256dh);
  const authSecret = unb64url(auth);
  const uaKey = await crypto.subtle.importKey('raw', uaPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const local = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const asPublic = new Uint8Array(await crypto.subtle.exportKey('raw', local.publicKey));
  const ecdhSecret = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey }, local.privateKey, 256));

  const keyInfo = concat(enc.encode('WebPush: info\0'), uaPublic, asPublic);
  const ikm = await hkdf(authSecret, ecdhSecret, keyInfo, 32);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(salt, ikm, enc.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(salt, ikm, enc.encode('Content-Encoding: nonce\0'), 12);

  const plaintext = concat(enc.encode(payload), new Uint8Array([2])); // 0x02 = último bloque
  const aesKey = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, aesKey, plaintext));

  const rs = new Uint8Array(4);
  new DataView(rs.buffer).setUint32(0, 4096);
  return concat(salt, rs, new Uint8Array([asPublic.length]), asPublic, cipher);
}

// ---------------------------------------------------------------------------
// ENVÍO
// ---------------------------------------------------------------------------

// Envía a una suscripción. Devuelve el código HTTP del servicio push (201 = entregado).
export async function sendPush(vapid, sub, message, subject, fetchImpl = fetch) {
  const body = await encryptPayload(JSON.stringify(message), sub.p256dh, sub.auth);
  const res = await fetchImpl(sub.endpoint, {
    method: 'POST',
    headers: {
      Authorization: await vapidHeader(vapid, sub.endpoint, subject),
      'Content-Encoding': 'aes128gcm',
      'Content-Type': 'application/octet-stream',
      TTL: String(message.ttl ?? 86400),
      Urgency: message.urgency || 'normal',
      ...(message.topic ? { Topic: message.topic } : {}),
    },
    body,
  });
  return res.status;
}

// Las peticiones de un Worker gratuito pueden hacer como mucho 50 llamadas externas:
// se reservan unas pocas para la base de datos y se envía a las suscripciones más recientes.
const MAX_PER_EVENT = 40;

/**
 * Notifica a todos los miembros (menos `excludeUserId`) que tengan activada la preferencia `pref`.
 * pref: 'notify_chat' | 'notify_routes' | 'notify_members' | 'notify_notices' | null (sin filtro)
 */
export async function notifyAll(env, { excludeUserId = null, onlyUserId = null, pref = null, message, subject }) {
  const db = env.DB;
  const where = ['1 = 1'];
  const params = [];
  if (excludeUserId) { where.push('s.user_id <> ?'); params.push(excludeUserId); }
  if (onlyUserId) { where.push('s.user_id = ?'); params.push(onlyUserId); }
  if (pref) where.push(`u.${pref} = 1`);
  const subs = (await db.prepare(
    `SELECT s.id, s.endpoint, s.p256dh, s.auth FROM push_subscriptions s JOIN users u ON u.id = s.user_id
     WHERE ${where.join(' AND ')} ORDER BY s.updated_at DESC LIMIT ${MAX_PER_EVENT}`,
  ).bind(...params).all()).results;
  if (!subs.length) return { sent: 0 };

  const vapid = await getVapid(db);
  const gone = [];
  let sent = 0;
  await Promise.all(subs.map(async (s) => {
    try {
      const status = await sendPush(vapid, s, message, subject);
      if (status === 404 || status === 410) gone.push(s.id); // el móvil ya no acepta notificaciones
      else if (status < 300) sent++;
      else console.warn('push', status, new URL(s.endpoint).host);
    } catch (e) {
      console.warn('push error', e?.message);
    }
  }));
  if (gone.length) {
    await db.batch(gone.map((id) => db.prepare('DELETE FROM push_subscriptions WHERE id = ?').bind(id)));
  }
  return { sent, removed: gone.length };
}
