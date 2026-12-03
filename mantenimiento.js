// Mantenimiento de motos: cambios de aceite y de ruedas, con aviso cuando toca.
import { $, escapeHtml, formatDay, todayIso, withBusy, message, storageGet, storageSet } from './util.js';

export const KINDS = {
  aceite: { label: 'Aceite', icon: '🛢️', months: 12 },
  rueda_delantera: { label: 'Rueda delantera', icon: '🛞', months: 24 },
  rueda_trasera: { label: 'Rueda trasera', icon: '🛞', months: 24 },
};
const SOON_DAYS = 15; // se avisa «pronto» cuando falta esto o menos

let ctx = null;
let records = [];
let bikesById = new Map();

export function initMaintenance(context) {
  ctx = context;

  $('maintenanceKind').innerHTML = Object.entries(KINDS)
    .map(([k, v]) => `<option value="${k}">${v.icon} ${v.label}</option>`).join('');
  $('maintenanceKind').addEventListener('change', () => {
    $('maintenanceMonths').value = KINDS[$('maintenanceKind').value].months;
  });

  $('maintenanceForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    await withBusy(e.submitter, async () => {
      const payload = {
        bike_id: $('maintenanceBike').value,
        owner_id: ctx.user().id,
        kind: $('maintenanceKind').value,
        done_on: $('maintenanceDate').value,
        km: $('maintenanceKm').value ? Number($('maintenanceKm').value) : null,
        interval_months: Number($('maintenanceMonths').value),
        remind: $('maintenanceRemind').checked,
        notes: $('maintenanceNotes').value.trim() || null,
      };
      const { error } = await ctx.supabase.from('bike_maintenance').insert(payload);
      if (error) return message('maintenanceMessage', error.message, true);
      $('maintenanceDialog').close();
      await refresh();
      message('appMessage', `Cambio de ${KINDS[payload.kind].label.toLowerCase()} registrado.${payload.remind ? ` Te avisaremos el ${formatDay(dueDate(payload))}.` : ''}`);
    });
  });

  $('enableNotifications').addEventListener('click', async () => {
    if (!('Notification' in window)) return message('appMessage', 'Este dispositivo no admite notificaciones.', true);
    const result = await Notification.requestPermission();
    updateNotificationButton();
    if (result === 'granted') { storageSet(notifiedKey(), '{}'); notifyDue(); }
  });
  updateNotificationButton();

  // Delegación: botones dentro de las tarjetas de moto.
  document.addEventListener('click', async (e) => {
    const btn = e.target.closest('button');
    if (!btn) return;
    if (btn.dataset.addMaintenance !== undefined) openForm(btn.dataset.addMaintenance, btn.dataset.kind);
    if (btn.dataset.deleteMaintenance) {
      if (!confirm('¿Borrar este registro de mantenimiento?')) return;
      const { error } = await ctx.supabase.from('bike_maintenance').delete().eq('id', btn.dataset.deleteMaintenance);
      if (error) return message('appMessage', error.message, true);
      await refresh();
    }
  });
}

function updateNotificationButton() {
  const btn = $('enableNotifications');
  const supported = 'Notification' in window;
  btn.classList.toggle('hidden', !supported || Notification.permission === 'granted');
  if (supported && Notification.permission === 'denied') {
    btn.textContent = 'Notificaciones bloqueadas en el navegador';
    btn.disabled = true;
  }
}

function openForm(bikeId, kind) {
  const bikes = [...bikesById.values()];
  if (!bikes.length) return message('appMessage', 'Primero añade una moto a tu garaje.', true);
  $('maintenanceBike').innerHTML = bikes
    .map((b) => `<option value="${b.id}">${escapeHtml(b.brand)} ${escapeHtml(b.model)}</option>`).join('');
  $('maintenanceForm').reset();
  if (bikeId) $('maintenanceBike').value = bikeId;
  $('maintenanceKind').value = kind || 'aceite';
  $('maintenanceMonths').value = KINDS[$('maintenanceKind').value].months;
  $('maintenanceDate').value = todayIso();
  $('maintenanceRemind').checked = true;
  message('maintenanceMessage', '');
  $('maintenanceDialog').showModal();
}

function addMonths(isoDate, months) {
  const [y, m, d] = isoDate.split('-').map(Number);
  const target = new Date(y, m - 1 + months, 1);
  const lastDay = new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate();
  target.setDate(Math.min(d, lastDay));
  return target;
}

export function dueDate(r) { return addMonths(r.done_on, r.interval_months); }

function daysUntil(date) {
  const today = new Date(); today.setHours(0, 0, 0, 0);
  return Math.round((date - today) / 86400000);
}

// El registro más reciente de cada tipo para cada moto.
function latestByBike() {
  const map = new Map();
  for (const r of records) {
    const key = `${r.bike_id}|${r.kind}`;
    const prev = map.get(key);
    if (!prev || r.done_on > prev.done_on || (r.done_on === prev.done_on && r.created_at > prev.created_at)) map.set(key, r);
  }
  return map;
}

function status(r) {
  const days = daysUntil(dueDate(r));
  if (!r.remind) return { cls: 'off', text: 'Sin aviso', days };
  if (days < 0) return { cls: 'due', text: `Vencido hace ${-days} ${-days === 1 ? 'día' : 'días'}`, days };
  if (days === 0) return { cls: 'due', text: 'Toca hoy', days };
  if (days <= SOON_DAYS) return { cls: 'soon', text: `Toca en ${days} ${days === 1 ? 'día' : 'días'}`, days };
  return { cls: 'ok', text: `Próximo: ${formatDay(dueDate(r))}`, days };
}

// Avisos pendientes (vencidos o próximos) para el inicio y la pestaña de avisos.
export function dueItems() {
  const items = [];
  for (const r of latestByBike().values()) {
    const s = status(r);
    if (!r.remind || s.cls === 'ok') continue;
    const bike = bikesById.get(r.bike_id);
    if (!bike) continue;
    items.push({ record: r, bike, status: s });
  }
  return items.sort((a, b) => a.status.days - b.status.days);
}

export function dueItemsHtml() {
  return dueItems().map(({ record, bike, status: s }) => {
    const k = KINDS[record.kind];
    return `<div class="due-item ${s.cls}">
      <span class="due-icon">${k.icon}</span>
      <span class="due-text"><b>${k.label}</b> · ${escapeHtml(bike.brand)} ${escapeHtml(bike.model)}<br><small>${s.text}</small></span>
      <button class="small" data-add-maintenance="${bike.id}" data-kind="${record.kind}">Ya lo he cambiado</button>
    </div>`;
  }).join('');
}

// Bloque de mantenimiento dentro de cada tarjeta de moto.
export function maintenanceHtml(bikeId) {
  const latest = latestByBike();
  const rows = Object.entries(KINDS).map(([kind, k]) => {
    const r = latest.get(`${bikeId}|${kind}`);
    if (!r) {
      return `<li><span>${k.icon} ${k.label}</span><span class="muted tiny">Sin registrar</span>
        <button class="ghost small" data-add-maintenance="${bikeId}" data-kind="${kind}">Registrar</button></li>`;
    }
    const s = status(r);
    return `<li><span>${k.icon} ${k.label}<br><small class="muted">Cambiado el ${formatDay(r.done_on + 'T00:00')}${r.km ? ` · ${r.km.toLocaleString('es-ES')} km` : ''}</small></span>
      <span class="maint-status ${s.cls}">${s.text}</span>
      <button class="ghost small" data-add-maintenance="${bikeId}" data-kind="${kind}">Nuevo cambio</button></li>`;
  }).join('');

  const history = records.filter((r) => r.bike_id === bikeId)
    .sort((a, b) => (b.done_on > a.done_on ? 1 : -1))
    .map((r) => `<li><span>${KINDS[r.kind].icon} ${KINDS[r.kind].label} · ${formatDay(r.done_on + 'T00:00')}${r.km ? ` · ${r.km.toLocaleString('es-ES')} km` : ''}${r.notes ? `<br><small class="muted">${escapeHtml(r.notes)}</small>` : ''}</span>
      <button class="ghost danger small" data-delete-maintenance="${r.id}" aria-label="Borrar registro">✕</button></li>`).join('');

  return `<div class="maintenance">
    <h4>Mantenimiento</h4>
    <ul class="maint-list">${rows}</ul>
    ${history ? `<details><summary>Historial</summary><ul class="maint-history">${history}</ul></details>` : ''}
  </div>`;
}

export async function loadMaintenance(bikes) {
  bikesById = new Map(bikes.map((b) => [b.id, b]));
  const { data, error } = await ctx.supabase.from('bike_maintenance').select('*').eq('owner_id', ctx.user().id);
  if (error) { message('appMessage', error.message, true); records = []; return; }
  records = data || [];
  notifyDue();
}

async function refresh() {
  await ctx.onChange();
}

// Notificación del sistema: como mucho una vez al día por cada aviso.
const notifiedKey = () => `agallon_mant_notificado_${ctx.user()?.id}`;
async function notifyDue() {
  if (!('Notification' in window) || Notification.permission !== 'granted' || !('serviceWorker' in navigator)) return;
  let sent = {};
  try { sent = JSON.parse(storageGet(notifiedKey()) || '{}'); } catch { sent = {}; }
  const today = todayIso();
  const reg = await navigator.serviceWorker.ready;
  for (const { record, bike, status: s } of dueItems()) {
    if (sent[record.id] === today) continue;
    const k = KINDS[record.kind];
    await reg.showNotification(`${k.icon} ${k.label}: ${bike.brand} ${bike.model}`, {
      body: s.text + '. Pulsa para abrir tu garaje.',
      icon: 'icon-192.png',
      badge: 'icon-192.png',
      tag: `mant-${record.id}`,
      data: { url: './#garaje' },
    });
    sent[record.id] = today;
  }
  storageSet(notifiedKey(), JSON.stringify(sent));
}
