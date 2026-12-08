'use strict';
const $ = (id) => document.getElementById(id);
const q = $('q'), list = $('list'), bg = $('bg');

let items = [], wins = [], usage = {}, dock = [];
let results = [], sel = 0, seq = 0, animateRows = false, closing = false;
const icons = new Map();

const hl = document.createElement('div');
hl.id = 'hl';

const GLYPH = {
  setting: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.6 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.6a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>',
  command: '<svg viewBox="0 0 24 24"><path d="M13 2 3 14h9l-1 8 10-12h-9l1-8z"/></svg>',
  web: '<svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.8-3.8"/></svg>',
  calc: '<svg viewBox="0 0 24 24"><path d="M5 12h14M12 5v14"/></svg>',
};
const RET = '<svg class="ret" viewBox="0 0 24 24"><path d="M9 10 4 15l5 5"/><path d="M20 4v7a4 4 0 0 1-4 4H4"/></svg>';

// ---------- ricerca ----------
function scoreText(text, query) {
  const n = text.toLowerCase();
  if (n === query) return 1000;
  if (n.startsWith(query)) return 850 - n.length;
  const words = n.split(/[\s\-_.()·]+/).filter(Boolean);
  if (words.some((w) => w.startsWith(query))) return 650 - n.length;
  if (query.length >= 2 && words.map((w) => w[0]).join('').startsWith(query)) return 520;
  const i = n.indexOf(query);
  if (i >= 0) return 420 - i;
  return -1;
}
function score(item, query) {
  let s = scoreText(item.name, query);
  if (item.kw && item.kw.split(' ').some((w) => w && w.startsWith(query))) s = Math.max(s, 380);
  if (s < 0) return -1;
  return s + Math.min(150, (usage[item.id] || 0) * 12);
}

async function compute() {
  const my = ++seq;
  const raw = q.value.trim(), query = raw.toLowerCase();
  let out = [];
  if (!query) {
    out = [
      ...wins.slice(0, 4).map((w) => ({ ...w, section: 'Finestre aperte' })),
      ...items.filter((i) => usage[i.id]).sort((a, b) => usage[b.id] - usage[a.id]).slice(0, 5).map((i) => ({ ...i, section: 'Usati di recente' })),
    ];
  } else {
    const value = await nova.invoke('calc', raw);
    if (my !== seq) return;
    if (value != null) out.push({ id: 'calc', kind: 'calc', name: value.toLocaleString('it-IT', { maximumFractionDigits: 10 }), value, sub: 'Invio per copiare', section: 'Calcolatrice' });
    const w = wins.map((x) => ({ ...x, _s: Math.max(scoreText(x.name, query), x.owner ? scoreText(x.owner, query) : -1) + 60 })).filter((x) => x._s > 59);
    const a = items.map((x) => ({ ...x, _s: score(x, query) })).filter((x) => x._s >= 0);
    const best = [...w, ...a].sort((x, y) => y._s - x._s).slice(0, 7);
    best.forEach((r, i) => { r.section = i === 0 ? 'Risultato migliore' : 'Altri risultati'; });
    out.push(...best);
    out.push({ id: 'web', kind: 'web', name: 'Cerca «' + raw + '» sul web', query: raw, sub: 'Google', section: 'Web' });
  }
  results = out;
  sel = 0;
  draw();
}

function rowIcon(r) {
  const ri = document.createElement('div');
  ri.className = 'ri';
  const key = r.kind === 'window' || r.kind === 'app' ? r.id : null;
  if (key && icons.get(key)) {
    const img = document.createElement('img');
    img.src = icons.get(key);
    ri.appendChild(img);
    return ri;
  }
  if (GLYPH[r.kind]) { ri.className += ' glyph ' + r.kind; ri.innerHTML = GLYPH[r.kind]; }
  else { ri.className += ' glyph letter'; ri.textContent = (r.name || '?').charAt(0).toUpperCase(); }
  if (key && !icons.has(key)) {
    icons.set(key, null);
    nova.invoke('icon', key).then((url) => {
      if (!url) return;
      icons.set(key, url);
      document.querySelectorAll(`[data-key="${CSS.escape(key)}"] .ri`).forEach((el) => {
        el.className = 'ri'; el.innerHTML = ''; const img = document.createElement('img'); img.src = url; el.appendChild(img);
      });
    });
  }
  return ri;
}

function draw() {
  list.innerHTML = '';
  if (!results.length) { list.style.display = 'none'; $('count').textContent = ''; return; }
  list.style.display = '';
  const sep = document.createElement('div'); sep.className = 'sep'; list.appendChild(sep);
  list.appendChild(hl);
  let last = null, n = 0;
  results.forEach((r, i) => {
    if (r.section !== last) {
      const s = document.createElement('div'); s.className = 'sect'; s.textContent = r.section; list.appendChild(s);
      last = r.section;
    }
    const row = document.createElement('div');
    row.className = 'res' + (r.kind === 'calc' ? ' calc' : '') + (animateRows ? ' new' : '');
    row.style.setProperty('--n', n++);
    if (r.kind === 'app' || r.kind === 'window') row.dataset.key = r.id;
    row.dataset.i = i;
    const rt = document.createElement('div'); rt.className = 'rt';
    const rn = document.createElement('div'); rn.className = 'rn'; rn.textContent = r.name;
    const rs = document.createElement('div'); rs.className = 'rs'; rs.textContent = r.sub || '';
    rt.append(rn, rs);
    row.append(rowIcon(r), rt);
    if (r.kind === 'window') { const t = document.createElement('span'); t.className = 'tag open'; t.textContent = 'Aperta'; row.appendChild(t); }
    if (r.kind === 'app' && dock.includes(r.id)) { const t = document.createElement('span'); t.className = 'tag pin'; t.textContent = 'Nel dock'; row.appendChild(t); }
    row.insertAdjacentHTML('beforeend', RET);
    row.addEventListener('mousemove', () => { if (sel !== i) select(i); });
    row.addEventListener('click', () => open(r));
    list.appendChild(row);
  });
  animateRows = false;
  const c = results.filter((r) => r.kind !== 'web' && r.kind !== 'calc').length;
  $('count').textContent = q.value.trim() ? (c === 1 ? '1 risultato' : c + ' risultati') : '';
  select(sel, true);
}

function select(i, instant) {
  sel = i;
  const rows = list.querySelectorAll('.res');
  rows.forEach((r) => r.classList.toggle('sel', +r.dataset.i === sel));
  const row = rows[sel];
  if (!row) { hl.style.opacity = 0; return; }
  if (instant) hl.style.transition = 'none';
  hl.style.opacity = 1;
  hl.style.transform = `translateY(${row.offsetTop}px)`;
  hl.style.height = row.offsetHeight + 'px';
  if (instant) { hl.offsetHeight; hl.style.transition = ''; }
  row.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}

function open(r) {
  if (!r) return;
  const { section, _s, ...item } = r;
  closing = true;
  nova.send('launch', item);
}

function close() {
  if (closing) return;
  closing = true;
  document.body.classList.remove('in');
  document.body.classList.add('out');
  setTimeout(() => nova.send('hide'), 170);
}

q.addEventListener('input', () => compute());
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') close();
  else if (e.key === 'ArrowDown') { e.preventDefault(); if (results.length) select((sel + 1) % results.length); }
  else if (e.key === 'ArrowUp') { e.preventDefault(); if (results.length) select((sel - 1 + results.length) % results.length); }
  else if (e.key === 'Enter') {
    e.preventDefault();
    const r = results[sel];
    if (!r) return;
    if (e.ctrlKey && r.kind === 'app') {
      nova.send('pin', r.id);
      const k = dock.indexOf(r.id);
      if (k >= 0) dock.splice(k, 1); else dock.push(r.id);
      draw();
    } else open(r);
  }
});
// clic fuori dal pannello = chiudi
document.addEventListener('mousedown', (e) => { if (!$('panel').contains(e.target)) close(); });

nova.on('open', async (d) => {
  document.body.classList.remove('in', 'out');
  closing = false;
  items = d.items; wins = d.windows; usage = d.usage || {}; dock = d.dock || [];
  q.value = '';
  animateRows = true;
  if (d.bg) {
    const img = new Image();
    img.src = d.bg;
    try { await img.decode(); } catch { }
    bg.style.backgroundImage = `url("${d.bg}")`;
  } else bg.style.backgroundImage = '';
  await compute();
  nova.send('ready');
  requestAnimationFrame(() => requestAnimationFrame(() => {
    document.body.classList.add('in');
    q.focus();
  }));
});
nova.on('reset', () => { document.body.classList.remove('in', 'out'); closing = false; });
