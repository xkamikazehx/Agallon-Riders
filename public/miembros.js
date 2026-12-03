// Pestaña Miembros: lista de riders, perfiles y mensajes privados.
import { $, escapeHtml, avatarHtml, withBusy, message } from './util.js';

const POLL_MS = 4000;
let ctx = null;
let members = [];
let dmUser = null;        // { id, display_name, avatar_url } de la conversación abierta
let dmMessages = [];
let dmReadUntil = null;
let dmTimer = null;
let dmFetching = false;

export function initMembers(context) {
  ctx = context;
  $('memberSearch').addEventListener('input', renderMembers);

  $('membersList').addEventListener('click', (e) => {
    const card = e.target.closest('[data-member]');
    if (card) ctx.openRider(card.dataset.member);
  });
  $('dmThreads').addEventListener('click', (e) => {
    const t = e.target.closest('[data-thread]');
    if (t) openDm(t.dataset.thread);
  });

  $('dmForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const body = $('dmInput').value.trim();
    if (!body || !dmUser) return;
    await withBusy(e.submitter, async () => {
      try {
        const { message: m } = await ctx.api(`/dm/${dmUser.id}`, { method: 'POST', body: { body } });
        $('dmInput').value = '';
        addDm([m], true);
      } catch (err) {
        message('dmMessage', err.message, true);
      }
    });
  });

  $('dmDialog').addEventListener('close', () => {
    clearInterval(dmTimer);
    dmTimer = null;
    dmUser = null;
    loadThreads();
  });
  document.addEventListener('visibilitychange', () => { if (!document.hidden && dmUser) fetchNewDm(); });
}

// ---------------------------------------------------------------------------
// LISTA DE MIEMBROS
// ---------------------------------------------------------------------------

export async function loadMembers() {
  try {
    ({ members } = await ctx.api('/members'));
  } catch (err) {
    return message('appMessage', err.message, true);
  }
  renderMembers();
}

function renderMembers() {
  const q = $('memberSearch').value.trim().toLowerCase();
  const me = ctx.user()?.id;
  const list = members
    .filter((m) => !q || (m.display_name || '').toLowerCase().includes(q))
    .sort((a, b) => (a.display_name || '').localeCompare(b.display_name || '', 'es'));
  $('membersCount').textContent = `${members.length} ${members.length === 1 ? 'rider' : 'riders'} en el club`;
  $('membersList').innerHTML = list.map((m) => `
    <button class="member-card${m.id === me ? ' me' : ''}" data-member="${m.id}">
      ${avatarHtml(m.avatar_url, m.display_name, 'large')}
      <span class="member-info">
        <strong>${escapeHtml(m.display_name)}${m.id === me ? ' <span class="pill">Tú</span>' : ''}${m.is_admin ? ' <span class="pill">Admin</span>' : ''}</strong>
        <small>🏆 ${m.points} ${m.points === 1 ? 'ruta' : 'rutas'} · 🏍️ ${m.bikes_count} ${m.bikes_count === 1 ? 'moto' : 'motos'}</small>
        ${m.bio ? `<small class="member-bio">${escapeHtml(m.bio)}</small>` : ''}
      </span>
      <span class="member-arrow" aria-hidden="true">›</span>
    </button>`).join('') || '<p class="muted">Nadie coincide con la búsqueda.</p>';
}

// ---------------------------------------------------------------------------
// CONVERSACIONES
// ---------------------------------------------------------------------------

export async function loadThreads() {
  let data;
  try {
    data = await ctx.api('/dm');
  } catch {
    return;
  }
  const me = ctx.user()?.id;
  $('dmThreadsBlock').classList.toggle('hidden', !data.threads.length);
  $('dmThreads').innerHTML = data.threads.map((t) => {
    const mine = t.last.from_id === me;
    const when = new Date(t.last.created_at);
    const today = new Date().toDateString() === when.toDateString();
    const time = today ? when.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' })
      : when.toLocaleDateString('es-ES', { day: 'numeric', month: 'short' });
    return `<button class="thread${t.unread ? ' unread' : ''}" data-thread="${t.user.id}">
      ${avatarHtml(t.user.avatar_url, t.user.display_name)}
      <span class="thread-text"><strong>${escapeHtml(t.user.display_name)}</strong>
        <small>${mine ? 'Tú: ' : ''}${escapeHtml(t.last.body)}</small></span>
      <span class="thread-meta"><small>${time}</small>${t.unread ? `<span class="count">${t.unread}</span>` : ''}</span>
    </button>`;
  }).join('');
  setUnread(data.unread_total);
}

function setUnread(n) {
  document.querySelectorAll('.dm-unread').forEach((el) => {
    el.textContent = n > 99 ? '99+' : n;
    el.classList.toggle('hidden', !n);
  });
}

// Lo llama la app cuando hay novedades en mis mensajes.
export function dmChanged() {
  loadThreads();
  if (dmUser) fetchNewDm();
}

// ---------------------------------------------------------------------------
// VENTANA DE CONVERSACIÓN
// ---------------------------------------------------------------------------

export async function openDm(userId) {
  if (userId === ctx.user()?.id) return;
  $('dmList').innerHTML = '<p class="muted">Cargando…</p>';
  message('dmMessage', '');
  if (!$('dmDialog').open) $('dmDialog').showModal();
  let data;
  try {
    data = await ctx.api(`/dm/${userId}`);
  } catch (err) {
    $('dmList').innerHTML = `<p class="muted">${escapeHtml(err.message)}</p>`;
    return;
  }
  dmUser = data.user;
  dmMessages = data.messages;
  dmReadUntil = data.read_until;
  $('dmHeader').innerHTML = `${avatarHtml(dmUser.avatar_url, dmUser.display_name)}
    <span><strong>${escapeHtml(dmUser.display_name)}</strong><small>Mensaje privado · solo lo veis vosotros dos</small></span>`;
  renderDm(true);
  clearInterval(dmTimer);
  dmTimer = setInterval(() => { if (!document.hidden) fetchNewDm(); }, POLL_MS);
  $('dmInput').focus({ preventScroll: true });
  loadThreads();
}

async function fetchNewDm() {
  if (!dmUser || dmFetching) return;
  dmFetching = true;
  try {
    const last = dmMessages[dmMessages.length - 1]?.created_at;
    const data = await ctx.api(`/dm/${dmUser.id}${last ? `?after=${encodeURIComponent(last)}` : ''}`);
    const changedRead = data.read_until !== dmReadUntil;
    dmReadUntil = data.read_until;
    if (data.messages.length) addDm(data.messages, false);
    else if (changedRead) renderDm(false);
  } catch { /* se reintenta */ }
  finally { dmFetching = false; }
}

function addDm(list, forceScroll) {
  let added = false;
  for (const m of list) {
    if (!dmMessages.some((x) => x.id === m.id)) { dmMessages.push(m); added = true; }
  }
  if (added) renderDm(forceScroll);
}

function renderDm(forceScroll) {
  const box = $('dmList');
  const nearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 100;
  const me = ctx.user()?.id;
  const lastMine = [...dmMessages].reverse().find((m) => m.from_id === me);
  box.innerHTML = dmMessages.map((m) => {
    const mine = m.from_id === me;
    const time = new Date(m.created_at).toLocaleString('es-ES', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
    const seen = mine && m === lastMine && dmReadUntil && dmReadUntil >= m.created_at ? ' · ✓✓ Leído' : '';
    return `<div class="msg${mine ? ' mine' : ''}"><div class="bubble">
      <span class="msg-body">${escapeHtml(m.body)}</span><span class="msg-meta">${time}${seen}</span></div></div>`;
  }).join('') || `<p class="muted chat-empty">Escríbele a ${escapeHtml(dmUser?.display_name || 'este rider')} 👋</p>`;
  if (forceScroll || nearBottom) requestAnimationFrame(() => { box.scrollTop = box.scrollHeight; });
}
