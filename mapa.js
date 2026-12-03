// Navegación: mapa con tu posición, velocímetro y accesos a Google Maps / Waze.
import { $, escapeHtml, formatDate, mapsUrl, wazeUrl, message } from './util.js';

const LEAFLET = 'https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/';

let ctx = null;
let map = null;
let marker = null;
let accuracyCircle = null;
let watchId = null;
let follow = true;
let lastPos = null;
let tripKm = 0;
let maxKmh = 0;
let wakeLock = null;
let leafletPromise = null;

export function initMap(context) {
  ctx = context;
  $('mapFollow').addEventListener('click', () => {
    follow = !follow;
    $('mapFollow').classList.toggle('active', follow);
    if (follow && lastPos) map?.setView([lastPos.lat, lastPos.lng]);
  });
  $('tripReset').addEventListener('click', () => { tripKm = 0; maxKmh = 0; updateDash(null); });
  $('keepAwake').addEventListener('click', toggleWakeLock);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && wakeLock && $('keepAwake').classList.contains('active')) requestWakeLock();
  });
}

function loadLeaflet() {
  if (window.L) return Promise.resolve();
  if (leafletPromise) return leafletPromise;
  leafletPromise = new Promise((resolve, reject) => {
    const css = document.createElement('link');
    css.rel = 'stylesheet';
    css.href = LEAFLET + 'leaflet.css';
    document.head.appendChild(css);
    const js = document.createElement('script');
    js.src = LEAFLET + 'leaflet.js';
    js.onload = resolve;
    js.onerror = () => { leafletPromise = null; reject(new Error('No se pudo cargar el mapa. Comprueba tu conexión.')); };
    document.head.appendChild(js);
  });
  return leafletPromise;
}

export async function showMap() {
  renderRouteList();
  try {
    await loadLeaflet();
  } catch (err) {
    $('mapBox').innerHTML = `<p class="muted map-error">${escapeHtml(err.message)}</p>`;
    return;
  }
  if (!map) {
    map = L.map('mapBox', { zoomControl: true, attributionControl: true }).setView([40.4168, -3.7038], 6);
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
    }).addTo(map);
    map.on('dragstart', () => { follow = false; $('mapFollow').classList.remove('active'); });
  }
  setTimeout(() => map.invalidateSize(), 50);
  startTracking();
}

export function hideMap() {
  stopTracking();
}

function startTracking() {
  if (watchId !== null) return;
  if (!navigator.geolocation) {
    $('gpsStatus').textContent = 'Este dispositivo no tiene GPS disponible.';
    return;
  }
  $('gpsStatus').textContent = 'Buscando señal GPS…';
  watchId = navigator.geolocation.watchPosition(onPosition, (err) => {
    $('gpsStatus').textContent = err.code === 1
      ? 'Sin permiso de ubicación. Actívalo en los ajustes del móvil para ver tu posición.'
      : 'No se pudo obtener la ubicación. Prueba al aire libre.';
  }, { enableHighAccuracy: true, maximumAge: 2000, timeout: 20000 });
}

function stopTracking() {
  if (watchId !== null) navigator.geolocation.clearWatch(watchId);
  watchId = null;
}

function distanceKm(a, b) {
  const R = 6371;
  const toRad = (x) => (x * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

function onPosition(pos) {
  const { latitude: lat, longitude: lng, accuracy, speed } = pos.coords;
  const here = { lat, lng, t: pos.timestamp };
  $('gpsStatus').textContent = `GPS activo · precisión ±${Math.round(accuracy)} m`;

  // Velocidad: la del GPS si existe; si no, calculada entre dos puntos.
  let kmh = speed != null && !Number.isNaN(speed) ? speed * 3.6 : null;
  if (lastPos && accuracy < 50) {
    const d = distanceKm(lastPos, here);
    const hours = (here.t - lastPos.t) / 3600000;
    if (kmh === null && hours > 0) kmh = d / hours;
    if (d > 0.005 && d < 2) tripKm += d; // ignora saltos y ruido del GPS
  }
  if (kmh !== null && kmh < 400) maxKmh = Math.max(maxKmh, kmh);
  if (accuracy < 50 || !lastPos) lastPos = here;
  updateDash(kmh);

  if (!map) return;
  if (!marker) {
    marker = L.marker([lat, lng], {
      icon: L.divIcon({ className: 'me-marker', html: '🏍️', iconSize: [34, 34], iconAnchor: [17, 17] }),
    }).addTo(map);
    accuracyCircle = L.circle([lat, lng], { radius: accuracy, color: '#d71920', weight: 1, fillOpacity: 0.08 }).addTo(map);
    map.setView([lat, lng], 15);
  } else {
    marker.setLatLng([lat, lng]);
    accuracyCircle.setLatLng([lat, lng]).setRadius(accuracy);
    if (follow) map.panTo([lat, lng]);
  }
}

function updateDash(kmh) {
  $('speedValue').textContent = kmh === null || kmh === undefined ? '--' : Math.round(kmh);
  $('tripValue').textContent = tripKm.toFixed(1);
  $('maxValue').textContent = Math.round(maxKmh);
}

async function requestWakeLock() {
  try {
    wakeLock = await navigator.wakeLock.request('screen');
    wakeLock.addEventListener('release', () => { if (document.visibilityState === 'visible') $('keepAwake').classList.remove('active'); });
  } catch {
    $('keepAwake').classList.remove('active');
  }
}

async function toggleWakeLock() {
  if (!('wakeLock' in navigator)) return message('appMessage', 'Tu dispositivo no permite mantener la pantalla encendida desde la app.', true);
  const btn = $('keepAwake');
  if (btn.classList.contains('active')) {
    btn.classList.remove('active');
    await wakeLock?.release();
    wakeLock = null;
  } else {
    btn.classList.add('active');
    await requestWakeLock();
  }
}

// Rutas próximas con botones para navegar.
export function renderRouteList() {
  const upcoming = ctx.upcomingRoutes();
  $('navRoutes').innerHTML = upcoming.map((r) => {
    const end = r.destination || r.location;
    return `<article class="nav-route">
      <div>
        <h3>${escapeHtml(r.title)}</h3>
        <p class="muted tiny">📅 ${formatDate(r.starts_at)}<br>📍 ${escapeHtml(r.location)}${r.destination ? ` → 🏁 ${escapeHtml(r.destination)}` : ''}</p>
      </div>
      <div class="button-row">
        <a class="btn" href="${mapsUrl(r.location)}" target="_blank" rel="noopener">Ir a la salida</a>
        ${r.destination ? `<a class="btn secondary" href="${mapsUrl(end, r.location)}" target="_blank" rel="noopener">Ruta completa</a>` : ''}
        <a class="btn ghost" href="${wazeUrl(r.location)}" target="_blank" rel="noopener">Waze</a>
      </div>
    </article>`;
  }).join('') || '<p class="muted">No hay rutas próximas. Cuando alguien publique una, aparecerá aquí para navegar hasta la salida.</p>';
}
