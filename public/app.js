import { api, uploadImage } from './api.js';
import {
  $, escapeHtml, message, formatDate, toLocalInput, avatarHtml, withBusy, storageGet, storageSet, mapsUrl,
} from './util.js';
import { initMaintenance, loadMaintenance, maintenanceHtml, dueItems, dueItemsHtml } from './mantenimiento.js';
import { initChat, loadChat, stopChat, setChatVisible, chatChanged } from './chat.js';
import { initMap, showMap, hideMap, renderRouteList } from './mapa.js';
import { initGame, onGameShown, pauseGame } from './juego.js';
import { initPush, syncPush, enablePush, unlinkPush, render as renderPush } from './notificaciones.js';
import { initMembers, loadMembers, loadThreads, openDm, dmChanged } from './miembros.js';

const RECENT_DAYS = 30; // rutas pasadas que se siguen mostrando para confirmar asistencia
const POLL_MS = 20000;  // cada cuánto se comprueba si hay novedades
const TABS = ['inicio', 'garaje', 'rutas', 'mapa', 'miembros', 'chat', 'juego', 'ranking', 'perfil', 'avisos'];

let currentUser = null; // incluye los datos del perfil
let booting = false;
let modulesReady = false;
let editingRouteId = null;
let sharedRouteId = null; // ruta abierta desde un enlace compartido, pendiente de mostrar
let routesById = new Map();
let currentTab = null;
let unreadNotices = 0;

const ctx = {
  api,
  user: () => currentUser,
  isAdmin: () => !!currentUser?.is_admin,
  upcomingRoutes: () => [...routesById.values()].filter((r) => new Date(r.starts_at).getTime() > Date.now()),
  onChange: () => loadBikes(),
  setUser: (u) => { currentUser = u; renderPush(); },
  enablePush: () => enablePush(true),
  openRider: (id) => openRider(id),
};
const isAdmin = ctx.isAdmin;

// ---------------------------------------------------------------------------
// VISTAS Y NAVEGACIÓN
// ---------------------------------------------------------------------------

function isInstalledApp() {
  return window.matchMedia('(display-mode: standalone)').matches
    || window.navigator.standalone === true
    || document.referrer.startsWith('android-app://');
}

function updateDownloadSection() {
  $('downloadSection').classList.toggle('hidden', !!currentUser || isInstalledApp());
}

function showApp() {
  document.body.classList.add('signed-in');
  $('authView').classList.add('hidden');
  $('appView').classList.remove('hidden');
  updateDownloadSection();
  if (!openFromHash()) {
    const fromHash = location.hash.slice(1);
    setTab(TABS.includes(fromHash) ? fromHash : 'inicio', { replace: true });
  }
}

function showAuth() {
  currentUser = null;
  document.body.classList.remove('signed-in');
  $('appView').classList.add('hidden');
  $('authView').classList.remove('hidden');
  updateDownloadSection();
}

// Desde el inicio se «entra» en una sección (el botón atrás de Android vuelve al inicio);
// entre secciones se sustituye, para no acumular historial.
function setTab(tab, { replace = false } = {}) {
  if (!TABS.includes(tab)) tab = 'inicio';
  const previous = currentTab;
  currentTab = tab;

  document.querySelectorAll('[data-go]').forEach((b) => {
    const active = b.dataset.go === tab;
    b.classList.toggle('active', active);
    if (b.closest('.bottom-nav')) b.setAttribute('aria-current', active ? 'page' : 'false');
  });
  document.querySelectorAll('.tab-content').forEach((s) => s.classList.toggle('hidden', s.id !== 'tab-' + tab));

  if (location.hash.slice(1) !== tab) {
    const url = '#' + tab;
    if (replace || (previous && previous !== 'inicio' && tab !== 'inicio')) history.replaceState({ tab }, '', url);
    else if (tab === 'inicio' && history.state?.tab && history.state.tab !== 'inicio' && previous !== 'inicio') history.back();
    else history.pushState({ tab }, '', url);
  }

  if (previous === 'mapa' && tab !== 'mapa') hideMap();
  if (previous === 'juego' && tab !== 'juego') pauseGame();
  setChatVisible(tab === 'chat');
  if (tab === 'mapa') showMap();
  if (tab === 'juego') onGameShown();
  if (tab === 'avisos') markNotificationsRead();
  if (tab === 'perfil' && isAdmin()) loadAdminUsers();
  if (tab === 'miembros') { loadMembers(); loadThreads(); }
  if (tab === 'chat') requestAnimationFrame(() => $('chatInput').focus({ preventScroll: true }));
  window.scrollTo({ top: 0 });
}

// Enlaces directos: #dm-<id del rider> (notificación de mensaje privado) y #ruta-<id> (ruta compartida).
const SHARED_ROUTE_RE = /^#ruta-([\w-]{36})$/;
function openFromHash() {
  const shared = SHARED_ROUTE_RE.exec(location.hash);
  if (shared) {
    sharedRouteId = shared[1];
    setTab('rutas', { replace: true });
    if (routesById.has(sharedRouteId)) showSharedRoute();
    else if (!booting) loadRoutes(); // al arrancar, boot() ya las está cargando
    return true;
  }
  const m = /^#dm-([\w-]{36})$/.exec(location.hash);
  if (!m) return false;
  setTab('miembros', { replace: true });
  openDm(m[1]);
  return true;
}

function onHash() {
  if (!currentUser || openFromHash()) return;
  const tab = location.hash.slice(1) || 'inicio';
  if (tab !== currentTab) setTab(tab, { replace: true });
}
window.addEventListener('popstate', onHash);
window.addEventListener('hashchange', onHash);

document.addEventListener('click', (e) => {
  const go = e.target.closest('[data-go]');
  if (go && currentUser) { e.preventDefault(); setTab(go.dataset.go); }
});

function openDialog(id) { const d = $(id); if (!d.open) d.showModal(); }
function closeDialog(id) { const d = $(id); if (d.open) d.close(); }
document.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => closeDialog(b.dataset.close)));
document.querySelectorAll('dialog').forEach((d) => d.addEventListener('click', (e) => {
  if (e.target === d && !d.dataset.locked) d.close();
}));

updateDownloadSection();

// ---------------------------------------------------------------------------
// AUTENTICACIÓN
// ---------------------------------------------------------------------------

$('authForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  await withBusy(e.submitter, async () => {
    try {
      const { user } = await api('/auth/login', { method: 'POST', body: { email: $('email').value.trim(), password: $('password').value } });
      $('password').value = '';
      await boot(user);
    } catch (err) {
      message('authMessage', err.message, true);
    }
  });
});

$('signupBtn').addEventListener('click', async (e) => {
  const email = $('email').value.trim();
  const password = $('password').value;
  if (!email || password.length < 6) return message('authMessage', 'Introduce un correo y una contraseña de al menos 6 caracteres.', true);
  if (!$('acceptPrivacy').checked) return message('authMessage', 'Para crear la cuenta marca la casilla de la política de privacidad.', true);
  await withBusy(e.currentTarget, async () => {
    try {
      const { user } = await api('/auth/register', { method: 'POST', body: { email, password, accept_privacy: true } });
      $('password').value = '';
      await boot(user);
      message('appMessage', user.is_admin
        ? '¡Bienvenido! Eres el primer miembro, así que eres administrador del club.'
        : '¡Bienvenido al club! Completa tu perfil y mete tu moto en el garaje.');
    } catch (err) {
      message('authMessage', err.message, true);
    }
  });
});

$('forgotBtn').addEventListener('click', () => {
  message('authMessage', 'Pide a un administrador del club que te genere una contraseña temporal desde la app. Al entrar con ella podrás elegir una nueva.');
});

// Cambiar contraseña (obligatorio si un admin te dio una temporal).
function openPasswordDialog(forced) {
  $('passwordForm').reset();
  message('passwordMessage', '');
  $('passwordTitle').textContent = forced ? 'Elige tu nueva contraseña' : 'Cambiar contraseña';
  $('passwordIntro').textContent = forced
    ? 'Has entrado con una contraseña temporal. Escribe la temporal y elige una nueva para seguir.'
    : 'Escribe tu contraseña actual y la nueva.';
  $('passwordCancel').classList.toggle('hidden', forced);
  if (forced) $('passwordDialog').dataset.locked = '1'; else delete $('passwordDialog').dataset.locked;
  openDialog('passwordDialog');
}
$('passwordDialog').addEventListener('cancel', (e) => { if ($('passwordDialog').dataset.locked) e.preventDefault(); });
$('changePasswordBtn').addEventListener('click', () => openPasswordDialog(false));

$('passwordForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  if ($('newPassword').value !== $('newPassword2').value) return message('passwordMessage', 'Las dos contraseñas nuevas no coinciden.', true);
  await withBusy(e.submitter, async () => {
    try {
      await api('/auth/password', { method: 'POST', body: { current: $('currentPassword').value, password: $('newPassword').value } });
      currentUser.must_change_password = false;
      delete $('passwordDialog').dataset.locked;
      closeDialog('passwordDialog');
      message('appMessage', 'Contraseña actualizada.');
    } catch (err) {
      message('passwordMessage', err.message, true);
    }
  });
});

$('logoutBtn').addEventListener('click', async () => {
  if (!confirm('¿Cerrar sesión?')) return;
  await unlinkPush();
  await api('/auth/logout', { method: 'POST' }).catch(() => {});
  stopAll();
  showAuth();
});

// Aceptar la política de privacidad (quien se registró antes de que existiera).
$('privacyDialog').addEventListener('cancel', (e) => e.preventDefault());
$('privacyAcceptBtn').addEventListener('click', async (e) => {
  await withBusy(e.currentTarget, async () => {
    try {
      await api('/me/privacy', { method: 'POST' });
      currentUser.privacy_accepted = true;
      closeDialog('privacyDialog');
    } catch (err) {
      message('privacyMessage', err.message, true);
    }
  });
});

// Borrar mi cuenta.
$('deleteAccountBtn').addEventListener('click', () => {
  $('deleteAccountForm').reset();
  message('deleteAccountMessage', '');
  openDialog('deleteAccountDialog');
});
$('deleteAccountForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!confirm('Última confirmación: ¿borrar tu cuenta y todos tus datos para siempre?')) return;
  await withBusy(e.submitter, async () => {
    try {
      // Sus suscripciones de avisos se borran en el servidor junto con la cuenta.
      await api('/me/delete', { method: 'POST', body: { password: $('deleteAccountPassword').value } });
      closeDialog('deleteAccountDialog');
      stopAll();
      showAuth();
      message('authMessage', 'Tu cuenta y tus datos se han borrado. ¡Gracias por rodar con nosotros!');
    } catch (err) {
      message('deleteAccountMessage', err.message, true);
    }
  });
});

window.addEventListener('sesion-caducada', () => {
  if (!currentUser) return;
  stopAll();
  showAuth();
  message('authMessage', 'Tu sesión ha caducado. Vuelve a entrar.', true);
});

function stopAll() {
  if ($('dmDialog').open) $('dmDialog').close();
  stopPolling();
  stopChat();
  currentUser = null;
}

// ---------------------------------------------------------------------------
// ARRANQUE
// ---------------------------------------------------------------------------

async function boot(user) {
  if (booting) return;
  booting = true;
  try {
    currentUser = user;
    if (!modulesReady) {
      initMaintenance(ctx);
      initChat(ctx);
      initMap(ctx);
      initGame(ctx);
      initPush(ctx);
      initMembers(ctx);
      modulesReady = true;
    }
    showApp();
    message('authMessage', '');
    renderProfile();
    await Promise.all([loadRoutes(), loadBikes(), loadNotifications(), loadRanking(), loadChat(), loadThreads()]);
    if (sharedRouteId) loadRoutes();
    startPolling();
    syncPush();
    if (user.must_change_password) openPasswordDialog(true);
    else if (!user.privacy_accepted) openDialog('privacyDialog');
  } finally {
    booting = false;
  }
}

// Al abrir la app: ¿hay sesión guardada?
(async () => {
  try {
    const { user } = await api('/me');
    if (user) await boot(user);
    else if (SHARED_ROUTE_RE.test(location.hash)) message('authMessage', '🏍️ Te han compartido una ruta. Entra o crea tu cuenta para verla y apuntarte.');
  } catch (err) {
    // En mantenimiento el servidor responde 503 con el aviso: se muestra en la pantalla de entrada.
    if (err?.status === 503) message('authMessage', err.message, true);
    /* sin conexión: se queda en la pantalla de entrada */
  }
})();

// ---------------------------------------------------------------------------
// NOVEDADES (cada 20 s, solo con la app visible)
// ---------------------------------------------------------------------------

let pollTimer = null;
let lastChanges = null;

async function checkChanges() {
  if (!currentUser || document.hidden) return;
  try {
    const { changes } = await api('/changes');
    if (lastChanges) {
      const changed = (k) => changes[k] && changes[k] !== lastChanges[k];
      if (changed('routes')) loadRoutes();
      if (changed('members')) { loadRanking(); if (currentTab === 'miembros') loadMembers(); }
      if (changed('dm')) dmChanged();
      if (changed('notifications')) loadNotifications();
      if (changed('chat')) chatChanged();
    }
    lastChanges = changes;
  } catch { /* se reintenta en la siguiente vuelta */ }
}

function startPolling() {
  stopPolling();
  lastChanges = null;
  checkChanges();
  pollTimer = setInterval(checkChanges, POLL_MS);
}
function stopPolling() { clearInterval(pollTimer); pollTimer = null; }
document.addEventListener('visibilitychange', () => { if (!document.hidden) checkChanges(); });

// ---------------------------------------------------------------------------
// INICIO
// ---------------------------------------------------------------------------

function renderHome() {
  if (!currentUser) return;
  const name = currentUser.display_name || 'rider';
  $('homeUser').innerHTML = `
    ${avatarHtml(currentUser.avatar_url, name, 'large')}
    <div class="home-user-text">
      <p class="eyebrow">PANEL DEL RIDER ${isAdmin() ? '<span class="pill">Admin</span>' : ''}</p>
      <h1>Hola, ${escapeHtml(name)}.</h1>
      <button class="link" data-go="perfil">Editar mi perfil</button>
    </div>
    <button class="score-card" data-go="ranking" aria-label="Ver ranking">
      <span>MI RANKING</span><strong>${myPoints()}</strong><small>rutas completadas</small>
    </button>`;
  $('meBtn').innerHTML = avatarHtml(currentUser.avatar_url, name);

  const due = dueItemsHtml();
  $('homeAlerts').classList.toggle('hidden', !due);
  $('homeAlertsList').innerHTML = due;
  $('avisosMaintenance').classList.toggle('hidden', !due);
  $('avisosMaintenanceList').innerHTML = due;

  const next = ctx.upcomingRoutes()[0];
  $('homeNextRoute').innerHTML = next ? `
    <p class="eyebrow">PRÓXIMA RUTA</p>
    <h3>${escapeHtml(next.title)}</h3>
    <p class="muted tiny">📅 ${formatDate(next.starts_at)} · 📍 ${escapeHtml(next.location)}</p>
    <div class="button-row">
      <button class="small" data-go="rutas">Ver rutas</button>
      <a class="btn small secondary" href="${mapsUrl(next.location)}" target="_blank" rel="noopener">Navegar a la salida</a>
      <button class="small ghost" data-share="${next.id}">🔗 Compartir</button>
    </div>` : `
    <p class="eyebrow">PRÓXIMA RUTA</p>
    <p class="muted">No hay rutas programadas.</p>
    <button class="small" data-go="rutas">Proponer una ruta</button>`;

  updateBadges();
}

function updateBadges() {
  const dueCount = dueItems().length;
  const total = unreadNotices + dueCount;
  document.querySelectorAll('.notice-unread').forEach((el) => {
    el.textContent = total > 99 ? '99+' : total;
    el.classList.toggle('hidden', total === 0);
  });
  document.querySelectorAll('.garage-due').forEach((el) => {
    el.textContent = dueCount;
    el.classList.toggle('hidden', dueCount === 0);
  });
}

// ---------------------------------------------------------------------------
// PERFIL
// ---------------------------------------------------------------------------

function renderProfile() {
  $('profileName').value = currentUser.display_name || '';
  $('profileBio').value = currentUser.bio || '';
  $('profileBirth').value = currentUser.birth_date || '';
  $('profileAvatar').innerHTML = avatarHtml(currentUser.avatar_url, currentUser.display_name, 'large');
  $('profileEmail').textContent = currentUser.email || '';
  $('adminNoticeForm').classList.toggle('hidden', !isAdmin());
  $('adminPanel').classList.toggle('hidden', !isAdmin());
  renderPush();
  renderHome();
}

$('profileForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  await withBusy(e.submitter, async () => {
    try {
      const file = $('profilePhoto').files[0];
      const body = {
        display_name: $('profileName').value.trim(),
        bio: $('profileBio').value.trim(),
        birth_date: $('profileBirth').value || null,
      };
      if (file) body.avatar_url = await uploadImage(file, 512);
      const { user } = await api('/me', { method: 'PATCH', body });
      currentUser = user;
      $('profilePhoto').value = '';
      renderProfile();
      loadRanking();
      message('appMessage', 'Perfil guardado.');
    } catch (err) {
      message('appMessage', err.message, true);
    }
  });
});

// Panel de administración: miembros, contraseñas temporales y administradores.
async function loadAdminUsers() {
  try {
    const { users } = await api('/admin/users');
    $('adminUsers').innerHTML = users.map((u) => `<li>
      ${avatarHtml(u.avatar_url, u.display_name)}
      <span class="admin-user"><b>${escapeHtml(u.display_name)}</b>${u.is_admin ? ' <span class="pill">Admin</span>' : ''}<br><small class="muted">${escapeHtml(u.email)}</small></span>
      ${u.id === currentUser.id ? '<small class="muted">Tú</small>' : `
        <button class="ghost small" data-temp-password="${u.id}" data-name="${escapeHtml(u.display_name)}">🔑 Contraseña temporal</button>
        <button class="ghost small" data-toggle-admin="${u.id}" data-admin="${u.is_admin ? 1 : 0}">${u.is_admin ? 'Quitar admin' : 'Hacer admin'}</button>`}
    </li>`).join('');
  } catch (err) {
    $('adminUsers').innerHTML = `<li class="muted">${escapeHtml(err.message)}</li>`;
  }
}

$('adminUsers').addEventListener('click', async (e) => {
  const temp = e.target.closest('[data-temp-password]');
  const toggle = e.target.closest('[data-toggle-admin]');
  try {
    if (temp) {
      if (!confirm(`¿Generar una contraseña temporal para ${temp.dataset.name}? Su contraseña actual dejará de funcionar.`)) return;
      const { password } = await api(`/admin/users/${temp.dataset.tempPassword}/temp-password`, { method: 'POST' });
      $('tempPasswordName').textContent = temp.dataset.name;
      $('tempPasswordValue').textContent = password;
      openDialog('tempPasswordDialog');
    }
    if (toggle) {
      const makeAdmin = toggle.dataset.admin !== '1';
      if (!confirm(makeAdmin ? '¿Dar permisos de administrador a este rider?' : '¿Quitarle los permisos de administrador?')) return;
      await api(`/admin/users/${toggle.dataset.toggleAdmin}/admin`, { method: 'POST', body: { is_admin: makeAdmin } });
      loadAdminUsers();
      loadRanking();
    }
  } catch (err) {
    message('appMessage', err.message, true);
  }
});

$('importBtn').addEventListener('click', async (e) => {
  const file = $('importFile').files[0];
  if (!file) return message('appMessage', 'Elige primero el archivo agallon-export.json.', true);
  await withBusy(e.currentTarget, async () => {
    try {
      const raw = await file.text();
      const { resumen } = await api('/admin/import', { method: 'POST', raw, contentType: 'application/json' });
      message('appMessage', `Importado: ${resumen}.`);
      await Promise.all([loadAdminUsers(), loadRoutes(), loadRanking(), loadNotifications()]);
    } catch (err) {
      message('appMessage', err.message, true);
    }
  });
});

$('copyTempPassword').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText($('tempPasswordValue').textContent);
    message('appMessage', 'Contraseña copiada.');
  } catch { /* el usuario puede copiarla a mano */ }
});

// ---------------------------------------------------------------------------
// GARAJE
// ---------------------------------------------------------------------------

$('showBikeForm').addEventListener('click', () => {
  $('bikeForm').classList.toggle('hidden');
  if (!$('bikeForm').classList.contains('hidden')) $('bikeBrand').focus();
});

$('bikeForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  await withBusy(e.submitter, async () => {
    try {
      const file = $('bikePhoto').files[0];
      const photo_url = file ? await uploadImage(file) : null;
      await api('/bikes', {
        method: 'POST',
        body: {
          brand: $('bikeBrand').value.trim(),
          model: $('bikeModel').value.trim(),
          cc: $('bikeCc').value || null,
          year: $('bikeYear').value || null,
          description: $('bikeDescription').value.trim(),
          photo_url,
        },
      });
      e.target.reset();
      e.target.classList.add('hidden');
      await loadBikes();
      message('appMessage', 'Moto añadida al garaje. Ahora puedes registrar su aceite y sus ruedas.');
    } catch (err) {
      message('appMessage', err.message, true);
    }
  });
});

function bikeCardHtml(b, own) {
  return `<article class="item-card bike-card">
    ${b.photo_url ? `<img src="${escapeHtml(b.photo_url)}" alt="Foto de ${escapeHtml(b.brand)} ${escapeHtml(b.model)}" loading="lazy">` : '<div class="bike-photo-placeholder" aria-hidden="true">🏍️</div>'}
    <h3>${escapeHtml(b.brand)} ${escapeHtml(b.model)}</h3>
    <p class="muted">${b.cc ? escapeHtml(b.cc) + ' cc · ' : ''}${b.year ? escapeHtml(b.year) : 'Año no indicado'}</p>
    ${b.description ? `<p>${escapeHtml(b.description)}</p>` : ''}
    ${own ? maintenanceHtml(b.id) : ''}
    ${own ? `<button class="ghost danger small" data-delete-bike="${b.id}">Eliminar moto</button>` : ''}
  </article>`;
}

let myBikes = [];
async function loadBikes() {
  try {
    const { bikes } = await api('/bikes');
    myBikes = bikes;
    await loadMaintenance(myBikes);
  } catch (err) {
    return message('appMessage', err.message, true);
  }
  $('bikesList').innerHTML = myBikes.map((b) => bikeCardHtml(b, true)).join('')
    || '<div class="panel muted empty">Tu garaje está vacío. Pulsa «+ Añadir moto» para meter la primera.</div>';
  if (!myBikes.length) $('bikeForm').classList.remove('hidden');
  renderHome();
}

$('bikesList').addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-delete-bike]');
  if (!btn || !confirm('¿Eliminar esta moto y todo su historial de mantenimiento?')) return;
  try {
    await api(`/bikes/${btn.dataset.deleteBike}`, { method: 'DELETE' });
    await loadBikes();
  } catch (err) {
    message('appMessage', err.message, true);
  }
});

// ---------------------------------------------------------------------------
// RUTAS
// ---------------------------------------------------------------------------

function resetRouteForm() {
  editingRouteId = null;
  $('routeForm').reset();
  $('routeFormTitle').textContent = 'Nueva ruta';
  $('routeSubmit').textContent = 'Publicar ruta';
  message('routeMessage', '');
}

$('showRouteForm').addEventListener('click', () => {
  resetRouteForm();
  openDialog('routeDialog');
});

function editRoute(id) {
  const r = routesById.get(id);
  if (!r) return;
  resetRouteForm();
  editingRouteId = id;
  $('routeFormTitle').textContent = 'Editar ruta';
  $('routeSubmit').textContent = 'Guardar cambios';
  $('routeTitle').value = r.title;
  $('routeDate').value = toLocalInput(r.starts_at);
  $('routeLocation').value = r.location;
  $('routeDestination').value = r.destination || '';
  $('routeDifficulty').value = r.difficulty;
  $('routeDescription').value = r.description || '';
  openDialog('routeDialog');
}

$('routeForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  await withBusy(e.submitter, async () => {
    try {
      const body = {
        title: $('routeTitle').value.trim(),
        starts_at: new Date($('routeDate').value).toISOString(),
        location: $('routeLocation').value.trim(),
        destination: $('routeDestination').value.trim(),
        difficulty: $('routeDifficulty').value,
        description: $('routeDescription').value.trim(),
      };
      const wasEditing = !!editingRouteId;
      if (wasEditing) await api(`/routes/${editingRouteId}`, { method: 'PATCH', body });
      else await api('/routes', { method: 'POST', body });
      closeDialog('routeDialog');
      resetRouteForm();
      await Promise.all([loadRoutes(), loadNotifications()]);
      message('appMessage', wasEditing ? 'Ruta actualizada.' : 'Ruta publicada y añadida al calendario.');
    } catch (err) {
      message('routeMessage', err.message, true);
    }
  });
});

async function deleteRoute(id) {
  const r = routesById.get(id);
  if (!r || !confirm(`¿Borrar la ruta «${r.title}»? También se borrarán sus inscripciones y los puntos que haya dado.`)) return;
  try {
    await api(`/routes/${id}`, { method: 'DELETE' });
    await Promise.all([loadRoutes(), loadRanking(), loadNotifications()]);
    message('appMessage', 'Ruta borrada.');
  } catch (err) {
    message('appMessage', err.message, true);
  }
}

function routeCardHtml(r) {
  const started = new Date(r.starts_at).getTime() <= Date.now();
  const signups = r.route_signups || [];
  const signed = signups.some((s) => s.user_id === currentUser.id);
  const canManage = r.created_by === currentUser.id || isAdmin();
  const confirmed = (r.attendance || []).length;

  let actions = '';
  if (!started) {
    actions += `<button data-signup="${r.id}" class="${signed ? 'secondary' : ''}">${signed ? 'Cancelar inscripción' : 'Apuntarme'}</button>`;
    actions += `<a class="btn ghost" href="${mapsUrl(r.location)}" target="_blank" rel="noopener">🧭 Navegar</a>`;
  } else if (signed) {
    actions += '<span class="pill ok">Estabas inscrito</span>';
  }
  actions += `<button class="ghost" data-share="${r.id}">🔗 Compartir</button>`;
  if (canManage && started) actions += `<button class="${confirmed ? 'secondary' : ''}" data-attendance="${r.id}">${confirmed ? 'Editar asistencia' : 'Completar ruta'}</button>`;
  if (canManage) {
    if (!started) actions += `<button class="ghost" data-edit="${r.id}">Editar</button>`;
    actions += `<button class="ghost danger" data-delete="${r.id}">Borrar</button>`;
  }

  return `<article class="route-card${started ? ' past' : ''}" data-route-card="${r.id}">
    <div class="route-top"><span class="pill">${escapeHtml(r.difficulty)}</span>${started ? '<span class="pill muted-pill">Realizada</span>' : ''}${started && canManage && !confirmed ? '<span class="pill warn">Pendiente de confirmar</span>' : ''}</div>
    <h3>${escapeHtml(r.title)}</h3>
    <div class="route-meta">
      <span>📅 ${formatDate(r.starts_at)}</span>
      <span>📍 ${escapeHtml(r.location)}</span>
      <span>👥 ${signups.length} ${signups.length === 1 ? 'inscrito' : 'inscritos'}${started ? ` · ${confirmed} ${confirmed === 1 ? 'confirmado' : 'confirmados'}` : ''}</span>
    </div>
    ${r.destination ? `<p><b>Destino:</b> ${escapeHtml(r.destination)}</p>` : ''}
    ${r.description ? `<p>${escapeHtml(r.description)}</p>` : ''}
    <p class="muted tiny">Organiza: <button class="link" data-rider="${r.created_by}">${escapeHtml(r.profiles?.display_name || 'Rider')}</button></p>
    <div class="button-row">${actions}</div>
  </article>`;
}

async function loadRoutes() {
  let all;
  try {
    ({ routes: all } = await api(`/routes?days=${RECENT_DAYS}`));
  } catch (err) {
    return message('appMessage', err.message, true);
  }
  routesById = new Map(all.map((r) => [r.id, r]));
  const now = Date.now();
  const upcoming = all.filter((r) => new Date(r.starts_at).getTime() > now);
  const past = all.filter((r) => new Date(r.starts_at).getTime() <= now).reverse();

  $('routesList').innerHTML = upcoming.map(routeCardHtml).join('')
    || '<div class="panel muted empty">Todavía no hay rutas próximas. ¡Sé el primero en proponer una!</div>';
  $('pastRoutesBlock').classList.toggle('hidden', past.length === 0);
  $('pastRoutesList').innerHTML = past.map(routeCardHtml).join('');
  renderRouteList();
  renderHome();
  showSharedRoute();
}

// Compartir una ruta: menú del móvil (WhatsApp, Telegram…) o, si no existe, copiar el enlace.
// El enlace solo muestra la ruta a miembros con sesión; el texto lleva lo básico para el resto.
async function shareRoute(id) {
  const r = routesById.get(id);
  if (!r) return;
  const url = `${location.origin}/#ruta-${id}`;
  const text = [
    `🏍️ ${r.title}`,
    `📅 ${formatDate(r.starts_at)}`,
    `📍 Salida: ${r.location}`,
    r.destination ? `🏁 Destino: ${r.destination}` : '',
  ].filter(Boolean).join('\n');
  if (navigator.share) {
    try {
      await navigator.share({ title: r.title, text: `${text}\n`, url });
      return;
    } catch (err) {
      if (err?.name === 'AbortError') return; // cerró el menú sin compartir
    }
  }
  try {
    await navigator.clipboard.writeText(`${text}\n${url}`);
    message('appMessage', 'Enlace de la ruta copiado. Pégalo donde quieras.');
  } catch {
    prompt('Copia el enlace de la ruta:', url);
  }
}

// Lleva hasta la ruta del enlace compartido y la resalta.
function showSharedRoute() {
  if (!sharedRouteId) return;
  const id = sharedRouteId;
  sharedRouteId = null;
  const card = document.querySelector(`[data-route-card="${id}"]`);
  if (!card) return message('appMessage', 'Esa ruta ya no está disponible: se ha borrado o es antigua.', true);
  if (currentTab !== 'rutas') return;
  if ($('pastRoutesList').contains(card)) $('pastRoutesBlock').open = true;
  card.classList.add('shared');
  requestAnimationFrame(() => card.scrollIntoView({ block: 'center' }));
}

// Delegación de eventos para botones que se repintan.
document.addEventListener('click', (e) => {
  const btn = e.target.closest('button');
  if (!btn || !currentUser) return;
  if (btn.dataset.signup) toggleSignup(btn.dataset.signup, btn);
  else if (btn.dataset.share) shareRoute(btn.dataset.share);
  else if (btn.dataset.attendance) openAttendance(btn.dataset.attendance);
  else if (btn.dataset.edit) editRoute(btn.dataset.edit);
  else if (btn.dataset.delete) deleteRoute(btn.dataset.delete);
  else if (btn.dataset.rider) openRider(btn.dataset.rider);
  else if (btn.dataset.dm) { closeDialog('riderDialog'); openDm(btn.dataset.dm); }
  else if (btn.dataset.deleteNotice) deleteNotice(btn.dataset.deleteNotice);
});

async function toggleSignup(routeId, btn) {
  await withBusy(btn, async () => {
    const r = routesById.get(routeId);
    const signed = (r?.route_signups || []).some((s) => s.user_id === currentUser.id);
    try {
      await api(`/routes/${routeId}/signup`, { method: signed ? 'DELETE' : 'POST' });
      await loadRoutes();
      message('appMessage', signed ? 'Inscripción cancelada.' : '¡Ya estás apuntado a la ruta!');
    } catch (err) {
      message('appMessage', err.message, true);
    }
  });
}

// ---------------------------------------------------------------------------
// CONFIRMAR ASISTENCIA
// ---------------------------------------------------------------------------

let attendanceRouteId = null;
let attendanceInitial = new Set();

async function openAttendance(routeId) {
  const r = routesById.get(routeId);
  attendanceRouteId = routeId;
  $('attendanceRouteName').textContent = r ? `${r.title} · ${formatDate(r.starts_at)}` : '';
  $('attendanceList').innerHTML = '<p class="muted">Cargando inscritos…</p>';
  message('attendanceMessage', '');
  openDialog('attendanceDialog');

  let data;
  try {
    data = await api(`/routes/${routeId}/attendance`);
  } catch (err) {
    return message('attendanceMessage', err.message, true);
  }
  attendanceInitial = new Set(data.attended);
  const row = (s) => {
    const self = s.user_id === currentUser.id && !isAdmin();
    const name = s.profiles?.display_name || 'Rider';
    return `<label class="check-row${self ? ' disabled' : ''}">
      <input type="checkbox" value="${s.user_id}" ${attendanceInitial.has(s.user_id) ? 'checked' : ''} ${self ? 'disabled' : ''}>
      ${avatarHtml(s.profiles?.avatar_url, name)}
      <span>${escapeHtml(name)}${self ? ' <small class="muted">(un administrador debe confirmarte)</small>' : ''}</span>
    </label>`;
  };
  const others = data.others || [];
  let html = data.signups.length
    ? data.signups.map(row).join('')
    : '<p class="muted">Nadie se apuntó a esta ruta.</p>';
  // Solo los administradores reciben «others»: riders que fueron sin apuntarse.
  if (others.length) {
    html += `<details class="attendance-others"${others.some((o) => attendanceInitial.has(o.user_id)) ? ' open' : ''}>
      <summary>Añadir riders que no se apuntaron (solo administradores)</summary>
      ${others.map(row).join('')}
    </details>`;
  }
  $('attendanceList').innerHTML = html;
}

$('attendanceForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const boxes = [...$('attendanceList').querySelectorAll('input[type=checkbox]:not(:disabled)')];
  const add = boxes.filter((b) => b.checked && !attendanceInitial.has(b.value)).map((b) => b.value);
  const remove = boxes.filter((b) => !b.checked && attendanceInitial.has(b.value)).map((b) => b.value);
  if (!add.length && !remove.length) return closeDialog('attendanceDialog');

  await withBusy(e.submitter, async () => {
    try {
      await api(`/routes/${attendanceRouteId}/attendance`, { method: 'PUT', body: { add, remove } });
    } catch (err) {
      return message('attendanceMessage', err.message, true);
    }
    closeDialog('attendanceDialog');
    await Promise.all([loadRanking(), loadRoutes()]);
    const parts = [];
    if (add.length) parts.push(`${add.length} ${add.length === 1 ? 'asistencia confirmada' : 'asistencias confirmadas'}`);
    if (remove.length) parts.push(`${remove.length} ${remove.length === 1 ? 'retirada' : 'retiradas'}`);
    message('appMessage', parts.join(' y ') + '.');
  });
});

// ---------------------------------------------------------------------------
// RANKING Y PERFILES DE OTROS RIDERS
// ---------------------------------------------------------------------------

let pointsByUser = {};
const myPoints = () => pointsByUser[currentUser?.id] || 0;

async function loadRanking() {
  const rankingElement = $('rankingList');
  if (!rankingElement.children.length) rankingElement.innerHTML = '<p class="muted">Cargando clasificación…</p>';
  let members;
  try {
    ({ members } = await api('/members'));
  } catch (err) {
    rankingElement.innerHTML = '<p class="muted">No se pudo cargar el ranking.</p>';
    return message('appMessage', err.message, true);
  }
  pointsByUser = Object.fromEntries(members.map((m) => [m.id, m.points]));
  const me = members.find((m) => m.id === currentUser.id);
  if (me) Object.assign(currentUser, { is_admin: me.is_admin });

  let position = 0;
  let lastPoints = null;
  rankingElement.innerHTML = members.map((rider, index) => {
    if (rider.points !== lastPoints) { position = index + 1; lastPoints = rider.points; }
    const medal = rider.points > 0 ? ({ 1: '🥇', 2: '🥈', 3: '🥉' }[position] || '') : '';
    const name = rider.display_name || 'Rider';
    return `<button class="ranking-row${rider.id === currentUser.id ? ' me' : ''}" data-rider="${rider.id}">
      <span class="rank-number">${medal || position}</span>
      ${avatarHtml(rider.avatar_url, name)}
      <span class="rank-name">${escapeHtml(name)}${rider.id === currentUser.id ? ' <span class="pill">Tú</span>' : ''}</span>
      <span class="rank-points">${rider.points} ${rider.points === 1 ? 'punto' : 'puntos'}</span>
    </button>`;
  }).join('') || '<p class="muted">Todavía no hay integrantes registrados.</p>';
  renderHome();
}

async function openRider(id) {
  $('riderBody').innerHTML = '<p class="muted">Cargando…</p>';
  openDialog('riderDialog');
  let data;
  try {
    data = await api(`/members/${id}`);
  } catch {
    $('riderBody').innerHTML = '<p class="muted">No se pudo cargar este perfil.</p>';
    return;
  }
  const { member: rider, bikes, points, routes_organized: organized } = data;
  $('riderBody').innerHTML = `
    <div class="rider-head">
      ${avatarHtml(rider.avatar_url, rider.display_name, 'large')}
      <div>
        <h2>${escapeHtml(rider.display_name)}${rider.is_admin ? ' <span class="pill">Admin</span>' : ''}</h2>
        <p class="muted tiny">Miembro desde ${new Date(rider.created_at).toLocaleDateString('es-ES', { month: 'long', year: 'numeric' })}</p>
      </div>
    </div>
    <div class="stats">
      <div><strong>${points}</strong><span>${points === 1 ? 'ruta completada' : 'rutas completadas'}</span></div>
      <div><strong>${organized}</strong><span>${organized === 1 ? 'ruta organizada' : 'rutas organizadas'}</span></div>
      <div><strong>${bikes.length}</strong><span>${bikes.length === 1 ? 'moto' : 'motos'}</span></div>
    </div>
    ${rider.bio ? `<p>${escapeHtml(rider.bio)}</p>` : ''}
    ${rider.id !== currentUser.id ? `<div class="button-row"><button data-dm="${rider.id}">✉️ Mensaje privado</button></div>` : ''}
    <h3>Garaje</h3>
    <div class="card-grid">${bikes.map((b) => bikeCardHtml(b, false)).join('') || '<p class="muted">Sin motos en el garaje.</p>'}</div>`;
}

// ---------------------------------------------------------------------------
// AVISOS DEL CLUB
// ---------------------------------------------------------------------------

let latestNotificationAt = null;
const seenKey = () => `agallon_avisos_vistos_${currentUser?.id}`;

async function loadNotifications() {
  let list;
  try {
    ({ notifications: list } = await api('/notifications'));
  } catch (err) {
    return message('appMessage', err.message, true);
  }
  const seen = storageGet(seenKey());
  latestNotificationAt = list[0]?.created_at || null;
  unreadNotices = list.filter((n) => !seen || n.created_at > seen).length;

  $('notificationsList').innerHTML = list.map((n) => `<article class="notice${!seen || n.created_at > seen ? ' unread' : ''}">
      <h3>${escapeHtml(n.title)}</h3>
      ${n.body ? `<p>${escapeHtml(n.body)}</p>` : ''}
      <p class="muted tiny">${formatDate(n.created_at)}</p>
      ${n.route_id ? '<button class="link" data-go="rutas">Ver rutas</button>' : ''}
      ${isAdmin() ? `<button class="ghost danger small" data-delete-notice="${n.id}">Borrar</button>` : ''}
    </article>`).join('') || '<p class="muted">Todavía no hay avisos del club.</p>';

  if (currentTab === 'avisos') markNotificationsRead();
  updateBadges();
}

function markNotificationsRead() {
  if (latestNotificationAt) storageSet(seenKey(), latestNotificationAt);
  unreadNotices = 0;
  updateBadges();
}

$('adminNoticeForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  await withBusy(e.submitter, async () => {
    try {
      await api('/notifications', { method: 'POST', body: { title: $('noticeTitle').value.trim(), body: $('noticeBody').value.trim() } });
      e.target.reset();
      await loadNotifications();
      message('appMessage', 'Aviso publicado para todo el club.');
    } catch (err) {
      message('appMessage', err.message, true);
    }
  });
});

async function deleteNotice(id) {
  if (!confirm('¿Borrar este aviso para todos?')) return;
  try {
    await api(`/notifications/${id}`, { method: 'DELETE' });
    await loadNotifications();
  } catch (err) {
    message('appMessage', err.message, true);
  }
}
