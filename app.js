import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.120.0/+esm';
import {
  $, escapeHtml, message, formatDate, toLocalInput, avatarHtml, debounce, withBusy, storageGet, storageSet, mapsUrl,
} from './util.js';
import { initMaintenance, loadMaintenance, maintenanceHtml, dueItems, dueItemsHtml } from './mantenimiento.js';
import { initChat, loadChat, stopChat, setChatVisible } from './chat.js';
import { initMap, showMap, hideMap, renderRouteList } from './mapa.js';
import { initGame, onGameShown, pauseGame } from './juego.js';

// La clave publicable puede estar en el frontend SOLO con RLS bien configurado (ver schema.sql).
// Nunca pongas aquí la service_role key ni contraseñas privadas.
const SUPABASE_URL = 'https://pjsrskxgbmdriqjujakq.supabase.co';
const SUPABASE_ANON_KEY = 'sb_publishable_ow3uBFjW_5VNuhQi5S7-_A_sZ_gsd1i';

const configured = SUPABASE_URL.startsWith('https://') && !SUPABASE_URL.includes('PEGA_AQUI') && !SUPABASE_ANON_KEY.includes('PEGA_AQUI');
const supabase = configured ? createClient(SUPABASE_URL, SUPABASE_ANON_KEY) : null;

const RECENT_DAYS = 30; // rutas pasadas que se siguen mostrando para confirmar asistencia
const TABS = ['inicio', 'garaje', 'rutas', 'mapa', 'chat', 'juego', 'ranking', 'perfil', 'avisos'];

let currentUser = null;
let profile = null;
let booting = false;
let modulesReady = false;
let editingRouteId = null;
let routesById = new Map();
let currentTab = null;
let unreadNotices = 0;

const ctx = {
  supabase,
  user: () => currentUser,
  isAdmin: () => !!profile?.is_admin,
  upcomingRoutes: () => [...routesById.values()].filter((r) => new Date(r.starts_at).getTime() > Date.now()),
  onChange: () => loadBikes(),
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

function showApp(user) {
  currentUser = user;
  document.body.classList.add('signed-in');
  $('authView').classList.add('hidden');
  $('appView').classList.remove('hidden');
  updateDownloadSection();
  const fromHash = location.hash.slice(1);
  setTab(TABS.includes(fromHash) ? fromHash : 'inicio', { replace: true });
}

function showAuth() {
  currentUser = null;
  profile = null;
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
  if (tab === 'chat') requestAnimationFrame(() => $('chatInput').focus({ preventScroll: true }));
  window.scrollTo({ top: 0 });
}

window.addEventListener('popstate', () => {
  if (!currentUser) return;
  const tab = location.hash.slice(1) || 'inicio';
  if (tab !== currentTab) setTab(tab, { replace: true });
});

document.addEventListener('click', (e) => {
  const go = e.target.closest('[data-go]');
  if (go && currentUser) { e.preventDefault(); setTab(go.dataset.go); }
});

function openDialog(id) { const d = $(id); if (!d.open) d.showModal(); }
function closeDialog(id) { const d = $(id); if (d.open) d.close(); }
document.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => closeDialog(b.dataset.close)));
document.querySelectorAll('dialog').forEach((d) => d.addEventListener('click', (e) => { if (e.target === d) d.close(); }));

updateDownloadSection();

// ---------------------------------------------------------------------------
// AUTENTICACIÓN
// ---------------------------------------------------------------------------

if (!configured) message('authMessage', 'Para empezar, crea el proyecto Supabase y pega la URL y la clave publicable en app.js.', true);

function appUrl() { return location.origin + location.pathname; }

function translateAuthError(error) {
  const m = (error?.message || '').toLowerCase();
  if (m.includes('invalid login credentials')) return 'Correo o contraseña incorrectos.';
  if (m.includes('email not confirmed')) return 'Tienes que confirmar tu correo antes de entrar. Revisa tu bandeja de entrada.';
  if (m.includes('already registered')) return 'Ya existe una cuenta con ese correo. Prueba a entrar o a recuperar la contraseña.';
  if (m.includes('rate limit') || m.includes('security purposes')) return 'Demasiados intentos. Espera un momento y vuelve a probar.';
  if (m.includes('password')) return 'La contraseña no es válida: usa al menos 6 caracteres.';
  return error?.message || 'Ha ocurrido un error.';
}

$('authForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!supabase) return message('authMessage', 'Falta configurar Supabase. Consulta LEEME.md.', true);
  await withBusy(e.submitter, async () => {
    const { data, error } = await supabase.auth.signInWithPassword({ email: $('email').value.trim(), password: $('password').value });
    if (error) return message('authMessage', translateAuthError(error), true);
    await boot(data.user);
  });
});

$('signupBtn').addEventListener('click', async (e) => {
  if (!supabase) return message('authMessage', 'Falta configurar Supabase. Consulta LEEME.md.', true);
  const email = $('email').value.trim();
  const password = $('password').value;
  if (!email || password.length < 6) return message('authMessage', 'Introduce un correo y una contraseña de al menos 6 caracteres.', true);
  await withBusy(e.currentTarget, async () => {
    const { data, error } = await supabase.auth.signUp({ email, password, options: { emailRedirectTo: appUrl() } });
    if (error) return message('authMessage', translateAuthError(error), true);
    if (data.session) await boot(data.user);
    else message('authMessage', 'Cuenta creada. Revisa tu correo para confirmar el registro.');
  });
});

$('forgotBtn').addEventListener('click', async (e) => {
  if (!supabase) return;
  const email = $('email').value.trim();
  if (!email) return message('authMessage', 'Escribe tu correo arriba y vuelve a pulsar «He olvidado mi contraseña».', true);
  await withBusy(e.currentTarget, async () => {
    const { error } = await supabase.auth.resetPasswordForEmail(email, { redirectTo: appUrl() });
    if (error) return message('authMessage', translateAuthError(error), true);
    message('authMessage', 'Te hemos enviado un correo con un enlace para crear una contraseña nueva.');
  });
});

$('newPasswordForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const password = $('newPassword').value;
  if (password.length < 6) return message('newPasswordMessage', 'La contraseña debe tener al menos 6 caracteres.', true);
  await withBusy(e.submitter, async () => {
    const { error } = await supabase.auth.updateUser({ password });
    if (error) return message('newPasswordMessage', translateAuthError(error), true);
    closeDialog('newPasswordDialog');
    e.target.reset();
    message('appMessage', 'Contraseña actualizada.');
  });
});

$('logoutBtn').addEventListener('click', async () => {
  if (!confirm('¿Cerrar sesión?')) return;
  if (supabase) await supabase.auth.signOut();
  stopRealtime();
  stopChat();
  showAuth();
});

// ---------------------------------------------------------------------------
// ARRANQUE
// ---------------------------------------------------------------------------

async function boot(user) {
  if (booting || currentUser?.id === user.id) return;
  booting = true;
  try {
    if (!modulesReady) {
      initMaintenance(ctx);
      initChat(ctx);
      initMap(ctx);
      initGame(ctx);
      modulesReady = true;
    }
    showApp(user);
    message('authMessage', '');
    await loadProfile();
    await Promise.all([loadRoutes(), loadBikes(), loadNotifications(), loadRanking(), loadChat()]);
    startRealtime();
  } finally {
    booting = false;
  }
}

// ---------------------------------------------------------------------------
// INICIO
// ---------------------------------------------------------------------------

function renderHome() {
  if (!currentUser || !profile) return;
  const name = profile.display_name || 'rider';
  $('homeUser').innerHTML = `
    ${avatarHtml(profile.avatar_url, name, 'large')}
    <div class="home-user-text">
      <p class="eyebrow">PANEL DEL RIDER ${isAdmin() ? '<span class="pill">Admin</span>' : ''}</p>
      <h1>Hola, ${escapeHtml(name)}.</h1>
      <button class="link" data-go="perfil">Editar mi perfil</button>
    </div>
    <button class="score-card" data-go="ranking" aria-label="Ver ranking">
      <span>MI RANKING</span><strong>${myPoints()}</strong><small>rutas completadas</small>
    </button>`;
  $('meBtn').innerHTML = avatarHtml(profile.avatar_url, name);

  // Avisos de mantenimiento
  const due = dueItemsHtml();
  $('homeAlerts').classList.toggle('hidden', !due);
  $('homeAlertsList').innerHTML = due;
  $('avisosMaintenance').classList.toggle('hidden', !due);
  $('avisosMaintenanceList').innerHTML = due;

  // Próxima ruta
  const next = ctx.upcomingRoutes()[0];
  $('homeNextRoute').innerHTML = next ? `
    <p class="eyebrow">PRÓXIMA RUTA</p>
    <h3>${escapeHtml(next.title)}</h3>
    <p class="muted tiny">📅 ${formatDate(next.starts_at)} · 📍 ${escapeHtml(next.location)}</p>
    <div class="button-row">
      <button class="small" data-go="rutas">Ver rutas</button>
      <a class="btn small secondary" href="${mapsUrl(next.location)}" target="_blank" rel="noopener">Navegar a la salida</a>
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

async function loadProfile() {
  const { data, error } = await supabase.from('profiles').select('*').eq('id', currentUser.id).maybeSingle();
  if (error) return message('appMessage', error.message, true);
  profile = data;
  if (!profile) {
    const { data: created, error: createError } = await supabase.from('profiles')
      .insert({ id: currentUser.id, display_name: currentUser.email?.split('@')[0]?.slice(0, 80) || 'Rider' })
      .select().single();
    if (createError) return message('appMessage', 'No se pudo crear el perfil: ' + createError.message, true);
    profile = created;
  }
  const { data: priv } = await supabase.from('profile_private').select('birth_date').eq('id', currentUser.id).maybeSingle();
  renderProfile(priv?.birth_date);
}

function renderProfile(birthDate) {
  $('profileName').value = profile.display_name || '';
  $('profileBio').value = profile.bio || '';
  if (birthDate !== undefined) $('profileBirth').value = birthDate || '';
  $('profileAvatar').innerHTML = avatarHtml(profile.avatar_url, profile.display_name, 'large');
  $('profileEmail').textContent = currentUser.email || '';
  $('adminNoticeForm').classList.toggle('hidden', !isAdmin());
  renderHome();
}

// Extrae la ruta interna de una URL pública de Storage para poder borrar el archivo.
function storagePath(url, bucket) {
  const marker = `/storage/v1/object/public/${bucket}/`;
  const i = url ? url.indexOf(marker) : -1;
  return i === -1 ? null : decodeURIComponent(url.slice(i + marker.length).split('?')[0]);
}

async function removeImage(url, bucket) {
  const path = storagePath(url, bucket);
  if (path && path.startsWith(currentUser.id + '/')) await supabase.storage.from(bucket).remove([path]);
}

async function uploadImage(file, bucket) {
  if (!file) return null;
  if (file.size > 5 * 1024 * 1024) throw new Error('La imagen no puede superar 5 MB.');
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) throw new Error('La imagen debe ser JPG, PNG o WEBP.');
  const ext = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' }[file.type];
  const path = `${currentUser.id}/${crypto.randomUUID()}.${ext}`;
  const { error } = await supabase.storage.from(bucket).upload(path, file, { upsert: false, contentType: file.type });
  if (error) throw error;
  return supabase.storage.from(bucket).getPublicUrl(path).data.publicUrl;
}

$('profileForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  await withBusy(e.submitter, async () => {
    try {
      const file = $('profilePhoto').files[0];
      const oldAvatar = profile?.avatar_url;
      const avatar_url = file ? await uploadImage(file, 'profile-photos') : oldAvatar;
      const payload = { display_name: $('profileName').value.trim(), bio: $('profileBio').value.trim() || null, avatar_url };
      const { data, error } = await supabase.from('profiles').update(payload).eq('id', currentUser.id).select().single();
      if (error) throw error;
      const { error: privError } = await supabase.from('profile_private')
        .upsert({ id: currentUser.id, birth_date: $('profileBirth').value || null });
      if (privError) throw privError;
      if (file && oldAvatar && oldAvatar !== avatar_url) await removeImage(oldAvatar, 'profile-photos');
      profile = data;
      $('profilePhoto').value = '';
      renderProfile();
      loadRanking();
      message('appMessage', 'Perfil guardado.');
    } catch (err) {
      message('appMessage', err.message, true);
    }
  });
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
      const photo_url = file ? await uploadImage(file, 'bike-photos') : null;
      const payload = {
        owner_id: currentUser.id,
        brand: $('bikeBrand').value.trim(),
        model: $('bikeModel').value.trim(),
        cc: $('bikeCc').value ? Number($('bikeCc').value) : null,
        year: $('bikeYear').value ? Number($('bikeYear').value) : null,
        description: $('bikeDescription').value.trim() || null,
        photo_url,
      };
      const { error } = await supabase.from('bikes').insert(payload);
      if (error) throw error;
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
  const { data, error } = await supabase.from('bikes').select('*').eq('owner_id', currentUser.id).order('created_at', { ascending: false });
  if (error) return message('appMessage', error.message, true);
  myBikes = data || [];
  await loadMaintenance(myBikes);
  $('bikesList').innerHTML = myBikes.map((b) => bikeCardHtml(b, true)).join('')
    || '<div class="panel muted empty">Tu garaje está vacío. Pulsa «+ Añadir moto» para meter la primera.</div>';
  if (!myBikes.length) $('bikeForm').classList.remove('hidden');
  renderHome();
}

$('bikesList').addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-delete-bike]');
  if (!btn || !confirm('¿Eliminar esta moto y todo su historial de mantenimiento?')) return;
  const bike = myBikes.find((b) => b.id === btn.dataset.deleteBike);
  const { error } = await supabase.from('bikes').delete().eq('id', bike.id);
  if (error) return message('appMessage', error.message, true);
  if (bike.photo_url) await removeImage(bike.photo_url, 'bike-photos');
  await loadBikes();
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
      const payload = {
        title: $('routeTitle').value.trim(),
        starts_at: new Date($('routeDate').value).toISOString(),
        location: $('routeLocation').value.trim(),
        destination: $('routeDestination').value.trim() || null,
        difficulty: $('routeDifficulty').value,
        description: $('routeDescription').value.trim() || null,
      };
      const { error } = editingRouteId
        ? await supabase.from('routes').update(payload).eq('id', editingRouteId)
        : await supabase.from('routes').insert({ ...payload, created_by: currentUser.id });
      if (error) throw error;
      const wasEditing = !!editingRouteId;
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
  const { error } = await supabase.from('routes').delete().eq('id', id);
  if (error) return message('appMessage', error.message, true);
  await Promise.all([loadRoutes(), loadRanking(), loadNotifications()]);
  message('appMessage', 'Ruta borrada.');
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
  if (canManage && started) actions += `<button class="secondary" data-attendance="${r.id}">Confirmar asistencia</button>`;
  if (canManage) {
    if (!started) actions += `<button class="ghost" data-edit="${r.id}">Editar</button>`;
    actions += `<button class="ghost danger" data-delete="${r.id}">Borrar</button>`;
  }

  return `<article class="route-card${started ? ' past' : ''}">
    <div class="route-top"><span class="pill">${escapeHtml(r.difficulty)}</span>${started ? '<span class="pill muted-pill">Realizada</span>' : ''}</div>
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
  const since = new Date(Date.now() - RECENT_DAYS * 86400000).toISOString();
  const { data, error } = await supabase.from('routes')
    .select('*, profiles:created_by(display_name), route_signups(user_id), attendance(user_id)')
    .gte('starts_at', since)
    .order('starts_at');
  if (error) return message('appMessage', error.message, true);

  const all = data || [];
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
}

// Delegación de eventos para botones que se repintan.
document.addEventListener('click', (e) => {
  const btn = e.target.closest('button');
  if (!btn || !currentUser) return;
  if (btn.dataset.signup) toggleSignup(btn.dataset.signup, btn);
  else if (btn.dataset.attendance) openAttendance(btn.dataset.attendance);
  else if (btn.dataset.edit) editRoute(btn.dataset.edit);
  else if (btn.dataset.delete) deleteRoute(btn.dataset.delete);
  else if (btn.dataset.rider) openRider(btn.dataset.rider);
  else if (btn.dataset.deleteNotice) deleteNotice(btn.dataset.deleteNotice);
});

async function toggleSignup(routeId, btn) {
  await withBusy(btn, async () => {
    const r = routesById.get(routeId);
    const signed = (r?.route_signups || []).some((s) => s.user_id === currentUser.id);
    const { error } = signed
      ? await supabase.from('route_signups').delete().eq('route_id', routeId).eq('user_id', currentUser.id)
      : await supabase.from('route_signups').insert({ route_id: routeId, user_id: currentUser.id });
    if (error) return message('appMessage', error.code === '42501' ? 'Esta ruta ya ha empezado.' : error.message, true);
    await loadRoutes();
    message('appMessage', signed ? 'Inscripción cancelada.' : '¡Ya estás apuntado a la ruta!');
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

  const [{ data: signups, error }, { data: attended, error: attError }] = await Promise.all([
    supabase.from('route_signups').select('user_id, profiles(display_name, avatar_url)').eq('route_id', routeId),
    supabase.from('attendance').select('user_id').eq('route_id', routeId),
  ]);
  if (error || attError) return message('attendanceMessage', (error || attError).message, true);

  attendanceInitial = new Set((attended || []).map((a) => a.user_id));
  if (!signups?.length) {
    $('attendanceList').innerHTML = '<p class="muted">Nadie se apuntó a esta ruta.</p>';
    return;
  }
  $('attendanceList').innerHTML = signups.map((s) => {
    const self = s.user_id === currentUser.id && !isAdmin();
    const name = s.profiles?.display_name || 'Rider';
    return `<label class="check-row${self ? ' disabled' : ''}">
      <input type="checkbox" value="${s.user_id}" ${attendanceInitial.has(s.user_id) ? 'checked' : ''} ${self ? 'disabled' : ''}>
      ${avatarHtml(s.profiles?.avatar_url, name)}
      <span>${escapeHtml(name)}${self ? ' <small class="muted">(un administrador debe confirmarte)</small>' : ''}</span>
    </label>`;
  }).join('');
}

$('attendanceForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const boxes = [...$('attendanceList').querySelectorAll('input[type=checkbox]:not(:disabled)')];
  const toAdd = boxes.filter((b) => b.checked && !attendanceInitial.has(b.value)).map((b) => b.value);
  const toRemove = boxes.filter((b) => !b.checked && attendanceInitial.has(b.value)).map((b) => b.value);
  if (!toAdd.length && !toRemove.length) return closeDialog('attendanceDialog');

  await withBusy(e.submitter, async () => {
    if (toAdd.length) {
      const rows = toAdd.map((user_id) => ({ route_id: attendanceRouteId, user_id, confirmed_by: currentUser.id }));
      const { error } = await supabase.from('attendance').insert(rows);
      if (error) return message('attendanceMessage', error.message, true);
    }
    if (toRemove.length) {
      const { error } = await supabase.from('attendance').delete().eq('route_id', attendanceRouteId).in('user_id', toRemove);
      if (error) return message('attendanceMessage', error.message, true);
    }
    closeDialog('attendanceDialog');
    await Promise.all([loadRanking(), loadRoutes()]);
    const parts = [];
    if (toAdd.length) parts.push(`${toAdd.length} ${toAdd.length === 1 ? 'asistencia confirmada' : 'asistencias confirmadas'}`);
    if (toRemove.length) parts.push(`${toRemove.length} ${toRemove.length === 1 ? 'retirada' : 'retiradas'}`);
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
  try {
    const [{ data: members, error: membersError }, { data: attendance, error: attendanceError }] = await Promise.all([
      supabase.from('profiles').select('id, display_name, avatar_url'),
      supabase.from('attendance').select('user_id'),
    ]);
    if (membersError) throw membersError;
    if (attendanceError) throw attendanceError;

    pointsByUser = {};
    for (const record of attendance || []) pointsByUser[record.user_id] = (pointsByUser[record.user_id] || 0) + 1;

    const list = (members || []).map((m) => ({ id: m.id, name: m.display_name || 'Rider', avatar: m.avatar_url, points: pointsByUser[m.id] || 0 }));
    list.sort((a, b) => b.points - a.points || a.name.localeCompare(b.name, 'es'));

    // Empates: misma posición para los mismos puntos.
    let position = 0;
    let lastPoints = null;
    rankingElement.innerHTML = list.map((rider, index) => {
      if (rider.points !== lastPoints) { position = index + 1; lastPoints = rider.points; }
      const medal = rider.points > 0 ? ({ 1: '🥇', 2: '🥈', 3: '🥉' }[position] || '') : '';
      return `<button class="ranking-row${rider.id === currentUser.id ? ' me' : ''}" data-rider="${rider.id}">
        <span class="rank-number">${medal || position}</span>
        ${avatarHtml(rider.avatar, rider.name)}
        <span class="rank-name">${escapeHtml(rider.name)}${rider.id === currentUser.id ? ' <span class="pill">Tú</span>' : ''}</span>
        <span class="rank-points">${rider.points} ${rider.points === 1 ? 'punto' : 'puntos'}</span>
      </button>`;
    }).join('') || '<p class="muted">Todavía no hay integrantes registrados.</p>';
    renderHome();
  } catch (error) {
    rankingElement.innerHTML = '<p class="muted">No se pudo cargar el ranking.</p>';
    message('appMessage', error.message, true);
  }
}

async function openRider(id) {
  $('riderBody').innerHTML = '<p class="muted">Cargando…</p>';
  openDialog('riderDialog');
  const [{ data: rider, error }, { data: bikes }, { count: routesCount }] = await Promise.all([
    supabase.from('profiles').select('id, display_name, bio, avatar_url, is_admin, created_at').eq('id', id).maybeSingle(),
    supabase.from('bikes').select('*').eq('owner_id', id).order('created_at', { ascending: false }),
    supabase.from('routes').select('id', { count: 'exact', head: true }).eq('created_by', id),
  ]);
  if (error || !rider) {
    $('riderBody').innerHTML = '<p class="muted">No se pudo cargar este perfil.</p>';
    return;
  }
  const points = pointsByUser[id] || 0;
  const nBikes = (bikes || []).length;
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
      <div><strong>${routesCount || 0}</strong><span>${routesCount === 1 ? 'ruta organizada' : 'rutas organizadas'}</span></div>
      <div><strong>${nBikes}</strong><span>${nBikes === 1 ? 'moto' : 'motos'}</span></div>
    </div>
    ${rider.bio ? `<p>${escapeHtml(rider.bio)}</p>` : ''}
    <h3>Garaje</h3>
    <div class="card-grid">${(bikes || []).map((b) => bikeCardHtml(b, false)).join('') || '<p class="muted">Sin motos en el garaje.</p>'}</div>`;
}

// ---------------------------------------------------------------------------
// AVISOS DEL CLUB
// ---------------------------------------------------------------------------

let latestNotificationAt = null;
const seenKey = () => `agallon_avisos_vistos_${currentUser?.id}`;

async function loadNotifications() {
  const { data, error } = await supabase.from('notifications')
    .select('id, title, body, created_at, route_id, created_by')
    .or(`recipient_id.is.null,recipient_id.eq.${currentUser.id}`)
    .order('created_at', { ascending: false })
    .limit(50);
  if (error) return message('appMessage', error.message, true);

  const list = data || [];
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
    const { error } = await supabase.from('notifications').insert({
      recipient_id: null,
      created_by: currentUser.id,
      title: $('noticeTitle').value.trim(),
      body: $('noticeBody').value.trim() || null,
    });
    if (error) return message('appMessage', error.message, true);
    e.target.reset();
    await loadNotifications();
    message('appMessage', 'Aviso publicado para todo el club.');
  });
});

async function deleteNotice(id) {
  if (!confirm('¿Borrar este aviso para todos?')) return;
  const { error } = await supabase.from('notifications').delete().eq('id', id);
  if (error) return message('appMessage', error.message, true);
  await loadNotifications();
}

// ---------------------------------------------------------------------------
// TIEMPO REAL
// ---------------------------------------------------------------------------

let realtimeChannel = null;
function startRealtime() {
  if (realtimeChannel) return;
  const reloadRoutes = debounce(loadRoutes);
  const reloadRanking = debounce(loadRanking);
  const reloadNotifications = debounce(loadNotifications);
  realtimeChannel = supabase.channel('agallon-live')
    .on('postgres_changes', { event: '*', schema: 'public', table: 'routes' }, reloadRoutes)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'route_signups' }, reloadRoutes)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'attendance' }, () => { reloadRanking(); reloadRoutes(); })
    .on('postgres_changes', { event: '*', schema: 'public', table: 'notifications' }, reloadNotifications)
    .subscribe();
}

function stopRealtime() {
  if (realtimeChannel) supabase.removeChannel(realtimeChannel);
  realtimeChannel = null;
}

// ---------------------------------------------------------------------------
// SESIÓN
// ---------------------------------------------------------------------------

if (supabase) {
  supabase.auth.onAuthStateChange((event, session) => {
    // Supabase recomienda no llamar a su API dentro de este callback de forma síncrona.
    setTimeout(() => {
      if (event === 'PASSWORD_RECOVERY') {
        if (session) boot(session.user);
        message('newPasswordMessage', '');
        openDialog('newPasswordDialog');
      } else if ((event === 'SIGNED_IN' || event === 'INITIAL_SESSION') && session) {
        boot(session.user);
      } else if (event === 'SIGNED_OUT') {
        stopRealtime();
        stopChat();
        showAuth();
      }
    }, 0);
  });
}
