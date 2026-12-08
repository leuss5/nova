'use strict';
const $ = (id) => document.getElementById(id);
const PLAY = '<path d="M7 4.5v15l12.5-7.5z"/>';
const PAUSE = '<path d="M6.5 4.5h4v15h-4zM13.5 4.5h4v15h-4z"/>';
const cards = [...document.querySelectorAll('.card')];

// ---------- entrata a cascata ----------
cards.forEach((c, i) => setTimeout(() => c.classList.add('in'), 120 + i * 85));

// ---------- vetro: lo sfondo del desktop sfocato dietro ogni riquadro ----------
let geom = null, wallSize = null;
function updateGlass() {
  if (!geom || !wallSize) return;
  const { scrW, scrH } = geom;
  const s = Math.max(scrW / wallSize.w, scrH / wallSize.h);         // modalità "Riempi"
  const w = wallSize.w * s, h = wallSize.h * s;
  const ox = (scrW - w) / 2, oy = (scrH - h) / 2;
  for (const c of cards) {
    c.style.setProperty('--wsize', `${w}px ${h}px`);
    c.style.setProperty('--bgx', `${ox - (geom.winX - geom.scrX) - c.offsetLeft + 60}px`);
    c.style.setProperty('--bgy', `${oy - (geom.winY - geom.scrY) - c.offsetTop + 60}px`);
  }
}
nova.on('geom', (g) => {
  const wallChanged = !geom || g.wall !== geom.wall;
  geom = g;
  if (wallChanged && g.wall) {
    const img = new Image();
    img.onload = () => {
      wallSize = { w: img.naturalWidth, h: img.naturalHeight };
      document.documentElement.style.setProperty('--wall', `url("${g.wall}")`);
      updateGlass();
    };
    img.src = g.wall;
  } else updateGlass();
});

// ---------- numeri che scorrono ----------
function tween(el, to, suffix = '') {
  const from = el._v ?? 0;
  el._v = to;
  const t0 = performance.now(), dur = 700;
  cancelAnimationFrame(el._raf);
  const step = (t) => {
    const k = Math.min(1, (t - t0) / dur), e = 1 - Math.pow(1 - k, 3);
    el.textContent = Math.round(from + (to - from) * e) + suffix;
    if (k < 1) el._raf = requestAnimationFrame(step);
  };
  el._raf = requestAnimationFrame(step);
}

// ---------- orologio con cifre che rotolano ----------
const hm = $('hm');
let shown = '';
function setClock(str) {
  if (hm.children.length !== str.length) {
    hm.innerHTML = '';
    [...str].forEach((ch, i) => {
      const d = document.createElement('span');
      d.className = 'd' + (ch === ':' ? ' colon' : '') + (i >= 5 ? ' sec' : '');
      const s = document.createElement('span');
      s.textContent = ch;
      d.appendChild(s);
      hm.appendChild(d);
    });
  } else {
    [...str].forEach((ch, i) => {
      if (ch === shown[i]) return;
      const d = hm.children[i];
      const old = d.lastElementChild;
      old.className = 'leave';
      old.addEventListener('animationend', () => old.remove(), { once: true });
      const s = document.createElement('span');
      s.className = 'enter';
      s.textContent = ch;
      d.appendChild(s);
    });
  }
  shown = str;
}
function tick() {
  const d = new Date();
  setClock(d.toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit', second: '2-digit' }));
  const day = d.toLocaleDateString('it-IT', { weekday: 'long' });
  $('day').textContent = day.charAt(0).toUpperCase() + day.slice(1);
  $('date').textContent = d.toLocaleDateString('it-IT', { day: 'numeric', month: 'long' });
}
tick();
setInterval(tick, 1000);

// ---------- anelli di sistema ----------
const gb = (b) => (b / 1073741824).toFixed(1).replace('.', ',') + ' GB';
function setRing(k, v, title) {
  const r = $('g-' + k);
  if (v == null) { r.style.opacity = .35; return; }
  r.style.opacity = 1;
  r.querySelector('.val').style.strokeDashoffset = 157.08 * (1 - Math.min(100, Math.max(0, v)) / 100);
  r.classList.toggle('hot', v >= 90);
  tween(r.querySelector('b'), Math.round(v), '%');
  if (title) r.title = title;
}
function rate(b) {
  if (b < 1024) return Math.round(b) + ' B/s';
  if (b < 1048576) return (b / 1024).toFixed(b < 10240 ? 1 : 0).replace('.', ',') + ' KB/s';
  return (b / 1048576).toFixed(1).replace('.', ',') + ' MB/s';
}
nova.on('stats', (s) => {
  setRing('cpu', s.cpu, 'Processore');
  setRing('gpu', s.gpu, s.gpuTemp != null ? 'Scheda video · ' + s.gpuTemp + '°C' : 'Scheda video');
  setRing('ram', s.ram, gb(s.ramUsed) + ' usati su ' + gb(s.ramTotal));
  setRing('disk', s.disk, 'Disco C: ' + gb(s.diskFree) + ' liberi');
  $('down').textContent = rate(s.net.down);
  $('up').textContent = rate(s.net.up);
});

// ---------- musica ----------
let m = { active: false };
let artKey = null;
let anchor = { pos: 0, at: 0, key: null, raw: -1 };
const fmt = (t) => { t = Math.max(0, Math.floor(t || 0)); const h = Math.floor(t / 3600), mm = Math.floor(t / 60) % 60, s = t % 60; return (h ? h + ':' + String(mm).padStart(2, '0') : mm) + ':' + String(s).padStart(2, '0'); };
function appName(id) {
  if (!id) return '';
  return id.split('!')[0].split('.').pop().replace(/_.*$/, '').replace(/\.exe$/i, '');
}
function curPos() {
  if (!m.active) return 0;
  let p = anchor.pos;
  if (m.playing) p += (Date.now() - anchor.at) / 1000;
  return m.dur > 0 ? Math.min(p, m.dur) : p;
}
function renderMedia() {
  const box = $('media');
  box.classList.toggle('off', !m.active);
  box.classList.toggle('paused', m.active && !m.playing);
  $('mtitle').textContent = m.active ? (m.title || 'Senza titolo') : 'Niente in riproduzione';
  $('martist').textContent = m.active ? (m.artist || appName(m.app)) : 'Avvia musica o un video';
  $('playico').innerHTML = m.active && m.playing ? PAUSE : PLAY;
}
let lastSec = -1;
function frame() {
  const has = m.active && m.dur > 0;
  const p = curPos();
  $('mbar').style.width = has ? (100 * p / m.dur) + '%' : '0';
  const sec = Math.floor(p);
  if (sec !== lastSec) {
    lastSec = sec;
    $('mpos').textContent = has ? fmt(p) : '';
    $('mdur').textContent = has ? '-' + fmt(m.dur - p) : '';
  }
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

nova.on('media', (d) => {
  if (d.key !== artKey) {
    artKey = d.key;
    $('art').style.backgroundImage = '';
    $('art').classList.remove('has');
    $('artbg').classList.remove('on');
  }
  if (d.art) {
    const url = 'url(data:image/png;base64,' + d.art + ')';
    $('art').style.backgroundImage = url;
    $('art').classList.add('has');
    $('artbg').style.backgroundImage = url;
    $('artbg').classList.add('on');
  }
  const wasPlaying = m.playing;
  m = { ...d };
  if (d.key !== anchor.key || Math.abs((d.pos || 0) - anchor.raw) > 0.01 || wasPlaying !== d.playing) {
    anchor = { pos: d.pos || 0, at: Date.now(), key: d.key, raw: d.pos || 0 };
  }
  renderMedia();
});
document.querySelectorAll('[data-m]').forEach((b) => b.addEventListener('click', () => nova.send('media', b.dataset.m)));

// ---------- volume (cursore stile Centro di Controllo) ----------
const vs = $('vslider'), vfill = $('vfill');
let vol = 0.5, muted = false, dragging = false, volTimer = null;
function drawVol() {
  const v = muted ? 0 : vol;
  vfill.style.width = (v * 100) + '%';
  $('vico').style.color = v > 0.1 ? '#3a3a3c' : '#fff';
  $('wave').style.display = muted || v === 0 ? 'none' : '';
  $('vpct').textContent = muted ? 'Muto' : Math.round(vol * 100) + '%';
}
function volFromEvent(e) {
  const r = vs.getBoundingClientRect();
  vol = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
  muted = false;
  drawVol();
  clearTimeout(volTimer);
  volTimer = setTimeout(() => nova.send('media', 'vol ' + vol.toFixed(2)), 30);
}
vs.addEventListener('pointerdown', (e) => {
  if (e.clientX - vs.getBoundingClientRect().left < 38) { nova.send('media', 'mute'); return; }
  dragging = true; vs.classList.add('drag'); vs.setPointerCapture(e.pointerId); volFromEvent(e);
});
vs.addEventListener('pointermove', (e) => { if (dragging) volFromEvent(e); });
vs.addEventListener('pointerup', () => { dragging = false; vs.classList.remove('drag'); });
vs.addEventListener('wheel', (e) => {
  vol = Math.min(1, Math.max(0, vol + (e.deltaY < 0 ? 0.04 : -0.04)));
  drawVol();
  nova.send('media', 'vol ' + vol.toFixed(2));
});
nova.on('vol', (d) => {
  if (dragging) return;
  vol = d.v; muted = d.mute;
  drawVol();
});

// ---------- azioni ----------
document.querySelectorAll('[data-a]').forEach((b) => b.addEventListener('click', () => nova.send('action', b.dataset.a)));

// ---------- meteo ----------
// Codici WMO di Open-Meteo -> [descrizione, emoji giorno, emoji notte, tipo di cielo]
const WMO = {
  0: ['Sereno', '☀️', '🌙', 'clear'], 1: ['Poco nuvoloso', '🌤️', '🌙', 'clear'], 2: ['Parz. nuvoloso', '⛅', '☁️', 'cloudy'], 3: ['Nuvoloso', '☁️', '☁️', 'cloudy'],
  45: ['Nebbia', '🌫️', '🌫️', 'cloudy'], 48: ['Nebbia', '🌫️', '🌫️', 'cloudy'],
  51: ['Pioviggine', '🌦️', '🌧️', 'rain'], 53: ['Pioviggine', '🌦️', '🌧️', 'rain'], 55: ['Pioviggine', '🌧️', '🌧️', 'rain'],
  56: ['Pioggia gelata', '🌧️', '🌧️', 'rain'], 57: ['Pioggia gelata', '🌧️', '🌧️', 'rain'],
  61: ['Pioggia debole', '🌦️', '🌧️', 'rain'], 63: ['Pioggia', '🌧️', '🌧️', 'rain'], 65: ['Pioggia forte', '🌧️', '🌧️', 'rain'],
  66: ['Pioggia gelata', '🌧️', '🌧️', 'rain'], 67: ['Pioggia gelata', '🌧️', '🌧️', 'rain'],
  71: ['Neve debole', '🌨️', '🌨️', 'snow'], 73: ['Neve', '❄️', '❄️', 'snow'], 75: ['Neve forte', '❄️', '❄️', 'snow'], 77: ['Nevischio', '🌨️', '🌨️', 'snow'],
  80: ['Rovesci', '🌦️', '🌧️', 'rain'], 81: ['Rovesci', '🌧️', '🌧️', 'rain'], 82: ['Rovesci forti', '⛈️', '⛈️', 'storm'],
  85: ['Rovesci di neve', '🌨️', '🌨️', 'snow'], 86: ['Rovesci di neve', '🌨️', '🌨️', 'snow'],
  95: ['Temporale', '⛈️', '⛈️', 'storm'], 96: ['Temporale', '⛈️', '⛈️', 'storm'], 99: ['Temporale', '⛈️', '⛈️', 'storm'],
};
const wmo = (c) => WMO[c] || ['—', '🌡️', '🌡️', 'cloudy'];
nova.on('weather', (w) => {
  const box = $('weather');
  if (!w || w.error) { $('wcond').textContent = w && w.error ? w.error : 'Meteo non disponibile'; return; }
  const [desc, eDay, eNight, sky] = wmo(w.code);
  $('wcity').firstChild.textContent = w.city + ' ';
  tween($('wtemp'), Math.round(w.temp), '°');
  $('wicon').textContent = w.isDay ? eDay : eNight;
  $('wcond').textContent = desc;
  $('whl').textContent = `Max ${Math.round(w.max)}°  Min ${Math.round(w.min)}°`;
  const skyEl = $('wsky');
  skyEl.className = 'wsky on ' + sky + (w.isDay ? '-day' : '-night');
  const hours = $('whours');
  hours.innerHTML = '';
  for (const h of w.hours.slice(0, 5)) {
    const d = document.createElement('div');
    d.className = 'wh';
    const [, hd, hn] = wmo(h.code);
    d.innerHTML = `<span>${h.label}</span><span class="e">${h.isDay ? hd : hn}</span><span>${Math.round(h.temp)}°</span>`;
    hours.appendChild(d);
  }
  box.title = 'Aggiornato alle ' + new Date(w.at).toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' });
});
// clic sul nome della città: si può scrivere un'altra città
$('wcity').addEventListener('click', () => {
  $('weather').classList.add('editing');
  $('wcityin').value = '';
  $('wcityin').focus();
});
$('wcityin').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && $('wcityin').value.trim()) { nova.send('weather-city', $('wcityin').value.trim()); $('weather').classList.remove('editing'); }
  if (e.key === 'Escape') $('weather').classList.remove('editing');
});
$('wcityin').addEventListener('blur', () => $('weather').classList.remove('editing'));

// ---------- dock ----------
let dockSig = '';
nova.on('dock', (list) => {
  const dock = $('dock');
  const sig = JSON.stringify(list.map((a) => [a.id, !!a.icon]));
  if (sig === dockSig) {               // aggiorno solo i puntini, senza ricostruire
    list.forEach((a, i) => dock.children[i] && dock.children[i].classList.toggle('run', a.running));
    return;
  }
  dockSig = sig;
  dock.innerHTML = '';
  if (!list.length) {
    dock.innerHTML = '<div class="empty">Premi <b>Ctrl+Spazio</b>, cerca un\'app<br>e premi <b>Ctrl+Invio</b> per metterla qui.</div>';
    return;
  }
  for (const a of list) {
    const b = document.createElement('button');
    b.className = 'dapp' + (a.running ? ' run' : '');
    b.title = a.name;
    const tile = document.createElement('span');
    tile.className = 'tile';
    if (a.icon) { const img = document.createElement('img'); img.src = a.icon; tile.appendChild(img); }
    else { const l = document.createElement('span'); l.className = 'letter'; l.textContent = a.name.charAt(0).toUpperCase(); tile.appendChild(l); }
    const dot = document.createElement('span');
    dot.className = 'dot';
    b.append(tile, dot);
    b.addEventListener('click', () => nova.send('launch', { id: a.id, kind: 'app', fromDock: true }));
    b.addEventListener('contextmenu', (e) => { e.preventDefault(); nova.send('dock-menu', a.id); });
    dock.appendChild(b);
  }
});

// ---------- la finestra segue l'altezza del contenuto ----------
new ResizeObserver(() => { nova.send('resize', $('root').getBoundingClientRect().height); updateGlass(); }).observe($('root'));
