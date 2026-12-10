// AGALLON RIDERS — API del club sobre Cloudflare Workers + D1.
// Sirve la web desde la carpeta public y responde a /api/...

import { SCHEMA, MIGRATIONS } from './schema.js';
import { getVapid, notifyAll } from './push.js';

const SESSION_COOKIE = 'ar_session';
const SESSION_DAYS = 60;
const PBKDF2_ITERATIONS = 40000; // dentro del límite de CPU del plan gratuito
const MAX_IMAGE_BYTES = 1_500_000;
const LOGIN_MAX_FAILS = 8; // por correo + IP cada 15 minutos
const DIFFICULTIES = ['Fácil', 'Media', 'Alta'];
const KINDS = ['aceite', 'rueda_delantera', 'rueda_trasera'];

// ---------------------------------------------------------------------------
// UTILIDADES
// ---------------------------------------------------------------------------

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const fail = (status, message) => { throw new HttpError(status, message); };
const nowIso = () => new Date().toISOString();
const uuid = () => crypto.randomUUID();

function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers },
  });
}

async function readJson(request) {
  const len = Number(request.headers.get('content-length') || 0);
  if (len > 200_000) fail(413, 'Petición demasiado grande.');
  try { return await request.json(); } catch { fail(400, 'Datos no válidos.'); }
}

// Texto: recorta, valida longitud y obligatoriedad.
function text(value, { max, required = false, label = 'Campo' } = {}) {
  if (value === undefined || value === null) value = '';
  if (typeof value !== 'string') fail(400, `${label}: formato no válido.`);
  const v = value.trim();
  if (required && !v) fail(400, `${label} es obligatorio.`);
  if (max && v.length > max) fail(400, `${label}: máximo ${max} caracteres.`);
  return v || null;
}

function int(value, { min, max, label }) {
  if (value === undefined || value === null || value === '') return null;
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) fail(400, `${label} debe estar entre ${min} y ${max}.`);
  return n;
}

function isoDate(value, label) {
  if (!value) return null;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(Date.parse(value))) fail(400, `${label}: fecha no válida.`);
  return value;
}

function isoDateTime(value, label) {
  const d = new Date(value);
  if (!value || Number.isNaN(d.getTime())) fail(400, `${label}: fecha no válida.`);
  return d.toISOString();
}

const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function sha256Hex(textValue) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(textValue));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function timingSafeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

async function pbkdf2(password, salt, iterations) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, key, 256));
}

async function hashPassword(password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const hash = await pbkdf2(password, salt, PBKDF2_ITERATIONS);
  return `pbkdf2$${PBKDF2_ITERATIONS}$${b64(salt)}$${b64(hash)}`;
}

// Devuelve { ok, rehash } — rehash = true si conviene guardar el hash en el formato actual.
async function verifyPassword(password, stored) {
  if (stored.startsWith('pbkdf2$')) {
    const [, iter, salt, hash] = stored.split('$');
    const got = await pbkdf2(password, unb64(salt), Number(iter));
    return { ok: timingSafeEqual(got, unb64(hash)), rehash: Number(iter) !== PBKDF2_ITERATIONS };
  }
  if (stored.startsWith('$2')) {
    // Contraseñas importadas de Supabase (bcrypt). Se convierten al formato nuevo al entrar.
    const { default: bcrypt } = await import('bcryptjs');
    return { ok: bcrypt.compareSync(password, stored), rehash: true };
  }
  return { ok: false, rehash: false };
}

function validatePassword(password) {
  if (typeof password !== 'string' || password.length < 6) fail(400, 'La contraseña debe tener al menos 6 caracteres.');
  if (password.length > 200) fail(400, 'La contraseña es demasiado larga.');
  return password;
}

function tempPassword() {
  const alphabet = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.getRandomValues(new Uint8Array(10));
  return [...bytes].map((b) => alphabet[b % alphabet.length]).join('');
}

const MAINTENANCE_MSG = '🛠️ Estamos en mantenimiento para mejorar la seguridad. Vuelve a intentarlo en unos minutos.';

// ---------------------------------------------------------------------------
// BASE DE DATOS
// ---------------------------------------------------------------------------

let schemaReady = null;
async function ensureSchema(db) {
  if (!schemaReady) {
    schemaReady = (async () => {
      await db.batch(SCHEMA.map((sql) => db.prepare(sql)));
      if (MIGRATIONS.length) {
        await db.prepare('CREATE TABLE IF NOT EXISTS schema_migrations (n INTEGER PRIMARY KEY)').run();
        const done = new Set((await db.prepare('SELECT n FROM schema_migrations').all()).results.map((r) => r.n));
        for (let i = 0; i < MIGRATIONS.length; i++) {
          if (done.has(i)) continue;
          try {
            await db.prepare(MIGRATIONS[i]).run();
          } catch (e) {
            // Otra instancia del Worker pudo aplicarla a la vez: una columna duplicada no es un error.
            if (!/duplicate column/i.test(String(e?.message))) throw e;
          }
          await db.prepare('INSERT OR IGNORE INTO schema_migrations (n) VALUES (?)').bind(i).run();
        }
      }
    })().catch((e) => { schemaReady = null; throw e; });
  }
  return schemaReady;
}

// La base de datos a veces falla un instante (red, arranque de la instancia): se reintenta
// unas pocas veces antes de devolver «Error del servidor».
async function withRetry(fn, tries = 3) {
  for (let i = 1; ; i++) {
    try {
      return await fn();
    } catch (e) {
      if (i >= tries || e instanceof HttpError) throw e;
      console.warn(`Reintento ${i} tras error de la base de datos: ${e?.message || e}`);
      await new Promise((r) => setTimeout(r, 150 * i));
    }
  }
}

const all = async (db, sql, ...params) => (await db.prepare(sql).bind(...params).all()).results;
const first = (db, sql, ...params) => db.prepare(sql).bind(...params).first();
const run = (db, sql, ...params) => db.prepare(sql).bind(...params).run();

async function touch(db, ...topics) {
  const at = nowIso();
  await db.batch(topics.map((t) => db.prepare('INSERT INTO changes (topic, at) VALUES (?, ?) ON CONFLICT(topic) DO UPDATE SET at = excluded.at').bind(t, at)));
}

// ---------------------------------------------------------------------------
// SESIONES
// ---------------------------------------------------------------------------

function getCookie(request, name) {
  const header = request.headers.get('cookie') || '';
  for (const part of header.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return decodeURIComponent(v.join('='));
  }
  return null;
}

function sessionCookie(token, maxAge, secure) {
  return `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;
}

async function createSession(db, userId, secure) {
  const token = b64(crypto.getRandomValues(new Uint8Array(32))).replace(/[+/=]/g, (c) => ({ '+': '-', '/': '_', '=': '' }[c]));
  const expires = new Date(Date.now() + SESSION_DAYS * 86400000).toISOString();
  await run(db, 'INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)', await sha256Hex(token), userId, nowIso(), expires);
  return sessionCookie(token, SESSION_DAYS * 86400, secure);
}

async function currentUser(request, db) {
  const token = getCookie(request, SESSION_COOKIE);
  if (!token) return null;
  return first(db,
    `SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = ? AND s.expires_at > ?`, await sha256Hex(token), nowIso());
}

// Datos públicos de un miembro (sin correo ni fecha de nacimiento).
const publicUser = (u) => u && ({
  id: u.id, display_name: u.display_name, bio: u.bio, avatar_url: u.avatar_url,
  is_admin: !!u.is_admin, created_at: u.created_at,
});
// Datos propios (incluye los privados).
const NOTIFY_PREFS = ['notify_chat', 'notify_routes', 'notify_members', 'notify_notices', 'notify_dm'];
const selfUser = (u) => u && ({
  ...publicUser(u), email: u.email, birth_date: u.birth_date, must_change_password: !!u.must_change_password, privacy_accepted: !!u.privacy_accepted_at,
  notifications: Object.fromEntries(NOTIFY_PREFS.map((k) => [k, u[k] === undefined ? true : !!u[k]])),
});

// ---------------------------------------------------------------------------
// NOTIFICACIONES EN SEGUNDO PLANO
// ---------------------------------------------------------------------------

const appUrl = (env, url) => env.APP_URL || url.origin;
const short = (t, n) => (t.length > n ? t.slice(0, n - 1) + '…' : t);
const fmtDate = (iso) => new Date(iso).toLocaleString('es-ES', {
  timeZone: 'Europe/Madrid', weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit',
});

// No retrasa la respuesta: el envío sigue después de contestar al móvil.
function pushLater({ ctx, env, url }, options) {
  ctx.waitUntil(notifyAll(env, { ...options, subject: appUrl(env, url) }).catch((e) => console.warn('notifyAll', e?.message)));
}

// ---------------------------------------------------------------------------
// ENRUTADOR
// ---------------------------------------------------------------------------

const routes = [];
const on = (method, pattern, handler, { auth = true, admin = false } = {}) => {
  const keys = [];
  const re = new RegExp('^' + pattern.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; }) + '$');
  routes.push({ method, re, keys, handler, auth, admin });
};

export default {
  // Cada mañana: avisos de mantenimiento vencido aunque la app esté cerrada.
  async scheduled(event, env, ctx) {
    ctx.waitUntil(maintenanceReminders(env));
  },

  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(request);

    // MODO MANTENIMIENTO (variable MAINTENANCE = "1" en wrangler.jsonc): la API responde con un aviso,
    // salvo las herramientas de los administradores para trasladar la base de datos.
    if (env.MAINTENANCE === '1' && !url.pathname.startsWith('/api/admin/migrar-ue')) {
      return json({ error: MAINTENANCE_MSG, maintenance: true }, 503, { 'retry-after': '600' });
    }

    try {
      // Protección CSRF: las peticiones que cambian datos deben venir de la propia web.
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        const origin = request.headers.get('origin');
        if (origin && origin !== url.origin) fail(403, 'Origen no permitido.');
      }
      await withRetry(() => ensureSchema(env.DB));
      const path = url.pathname.slice(4); // quita "/api"
      for (const r of routes) {
        if (r.method !== request.method) continue;
        const m = path.match(r.re);
        if (!m) continue;
        const params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]));
        const user = await currentUser(request, env.DB);
        if (r.auth && !user) fail(401, 'Tienes que iniciar sesión.');
        if (r.admin && !user?.is_admin) fail(403, 'Solo para administradores.');
        return await r.handler({ request, env, ctx, db: env.DB, url, params, user, secure: url.protocol === 'https:' });
      }
      fail(404, 'No encontrado.');
    } catch (e) {
      if (e instanceof HttpError) return json({ error: e.message }, e.status);
      console.error(`API ${request.method} ${url.pathname}: ${e?.message || e}`, e?.stack || '');
      return json({ error: 'Error del servidor. Inténtalo de nuevo.' }, 500);
    }
  },
};

// ---------------------------------------------------------------------------
// AUTENTICACIÓN
// ---------------------------------------------------------------------------

async function checkLoginRate(db, key) {
  const since = new Date(Date.now() - 15 * 60000).toISOString();
  const row = await first(db, 'SELECT COUNT(*) AS n FROM login_attempts WHERE key = ? AND at > ?', key, since);
  if (row.n >= LOGIN_MAX_FAILS) fail(429, 'Demasiados intentos. Espera 15 minutos y vuelve a probar.');
}

on('POST', '/auth/register', async (args) => {
  const { request, db, secure } = args;
  const body = await readJson(request);
  const email = text(body.email, { max: 200, required: true, label: 'El correo' }).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fail(400, 'El correo no es válido.');
  const password = validatePassword(body.password);
  if (body.accept_privacy !== true) fail(400, 'Para crear la cuenta tienes que aceptar la política de privacidad.');
  if (await first(db, 'SELECT 1 FROM users WHERE email = ?', email)) fail(409, 'Ya existe una cuenta con ese correo. Prueba a entrar.');
  const isFirst = !(await first(db, 'SELECT 1 FROM users LIMIT 1'));
  const id = uuid();
  const name = (text(body.display_name, { max: 80 }) || email.split('@')[0]).slice(0, 80);
  await run(db, 'INSERT INTO users (id, email, password_hash, display_name, is_admin, created_at, privacy_accepted_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    id, email, await hashPassword(password), name, isFirst ? 1 : 0, nowIso(), nowIso());
  const cookie = await createSession(db, id, secure);
  if (!isFirst) {
    await run(db, 'INSERT INTO notifications (id, recipient_id, created_by, route_id, title, body, created_at) VALUES (?, NULL, ?, NULL, ?, ?, ?)',
      uuid(), id, `👋 ¡Saluda a ${name}!`, `${name} se ha registrado en Agallon Riders. ¡Dale la bienvenida en el chat!`, nowIso());
    pushLater(args, {
      excludeUserId: id, pref: 'notify_members',
      message: { title: `👋 ¡Saluda a ${name}!`, body: `${name} se ha registrado en Agallon Riders.`, tag: `member-${id}`, url: '/#chat' },
    });
  }
  await touch(db, 'members', 'notifications');
  return json({ user: selfUser(await first(db, 'SELECT * FROM users WHERE id = ?', id)) }, 201, { 'set-cookie': cookie });
}, { auth: false });

on('POST', '/auth/login', async ({ request, db, secure }) => {
  const body = await readJson(request);
  const email = text(body.email, { max: 200, required: true, label: 'El correo' }).toLowerCase();
  const password = typeof body.password === 'string' ? body.password : '';
  const ip = request.headers.get('cf-connecting-ip') || 'local';
  const key = `${email}|${ip}`;
  await checkLoginRate(db, key);
  const user = await first(db, 'SELECT * FROM users WHERE email = ?', email);
  const check = user ? await verifyPassword(password, user.password_hash) : { ok: false };
  if (!check.ok) {
    await run(db, 'INSERT INTO login_attempts (key, at) VALUES (?, ?)', key, nowIso());
    fail(401, 'Correo o contraseña incorrectos.');
  }
  if (check.rehash) await run(db, 'UPDATE users SET password_hash = ? WHERE id = ?', await hashPassword(password), user.id);
  await run(db, 'DELETE FROM login_attempts WHERE key = ? OR at < ?', key, new Date(Date.now() - 86400000).toISOString());
  await run(db, 'DELETE FROM sessions WHERE expires_at < ?', nowIso());
  return json({ user: selfUser(user) }, 200, { 'set-cookie': await createSession(db, user.id, secure) });
}, { auth: false });

on('POST', '/auth/logout', async ({ request, db, secure }) => {
  const token = getCookie(request, SESSION_COOKIE);
  if (token) await run(db, 'DELETE FROM sessions WHERE token_hash = ?', await sha256Hex(token));
  return json({ ok: true }, 200, { 'set-cookie': sessionCookie('', 0, secure) });
}, { auth: false });

on('POST', '/auth/password', async ({ request, db, user, secure }) => {
  const body = await readJson(request);
  const check = await verifyPassword(typeof body.current === 'string' ? body.current : '', user.password_hash);
  if (!check.ok) fail(400, 'La contraseña actual no es correcta.');
  const password = validatePassword(body.password);
  await run(db, 'UPDATE users SET password_hash = ?, must_change_password = 0 WHERE id = ?', await hashPassword(password), user.id);
  // Cierra las demás sesiones y abre una nueva en este dispositivo.
  await run(db, 'DELETE FROM sessions WHERE user_id = ?', user.id);
  return json({ ok: true }, 200, { 'set-cookie': await createSession(db, user.id, secure) });
});

on('GET', '/me', async ({ user }) => json({ user: selfUser(user) }), { auth: false });

// Aceptar la política de privacidad (miembros que se registraron antes de que existiera).
on('POST', '/me/privacy', async ({ db, user }) => {
  await run(db, 'UPDATE users SET privacy_accepted_at = ? WHERE id = ?', nowIso(), user.id);
  return json({ ok: true });
});

// Borrar mi cuenta (derecho de supresión del RGPD). Pide la contraseña para confirmar.
// Se borra el usuario y, en cascada, sus sesiones, fotos, motos, mantenimientos, inscripciones,
// asistencias, mensajes del chat y privados, récords del juego y suscripciones de avisos.
// Las rutas que creó pasan a otro administrador para no quitar puntos al resto del club.
on('POST', '/me/delete', async ({ request, db, user, secure }) => {
  const body = await readJson(request);
  const check = await verifyPassword(typeof body.password === 'string' ? body.password : '', user.password_hash);
  if (!check.ok) fail(400, 'La contraseña no es correcta.');
  const others = await first(db, 'SELECT COUNT(*) AS n FROM users WHERE id <> ?', user.id);
  let heir = await first(db, 'SELECT id FROM users WHERE is_admin = 1 AND id <> ? ORDER BY created_at LIMIT 1', user.id);
  if (user.is_admin && !heir && others.n > 0) {
    fail(400, 'Eres el único administrador: nombra a otro en Mi perfil → Administración antes de borrar tu cuenta.');
  }
  if (heir) await run(db, 'UPDATE routes SET created_by = ? WHERE created_by = ?', heir.id, user.id);
  await run(db, 'DELETE FROM users WHERE id = ?', user.id);
  await touch(db, 'members', 'routes', 'chat', 'notifications', 'game');
  return json({ ok: true }, 200, { 'set-cookie': sessionCookie('', 0, secure) });
});

on('PATCH', '/me', async ({ request, db, user }) => {
  const body = await readJson(request);
  const display_name = text(body.display_name, { max: 80, required: true, label: 'El nombre' });
  const bio = text(body.bio, { max: 500, label: 'La biografía' });
  const birth_date = isoDate(body.birth_date, 'Fecha de nacimiento');
  let avatar_url = user.avatar_url;
  if (body.avatar_url !== undefined) avatar_url = await ownImageUrl(db, user, body.avatar_url);
  await run(db, 'UPDATE users SET display_name = ?, bio = ?, birth_date = ?, avatar_url = ? WHERE id = ?',
    display_name, bio, birth_date, avatar_url, user.id);
  if (avatar_url !== user.avatar_url) await deleteImageByUrl(db, user, user.avatar_url);
  await touch(db, 'members');
  return json({ user: selfUser(await first(db, 'SELECT * FROM users WHERE id = ?', user.id)) });
});

// ---------------------------------------------------------------------------
// IMÁGENES (guardadas en D1; el móvil las comprime antes de subirlas)
// ---------------------------------------------------------------------------

const imageUrl = (id) => `/api/images/${id}`;

async function ownImageUrl(db, user, url) {
  if (!url) return null;
  const m = /^\/api\/images\/([0-9a-f-]{36})$/.exec(url);
  if (!m) fail(400, 'Imagen no válida.');
  const img = await first(db, 'SELECT owner_id FROM images WHERE id = ?', m[1]);
  if (!img || img.owner_id !== user.id) fail(400, 'Imagen no válida.');
  return url;
}

async function deleteImageByUrl(db, user, url) {
  const m = url && /^\/api\/images\/([0-9a-f-]{36})$/.exec(url);
  if (m) await run(db, 'DELETE FROM images WHERE id = ? AND owner_id = ?', m[1], user.id);
}

on('POST', '/images', async ({ request, db, user }) => {
  const mime = (request.headers.get('content-type') || '').split(';')[0];
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(mime)) fail(400, 'La imagen debe ser JPG, PNG o WEBP.');
  const data = await request.arrayBuffer();
  if (!data.byteLength) fail(400, 'Imagen vacía.');
  if (data.byteLength > MAX_IMAGE_BYTES) fail(413, 'La imagen es demasiado grande.');
  const recent = await first(db, 'SELECT COUNT(*) AS n FROM images WHERE owner_id = ? AND created_at > ?', user.id, new Date(Date.now() - 3600000).toISOString());
  if (recent.n >= 30) fail(429, 'Has subido muchas fotos seguidas. Espera un rato.');
  const id = uuid();
  await run(db, 'INSERT INTO images (id, owner_id, mime, data, created_at) VALUES (?, ?, ?, ?, ?)', id, user.id, mime, data, nowIso());
  return json({ id, url: imageUrl(id) }, 201);
});

on('GET', '/images/:id', async ({ db, params }) => {
  const img = await first(db, 'SELECT mime, data FROM images WHERE id = ?', params.id);
  if (!img) fail(404, 'Imagen no encontrada.');
  const bytes = img.data instanceof ArrayBuffer ? img.data : new Uint8Array(img.data);
  return new Response(bytes, {
    // «private»: el navegador del miembro la guarda, pero ningún servidor intermedio.
    headers: { 'content-type': img.mime, 'cache-control': 'private, max-age=31536000, immutable', 'x-content-type-options': 'nosniff' },
  });
}); // Solo miembros con sesión iniciada: un enlace compartido fuera del club no muestra la foto.

// ---------------------------------------------------------------------------
// MIEMBROS Y RANKING
// ---------------------------------------------------------------------------

on('GET', '/members', async ({ db }) => {
  const rows = await all(db,
    `SELECT u.*, (SELECT COUNT(*) FROM attendance a WHERE a.user_id = u.id) AS points,
            (SELECT COUNT(*) FROM bikes b WHERE b.owner_id = u.id) AS bikes_count
     FROM users u ORDER BY points DESC, u.display_name COLLATE NOCASE`);
  return json({ members: rows.map((u) => ({ ...publicUser(u), points: u.points, bikes_count: u.bikes_count })) });
});

on('GET', '/members/:id', async ({ db, params }) => {
  const u = await first(db, 'SELECT * FROM users WHERE id = ?', params.id);
  if (!u) fail(404, 'Rider no encontrado.');
  const [bikes, points, organized] = await Promise.all([
    all(db, 'SELECT * FROM bikes WHERE owner_id = ? ORDER BY created_at DESC', u.id),
    first(db, 'SELECT COUNT(*) AS n FROM attendance WHERE user_id = ?', u.id),
    first(db, 'SELECT COUNT(*) AS n FROM routes WHERE created_by = ?', u.id),
  ]);
  return json({ member: publicUser(u), bikes, points: points.n, routes_organized: organized.n });
});

// ---------------------------------------------------------------------------
// GARAJE
// ---------------------------------------------------------------------------

on('GET', '/bikes', async ({ db, user }) =>
  json({ bikes: await all(db, 'SELECT * FROM bikes WHERE owner_id = ? ORDER BY created_at DESC', user.id) }));

on('POST', '/bikes', async ({ request, db, user }) => {
  const b = await readJson(request);
  const row = {
    id: uuid(),
    brand: text(b.brand, { max: 80, required: true, label: 'La marca' }),
    model: text(b.model, { max: 100, required: true, label: 'El modelo' }),
    cc: int(b.cc, { min: 1, max: 3000, label: 'La cilindrada' }),
    year: int(b.year, { min: 1950, max: 2100, label: 'El año' }),
    description: text(b.description, { max: 1000, label: 'La descripción' }),
    photo_url: await ownImageUrl(db, user, b.photo_url),
  };
  await run(db, 'INSERT INTO bikes (id, owner_id, brand, model, cc, year, description, photo_url, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    row.id, user.id, row.brand, row.model, row.cc, row.year, row.description, row.photo_url, nowIso());
  return json({ bike: await first(db, 'SELECT * FROM bikes WHERE id = ?', row.id) }, 201);
});

on('DELETE', '/bikes/:id', async ({ db, params, user }) => {
  const bike = await first(db, 'SELECT * FROM bikes WHERE id = ? AND owner_id = ?', params.id, user.id);
  if (!bike) fail(404, 'Moto no encontrada.');
  await run(db, 'DELETE FROM bikes WHERE id = ?', bike.id);
  await deleteImageByUrl(db, user, bike.photo_url);
  return json({ ok: true });
});

// ---------------------------------------------------------------------------
// MANTENIMIENTO (solo lo ve el dueño)
// ---------------------------------------------------------------------------

on('GET', '/maintenance', async ({ db, user }) =>
  json({ records: (await all(db, 'SELECT * FROM bike_maintenance WHERE owner_id = ?', user.id)).map((r) => ({ ...r, remind: !!r.remind })) }));

on('POST', '/maintenance', async ({ request, db, user }) => {
  const b = await readJson(request);
  const bike = await first(db, 'SELECT id FROM bikes WHERE id = ? AND owner_id = ?', String(b.bike_id || ''), user.id);
  if (!bike) fail(400, 'Elige una de tus motos.');
  if (!KINDS.includes(b.kind)) fail(400, 'Tipo de mantenimiento no válido.');
  const doneOn = isoDate(b.done_on, 'Fecha del cambio');
  if (!doneOn) fail(400, 'La fecha del cambio es obligatoria.');
  const id = uuid();
  await run(db, `INSERT INTO bike_maintenance (id, bike_id, owner_id, kind, done_on, km, interval_months, remind, notes, created_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id, bike.id, user.id, b.kind, doneOn,
    int(b.km, { min: 0, max: 2000000, label: 'Los kilómetros' }),
    int(b.interval_months, { min: 1, max: 120, label: 'Los meses' }) ?? 12,
    b.remind === false ? 0 : 1,
    text(b.notes, { max: 300, label: 'Las notas' }), nowIso());
  return json({ ok: true, id }, 201);
});

on('DELETE', '/maintenance/:id', async ({ db, params, user }) => {
  await run(db, 'DELETE FROM bike_maintenance WHERE id = ? AND owner_id = ?', params.id, user.id);
  return json({ ok: true });
});

// ---------------------------------------------------------------------------
// RUTAS, INSCRIPCIONES Y ASISTENCIA
// ---------------------------------------------------------------------------

async function loadRoute(db, id) {
  const r = await first(db, 'SELECT * FROM routes WHERE id = ?', id);
  if (!r) fail(404, 'Ruta no encontrada.');
  return r;
}
const canManage = (user, route) => !!user.is_admin || route.created_by === user.id;
const hasStarted = (route) => route.starts_at <= nowIso();

function routePayload(b) {
  const difficulty = DIFFICULTIES.includes(b.difficulty) ? b.difficulty : fail(400, 'Dificultad no válida.');
  return {
    title: text(b.title, { max: 100, required: true, label: 'El nombre de la ruta' }),
    starts_at: isoDateTime(b.starts_at, 'Fecha y hora'),
    location: text(b.location, { max: 160, required: true, label: 'El punto de encuentro' }),
    destination: text(b.destination, { max: 160, label: 'El destino' }),
    difficulty,
    description: text(b.description, { max: 1500, label: 'La descripción' }),
  };
}

on('GET', '/routes', async ({ db, url }) => {
  const days = Math.min(365, Math.max(0, Number(url.searchParams.get('days') || 30)));
  const since = new Date(Date.now() - days * 86400000).toISOString();
  const rows = await all(db,
    `SELECT r.*, u.display_name AS creator_name FROM routes r JOIN users u ON u.id = r.created_by
     WHERE r.starts_at >= ? ORDER BY r.starts_at`, since);
  if (!rows.length) return json({ routes: [] });
  const ids = rows.map((r) => r.id);
  const marks = ids.map(() => '?').join(',');
  const [signups, attendance] = await Promise.all([
    all(db, `SELECT route_id, user_id FROM route_signups WHERE route_id IN (${marks})`, ...ids),
    all(db, `SELECT route_id, user_id FROM attendance WHERE route_id IN (${marks})`, ...ids),
  ]);
  const group = (list) => list.reduce((m, x) => ((m[x.route_id] ||= []).push({ user_id: x.user_id }), m), {});
  const s = group(signups);
  const a = group(attendance);
  return json({
    routes: rows.map((r) => ({
      ...r, profiles: { display_name: r.creator_name }, route_signups: s[r.id] || [], attendance: a[r.id] || [],
    })),
  });
});

on('POST', '/routes', async (args) => {
  const { request, db, user } = args;
  const p = routePayload(await readJson(request));
  const id = uuid();
  const at = nowIso();
  await db.batch([
    db.prepare('INSERT INTO routes (id, created_by, title, starts_at, location, destination, difficulty, description, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(id, user.id, p.title, p.starts_at, p.location, p.destination, p.difficulty, p.description, at),
    db.prepare('INSERT INTO notifications (id, recipient_id, created_by, route_id, title, body, created_at) VALUES (?, NULL, ?, ?, ?, ?, ?)')
      .bind(uuid(), user.id, id, 'Nueva ruta publicada', `${p.title} · ${p.location}`.slice(0, 1000), at),
  ]);
  await touch(db, 'routes', 'notifications');
  pushLater(args, {
    excludeUserId: user.id, pref: 'notify_routes',
    message: {
      title: `🏍️ Nueva ruta: ${short(p.title, 60)}`,
      body: `${fmtDate(p.starts_at)} · ${short(p.location, 60)} — propuesta por ${user.display_name}`,
      tag: `route-${id}`, url: '/#rutas',
    },
  });
  return json({ id }, 201);
});

on('PATCH', '/routes/:id', async ({ request, db, params, user }) => {
  const route = await loadRoute(db, params.id);
  if (!canManage(user, route)) fail(403, 'Solo el organizador o un administrador puede editar esta ruta.');
  const p = routePayload(await readJson(request));
  await run(db, 'UPDATE routes SET title = ?, starts_at = ?, location = ?, destination = ?, difficulty = ?, description = ? WHERE id = ?',
    p.title, p.starts_at, p.location, p.destination, p.difficulty, p.description, route.id);
  await touch(db, 'routes');
  return json({ ok: true });
});

on('DELETE', '/routes/:id', async ({ db, params, user }) => {
  const route = await loadRoute(db, params.id);
  if (!canManage(user, route)) fail(403, 'Solo el organizador o un administrador puede borrar esta ruta.');
  await run(db, 'DELETE FROM routes WHERE id = ?', route.id);
  await touch(db, 'routes', 'members', 'notifications');
  return json({ ok: true });
});

on('POST', '/routes/:id/signup', async ({ db, params, user }) => {
  const route = await loadRoute(db, params.id);
  if (hasStarted(route)) fail(409, 'Esta ruta ya ha empezado.');
  await run(db, 'INSERT OR IGNORE INTO route_signups (id, route_id, user_id, created_at) VALUES (?, ?, ?, ?)', uuid(), route.id, user.id, nowIso());
  await touch(db, 'routes');
  return json({ ok: true });
});

on('DELETE', '/routes/:id/signup', async ({ db, params, user }) => {
  const route = await loadRoute(db, params.id);
  if (hasStarted(route)) fail(409, 'Esta ruta ya ha empezado.');
  await run(db, 'DELETE FROM route_signups WHERE route_id = ? AND user_id = ?', route.id, user.id);
  await touch(db, 'routes');
  return json({ ok: true });
});

on('GET', '/routes/:id/attendance', async ({ db, params, user }) => {
  const route = await loadRoute(db, params.id);
  if (!canManage(user, route)) fail(403, 'Solo el organizador o un administrador.');
  const [signups, attended] = await Promise.all([
    all(db, `SELECT s.user_id, u.display_name, u.avatar_url FROM route_signups s JOIN users u ON u.id = s.user_id
             WHERE s.route_id = ? ORDER BY u.display_name COLLATE NOCASE`, route.id),
    all(db, 'SELECT user_id FROM attendance WHERE route_id = ?', route.id),
  ]);
  return json({
    signups: signups.map((s) => ({ user_id: s.user_id, profiles: { display_name: s.display_name, avatar_url: s.avatar_url } })),
    attended: attended.map((a) => a.user_id),
  });
});

// Reglas del ranking: la ruta ha empezado, el rider estaba inscrito,
// y confirma el organizador (no a sí mismo) o un administrador.
on('PUT', '/routes/:id/attendance', async ({ request, db, params, user }) => {
  const route = await loadRoute(db, params.id);
  if (!canManage(user, route)) fail(403, 'Solo el organizador o un administrador puede confirmar asistencias.');
  if (!hasStarted(route)) fail(409, 'La asistencia se confirma cuando la ruta ya ha empezado.');
  const body = await readJson(request);
  const add = Array.isArray(body.add) ? body.add.map(String).slice(0, 200) : [];
  const remove = Array.isArray(body.remove) ? body.remove.map(String).slice(0, 200) : [];
  if ([...add, ...remove].includes(user.id) && !user.is_admin) fail(403, 'No puedes confirmar tu propia asistencia: lo hace un administrador.');
  const signed = new Set((await all(db, 'SELECT user_id FROM route_signups WHERE route_id = ?', route.id)).map((s) => s.user_id));
  for (const id of add) if (!signed.has(id)) fail(400, 'Solo se puede confirmar a riders inscritos en la ruta.');
  const stmts = [
    ...add.map((id) => db.prepare('INSERT OR IGNORE INTO attendance (id, route_id, user_id, confirmed_by, confirmed_at) VALUES (?, ?, ?, ?, ?)')
      .bind(uuid(), route.id, id, user.id, nowIso())),
    ...remove.map((id) => db.prepare('DELETE FROM attendance WHERE route_id = ? AND user_id = ?').bind(route.id, id)),
  ];
  if (stmts.length) await db.batch(stmts);
  await touch(db, 'routes', 'members');
  return json({ ok: true });
});

// ---------------------------------------------------------------------------
// AVISOS
// ---------------------------------------------------------------------------

on('GET', '/notifications', async ({ db, user }) =>
  json({ notifications: await all(db,
    `SELECT * FROM notifications WHERE recipient_id IS NULL OR recipient_id = ?
     ORDER BY created_at DESC LIMIT 50`, user.id) }));

on('POST', '/notifications', async (args) => {
  const { request, db, user } = args;
  const b = await readJson(request);
  const title = text(b.title, { max: 120, required: true, label: 'El título' });
  const body = text(b.body, { max: 1000, label: 'El mensaje' });
  await run(db, 'INSERT INTO notifications (id, recipient_id, created_by, route_id, title, body, created_at) VALUES (?, NULL, ?, NULL, ?, ?, ?)',
    uuid(), user.id, title, body, nowIso());
  await touch(db, 'notifications');
  pushLater(args, {
    excludeUserId: user.id, pref: 'notify_notices',
    message: { title: `📢 ${short(title, 80)}`, body: body ? short(body, 160) : 'Nuevo aviso del club', tag: 'notice', url: '/#avisos' },
  });
  return json({ ok: true }, 201);
}, { admin: true });

on('DELETE', '/notifications/:id', async ({ db, params }) => {
  await run(db, 'DELETE FROM notifications WHERE id = ?', params.id);
  await touch(db, 'notifications');
  return json({ ok: true });
}, { admin: true });

// ---------------------------------------------------------------------------
// CHAT
// ---------------------------------------------------------------------------

const chatSelect = `SELECT m.id, m.body, m.created_at, m.user_id, u.display_name, u.avatar_url
                    FROM chat_messages m JOIN users u ON u.id = m.user_id`;
const chatRow = (m) => ({
  id: m.id, body: m.body, created_at: m.created_at, user_id: m.user_id,
  profiles: { display_name: m.display_name, avatar_url: m.avatar_url },
});

on('GET', '/chat', async ({ db, url }) => {
  const after = url.searchParams.get('after');
  const rows = after
    ? await all(db, `${chatSelect} WHERE m.created_at > ? ORDER BY m.created_at LIMIT 200`, after)
    : (await all(db, `${chatSelect} ORDER BY m.created_at DESC LIMIT 100`)).reverse();
  const deletedSince = url.searchParams.get('deleted_after');
  const deleted = deletedSince
    ? (await all(db, 'SELECT id FROM chat_deletions WHERE deleted_at > ?', deletedSince)).map((d) => d.id)
    : [];
  return json({ messages: rows.map(chatRow), deleted, now: nowIso() });
});

on('POST', '/chat', async (args) => {
  const { request, db, user } = args;
  const b = await readJson(request);
  const body = text(b.body, { max: 500, required: true, label: 'El mensaje' });
  const recent = await first(db, 'SELECT COUNT(*) AS n FROM chat_messages WHERE user_id = ? AND created_at > ?', user.id, new Date(Date.now() - 60000).toISOString());
  if (recent.n >= 10) fail(429, 'Frena un poco: demasiados mensajes seguidos.');
  const id = uuid();
  await run(db, 'INSERT INTO chat_messages (id, user_id, body, created_at) VALUES (?, ?, ?, ?)', id, user.id, body, nowIso());
  await touch(db, 'chat');
  pushLater(args, {
    excludeUserId: user.id, pref: 'notify_chat',
    // Mismo «tag»: los mensajes se agrupan en una sola notificación que se va actualizando.
    message: { title: `💬 ${user.display_name}`, body: short(body, 140), tag: 'chat', url: '/#chat', ttl: 3600, topic: 'chat' },
  });
  return json({ message: chatRow(await first(db, `${chatSelect} WHERE m.id = ?`, id)) }, 201);
});

on('DELETE', '/chat/:id', async ({ db, params, user }) => {
  const m = await first(db, 'SELECT user_id FROM chat_messages WHERE id = ?', params.id);
  if (!m) return json({ ok: true });
  if (m.user_id !== user.id && !user.is_admin) fail(403, 'Solo puedes borrar tus mensajes.');
  await db.batch([
    db.prepare('DELETE FROM chat_messages WHERE id = ?').bind(params.id),
    db.prepare('INSERT OR REPLACE INTO chat_deletions (id, deleted_at) VALUES (?, ?)').bind(params.id, nowIso()),
  ]);
  await touch(db, 'chat');
  return json({ ok: true });
});

// ---------------------------------------------------------------------------
// MINIJUEGO
// ---------------------------------------------------------------------------

on('GET', '/game/leaderboard', async ({ db }) =>
  json({ scores: (await all(db,
    `SELECT g.user_id, g.best, u.display_name FROM game_scores g JOIN users u ON u.id = g.user_id
     ORDER BY g.best DESC LIMIT 10`)).map((r) => ({ user_id: r.user_id, best: r.best, profiles: { display_name: r.display_name } })) }));

on('POST', '/game/score', async ({ request, db, user }) => {
  const b = await readJson(request);
  const best = int(b.best, { min: 0, max: 1000000, label: 'La puntuación' }) ?? 0;
  await run(db, `INSERT INTO game_scores (user_id, best, updated_at) VALUES (?, ?, ?)
                 ON CONFLICT(user_id) DO UPDATE SET best = MAX(best, excluded.best), updated_at = excluded.updated_at`,
    user.id, best, nowIso());
  await touch(db, 'game');
  return json({ ok: true });
});

// ---------------------------------------------------------------------------
// MENSAJES PRIVADOS (solo los ven el remitente y el destinatario)
// ---------------------------------------------------------------------------

const dmRow = (m) => ({ id: m.id, from_id: m.from_id, to_id: m.to_id, body: m.body, created_at: m.created_at, read_at: m.read_at });

// Mis conversaciones: último mensaje con cada miembro y cuántos me quedan por leer.
on('GET', '/dm', async ({ db, user }) => {
  const rows = await all(db,
    `SELECT t.*, u.display_name, u.avatar_url FROM (
       SELECT m.*, CASE WHEN m.from_id = ?1 THEN m.to_id ELSE m.from_id END AS other,
              ROW_NUMBER() OVER (PARTITION BY CASE WHEN m.from_id = ?1 THEN m.to_id ELSE m.from_id END
                                 ORDER BY m.created_at DESC) AS rn
       FROM direct_messages m WHERE m.from_id = ?1 OR m.to_id = ?1
     ) t JOIN users u ON u.id = t.other WHERE t.rn = 1 ORDER BY t.created_at DESC LIMIT 100`, user.id);
  const unread = Object.fromEntries((await all(db,
    'SELECT from_id, COUNT(*) AS n FROM direct_messages WHERE to_id = ? AND read_at IS NULL GROUP BY from_id', user.id))
    .map((r) => [r.from_id, r.n]));
  return json({
    threads: rows.map((r) => ({
      user: { id: r.other, display_name: r.display_name, avatar_url: r.avatar_url },
      last: dmRow(r), unread: unread[r.other] || 0,
    })),
    unread_total: Object.values(unread).reduce((a, b) => a + b, 0),
  });
});

// Conversación con un miembro (y la marca como leída).
on('GET', '/dm/:id', async ({ db, url, params, user }) => {
  const other = await first(db, 'SELECT * FROM users WHERE id = ?', params.id);
  if (!other) fail(404, 'Rider no encontrado.');
  const after = url.searchParams.get('after');
  const base = `SELECT * FROM direct_messages
                WHERE ((from_id = ?1 AND to_id = ?2) OR (from_id = ?2 AND to_id = ?1))`;
  const rows = after
    ? await all(db, `${base} AND created_at > ?3 ORDER BY created_at LIMIT 200`, user.id, other.id, after)
    : (await all(db, `${base} ORDER BY created_at DESC LIMIT 200`, user.id, other.id)).reverse();
  const res = await run(db, 'UPDATE direct_messages SET read_at = ? WHERE from_id = ? AND to_id = ? AND read_at IS NULL', nowIso(), other.id, user.id);
  if (res.meta?.changes) await touch(db, `dm:${other.id}`); // el otro ve el «leído»
  const lastRead = await first(db, 'SELECT MAX(read_at) AS at FROM direct_messages WHERE from_id = ? AND to_id = ?', user.id, other.id);
  return json({ user: publicUser(other), messages: rows.map(dmRow), read_until: lastRead?.at || null });
});

on('POST', '/dm/:id', async (args) => {
  const { request, db, params, user } = args;
  if (params.id === user.id) fail(400, 'No puedes enviarte mensajes a ti mismo.');
  const other = await first(db, 'SELECT id FROM users WHERE id = ?', params.id);
  if (!other) fail(404, 'Rider no encontrado.');
  const b = await readJson(request);
  const body = text(b.body, { max: 1000, required: true, label: 'El mensaje' });
  const recent = await first(db, 'SELECT COUNT(*) AS n FROM direct_messages WHERE from_id = ? AND created_at > ?', user.id, new Date(Date.now() - 60000).toISOString());
  if (recent.n >= 20) fail(429, 'Frena un poco: demasiados mensajes seguidos.');
  const id = uuid();
  const at = nowIso();
  await run(db, 'INSERT INTO direct_messages (id, from_id, to_id, body, created_at) VALUES (?, ?, ?, ?, ?)', id, user.id, other.id, body, at);
  await touch(db, `dm:${other.id}`);
  pushLater(args, {
    onlyUserId: other.id, pref: 'notify_dm',
    message: { title: `✉️ ${user.display_name}`, body: short(body, 140), tag: `dm-${user.id}`, url: `/#dm-${user.id}` },
  });
  return json({ message: dmRow({ id, from_id: user.id, to_id: other.id, body, created_at: at, read_at: null }) }, 201);
});

// ---------------------------------------------------------------------------
// NOTIFICACIONES PUSH: suscripción y preferencias
// ---------------------------------------------------------------------------

on('GET', '/push/key', async ({ db }) => json({ publicKey: (await getVapid(db)).publicKey }), { auth: false });

on('POST', '/push/subscribe', async ({ request, db, user }) => {
  const b = await readJson(request);
  const endpoint = typeof b.endpoint === 'string' ? b.endpoint : '';
  if (!/^https:\/\/[^\s]{10,}$/.test(endpoint) || endpoint.length > 1000) fail(400, 'Suscripción no válida.');
  const p256dh = String(b.keys?.p256dh || ''); const auth = String(b.keys?.auth || '');
  if (!/^[\w-]{80,100}$/.test(p256dh) || !/^[\w-]{16,30}$/.test(auth)) fail(400, 'Suscripción no válida.');
  const now = nowIso();
  // Si el móvil ya estaba suscrito (aunque fuera con otra cuenta), pasa a esta cuenta.
  await run(db, `INSERT INTO push_subscriptions (id, user_id, endpoint, p256dh, auth, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)
                 ON CONFLICT(endpoint) DO UPDATE SET user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth, updated_at = excluded.updated_at`,
    uuid(), user.id, endpoint, p256dh, auth, now, now);
  return json({ ok: true });
});

on('POST', '/push/unsubscribe', async ({ request, db, user }) => {
  const b = await readJson(request);
  await run(db, 'DELETE FROM push_subscriptions WHERE endpoint = ? AND user_id = ?', String(b.endpoint || ''), user.id);
  return json({ ok: true });
});

on('PATCH', '/me/notifications', async ({ request, db, user }) => {
  const b = await readJson(request);
  const sets = NOTIFY_PREFS.filter((k) => typeof b[k] === 'boolean');
  if (sets.length) {
    await run(db, `UPDATE users SET ${sets.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`, ...sets.map((k) => (b[k] ? 1 : 0)), user.id);
  }
  return json({ user: selfUser(await first(db, 'SELECT * FROM users WHERE id = ?', user.id)) });
});

// Notificación de prueba al propio usuario.
on('POST', '/push/test', async ({ env, url, user }) => {
  const r = await notifyAll(env, {
    onlyUserId: user.id, subject: appUrl(env, url),
    message: { title: '🏍️ ¡Notificaciones activadas!', body: 'Así te avisaremos de mensajes, rutas y nuevos riders.', tag: 'test', url: '/#inicio' },
  });
  return json(r);
});

// ---------------------------------------------------------------------------
// AVISOS DE MANTENIMIENTO (tarea diaria)
// ---------------------------------------------------------------------------

const KIND_LABEL = { aceite: '🛢️ Toca cambiar el aceite', rueda_delantera: '🛞 Toca cambiar la rueda delantera', rueda_trasera: '🛞 Toca cambiar la rueda trasera' };

async function maintenanceReminders(env) {
  const db = env.DB;
  await ensureSchema(db);
  const today = nowIso().slice(0, 10);
  // El cambio más reciente de cada tipo y moto, con aviso activado, vencido y aún no notificado.
  const due = (await db.prepare(
    `SELECT m.id, m.kind, m.owner_id, b.brand, b.model FROM bike_maintenance m
     JOIN bikes b ON b.id = m.bike_id
     WHERE m.remind = 1 AND m.notified_on IS NULL
       AND date(m.done_on, '+' || m.interval_months || ' months') <= ?
       AND NOT EXISTS (SELECT 1 FROM bike_maintenance n WHERE n.bike_id = m.bike_id AND n.kind = m.kind
                       AND (n.done_on > m.done_on OR (n.done_on = m.done_on AND n.created_at > m.created_at)))
     LIMIT 40`).bind(today).all()).results;
  for (const d of due) {
    await notifyAll(env, {
      onlyUserId: d.owner_id, subject: env.APP_URL || 'https://agallon-riders.workers.dev',
      message: { title: KIND_LABEL[d.kind], body: `${d.brand} ${d.model}: ya ha pasado el tiempo. Regístralo en tu garaje cuando lo cambies.`, tag: `mant-${d.id}`, url: '/#garaje' },
    });
    await db.prepare('UPDATE bike_maintenance SET notified_on = ? WHERE id = ?').bind(today, d.id).run();
  }
}

// ---------------------------------------------------------------------------
// CAMBIOS (los móviles lo consultan cada poco para saber qué recargar)
// ---------------------------------------------------------------------------

on('GET', '/changes', async ({ db, user }) => {
  // Las marcas de mensajes privados solo se ven las propias.
  const rows = await all(db, "SELECT topic, at FROM changes WHERE topic NOT LIKE 'dm:%' OR topic = ?", `dm:${user.id}`);
  return json({ changes: Object.fromEntries(rows.map((r) => [r.topic === `dm:${user.id}` ? 'dm' : r.topic, r.at])) });
});

// ---------------------------------------------------------------------------
// ADMINISTRACIÓN
// ---------------------------------------------------------------------------

on('GET', '/admin/users', async ({ db }) =>
  json({ users: (await all(db, 'SELECT * FROM users ORDER BY display_name COLLATE NOCASE')).map(selfUser) }), { admin: true });

on('POST', '/admin/users/:id/temp-password', async ({ db, params, user }) => {
  const target = await first(db, 'SELECT id FROM users WHERE id = ?', params.id);
  if (!target) fail(404, 'Rider no encontrado.');
  if (target.id === user.id) fail(400, 'Para cambiar tu contraseña usa «Cambiar contraseña».');
  const password = tempPassword();
  await db.batch([
    db.prepare('UPDATE users SET password_hash = ?, must_change_password = 1 WHERE id = ?').bind(await hashPassword(password), target.id),
    db.prepare('DELETE FROM sessions WHERE user_id = ?').bind(target.id),
  ]);
  return json({ password });
}, { admin: true });

on('POST', '/admin/users/:id/admin', async ({ request, db, params, user }) => {
  const b = await readJson(request);
  if (params.id === user.id && !b.is_admin) {
    const admins = await first(db, 'SELECT COUNT(*) AS n FROM users WHERE is_admin = 1');
    if (admins.n <= 1) fail(400, 'Eres el único administrador: nombra a otro antes de quitarte.');
  }
  await run(db, 'UPDATE users SET is_admin = ? WHERE id = ?', b.is_admin ? 1 : 0, params.id);
  await touch(db, 'members');
  return json({ ok: true });
}, { admin: true });

// ---------------------------------------------------------------------------
// TRASLADO DE LA BASE DE DATOS A LA UE (temporal: se quita al terminar)
// Copia tabla a tabla de DB (antigua) a DB_EU (nueva, jurisdicción UE), por trozos,
// para no pasar de los límites de una petición. Es repetible: INSERT OR IGNORE.
// ---------------------------------------------------------------------------
const MIGRATE_TABLES = [
  'users', 'app_keys', 'sessions', 'login_attempts', 'images', 'bikes', 'bike_maintenance',
  'routes', 'route_signups', 'attendance', 'notifications', 'chat_messages', 'chat_deletions',
  'game_scores', 'push_subscriptions', 'direct_messages', 'changes', 'schema_migrations',
];
const toBindable = (v) => (Array.isArray(v) ? new Uint8Array(v).buffer : v); // los BLOB llegan como lista de bytes

on('GET', '/admin/migrar-ue/estado', async ({ env }) => {
  if (!env.DB_EU) fail(400, 'Falta la base de datos DB_EU.');
  const tables = [];
  for (const t of MIGRATE_TABLES) {
    const count = async (db) => {
      try { return (await db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).first()).n; } catch { return null; }
    };
    tables.push({ table: t, antigua: await count(env.DB), ue: await count(env.DB_EU) });
  }
  return json({ tables });
}, { admin: true });

on('POST', '/admin/migrar-ue/paso', async ({ request, env }) => {
  if (!env.DB_EU) fail(400, 'Falta la base de datos DB_EU.');
  const body = await readJson(request);
  if (body.table === '__schema') {
    await env.DB_EU.batch(SCHEMA.map((sql) => env.DB_EU.prepare(sql)));
    await env.DB_EU.prepare('CREATE TABLE IF NOT EXISTS schema_migrations (n INTEGER PRIMARY KEY)').run();
    const cols = (await env.DB_EU.prepare('PRAGMA table_info(users)').all()).results.map((c) => c.name);
    for (const sql of MIGRATIONS) {
      const m = sql.match(/^ALTER TABLE (\w+) ADD COLUMN (\w+)/);
      if (m) {
        const have = (await env.DB_EU.prepare(`PRAGMA table_info(${m[1]})`).all()).results.some((c) => c.name === m[2]);
        if (have) continue;
      }
      await env.DB_EU.prepare(sql).run();
    }
    return json({ ok: true, users_columns: cols.length });
  }
  if (!MIGRATE_TABLES.includes(body.table)) fail(400, 'Tabla desconocida.');
  const t = body.table;
  const offset = Math.max(0, Number(body.offset) || 0);
  const limit = t === 'images' ? 3 : 40;
  const rows = (await env.DB.prepare(`SELECT * FROM ${t} ORDER BY rowid LIMIT ? OFFSET ?`).bind(limit, offset).all()).results;
  if (rows.length) {
    await env.DB_EU.batch(rows.map((r) => {
      const keys = Object.keys(r);
      return env.DB_EU.prepare(`INSERT OR IGNORE INTO ${t} (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`)
        .bind(...keys.map((k) => toBindable(r[k])));
    }));
  }
  return json({ table: t, copied: rows.length, next: offset + rows.length, done: rows.length < limit });
}, { admin: true });

on('DELETE', '/admin/users/:id', async ({ db, params, user }) => {
  if (params.id === user.id) fail(400, 'No puedes borrar tu propia cuenta desde aquí.');
  await run(db, 'DELETE FROM users WHERE id = ?', params.id);
  await touch(db, 'members', 'routes', 'chat', 'notifications', 'game');
  return json({ ok: true });
}, { admin: true });

// Importación única de los datos exportados de Supabase (ver LEEME.md).
// Si un miembro ya se registró en la app nueva con el mismo correo, se usan sus datos nuevos
// y lo antiguo (motos, rutas, puntos) pasa a su cuenta.
on('POST', '/admin/import', async ({ request, db }) => {
  const len = Number(request.headers.get('content-length') || 0);
  if (len > 20_000_000) fail(413, 'Archivo demasiado grande.');
  const data = await request.json().catch(() => fail(400, 'El archivo no es un JSON válido.'));
  const iso = (v) => (v ? new Date(v).toISOString() : nowIso());
  const userMap = new Map(); // id antiguo -> id en la app nueva
  for (const row of await all(db, 'SELECT id FROM users')) userMap.set(row.id, row.id);
  const stmts = [];
  const add = (sql, ...p) => stmts.push(db.prepare(sql).bind(...p));

  for (const u of data.users || []) {
    const email = String(u.email || '').toLowerCase();
    if (!email) continue;
    const existing = await first(db, 'SELECT id FROM users WHERE email = ?', email);
    if (existing) { userMap.set(u.id, existing.id); continue; }
    userMap.set(u.id, u.id);
    add(`INSERT INTO users (id, email, password_hash, display_name, bio, avatar_url, birth_date, is_admin, must_change_password, created_at)
         VALUES (?, ?, ?, ?, ?, NULL, ?, ?, 0, ?)`,
      u.id, email, u.password_hash || '!', String(u.display_name || 'Rider').slice(0, 80), u.bio ?? null,
      u.birth_date ?? null, u.is_admin ? 1 : 0, iso(u.created_at));
  }
  const uid = (id) => userMap.get(id);
  const routeIds = new Set((await all(db, 'SELECT id FROM routes')).map((r) => r.id));
  for (const b of data.bikes || []) {
    if (!uid(b.owner_id)) continue;
    add('INSERT OR IGNORE INTO bikes (id, owner_id, brand, model, cc, year, description, photo_url, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?)',
      b.id, uid(b.owner_id), b.brand, b.model, b.cc ?? null, b.year ?? null, b.description ?? null, iso(b.created_at));
  }
  for (const r of data.routes || []) {
    if (!uid(r.created_by)) continue;
    routeIds.add(r.id);
    add('INSERT OR IGNORE INTO routes (id, created_by, title, starts_at, location, destination, difficulty, description, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      r.id, uid(r.created_by), r.title, iso(r.starts_at), r.location, r.destination ?? null,
      DIFFICULTIES.includes(r.difficulty) ? r.difficulty : 'Media', r.description ?? null, iso(r.created_at));
  }
  for (const x of data.route_signups || []) {
    if (!uid(x.user_id) || !routeIds.has(x.route_id)) continue;
    add('INSERT OR IGNORE INTO route_signups (id, route_id, user_id, created_at) VALUES (?, ?, ?, ?)', x.id, x.route_id, uid(x.user_id), iso(x.created_at));
  }
  for (const a of data.attendance || []) {
    if (!uid(a.user_id) || !routeIds.has(a.route_id)) continue;
    add('INSERT OR IGNORE INTO attendance (id, route_id, user_id, confirmed_by, confirmed_at) VALUES (?, ?, ?, ?, ?)',
      a.id, a.route_id, uid(a.user_id), uid(a.confirmed_by) ?? null, iso(a.confirmed_at));
  }
  for (const n of data.notifications || []) {
    if (n.recipient_id && !uid(n.recipient_id)) continue;
    add('INSERT OR IGNORE INTO notifications (id, recipient_id, created_by, route_id, title, body, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      n.id, n.recipient_id ? uid(n.recipient_id) : null, uid(n.created_by) ?? null,
      routeIds.has(n.route_id) ? n.route_id : null, String(n.title || 'Aviso').slice(0, 120), n.body ?? null, iso(n.created_at));
  }
  for (let i = 0; i < stmts.length; i += 50) await db.batch(stmts.slice(i, i + 50));
  await touch(db, 'members', 'routes', 'notifications');
  const count = (k) => (data[k] || []).length;
  return json({ ok: true, resumen: `${count('users')} miembros, ${count('bikes')} motos, ${count('routes')} rutas, ${count('attendance')} asistencias` });
}, { admin: true });
