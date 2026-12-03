// Minijuego: esquiva las bicis con tu moto. Vista cenital, controles táctiles y de teclado.
import { $, escapeHtml, storageGet, storageSet } from './util.js';

const W = 360;
const H = 600;
const ROAD_L = 40;
const ROAD_R = 320;
const LANES = 4;
const LANE_W = (ROAD_R - ROAD_L) / LANES;
const SHIRTS = ['#ffd400', '#1e88e5', '#43a047', '#ff7043', '#ab47bc', '#00bcd4', '#ffffff'];

let ctx = null;
let canvas;
let g;
let state = 'ready'; // ready | running | paused | over
let player;
let bikes = [];
let speed;
let spawnIn;
let score;
let roadOffset;
let lastT;
let keys = { left: false, right: false };
let pointerX = null;
let best = 0;
let rafId = null;
let newRecord = false;

export function initGame(context) {
  ctx = context;
  canvas = $('gameCanvas');
  g = canvas.getContext('2d');
  best = Number(storageGet(bestKey()) || 0);
  reset();
  resize();
  window.addEventListener('resize', resize);

  $('gameStart').addEventListener('click', start);
  canvas.addEventListener('pointerdown', (e) => {
    if (state !== 'running') { start(); return; }
    pointerX = toGameX(e.clientX);
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener('pointermove', (e) => { if (pointerX !== null) pointerX = toGameX(e.clientX); });
  const release = () => { pointerX = null; };
  canvas.addEventListener('pointerup', release);
  canvas.addEventListener('pointercancel', release);

  window.addEventListener('keydown', (e) => {
    if (!isVisible()) return;
    if (['ArrowLeft', 'a', 'A'].includes(e.key)) { keys.left = true; e.preventDefault(); }
    if (['ArrowRight', 'd', 'D'].includes(e.key)) { keys.right = true; e.preventDefault(); }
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

function resize() {
  const ratio = window.devicePixelRatio || 1;
  canvas.width = W * ratio;
  canvas.height = H * ratio;
  g.setTransform(ratio, 0, 0, ratio, 0, 0);
  if (state !== 'running') draw();
}

function toGameX(clientX) {
  const rect = canvas.getBoundingClientRect();
  return ((clientX - rect.left) / rect.width) * W;
}

function reset() {
  player = { x: W / 2, y: H - 100, w: 26, h: 56, tilt: 0 };
  bikes = [];
  speed = 230;
  spawnIn = 0.6;
  score = 0;
  roadOffset = 0;
  newRecord = false;
}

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
  showOverlay('⏸️ Pausa', `Llevas ${Math.floor(score)} m`, 'Continuar');
}

function showOverlay(title, text, button) {
  $('gameOverlayTitle').textContent = title;
  $('gameOverlayText').innerHTML = text;
  $('gameStart').textContent = button;
  $('gameOverlay').classList.remove('hidden');
}

function spawn() {
  const level = Math.min(1, (speed - 230) / 400);
  const freeLanes = [...Array(LANES).keys()];
  // A veces sale un pelotón de 2 o 3 bicis, pero siempre queda un carril libre.
  const groupSize = Math.random() < 0.15 + level * 0.35 ? (Math.random() < 0.5 ? 2 : 3) : 1;
  for (let i = 0; i < Math.min(groupSize, LANES - 1); i++) {
    const lane = freeLanes.splice(Math.floor(Math.random() * freeLanes.length), 1)[0];
    bikes.push({
      x: ROAD_L + LANE_W * lane + LANE_W / 2,
      y: -60 - Math.random() * 40,
      w: 18,
      h: 46,
      v: 40 + Math.random() * 60,           // las bicis también avanzan (más despacio que tú)
      wobble: Math.random() * Math.PI * 2,
      shirt: SHIRTS[Math.floor(Math.random() * SHIRTS.length)],
      pedal: Math.random() * Math.PI * 2,
    });
  }
  spawnIn = Math.max(0.35, 1.1 - level * 0.7) * (0.7 + Math.random() * 0.6);
}

function loop(t) {
  const dt = Math.min(0.05, (t - lastT) / 1000);
  lastT = t;
  update(dt);
  draw();
  if (state === 'running') rafId = requestAnimationFrame(loop);
}

function update(dt) {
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

  spawnIn -= dt;
  if (spawnIn <= 0) spawn();

  for (const b of bikes) {
    b.y += (speed - b.v) * dt;
    b.wobble += dt * 3;
    b.pedal += dt * 8;
    b.x += Math.sin(b.wobble) * 8 * dt; // las bicis se tambalean un poco
  }
  bikes = bikes.filter((b) => b.y < H + 80);

  // Choque (cajas algo más pequeñas que el dibujo para que sea justo).
  for (const b of bikes) {
    if (Math.abs(b.x - player.x) < (b.w + player.w) / 2 - 5 && Math.abs(b.y - player.y) < (b.h + player.h) / 2 - 8) {
      return gameOver();
    }
  }
}

async function gameOver() {
  state = 'over';
  cancelAnimationFrame(rafId);
  navigator.vibrate?.(250);
  const final = Math.floor(score);
  if (final > best) { best = final; newRecord = true; storageSet(bestKey(), String(best)); }
  draw();
  showOverlay('💥 ¡Bicicleta a la vista!',
    `Has recorrido <b>${final} m</b>${newRecord ? '<br>🏆 ¡Nuevo récord personal!' : `<br>Tu récord: ${best} m`}`,
    'Otra vez');
  if (newRecord) await saveScore(best);
}

async function saveScore(value) {
  const { error } = await ctx.supabase.from('game_scores').upsert({ user_id: ctx.user().id, best: value }, { onConflict: 'user_id' });
  if (!error) loadLeaderboard();
}

export async function loadLeaderboard() {
  const { data, error } = await ctx.supabase.from('game_scores')
    .select('user_id, best, profiles(display_name)').order('best', { ascending: false }).limit(10);
  if (error) { $('gameLeaderboard').innerHTML = '<li class="muted">No se pudo cargar la clasificación.</li>'; return; }
  const mine = (data || []).find((r) => r.user_id === ctx.user().id);
  if (mine && mine.best > best) { best = mine.best; storageSet(bestKey(), String(best)); }
  $('gameBest').textContent = best;
  $('gameLeaderboard').innerHTML = (data || []).map((r, i) => `<li class="${r.user_id === ctx.user().id ? 'me' : ''}">
      <span class="lb-pos">${['🥇', '🥈', '🥉'][i] || i + 1}</span>
      <span class="lb-name">${escapeHtml(r.profiles?.display_name || 'Rider')}</span>
      <span class="lb-score">${r.best} m</span></li>`).join('')
    || '<li class="muted">Nadie ha jugado todavía. ¡Estrena el ranking!</li>';
}

export function onGameShown() {
  if (state !== 'running') { best = Number(storageGet(bestKey()) || 0); draw(); }
  $('gameBest').textContent = best;
  if (state === 'ready') showOverlay('🏍️ Esquiva las bicis', 'Arrastra el dedo (o usa ← →) para moverte.<br>¡Cuanto más lejos llegues, más rápido irás!', 'Arrancar');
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
  // Líneas discontinuas
  g.fillStyle = '#ffffff';
  for (let l = 1; l < LANES; l++) {
    const x = ROAD_L + LANE_W * l - 2;
    for (let y = -40 + roadOffset; y < H; y += 40) g.fillRect(x, y, 4, 20);
  }

  for (const b of bikes) drawBicycle(b);
  drawMoto(player);

  // Marcador
  g.fillStyle = '#000a';
  g.fillRect(0, 0, W, 34);
  g.fillStyle = '#fff';
  g.font = 'bold 16px system-ui, sans-serif';
  g.textBaseline = 'middle';
  g.textAlign = 'left';
  g.fillText(`${Math.floor(score)} m`, 12, 17);
  g.textAlign = 'center';
  g.fillText(`${Math.round(speed / 3)} km/h`, W / 2, 17);
  g.textAlign = 'right';
  g.fillStyle = '#ffcc00';
  g.fillText(`🏆 ${best}`, W - 12, 17);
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

function drawMoto(p) {
  g.save();
  g.translate(p.x, p.y);
  g.rotate(p.tilt);
  // Sombra
  g.fillStyle = '#0003';
  g.beginPath(); g.ellipse(4, 5, 13, 28, 0, 0, Math.PI * 2); g.fill();
  // Ruedas
  g.fillStyle = '#111';
  roundRect(-5, -30, 10, 18, 4); g.fill();
  roundRect(-6, 12, 12, 20, 4); g.fill();
  // Chasis / depósito
  g.fillStyle = '#d71920';
  roundRect(-9, -16, 18, 32, 8); g.fill();
  g.fillStyle = '#ff5a5f';
  roundRect(-5, -14, 10, 10, 4); g.fill();
  // Manillar
  g.fillStyle = '#ccc';
  g.fillRect(-15, -18, 30, 3);
  // Piloto (hombros y casco)
  g.fillStyle = '#1b1b1b';
  roundRect(-12, -4, 24, 12, 6); g.fill();
  g.fillStyle = '#fff';
  g.beginPath(); g.arc(0, -6, 7, 0, Math.PI * 2); g.fill();
  g.fillStyle = '#1e88e5';
  g.fillRect(-7, -8, 14, 3);
  // Faro
  g.fillStyle = '#fff6a0';
  g.beginPath(); g.arc(0, -31, 3, 0, Math.PI * 2); g.fill();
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
