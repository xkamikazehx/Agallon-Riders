// Utilidades compartidas por todos los módulos de la app.

export const $ = (id) => document.getElementById(id);

export function escapeHtml(value = '') {
  return String(value).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

export function message(id, text, error = false) {
  const el = $(id);
  if (!el) return;
  el.textContent = text;
  el.classList.toggle('ok', !error && !!text);
  if (text && el.classList.contains('toast')) {
    clearTimeout(el._timer);
    el._timer = setTimeout(() => { el.textContent = ''; }, 6000);
  }
}

export function formatDate(value) {
  return new Date(value).toLocaleString('es-ES', { dateStyle: 'medium', timeStyle: 'short' });
}

export function formatDay(value) {
  return new Date(value).toLocaleDateString('es-ES', { day: 'numeric', month: 'short', year: 'numeric' });
}

// Valor para <input type="datetime-local"> en hora local.
export function toLocalInput(value) {
  const d = new Date(value);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function todayIso() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function avatarHtml(url, name, size = 'small') {
  if (url) return `<img class="avatar ${size}" src="${escapeHtml(url)}" alt="" loading="lazy">`;
  const initial = escapeHtml((name || 'R').trim().charAt(0).toUpperCase());
  return `<span class="avatar ${size} placeholder" aria-hidden="true">${initial}</span>`;
}

export function debounce(fn, ms = 400) {
  let t;
  return (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); };
}

export async function withBusy(button, task) {
  if (button) button.disabled = true;
  try { return await task(); } finally { if (button) button.disabled = false; }
}

export function storageGet(key) { try { return localStorage.getItem(key); } catch { return null; } }
export function storageSet(key, value) { try { localStorage.setItem(key, value); } catch { /* sin almacenamiento */ } }

// Enlaces de navegación externos (abren la app de Google Maps o Waze si está instalada).
export function mapsUrl(destination, origin) {
  const p = new URLSearchParams({ api: '1', destination, travelmode: 'driving' });
  if (origin) p.set('origin', origin);
  return `https://www.google.com/maps/dir/?${p}`;
}
export function wazeUrl(destination) {
  return `https://waze.com/ul?q=${encodeURIComponent(destination)}&navigate=yes`;
}
