// Minijuego: esquiva el tráfico con tu moto y saluda a los moteros que vienen de frente.
// Vista cenital, controles táctiles y de teclado.
//  - Por tu sentido (carriles derechos): bicis, scooters y la Guardia Civil en moto.
//  - En sentido contrario (carriles izquierdos): moteros. Pulsa SALUDO cuando se acerquen:
//    sacas el brazo haciendo la V y, si te devuelven el saludo, +1 punto.
import { $, escapeHtml, storageGet, storageSet } from './util.js';

const W = 360;
const H = 600;
const ROAD_L = 40;
const ROAD_R = 320;
const LANES = 4;
const LANE_W = (ROAD_R - ROAD_L) / LANES;
const ONCOMING_LANES = [0, 1]; // carriles de sentido contrario (izquierda)
const MY_LANES = [2, 3];       // carriles de tu sentido (derecha)
const SALUDO_PUNTOS = 1;       // puntos por cada saludo devuelto
const SHIRTS = ['#ffd400', '#1e88e5', '#43a047', '#ff7043', '#ab47bc', '#00bcd4', '#ffffff'];
const MOTO_COLORS = ['#1e88e5', '#212121', '#ff9800', '#43a047', '#8e24aa', '#f5f5f5', '#fdd835'];
const SCOOTER_COLORS = ['#ef9a9a', '#90caf9', '#a5d6a7', '#fff59d', '#ce93d8', '#ffffff'];
const HELMETS = ['#ffffff', '#212121', '#e53935', '#1e88e5', '#fdd835'];

// Botón de saludo dibujado en el propio juego (esquina inferior izquierda).
const BTN = { x: 48, y: H - 50, r: 34 };
// Zona en la que un motero que viene de frente puede recibir tu saludo.
const GREET_FROM = -40;  // desde un poco por encima de la pantalla…
const GREET_TO = 40;     // …hasta que te cruza (relativo a tu posición)

let ctx = null;
let canvas;
let g;
let state = 'ready'; // ready | running | paused | over
let player;
let vehicles = [];
let effects = [];
let speed;
let spawnIn;
let oncomingIn;
let score;
let saludos;
let roadOffset;
let lastT;
let clock;
let keys = { left: false, right: false };
let pointerX = null;
let steerPointer = null;
let best = 0;
let rafId = null;
let newRecord = false;
let crashedWith = null;

export function initGame(context) {
  ctx = context;
  canvas = $('gameCanvas');
  g = canvas.getContext('2d');
  best = Number(storageGet(bestKey()) || 0);
  reset();
  resize();
  setUnitLabel();
  window.addEventListener('resize', resize);

  $('gameStart').addEventListener('click', start);
  canvas.addEventListener('pointerdown', (e) => {
    if (state !== 'running') { start(); return; }
    const { x, y } = toGame(e);
    if (Math.hypot(x - BTN.x, y - BTN.y) <= BTN.r + 6) { greet(); return; }
    steerPointer = e.pointerId;
    pointerX = x;
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener('pointermove', (e) => {
    if (pointerX !== null && e.pointerId === steerPointer) pointerX = toGame(e).x;
  });
  const release = (e) => { if (e.pointerId === steerPointer) { pointerX = null; steerPointer = null; } };
  canvas.addEventListener('pointerup', release);
  canvas.addEventListener('pointercancel', release);

  window.addEventListener('keydown', (e) => {
    if (!isVisible()) return;
    if (['ArrowLeft', 'a', 'A'].includes(e.key)) { keys.left = true; e.preventDefault(); }
    if (['ArrowRight', 'd', 'D'].includes(e.key)) { keys.right = true; e.preventDefault(); }
    if (['ArrowUp', 'w', 'W', 's', 'S', 'v', 'V'].includes(e.key) && state === 'running') { greet(); e.preventDefault(); }
    if ((e.key === ' ' || e.key === 'Enter') && state !== 'running') { start(); e.preventDefault(); }
  });
  window.addEventListener('keyup', (e) => {
    if (['ArrowLeft', 'a', 'A'].includes(e.key)) keys.left = false;
    if (['ArrowRight', 'd', 'D'].includes(e.key)) keys.right = false;
  });
  document.addEventListener('visibilitychange', () => { if (document.hidden) pauseGame(); });
}

const bestKey = () => `agallon_juego_record_${ctx.user()?.id}`;
function isVisible() { return !$('tab-juego').classList.contains('hidden'); }

// El récord ahora son puntos (metros + saludos).
function setUnitLabel() {
  const h = $('gameBest')?.parentElement;
  const last = h?.lastChild;
  if (last && last.nodeType === Node.TEXT_NODE) last.textContent = ' pts';
}

function resize() {
  const ratio = window.devicePixelRatio || 1;
  canvas.width = W * ratio;
  canvas.height = H * ratio;
  g.setTransform(ratio, 0, 0, ratio, 0, 0);
  if (state !== 'running') draw();
}

function toGame(e) {
  const rect = canvas.getBoundingClientRect();
  return { x: ((e.clientX - rect.left) / rect.width) * W, y: ((e.clientY - rect.top) / rect.height) * H };
}

function reset() {
  player = { x: ROAD_L + LANE_W * 2.5, y: H - 100, w: 26, h: 56, tilt: 0, wave: 0, waveCd: 0 };
  vehicles = [];
  effects = [];
  speed = 230;
  spawnIn = 0.6;
  oncomingIn = 2.2;
  score = 0;
  saludos = 0;
  roadOffset = 0;
  clock = 0;
  newRecord = false;
  crashedWith = null;
}

const totalPoints = () => Math.floor(score) + saludos * SALUDO_PUNTOS;

function start() {
  if (state === 'paused') {
    state = 'running';
  } else {
    reset();
    state = 'running';
  }
  $('gameOverlay').classList.add('hidden');
  lastT = performance.now();
  cancelAnimationFrame(rafId);
  rafId = requestAnimationFrame(loop);
}

export function pauseGame() {
  if (state !== 'running') return;
  state = 'paused';
  cancelAnimationFrame(rafId);
  showOverlay('⏸️ Pausa', `Llevas ${Math.floor(score)} m y ${saludos} 👋`, 'Continuar');
}

function showOverlay(title, text, button) {
  $('gameOverlayTitle').textContent = title;
  $('gameOverlayText').innerHTML = text;
  $('gameStart').textContent = button;
  $('gameOverlay').classList.remove('hidden');
}

// ---------------------------------------------------------------------------
// TRÁFICO
// ---------------------------------------------------------------------------

const laneX = (lane) => ROAD_L + LANE_W * lane + LANE_W / 2;
// Velocidad con la que el vehículo baja por la pantalla.
const screenSpeed = (v) => (v.oncoming ? speed + v.v : speed - v.v);

// ¿Quedaría la carretera cerrada (todos los carriles ocupados a la vez) al añadir este vehículo?
function wouldBlock(nv) {
  const t = Math.max(0, (player.y - nv.y) / screenSpeed(nv));
  const lanes = new Set([nv.lane]);
  for (const v of vehicles) {
    const yAt = v.y + screenSpeed(v) * t;
    if (Math.abs(yAt - player.y) < 90) lanes.add(v.lane);
  }
  return lanes.size >= LANES;
}

function makeSameDirection(lane) {
  const r = Math.random();
  const level = Math.min(1, (speed - 230) / 400);
  const base = { lane, x: laneX(lane), y: -60 - Math.random() * 40, oncoming: false, wobble: Math.random() * Math.PI * 2 };
  if (r < 0.15 + level * 0.1) {
    // Guardia Civil: va bastante rápida, así que tardas en adelantarla.
    return { ...base, type: 'guardia', w: 24, h: 54, v: 130 + Math.random() * 50, flash: Math.random() * 6 };
  }
  if (r < 0.45) {
    return { ...base, type: 'scooter', w: 22, h: 46, v: 70 + Math.random() * 50,
      color: pick(SCOOTER_COLORS), helmet: pick(HELMETS) };
  }
  return { ...base, type: 'bici', w: 18, h: 46, v: 40 + Math.random() * 60,
    shirt: pick(SHIRTS), pedal: Math.random() * Math.PI * 2 };
}

function makeOncoming(lane) {
  return { type: 'moto', lane, x: laneX(lane), y: -70, oncoming: true, w: 24, h: 54,
    v: 110 + Math.random() * 90, wobble: Math.random() * Math.PI * 2,
    color: pick(MOTO_COLORS), helmet: pick(HELMETS), greeted: false, reply: 0 };
}

function trySpawn(nv) {
  if (wouldBlock(nv)) return false;
  vehicles.push(nv);
  return true;
}

function spawnSameDirection() {
  const level = Math.min(1, (speed - 230) / 400);
  const lanes = shuffle([...MY_LANES]);
  // A veces sale un grupo que ocupa los dos carriles de tu sentido.
  const count = Math.random() < 0.12 + level * 0.25 ? 2 : 1;
  for (let i = 0; i < count; i++) trySpawn(makeSameDirection(lanes[i]));
  spawnIn = Math.max(0.4, 1.15 - level * 0.7) * (0.7 + Math.random() * 0.6);
}

function spawnOncoming() {
  const level = Math.min(1, (speed - 230) / 400);
  const lanes = shuffle([...ONCOMING_LANES]);
  // Muchas veces vienen en grupo, uno detrás de otro.
  const group = Math.random() < 0.3 ? 2 + Math.floor(Math.random() * 2) : 1;
  for (let i = 0; i < group; i++) {
    const m = makeOncoming(lanes[i % lanes.length]);
    m.y -= i * 90;
    trySpawn(m);
  }
  oncomingIn = Math.max(0.9, 2.4 - level * 1.2) * (0.6 + Math.random() * 0.8);
}

// ---------------------------------------------------------------------------
// SALUDO MOTERO
// ---------------------------------------------------------------------------

function greetable() {
  let target = null;
  for (const v of vehicles) {
    if (!v.oncoming || v.greeted) continue;
    const rel = v.y - player.y;
    if (rel > -H && rel < GREET_TO && v.y > GREET_FROM) {
      if (!target || v.y > target.y) target = v; // el más cercano
    }
  }
  return target;
}

function greet() {
  if (state !== 'running' || player.waveCd > 0) return;
  player.wave = 0.7;     // segundos con el brazo fuera
  player.waveCd = 0.35;  // evita saludar a lo loco
  const target = greetable();
  if (!target) return;
  target.greeted = true;
  target.reply = 1.0;
  saludos += 1;
  effects.push({ x: target.x, y: target.y + 10, t: 1, text: `+${SALUDO_PUNTOS} ✌️` });
  navigator.vibrate?.(30);
}

// ---------------------------------------------------------------------------
// BUCLE
// ---------------------------------------------------------------------------

function loop(t) {
  const dt = Math.min(0.05, (t - lastT) / 1000);
  lastT = t;
  update(dt);
  draw();
  if (state === 'running') rafId = requestAnimationFrame(loop);
}

function update(dt) {
  clock += dt;
  speed = Math.min(650, speed + 9 * dt);
  score += (speed * dt) / 8;
  roadOffset = (roadOffset + speed * dt) % 40;

  // Movimiento lateral.
  let dx = 0;
  if (pointerX !== null) dx = Math.max(-1, Math.min(1, (pointerX - player.x) / 30));
  else dx = (keys.right ? 1 : 0) - (keys.left ? 1 : 0);
  player.x += dx * 300 * dt;
  player.x = Math.max(ROAD_L + player.w / 2 + 2, Math.min(ROAD_R - player.w / 2 - 2, player.x));
  player.tilt += (dx * 0.25 - player.tilt) * Math.min(1, dt * 10);
  player.wave = Math.max(0, player.wave - dt);
  player.waveCd = Math.max(0, player.waveCd - dt);

  spawnIn -= dt;
  if (spawnIn <= 0) spawnSameDirection();
  oncomingIn -= dt;
  if (oncomingIn <= 0) spawnOncoming();

  for (const v of vehicles) {
    v.y += screenSpeed(v) * dt;
    v.wobble += dt * 3;
    if (v.type === 'bici') {
      v.pedal += dt * 8;
      v.x += Math.sin(v.wobble) * 8 * dt; // las bicis se tambalean un poco
    }
    if (v.type === 'guardia') v.flash += dt * 8;
    if (v.reply) v.reply = Math.max(0, v.reply - dt);
  }
  vehicles = vehicles.filter((v) => v.y < H + 90);
  for (const e of effects) { e.t -= dt; e.y -= 40 * dt; }
  effects = effects.filter((e) => e.t > 0);

  // Choque (cajas algo más pequeñas que el dibujo para que sea justo).
  for (const v of vehicles) {
    if (Math.abs(v.x - player.x) < (v.w + player.w) / 2 - 5 && Math.abs(v.y - player.y) < (v.h + player.h) / 2 - 8) {
      crashedWith = v.type;
      return gameOver();
    }
  }
}

const CRASH_TITLES = {
  bici: '💥 ¡Bicicleta a la vista!',
  scooter: '💥 ¡Te has comido un scooter!',
  guardia: '🚨 ¡Te ha parado la Guardia Civil!',
  moto: '💥 ¡Choque con un motero!',
};

async function gameOver() {
  state = 'over';
  cancelAnimationFrame(rafId);
  navigator.vibrate?.(250);
  const metros = Math.floor(score);
  const final = totalPoints();
  if (final > best) { best = final; newRecord = true; storageSet(bestKey(), String(best)); }
  draw();
  showOverlay(CRASH_TITLES[crashedWith] || '💥 ¡Choque!',
    `${metros} m + ${saludos} saludo${saludos === 1 ? '' : 's'} = <b>${final} puntos</b>`
      + (newRecord ? '<br>🏆 ¡Nuevo récord personal!' : `<br>Tu récord: ${best} pts`),
    'Otra vez');
  if (newRecord) await saveScore(best);
}

async function saveScore(value) {
  try {
    await ctx.api('/game/score', { method: 'POST', body: { best: value } });
    loadLeaderboard();
  } catch { /* el récord queda guardado en el móvil y se reintenta en la próxima partida */ }
}

export async function loadLeaderboard() {
  let data;
  try {
    ({ scores: data } = await ctx.api('/game/leaderboard'));
  } catch {
    $('gameLeaderboard').innerHTML = '<li class="muted">No se pudo cargar la clasificación.</li>';
    return;
  }
  const mine = (data || []).find((r) => r.user_id === ctx.user().id);
  if (mine && mine.best > best) { best = mine.best; storageSet(bestKey(), String(best)); }
  $('gameBest').textContent = best;
  $('gameLeaderboard').innerHTML = (data || []).map((r, i) => `<li class="${r.user_id === ctx.user().id ? 'me' : ''}">
      <span class="lb-pos">${['🥇', '🥈', '🥉'][i] || i + 1}</span>
      <span class="lb-name">${escapeHtml(r.profiles?.display_name || 'Rider')}</span>
      <span class="lb-score">${r.best} pts</span></li>`).join('')
    || '<li class="muted">Nadie ha jugado todavía. ¡Estrena el ranking!</li>';
}

export function onGameShown() {
  setUnitLabel();
  if (state !== 'running') { best = Number(storageGet(bestKey()) || 0); draw(); }
  $('gameBest').textContent = best;
  if (state === 'ready') {
    showOverlay('🏍️ Esquiva y saluda',
      'Arrastra el dedo (o usa ← →) para esquivar bicis, scooters y a la Guardia Civil.<br>'
      + 'Cuando venga un motero de frente, pulsa <b>✌️ SALUDO</b> (o ↑): si te devuelve el saludo, <b>+1 punto</b>.',
      'Arrancar');
  }
  loadLeaderboard();
}

// ---------------------------------------------------------------------------
// DIBUJO
// ---------------------------------------------------------------------------

function draw() {
  // Arcén y campo
  g.fillStyle = '#4caf50';
  g.fillRect(0, 0, W, H);
  g.fillStyle = '#66bb6a';
  for (let y = -40 + roadOffset; y < H; y += 40) {
    g.fillRect(6, y, 8, 18);
    g.fillRect(W - 14, y + 20, 8, 18);
  }
  // Asfalto
  g.fillStyle = '#5a5e66';
  g.fillRect(ROAD_L, 0, ROAD_R - ROAD_L, H);
  // Bordes
  g.fillStyle = '#e9e9e9';
  g.fillRect(ROAD_L, 0, 4, H);
  g.fillRect(ROAD_R - 4, 0, 4, H);
  // Líneas discontinuas de carril y línea central doble (separa los dos sentidos)
  g.fillStyle = '#ffffff';
  for (let l = 1; l < LANES; l++) {
    const x = ROAD_L + LANE_W * l - 2;
    if (l === LANES / 2) {
      g.fillRect(x - 3, 0, 3, H);
      g.fillRect(x + 4, 0, 3, H);
    } else {
      for (let y = -40 + roadOffset; y < H; y += 40) g.fillRect(x, y, 4, 20);
    }
  }

  for (const v of vehicles) {
    if (v.type === 'bici') drawBicycle(v);
    else if (v.type === 'scooter') drawScooter(v);
    else if (v.type === 'guardia') drawGuardia(v);
    else drawOncomingMoto(v);
  }
  drawMoto(player, { body: '#d71920', tank: '#ff5a5f', helmet: '#fff', visor: '#1e88e5' });
  if (player.wave > 0) drawArmV(player);

  for (const e of effects) {
    g.globalAlpha = Math.min(1, e.t * 1.5);
    g.font = 'bold 18px system-ui, sans-serif';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.lineWidth = 4;
    g.strokeStyle = '#000';
    g.strokeText(e.text, e.x, e.y);
    g.fillStyle = '#ffeb3b';
    g.fillText(e.text, e.x, e.y);
    g.globalAlpha = 1;
  }

  if (state === 'running' || state === 'paused') drawGreetButton();

  // Marcador
  g.fillStyle = '#000a';
  g.fillRect(0, 0, W, 34);
  g.fillStyle = '#fff';
  g.font = 'bold 16px system-ui, sans-serif';
  g.textBaseline = 'middle';
  g.textAlign = 'left';
  g.fillText(`${Math.floor(score)} m  ✌️ ${saludos}`, 12, 17);
  g.textAlign = 'center';
  g.fillText(`${Math.round(speed / 3)} km/h`, W / 2 + 22, 17);
  g.textAlign = 'right';
  g.fillStyle = '#ffcc00';
  g.fillText(`🏆 ${best}`, W - 12, 17);
}

function drawGreetButton() {
  const ready = !!greetable();
  const pulse = ready ? 1 + Math.sin(clock * 10) * 0.06 : 1;
  g.save();
  g.translate(BTN.x, BTN.y);
  g.scale(pulse, pulse);
  g.globalAlpha = ready ? 0.95 : 0.6;
  g.fillStyle = ready ? '#ffcc00' : '#000';
  g.beginPath(); g.arc(0, 0, BTN.r, 0, Math.PI * 2); g.fill();
  g.lineWidth = 3;
  g.strokeStyle = '#fff';
  g.stroke();
  g.globalAlpha = 1;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.font = '24px system-ui, sans-serif';
  g.fillText('✌️', 0, -6);
  g.font = 'bold 10px system-ui, sans-serif';
  g.fillStyle = ready ? '#000' : '#fff';
  g.fillText('SALUDO', 0, 16);
  g.restore();
}

function roundRect(x, y, w, h, r) {
  g.beginPath();
  g.moveTo(x + r, y);
  g.arcTo(x + w, y, x + w, y + h, r);
  g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r);
  g.arcTo(x, y, x + w, y, r);
  g.closePath();
}

function drawMoto(p, c) {
  g.save();
  g.translate(p.x, p.y);
  g.rotate(p.tilt || 0);
  // Sombra
  g.fillStyle = '#0003';
  g.beginPath(); g.ellipse(4, 5, 13, 28, 0, 0, Math.PI * 2); g.fill();
  // Ruedas
  g.fillStyle = '#111';
  roundRect(-5, -30, 10, 18, 4); g.fill();
  roundRect(-6, 12, 12, 20, 4); g.fill();
  // Chasis / depósito
  g.fillStyle = c.body;
  roundRect(-9, -16, 18, 32, 8); g.fill();
  g.fillStyle = c.tank;
  roundRect(-5, -14, 10, 10, 4); g.fill();
  // Manillar
  g.fillStyle = '#ccc';
  g.fillRect(-15, -18, 30, 3);
  // Piloto (hombros y casco)
  g.fillStyle = c.jacket || '#1b1b1b';
  roundRect(-12, -4, 24, 12, 6); g.fill();
  g.fillStyle = c.helmet;
  g.beginPath(); g.arc(0, -6, 7, 0, Math.PI * 2); g.fill();
  g.fillStyle = c.visor;
  g.fillRect(-7, -8, 14, 3);
  // Faro
  g.fillStyle = '#fff6a0';
  g.beginPath(); g.arc(0, -31, 3, 0, Math.PI * 2); g.fill();
  g.restore();
}

// Brazo izquierdo fuera con la V (dedos índice y corazón).
function drawArmV(p, flip = false) {
  g.save();
  g.translate(p.x, p.y);
  if (flip) g.rotate(Math.PI);
  else g.rotate(p.tilt || 0);
  const out = Math.min(1, (flip ? p.reply : p.wave) * 4); // animación al sacar el brazo
  const len = 26 * out;
  // Brazo (manga) saliendo del hombro izquierdo, un poco hacia abajo
  g.strokeStyle = flip ? '#1b1b1b' : '#1b1b1b';
  g.lineCap = 'round';
  g.lineWidth = 6;
  g.beginPath(); g.moveTo(-11, 2); g.lineTo(-11 - len, 2 + len * 0.35); g.stroke();
  if (out > 0.6) {
    const hx = -11 - len;
    const hy = 2 + len * 0.35;
    // Guante
    g.fillStyle = '#333';
    g.beginPath(); g.arc(hx, hy, 4.5, 0, Math.PI * 2); g.fill();
    // Dedos en V
    g.strokeStyle = '#333';
    g.lineWidth = 2.5;
    g.beginPath(); g.moveTo(hx - 1, hy - 3); g.lineTo(hx - 6, hy - 12); g.stroke();
    g.beginPath(); g.moveTo(hx + 1, hy - 3); g.lineTo(hx + 4, hy - 13); g.stroke();
  }
  g.restore();
  if (!flip && out > 0.6) {
    // Bocadillo con la V para que se vea bien
    g.font = '18px system-ui, sans-serif';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText('✌️', p.x - 44, p.y - 18);
  }
}

function drawOncomingMoto(v) {
  // Igual que tu moto pero girada 180°: viene de frente.
  drawMoto({ x: v.x, y: v.y, tilt: Math.PI + Math.sin(v.wobble) * 0.03 },
    { body: v.color, tank: shade(v.color), helmet: v.helmet, visor: '#263238' });
  if (v.reply > 0) {
    // Te devuelve el saludo: saca su brazo (su izquierda, que en pantalla queda a la derecha).
    drawArmV(v, true);
    g.font = '18px system-ui, sans-serif';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText('✌️', v.x + 40, v.y + 16);
  }
}

function drawGuardia(v) {
  g.save();
  g.translate(v.x, v.y);
  g.rotate(Math.sin(v.wobble) * 0.02);
  g.fillStyle = '#0003';
  g.beginPath(); g.ellipse(4, 5, 13, 28, 0, 0, Math.PI * 2); g.fill();
  // Ruedas
  g.fillStyle = '#111';
  roundRect(-5, -30, 10, 18, 4); g.fill();
  roundRect(-6, 12, 12, 20, 4); g.fill();
  // Moto blanca con franja verde y maletas laterales
  g.fillStyle = '#f5f5f5';
  roundRect(-10, -17, 20, 34, 8); g.fill();
  g.fillStyle = '#2e7d32';
  g.fillRect(-10, -2, 20, 4);
  g.fillStyle = '#e0e0e0';
  roundRect(-15, 10, 6, 14, 2); g.fill();
  roundRect(9, 10, 6, 14, 2); g.fill();
  g.fillStyle = '#2e7d32';
  g.fillRect(-15, 15, 6, 3);
  g.fillRect(9, 15, 6, 3);
  // Manillar
  g.fillStyle = '#ccc';
  g.fillRect(-15, -19, 30, 3);
  // Agente: chaqueta amarillo flúor y casco blanco con franja verde
  g.fillStyle = '#c6ff00';
  roundRect(-12, -4, 24, 12, 6); g.fill();
  g.fillStyle = '#9e9d24';
  g.fillRect(-12, 2, 24, 2);
  g.fillStyle = '#fff';
  g.beginPath(); g.arc(0, -6, 7, 0, Math.PI * 2); g.fill();
  g.fillStyle = '#2e7d32';
  g.fillRect(-7, -8, 14, 3);
  // Luces azules (rotativos) parpadeando en la parte de atrás
  const on = Math.floor(v.flash) % 2 === 0;
  g.fillStyle = on ? '#2979ff' : '#0d47a1';
  g.beginPath(); g.arc(-7, 22, 3.5, 0, Math.PI * 2); g.fill();
  g.fillStyle = on ? '#0d47a1' : '#2979ff';
  g.beginPath(); g.arc(7, 22, 3.5, 0, Math.PI * 2); g.fill();
  if (on) {
    g.fillStyle = '#2979ff33';
    g.beginPath(); g.arc(-7, 22, 10, 0, Math.PI * 2); g.fill();
  }
  g.restore();
}

function drawScooter(v) {
  g.save();
  g.translate(v.x, v.y);
  g.rotate(Math.sin(v.wobble) * 0.04);
  g.fillStyle = '#0003';
  g.beginPath(); g.ellipse(3, 4, 11, 24, 0, 0, Math.PI * 2); g.fill();
  // Ruedas pequeñas
  g.fillStyle = '#111';
  roundRect(-4, -24, 8, 12, 4); g.fill();
  roundRect(-4, 12, 8, 12, 4); g.fill();
  // Carrocería redondeada con escudo delantero
  g.fillStyle = v.color;
  roundRect(-10, -16, 20, 34, 10); g.fill();
  g.fillStyle = shade(v.color);
  g.beginPath(); g.ellipse(0, -14, 9, 6, 0, 0, Math.PI * 2); g.fill();
  // Asiento
  g.fillStyle = '#3e2723';
  roundRect(-6, 4, 12, 12, 5); g.fill();
  // Manillar
  g.fillStyle = '#bbb';
  g.fillRect(-12, -16, 24, 3);
  // Retrovisores redondos
  g.fillStyle = '#ddd';
  g.beginPath(); g.arc(-12, -19, 3, 0, Math.PI * 2); g.fill();
  g.beginPath(); g.arc(12, -19, 3, 0, Math.PI * 2); g.fill();
  // Conductor sentado erguido
  g.fillStyle = '#795548';
  roundRect(-10, -2, 20, 11, 5); g.fill();
  g.fillStyle = v.helmet;
  g.beginPath(); g.arc(0, -4, 6.5, 0, Math.PI * 2); g.fill();
  g.restore();
}

function drawBicycle(b) {
  g.save();
  g.translate(b.x, b.y);
  g.rotate(Math.sin(b.wobble) * 0.06);
  g.fillStyle = '#0003';
  g.beginPath(); g.ellipse(3, 4, 9, 22, 0, 0, Math.PI * 2); g.fill();
  // Ruedas finas
  g.strokeStyle = '#111';
  g.lineWidth = 3;
  g.beginPath(); g.moveTo(0, -23); g.lineTo(0, -9); g.stroke();
  g.beginPath(); g.moveTo(0, 9); g.lineTo(0, 23); g.stroke();
  // Cuadro
  g.strokeStyle = '#8a8a8a';
  g.lineWidth = 2;
  g.beginPath(); g.moveTo(0, -12); g.lineTo(0, 10); g.stroke();
  // Manillar
  g.strokeStyle = '#555';
  g.beginPath(); g.moveTo(-9, -12); g.lineTo(9, -12); g.stroke();
  // Pedales girando
  const px = Math.cos(b.pedal) * 7;
  g.fillStyle = '#333';
  g.fillRect(px - 2, 2, 4, 4);
  g.fillRect(-px - 2, 2, 4, 4);
  // Ciclista
  g.fillStyle = b.shirt;
  roundRect(-9, -6, 18, 12, 6); g.fill();
  g.fillStyle = '#f2c94c';
  g.beginPath(); g.arc(0, -8, 5, 0, Math.PI * 2); g.fill();
  g.fillStyle = '#e53935';
  g.fillRect(-5, -10, 10, 2);
  g.restore();
}

// ---------------------------------------------------------------------------
// UTILIDADES
// ---------------------------------------------------------------------------

function pick(list) { return list[Math.floor(Math.random() * list.length)]; }

function shuffle(a) {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// Oscurece un color #rrggbb para dar volumen.
function shade(hex, f = 0.75) {
  const n = parseInt(hex.slice(1), 16);
  const r = Math.round(((n >> 16) & 255) * f);
  const gg = Math.round(((n >> 8) & 255) * f);
  const b = Math.round((n & 255) * f);
  return `#${((1 << 24) | (r << 16) | (gg << 8) | b).toString(16).slice(1)}`;
}
