// Chat interno del club, en tiempo real.
import { $, escapeHtml, avatarHtml, withBusy, message, storageGet, storageSet } from './util.js';

const QUICK = [
  '🤘 ¡V2, riders!',
  '🏍️ ¿Rodamos este finde?',
  '🔥 ¡A darle gas!',
  '☕ Café en el punto de salida',
  '⏱️ Llego tarde, ¡esperadme!',
  '⛽ Paro a repostar',
  '🌄 ¡Rutón épico, gracias!',
  '🛞 Ojo, gravilla en la curva',
];
const EMOJI = ['🏍️', '🤘', '🔥', '💨', '🏁', '🛞', '⛽', '🌄', '🛣️', '⚠️', '👍', '😂'];
const PAGE = 100;

let ctx = null;
let channel = null;
let visible = false;
let messages = [];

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
    const text = $('chatInput').value.trim();
    if (!text) return;
    await withBusy(e.submitter, async () => {
      if (await send(text)) $('chatInput').value = '';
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
    const { error } = await ctx.supabase.from('chat_messages').delete().eq('id', b.dataset.deleteMsg);
    if (error) message('appMessage', error.message, true);
    else removeMessage(b.dataset.deleteMsg);
  });
}

async function send(body) {
  const { data, error } = await ctx.supabase.from('chat_messages')
    .insert({ user_id: ctx.user().id, body: body.slice(0, 500) })
    .select('id, body, created_at, user_id, profiles(display_name, avatar_url)').single();
  if (error) {
    message('appMessage', error.code === '42501' ? 'Frena un poco: demasiados mensajes seguidos.' : error.message, true);
    return false;
  }
  addMessage(data);
  return true;
}

export async function loadChat() {
  const { data, error } = await ctx.supabase.from('chat_messages')
    .select('id, body, created_at, user_id, profiles(display_name, avatar_url)')
    .order('created_at', { ascending: false })
    .limit(PAGE);
  if (error) return message('appMessage', error.message, true);
  messages = (data || []).reverse();
  render(true);
  updateUnread();
  subscribe();
}

function subscribe() {
  if (channel) return;
  channel = ctx.supabase.channel('agallon-chat')
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'chat_messages' }, async ({ new: row }) => {
      if (messages.some((m) => m.id === row.id)) return;
      const { data } = await ctx.supabase.from('chat_messages')
        .select('id, body, created_at, user_id, profiles(display_name, avatar_url)').eq('id', row.id).maybeSingle();
      if (data) addMessage(data);
    })
    .on('postgres_changes', { event: 'DELETE', schema: 'public', table: 'chat_messages' }, ({ old }) => removeMessage(old.id))
    .subscribe();
}

export function stopChat() {
  if (channel) ctx.supabase.removeChannel(channel);
  channel = null;
  messages = [];
}

export function setChatVisible(v) {
  visible = v;
  if (v) {
    markRead();
    scrollToEnd();
  }
}

function addMessage(m) {
  if (messages.some((x) => x.id === m.id)) return;
  messages.push(m);
  if (messages.length > PAGE * 2) messages = messages.slice(-PAGE);
  render(m.user_id === ctx.user().id);
  updateUnread();
}

function removeMessage(id) {
  messages = messages.filter((m) => m.id !== id);
  render(false);
}

function linkify(text) {
  return escapeHtml(text).replace(/https:\/\/[^\s<]+/g, (url) => {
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
  const me = ctx.user().id;
  const n = messages.filter((m) => m.user_id !== me && (!seen || m.created_at > seen)).length;
  document.querySelectorAll('.chat-unread').forEach((el) => {
    el.textContent = n > 99 ? '99+' : n;
    el.classList.toggle('hidden', n === 0);
  });
}
