// Chat interno del club. Con el chat abierto se comprueban mensajes nuevos cada 4 s;
// con la app en otra pestaña, el aviso de novedades general (cada 20 s) avisa de que hay mensajes.
import { $, escapeHtml, avatarHtml, withBusy, message, storageGet, storageSet } from './util.js';

const QUICK = [
  '🍆💦 Me huele el ano a tu pósha',
  '🐢 Tortillas Ninja',
  '👴🏍️ Arturo moto de abuelo',
  '🏳️‍🌈 Solo gays en moto',
  '⏰ Llego tarde, mi perro se comió las llaves',
  '⛽ No tengo gasofa',
  '🟡 Rossi lover',
  '🔴 Márquez lover',
];
const EMOJI = ['🏍️', '🤘', '🔥', '💨', '🏁', '🛞', '⛽', '🌄', '🛣️', '⚠️', '👍', '😂'];
const KEEP = 200;
const POLL_MS = 4000;

let ctx = null;
let visible = false;
let messages = [];
let lastCheck = null; // hora del servidor de la última consulta (para borrados)
let pollTimer = null;
let fetching = false;

export function initChat(context) {
  ctx = context;

  $('chatQuick').innerHTML = QUICK.map((q) => `<button type="button" class="chip" data-quick="${escapeHtml(q)}">${escapeHtml(q)}</button>`).join('');
  $('chatEmoji').innerHTML = EMOJI.map((e) => `<button type="button" class="emoji-btn" data-emoji="${e}">${e}</button>`).join('');

  $('chatQuick').addEventListener('click', (e) => {
    const b = e.target.closest('[data-quick]');
    if (b) send(b.dataset.quick);
  });
  $('chatEmoji').addEventListener('click', (e) => {
    const b = e.target.closest('[data-emoji]');
    if (!b) return;
    const input = $('chatInput');
    const pos = input.selectionStart ?? input.value.length;
    input.value = input.value.slice(0, pos) + b.dataset.emoji + input.value.slice(pos);
    input.focus();
  });
  $('chatEmojiToggle').addEventListener('click', () => $('chatEmoji').classList.toggle('hidden'));

  $('chatForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const textValue = $('chatInput').value.trim();
    if (!textValue) return;
    await withBusy(e.submitter, async () => {
      if (await send(textValue)) $('chatInput').value = '';
    });
  });

  $('chatLocation').addEventListener('click', (e) => {
    if (!navigator.geolocation) return message('appMessage', 'Tu dispositivo no permite compartir ubicación.', true);
    const btn = e.currentTarget;
    btn.disabled = true;
    navigator.geolocation.getCurrentPosition(async (pos) => {
      const { latitude, longitude } = pos.coords;
      await send(`📍 Estoy aquí: https://maps.google.com/?q=${latitude.toFixed(5)},${longitude.toFixed(5)}`);
      btn.disabled = false;
    }, () => {
      btn.disabled = false;
      message('appMessage', 'No se pudo obtener tu ubicación. Revisa los permisos de ubicación.', true);
    }, { enableHighAccuracy: true, timeout: 15000 });
  });

  $('chatMessages').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-delete-msg]');
    if (!b || !confirm('¿Borrar este mensaje?')) return;
    try {
      await ctx.api(`/chat/${b.dataset.deleteMsg}`, { method: 'DELETE' });
      removeMessage(b.dataset.deleteMsg);
    } catch (err) {
      message('appMessage', err.message, true);
    }
  });

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && visible) fetchNew();
  });
}

async function send(body) {
  try {
    const { message: m } = await ctx.api('/chat', { method: 'POST', body: { body: body.slice(0, 500) } });
    addMessages([m], true);
    return true;
  } catch (err) {
    message('appMessage', err.message, true);
    return false;
  }
}

export async function loadChat() {
  try {
    const data = await ctx.api('/chat');
    messages = data.messages;
    lastCheck = data.now;
  } catch (err) {
    return message('appMessage', err.message, true);
  }
  render(true);
  updateUnread();
}

// Trae solo lo nuevo desde el último mensaje (y los borrados).
async function fetchNew() {
  if (fetching || !ctx.user()) return;
  fetching = true;
  try {
    const last = messages[messages.length - 1]?.created_at;
    const qs = new URLSearchParams();
    if (last) qs.set('after', last);
    if (lastCheck) qs.set('deleted_after', lastCheck);
    const data = await ctx.api('/chat?' + qs);
    lastCheck = data.now;
    if (!last) { messages = data.messages; render(true); updateUnread(); }
    else if (data.messages.length) addMessages(data.messages, false);
    if (data.deleted.length) data.deleted.forEach(removeMessage);
  } catch { /* se reintenta en la siguiente vuelta */ }
  finally { fetching = false; }
}

// Lo llama la app cuando el aviso general de novedades indica que hay chat nuevo.
export function chatChanged() {
  if (!visible) fetchNew();
}

export function stopChat() {
  clearInterval(pollTimer);
  pollTimer = null;
  messages = [];
  lastCheck = null;
  visible = false;
}

export function setChatVisible(v) {
  visible = v;
  clearInterval(pollTimer);
  pollTimer = null;
  if (v) {
    fetchNew();
    pollTimer = setInterval(() => { if (!document.hidden) fetchNew(); }, POLL_MS);
    markRead();
    scrollToEnd();
  }
}

function addMessages(list, forceScroll) {
  let added = false;
  for (const m of list) {
    if (messages.some((x) => x.id === m.id)) continue;
    messages.push(m);
    added = true;
  }
  if (!added) return;
  messages.sort((a, b) => (a.created_at < b.created_at ? -1 : 1));
  if (messages.length > KEEP) messages = messages.slice(-KEEP);
  render(forceScroll);
  updateUnread();
}

function removeMessage(id) {
  const before = messages.length;
  messages = messages.filter((m) => m.id !== id);
  if (messages.length !== before) render(false);
}

function linkify(textValue) {
  return escapeHtml(textValue).replace(/https:\/\/[^\s<]+/g, (url) => {
    const label = url.startsWith('https://maps.google.com/') ? 'Ver en el mapa 🗺️' : url;
    return `<a href="${url}" target="_blank" rel="noopener noreferrer">${label}</a>`;
  });
}

function dayLabel(d) {
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const that = new Date(d); that.setHours(0, 0, 0, 0);
  const diff = Math.round((today - that) / 86400000);
  if (diff === 0) return 'Hoy';
  if (diff === 1) return 'Ayer';
  return that.toLocaleDateString('es-ES', { weekday: 'long', day: 'numeric', month: 'long' });
}

function render(forceScroll) {
  const box = $('chatMessages');
  const nearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 120;
  const me = ctx.user().id;
  let lastDay = '';
  let lastUser = '';
  box.innerHTML = messages.map((m) => {
    const day = dayLabel(m.created_at);
    let html = '';
    if (day !== lastDay) { html += `<div class="chat-day"><span>${day}</span></div>`; lastDay = day; lastUser = ''; }
    const mine = m.user_id === me;
    const name = m.profiles?.display_name || 'Rider';
    const grouped = lastUser === m.user_id;
    lastUser = m.user_id;
    const time = new Date(m.created_at).toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' });
    const canDelete = mine || ctx.isAdmin();
    html += `<div class="msg${mine ? ' mine' : ''}${grouped ? ' grouped' : ''}">
      ${!mine && !grouped ? avatarHtml(m.profiles?.avatar_url, name) : '<span class="avatar-space"></span>'}
      <div class="bubble">
        ${!mine && !grouped ? `<button class="msg-name link" data-rider="${m.user_id}">${escapeHtml(name)}</button>` : ''}
        <span class="msg-body">${linkify(m.body)}</span>
        <span class="msg-meta">${time}${canDelete ? ` <button class="msg-del" data-delete-msg="${m.id}" aria-label="Borrar mensaje">✕</button>` : ''}</span>
      </div>
    </div>`;
    return html;
  }).join('') || '<p class="muted chat-empty">El chat está en silencio… ¡Arranca tú la conversación! 🏍️</p>';
  if (forceScroll || nearBottom) scrollToEnd();
}

function scrollToEnd() {
  const box = $('chatMessages');
  requestAnimationFrame(() => { box.scrollTop = box.scrollHeight; });
}

const readKey = () => `agallon_chat_leido_${ctx.user()?.id}`;
function markRead() {
  const last = messages[messages.length - 1];
  if (last) storageSet(readKey(), last.created_at);
  updateUnread();
}

function updateUnread() {
  if (visible) {
    const last = messages[messages.length - 1];
    if (last) storageSet(readKey(), last.created_at);
  }
  const seen = storageGet(readKey());
  const me = ctx.user()?.id;
  const n = messages.filter((m) => m.user_id !== me && (!seen || m.created_at > seen)).length;
  document.querySelectorAll('.chat-unread').forEach((el) => {
    el.textContent = n > 99 ? '99+' : n;
    el.classList.toggle('hidden', n === 0);
  });
}
