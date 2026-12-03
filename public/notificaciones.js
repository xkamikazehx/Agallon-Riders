// Notificaciones push: activar, mantener la suscripción al día y preferencias.
import { $, message, withBusy, storageGet, storageSet } from './util.js';

let ctx = null;
const supported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
const dismissKey = () => `agallon_push_descartado_${ctx.user()?.id}`;

function toUint8(b64) {
  const s = b64.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((b64.length + 3) % 4);
  return Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
}

export function initPush(context) {
  ctx = context;
  $('pushEnableHome').addEventListener('click', (e) => withBusy(e.currentTarget, () => enablePush(true)));
  $('pushDismiss').addEventListener('click', () => { storageSet(dismissKey(), '1'); render(); });
  $('pushEnableProfile').addEventListener('click', (e) => withBusy(e.currentTarget, () => enablePush(true)));
  $('pushTest').addEventListener('click', (e) => withBusy(e.currentTarget, async () => {
    try {
      const r = await ctx.api('/push/test', { method: 'POST' });
      message('appMessage', r.sent ? 'Notificación de prueba enviada. Debería llegarte en unos segundos.' : 'No hay ningún móvil activado para tu cuenta. Pulsa «Activar notificaciones».', !r.sent);
    } catch (err) { message('appMessage', err.message, true); }
  }));
  $('pushPrefs').addEventListener('change', async (e) => {
    const box = e.target.closest('input[data-pref]');
    if (!box) return;
    try {
      const { user } = await ctx.api('/me/notifications', { method: 'PATCH', body: { [box.dataset.pref]: box.checked } });
      ctx.setUser(user);
    } catch (err) {
      box.checked = !box.checked;
      message('appMessage', err.message, true);
    }
  });
}

// Al iniciar sesión: si ya había permiso, renueva la suscripción en silencio (y la asocia a esta cuenta).
export async function syncPush() {
  render();
  if (!supported() || Notification.permission !== 'granted') return;
  try { await subscribe(); } catch { /* se reintenta en el próximo arranque */ }
}

async function subscribe() {
  const reg = await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  const { publicKey } = await ctx.api('/push/key');
  if (sub) {
    // Si la clave del servidor cambió, hay que suscribirse de nuevo.
    const current = sub.options?.applicationServerKey;
    const same = current && btoa(String.fromCharCode(...new Uint8Array(current))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') === publicKey;
    if (!same) { await sub.unsubscribe(); sub = null; }
  }
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: toUint8(publicKey) });
  await ctx.api('/push/subscribe', { method: 'POST', body: sub.toJSON() });
  return sub;
}

export async function enablePush(sendTest = false) {
  if (!supported()) {
    message('appMessage', /iPhone|iPad/.test(navigator.userAgent)
      ? 'En iPhone, primero añade la app a la pantalla de inicio (Compartir → Añadir a pantalla de inicio) y ábrela desde ahí.'
      : 'Este navegador no admite notificaciones.', true);
    return;
  }
  let permission = Notification.permission;
  if (permission === 'default') permission = await Notification.requestPermission();
  if (permission !== 'granted') {
    render();
    message('appMessage', 'Las notificaciones están bloqueadas. Actívalas en los ajustes del móvil: Ajustes → Aplicaciones → Agallon Riders → Notificaciones.', true);
    return;
  }
  try {
    await subscribe();
    render();
    if (sendTest) {
      const r = await ctx.api('/push/test', { method: 'POST' });
      message('appMessage', r.sent ? '¡Listo! Te llegarán avisos de mensajes, rutas y nuevos riders.' : 'Activadas, pero la prueba no llegó. Inténtalo de nuevo en un rato.', !r.sent);
    }
  } catch (err) {
    message('appMessage', 'No se pudieron activar: ' + err.message, true);
  }
}

// Al cerrar sesión: este móvil deja de recibir notificaciones de la cuenta.
export async function unlinkPush() {
  if (!supported()) return;
  try {
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription();
    if (sub) await ctx.api('/push/unsubscribe', { method: 'POST', body: { endpoint: sub.endpoint } });
  } catch { /* sin conexión: no pasa nada */ }
}

export function render() {
  const user = ctx.user();
  if (!user) return;
  const ok = supported();
  const permission = ok ? Notification.permission : 'unsupported';
  // Aviso en el inicio
  const showBanner = ok && permission === 'default' && !storageGet(dismissKey());
  $('pushBanner').classList.toggle('hidden', !showBanner);
  // Perfil
  const status = {
    granted: '✅ Activadas en este móvil.',
    default: 'Todavía no están activadas en este móvil.',
    denied: '🚫 Bloqueadas. Actívalas en Ajustes del móvil → Aplicaciones → Agallon Riders → Notificaciones.',
    unsupported: /iPhone|iPad/.test(navigator.userAgent)
      ? 'En iPhone funcionan si añades la app a la pantalla de inicio y la abres desde ahí.'
      : 'Este navegador no admite notificaciones.',
  }[permission];
  $('pushStatus').textContent = status;
  $('pushEnableProfile').classList.toggle('hidden', permission === 'granted' || permission === 'unsupported');
  $('pushTest').classList.toggle('hidden', permission !== 'granted');
  const prefs = user.notifications || {};
  $('pushPrefs').querySelectorAll('input[data-pref]').forEach((box) => { box.checked = prefs[box.dataset.pref] !== false; });
}
