'use strict';
const { app, BrowserWindow, globalShortcut, ipcMain, screen, shell, Tray, Menu, nativeImage, clipboard, Notification, desktopCapturer } = require('electron');
const path = require('path');
const { pathToFileURL } = require('url');
const fs = require('fs');
const os = require('os');
const { spawn, execFile } = require('child_process');

app.setAppUserModelId('Nova');
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) app.quit();

const native = require('./native');
const { SETTINGS, COMMANDS } = require('./catalog');

let widgets = null, launcher = null, tray = null, helper = null;
let apps = [];                 // indice delle app
const appById = new Map();
let lastWindows = [];
let lastMedia = null;
// Ultima finestra davanti che non è di Nova: serve al dock per sapere se un'app "era già davanti" prima del clic.
let lastForeground = 0;
function trackForeground() {
  const fg = native.foreground();
  if (!fg) return;
  const own = [widgets, launcher].filter((w) => w && !w.isDestroyed()).map((w) => native.hwndOf(w));
  if (!own.includes(fg)) lastForeground = fg;
}
const iconCache = new Map();

// ---------- configurazione ----------
const userDir = () => app.getPath('userData');
const cfgPath = () => path.join(userDir(), 'config.json');
let cfg = {
  hotkey: 'Control+Space',
  showWidgets: true,
  widgetsPos: null,
  dock: null,                  // null = da scegliere al primo avvio
  usage: {},
  autostart: true,
  wallpaper: { applied: false, previous: '' },
};
function loadCfg() { try { cfg = { ...cfg, ...JSON.parse(fs.readFileSync(cfgPath(), 'utf8').replace(/^﻿/, '')) }; } catch { } }
function saveCfg() { try { fs.writeFileSync(cfgPath(), JSON.stringify(cfg, null, 2)); } catch { } }

// ---------- PowerShell ----------
function ps(command) {
  return new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command',
      '[Console]::OutputEncoding=[Text.Encoding]::UTF8; ' + command],
      { windowsHide: true, maxBuffer: 32 * 1024 * 1024, timeout: 120000 },
      (err, out) => resolve(err ? '' : out));
  });
}
async function psJson(command) {
  const out = (await ps(command)).trim();
  if (!out) return null;
  try { return JSON.parse(out); } catch { return null; }
}

// ---------- indice delle app ----------
const indexPath = () => path.join(userDir(), 'apps.json');
const SKIP = /(uninstall|disinstall|rimuovi|readme|leggimi|release notes|website|sito web|^help|manual|documentation|license|licenza)/i;

function walk(dir, out) {
  let ents;
  try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of ents) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.(lnk|url)$/i.test(e.name)) out.push(p);
  }
}

const LOGO_SCRIPT = `
$out=@{}
foreach($p in Get-AppxPackage){ try{
  $loc=$p.InstallLocation; if(-not $loc){continue}
  [xml]$x=Get-Content (Join-Path $loc 'AppxManifest.xml') -Raw
  foreach($a in $x.Package.Applications.Application){
    $ve=$a.VisualElements; $logo=$ve.Square44x44Logo; if(-not $logo){$logo=$ve.Logo}; if(-not $logo){continue}
    $base=Join-Path $loc $logo; $dir=Split-Path $base
    $stem=[IO.Path]::GetFileNameWithoutExtension($base); $ext=[IO.Path]::GetExtension($base)
    $c=@(Get-ChildItem -Path $dir -Filter "$stem*$ext" -ErrorAction SilentlyContinue)
    $pick=$c | ? { $_.Name -match 'targetsize-48_altform-unplated\\.' } | select -First 1
    if(-not $pick){ $pick=$c | ? { $_.Name -match 'targetsize-(48|64|32)(_altform-unplated)?\\.' } | select -First 1 }
    if(-not $pick){ $pick=$c | ? { $_.Name -match 'scale-(200|150|100)\\.' } | select -First 1 }
    if(-not $pick){ $pick=$c | select -First 1 }
    if($pick){ $out[$p.PackageFamilyName+'!'+$a.Id]=$pick.FullName }
  } } catch {} }
$out | ConvertTo-Json -Compress`;

function setApps(list) {
  apps = list;
  appById.clear();
  for (const a of apps) appById.set(a.id, a);
}

async function buildIndex() {
  const dirs = [
    path.join(process.env.ProgramData || 'C:\\ProgramData', 'Microsoft\\Windows\\Start Menu\\Programs'),
    path.join(process.env.APPDATA, 'Microsoft\\Windows\\Start Menu\\Programs'),
  ];
  const files = [];
  dirs.forEach((d) => walk(d, files));
  const map = new Map();
  for (const f of files) {
    const name = path.basename(f).replace(/\.(lnk|url)$/i, '');
    if (SKIP.test(name)) continue;
    let target = '', args = '';
    if (/\.lnk$/i.test(f)) {
      try { const l = shell.readShortcutLink(f); target = l.target || ''; args = l.args || ''; } catch { }
    }
    const key = name.toLowerCase();
    if (!map.has(key)) map.set(key, { id: 'lnk:' + f, name, kind: 'app', path: f, target, args, sub: 'App' });
  }
  const [start, logos] = await Promise.all([
    psJson('Get-StartApps | Select-Object Name,AppID | ConvertTo-Json -Compress'),
    psJson(LOGO_SCRIPT),
  ]);
  for (const a of [].concat(start || [])) {
    if (!a || !a.AppID || !a.Name || !a.AppID.includes('!')) continue;
    const key = a.Name.toLowerCase();
    if (map.has(key) || SKIP.test(a.Name)) continue;
    map.set(key, { id: 'uwp:' + a.AppID, name: a.Name, kind: 'app', appId: a.AppID, logo: (logos || {})[a.AppID] || '', sub: 'App di Windows' });
  }
  setApps([...map.values()].sort((a, b) => a.name.localeCompare(b.name)));
  try { fs.writeFileSync(indexPath(), JSON.stringify(apps)); } catch { }
  if (!cfg.dock) chooseDefaultDock();
  pushDock();
}

function findApp(...names) {
  for (const n of names) {
    const low = n.toLowerCase();
    const hit = apps.find((a) => a.name.toLowerCase() === low) || apps.find((a) => a.name.toLowerCase().startsWith(low));
    if (hit) return hit;
  }
  return null;
}

function chooseDefaultDock() {
  const wanted = [
    ['Visual Studio Code'], ['Google Chrome', 'Chrome', 'Microsoft Edge', 'Firefox', 'Brave'],
    ['Terminal', 'Windows PowerShell'], ['Claude'], ['ChatGPT'], ['Spotify'], ['Esplora file', 'File Explorer'],
  ];
  const dock = [];
  for (const group of wanted) {
    const a = findApp(...group);
    if (a && !dock.includes(a.id)) dock.push(a.id);
    if (dock.length >= 6) break;
  }
  cfg.dock = dock;
  saveCfg();
}

// ---------- icone ----------
async function fileIcon(p) {
  const key = 'file:' + p.toLowerCase();
  if (iconCache.has(key)) return iconCache.get(key);
  let url = null;
  try { url = (await app.getFileIcon(p, { size: 'large' })).toDataURL(); } catch { }
  iconCache.set(key, url);
  return url;
}

async function iconFor(id) {
  if (iconCache.has(id)) return iconCache.get(id);
  let url = null;
  try {
    if (id.startsWith('lnk:')) {
      const a = appById.get(id);
      if (a) {
        const useTarget = a.target && /\.exe$/i.test(a.target) && !/update\.exe$/i.test(a.target) && fs.existsSync(a.target);
        const isExplorer = !a.target && /^(file explorer|esplora file)$/i.test(a.name);
        url = await fileIcon(isExplorer ? path.join(process.env.SystemRoot || 'C:\\Windows', 'explorer.exe') : useTarget ? a.target : a.path);
      }
    } else if (id.startsWith('uwp:')) {
      const a = appById.get(id);
      if (a && a.logo && fs.existsSync(a.logo)) url = 'data:image/png;base64,' + fs.readFileSync(a.logo).toString('base64');
    } else if (id.startsWith('win:')) {
      const w = lastWindows.find((x) => 'win:' + x.hwnd === id);
      if (w) {
        const owner = appForWindow(w);
        if (owner) url = await iconFor(owner.id);
        if (!url && w.exe && !/applicationframehost/i.test(w.exe)) url = await fileIcon(w.exe);
      }
    }
  } catch { }
  if (url) iconCache.set(id, url);
  return url;
}

// ---------- finestre aperte ----------
const stem = (p) => path.basename(p || '', path.extname(p || '')).toLowerCase();
const squash = (s) => (s || '').toLowerCase().replace(/[^a-z0-9]/g, '');

function appMatchesExe(a, exe) {
  if (!exe) return false;
  const e = exe.toLowerCase();
  if (a.target && a.target.toLowerCase() === e) return true;
  const s = stem(exe);
  if (a.args && a.args.toLowerCase().includes(s + '.exe')) return true;
  if (s && squash(a.name) === squash(s)) return true;
  if (a.target && stem(a.target) === s && s !== 'update' && s !== 'explorer') return true;
  return false;
}

function appForWindow(w) {
  if (/applicationframehost/i.test(w.exe || '')) {
    return apps.find((a) => a.kind === 'app' && w.title.toLowerCase().includes(a.name.toLowerCase())) || null;
  }
  return apps.find((a) => appMatchesExe(a, w.exe)) || null;
}

function refreshWindows() {
  try { lastWindows = native.listWindows(process.pid); } catch { lastWindows = []; }
  return lastWindows;
}

function windowItems() {
  return lastWindows.map((w) => {
    const owner = appForWindow(w);
    return {
      id: 'win:' + w.hwnd, kind: 'window', hwnd: w.hwnd, name: w.title,
      sub: (owner ? owner.name : stem(w.exe) || 'Finestra') + (w.min ? ' · ridotta a icona' : ''),
      owner: owner ? owner.name : '',
    };
  });
}

// ---------- dock ----------
async function dockPayload() {
  const out = [];
  for (const id of cfg.dock || []) {
    const a = appById.get(id);
    if (!a) continue;
    const running = lastWindows.some((w) => (appForWindow(w) || {}).id === id);
    out.push({ id, name: a.name, icon: await iconFor(id), running });
  }
  return out;
}
async function pushDock() {
  if (widgets && !widgets.isDestroyed()) widgets.webContents.send('dock', await dockPayload());
}

// ---------- avvio di app, impostazioni, comandi ----------
function launchApp(a) {
  if (a.appId) spawn('explorer.exe', ['shell:AppsFolder\\' + a.appId], { detached: true, stdio: 'ignore' }).unref();
  else shell.openPath(a.path);
}

function runCommand(cmd) {
  switch (cmd) {
    case 'lock': spawn('rundll32.exe', ['user32.dll,LockWorkStation'], { detached: true, stdio: 'ignore' }).unref(); break;
    case 'clipboard': setTimeout(() => native.pressWinV(), 120); break;
    case 'snip': shell.openExternal('ms-screenclip:'); break;
    case 'terminal': {
      const p = spawn('wt.exe', [], { detached: true, stdio: 'ignore', shell: false });
      p.on('error', () => spawn('powershell.exe', [], { detached: true, stdio: 'ignore' }).unref());
      p.unref();
      break;
    }
    case 'explorer': spawn('explorer.exe', [], { detached: true, stdio: 'ignore' }).unref(); break;
    case 'recycle': spawn('explorer.exe', ['shell:RecycleBinFolder'], { detached: true, stdio: 'ignore' }).unref(); break;
    case 'taskmgr': spawn('taskmgr.exe', [], { detached: true, stdio: 'ignore' }).unref(); break;
    case 'control': spawn('control.exe', [], { detached: true, stdio: 'ignore' }).unref(); break;
    case 'downloads': shell.openPath(app.getPath('downloads')); break;
    case 'documents': shell.openPath(app.getPath('documents')); break;
    case 'desktop': shell.openPath(app.getPath('desktop')); break;
    case 'toggle-widgets': toggleWidgets(); break;
    case 'reindex': buildIndex(); break;
  }
}

function launch(item) {
  if (!item) return;
  cfg.usage[item.id] = (cfg.usage[item.id] || 0) + 1;
  saveCfg();
  switch (item.kind) {
    case 'window': native.focusWindow(item.hwnd); break;
    case 'app': {
      const a = appById.get(item.id);
      if (a) {
        if (item.fromDock) {
          // Dock come la barra delle applicazioni:
          // già davanti -> la riduco a icona; aperta ma dietro o ridotta -> la porto davanti; chiusa -> la apro.
          refreshWindows();
          const mine = lastWindows.filter((x) => (appForWindow(x) || {}).id === a.id);
          if (!mine.length) { launchApp(a); break; }
          const front = mine.find((x) => x.hwnd === lastForeground && !native.isMinimized(x.hwnd));
          if (front) { mine.forEach((x) => native.minimize(x.hwnd)); lastForeground = 0; }
          else native.focusWindow((mine.find((x) => !x.min) || mine[0]).hwnd);
        } else launchApp(a);
      }
      break;
    }
    case 'setting': shell.openExternal(item.uri); break;
    case 'command': runCommand(item.cmd); break;
    case 'web': shell.openExternal('https://www.google.com/search?q=' + encodeURIComponent(item.query)); break;
    case 'calc': clipboard.writeText(String(item.value)); break;
  }
  if (launcher && launcher.isVisible()) hideLauncher();
}

// ---------- calcolatrice ----------
function calc(s) {
  if (typeof s !== 'string' || s.length > 120) return null;
  if (!/^[\d\s+\-*/().,%^x×÷:]+$/i.test(s) || !/\d/.test(s) || !/[+\-*/^%x×÷:]/i.test(s)) return null;
  const expr = s.replace(/,/g, '.').replace(/[x×]/gi, '*').replace(/[÷:]/g, '/').replace(/\^/g, '**');
  try {
    const v = Function('"use strict"; return (' + expr + ');')();
    if (typeof v === 'number' && isFinite(v)) return Math.round(v * 1e10) / 1e10;
  } catch { }
  return null;
}

// ---------- statistiche di sistema ----------
let prevCpu = os.cpus();
function cpuPct() {
  const cur = os.cpus();
  let idle = 0, total = 0;
  cur.forEach((c, i) => {
    const p = (prevCpu[i] || c).times, t = c.times;
    const tot = (t.user - p.user) + (t.nice - p.nice) + (t.sys - p.sys) + (t.irq - p.irq) + (t.idle - p.idle);
    total += tot; idle += t.idle - p.idle;
  });
  prevCpu = cur;
  return total > 0 ? Math.round(100 * (1 - idle / total)) : 0;
}
let gpu = { util: null, temp: null };
function pollGpu() {
  execFile('nvidia-smi', ['--query-gpu=utilization.gpu,temperature.gpu', '--format=csv,noheader,nounits'],
    { windowsHide: true, timeout: 4000 }, (err, out) => {
      if (err || !out) { gpu = { util: null, temp: null }; return; }
      const [u, t] = out.trim().split(/\r?\n/)[0].split(',').map((s) => parseFloat(s));
      gpu = { util: isNaN(u) ? null : u, temp: isNaN(t) ? null : t };
    });
}
let net = { down: 0, up: 0 };
function stats() {
  const total = os.totalmem(), free = os.freemem();
  let disk = null, diskFree = 0;
  try {
    const s = fs.statfsSync(process.env.SystemDrive ? process.env.SystemDrive + '\\' : 'C:\\');
    disk = Math.round(100 * (1 - s.bavail / s.blocks));
    diskFree = s.bavail * s.bsize;
  } catch { }
  return {
    cpu: cpuPct(), gpu: gpu.util, gpuTemp: gpu.temp,
    ram: Math.round(100 * (1 - free / total)), ramUsed: total - free, ramTotal: total,
    disk, diskFree, net,
  };
}

// ---------- helper (musica, volume, rete) ----------
function startHelper() {
  helper = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'helper.ps1')],
    { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
  let buf = '';
  helper.stdout.setEncoding('utf8');
  helper.stdout.on('data', (chunk) => {
    buf += chunk;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line) continue;
      let msg;
      try { msg = JSON.parse(line); } catch { continue; }
      if (msg.type === 'media') lastMedia = { ...msg, art: !!msg.art };
      if (msg.type === 'net') net = { down: msg.down, up: msg.up };
      else if (widgets && !widgets.isDestroyed()) widgets.webContents.send(msg.type, msg);
    }
  });
  helper.on('exit', () => { helper = null; if (!app.isQuitting) setTimeout(startHelper, 3000); });
}
function helperSend(cmd) {
  if (helper && helper.stdin.writable) helper.stdin.write(cmd + '\n');
}

// ---------- finestra widget ----------
const WIDGET_W = 472;
// A destra ma lasciando libera la colonna di icone sul bordo dello schermo.
function defaultWidgetPos(h) {
  const d = screen.getPrimaryDisplay().workArea;
  return { x: d.x + Math.round((d.width - WIDGET_W) / 2), y: d.y + Math.max(20, Math.round((d.height - (h || 640)) / 2)) };
}

// Dice ai widget dove si trovano rispetto allo schermo e qual è lo sfondo,
// così il vetro sfocato combacia con il desktop.
function sendGeom() {
  if (!widgets || widgets.isDestroyed()) return;
  const [x, y] = widgets.getPosition();
  const d = screen.getDisplayMatching(widgets.getBounds()).bounds;
  let wall = '';
  try { const p = native.getWallpaper(); if (p && fs.existsSync(p)) wall = pathToFileURL(p).href + '?v=' + fs.statSync(p).mtimeMs; } catch { }
  widgets.webContents.send('geom', { winX: x, winY: y, scrX: d.x, scrY: d.y, scrW: d.width, scrH: d.height, wall });
}
function posVisible(p) {
  return screen.getAllDisplays().some((d) => {
    const b = d.workArea;
    return p.x >= b.x - 100 && p.x < b.x + b.width - 100 && p.y >= b.y - 50 && p.y < b.y + b.height - 100;
  });
}

function createWidgets() {
  const pos = cfg.widgetsPos && posVisible(cfg.widgetsPos) ? cfg.widgetsPos : defaultWidgetPos();
  widgets = new BrowserWindow({
    x: pos.x, y: pos.y, width: WIDGET_W, height: 640,
    frame: false, transparent: true, resizable: false, maximizable: false, minimizable: false,
    skipTaskbar: true, focusable: true, hasShadow: false, show: false,
    backgroundColor: '#00000000', title: 'Nova widget',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), backgroundThrottling: false },
  });
  widgets.loadFile(path.join(__dirname, 'ui', 'widgets.html'));
  widgets.once('ready-to-show', () => {
    if (cfg.showWidgets) widgets.showInactive();
    native.pinToDesktop(native.hwndOf(widgets));
    pushDock();
    sendGeom();
  });
  widgets.webContents.on('did-finish-load', sendGeom);
  widgets.on('move', sendGeom);
  // Dopo un clic sui widget, appena passi a un'altra finestra tornano dietro a tutto.
  widgets.on('blur', () => native.toBottom(native.hwndOf(widgets)));
  widgets.on('moved', () => {
    sendGeom();
    const [x, y] = widgets.getPosition();
    cfg.widgetsPos = { x, y };
    saveCfg();
    native.toBottom(native.hwndOf(widgets));
  });
}

function toggleWidgets(force) {
  if (!widgets) return;
  const show = typeof force === 'boolean' ? force : !widgets.isVisible();
  if (show) { widgets.showInactive(); native.toBottom(native.hwndOf(widgets)); } else widgets.hide();
  cfg.showWidgets = show;
  saveCfg();
  buildTrayMenu();
}

// ---------- finestra launcher ----------
// La ricerca copre tutto lo schermo: sotto c'è una foto dello schermo, sfocata.
let launcherOpening = false, snapMode = false;
function createLauncher() {
  launcher = new BrowserWindow({
    width: 800, height: 600, frame: false, transparent: true, resizable: false, movable: false,
    maximizable: false, minimizable: false, skipTaskbar: true, alwaysOnTop: true, show: false,
    hasShadow: false, backgroundColor: '#00000000', title: 'Nova', roundedCorners: false,
    webPreferences: { preload: path.join(__dirname, 'preload.js') },
  });
  launcher.setAlwaysOnTop(true, 'screen-saver');
  launcher.loadFile(path.join(__dirname, 'ui', 'launcher.html'));
  launcher.on('blur', () => { if (launcher.isVisible() && !snapMode) hideLauncher(); });
}

function hideLauncher() {
  if (!launcher) return;
  launcher.hide();
  launcher.webContents.send('reset');
}

async function captureDisplay(d) {
  try {
    const s = d.scaleFactor, b = d.bounds;
    const shot = native.captureRect(Math.round(b.x * s), Math.round(b.y * s), Math.round(b.width * s), Math.round(b.height * s), 3);
    const img = nativeImage.createFromBitmap(shot.bits, { width: shot.width, height: shot.height });
    return 'data:image/jpeg;base64,' + img.toJPEG(80).toString('base64');
  } catch { }
  try {
    const sources = await desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: { width: Math.round(d.size.width / 2), height: Math.round(d.size.height / 2) },
    });
    const src = sources.find((s) => s.display_id === String(d.id)) || sources[0];
    return src ? 'data:image/jpeg;base64,' + src.thumbnail.toJPEG(72).toString('base64') : '';
  } catch { return ''; }
}

async function openLauncher() {
  if (!launcher || launcherOpening) return;
  if (launcher.isVisible()) { hideLauncher(); return; }
  launcherOpening = true;
  const d = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  const bg = await captureDisplay(d);
  launcher.setBounds(d.bounds);
  refreshWindows();
  launcher.webContents.send('open', {
    bg,
    items: [
      ...apps.map(({ id, name, kind, sub }) => ({ id, name, kind, sub })),
      ...SETTINGS.map((s) => ({ ...s, kind: 'setting', sub: 'Impostazioni' })),
      ...COMMANDS.map((c) => ({ ...c, kind: 'command', sub: c.sub || 'Comando' })),
    ],
    windows: windowItems(),
    usage: cfg.usage,
    dock: cfg.dock || [],
  });
  setTimeout(() => { launcherOpening = false; }, 1500);
}
// La pagina avvisa quando la foto sfocata è pronta: solo allora mostro la finestra (niente lampi).
ipcMain.on('ready', () => {
  launcherOpening = false;
  if (snapMode) { launcher.showInactive(); return; }
  launcher.show();
  launcher.focus();
});

// ---------- sfondo ----------
async function makeWallpaper() {
  const d = screen.getPrimaryDisplay();
  const W = Math.round(d.size.width * d.scaleFactor), H = Math.round(d.size.height * d.scaleFactor);
  const out = path.join(userDir(), 'nova-wallpaper.png');
  const w = new BrowserWindow({ width: W, height: H, show: false, frame: false, useContentSize: true, webPreferences: { offscreen: true } });
  await w.loadFile(path.join(__dirname, 'ui', 'wallpaper.html'));
  await new Promise((r) => setTimeout(r, 600));
  const img = await w.webContents.capturePage();
  fs.writeFileSync(out, img.toPNG());
  w.destroy();
  return out;
}

function regSet(name, value) {
  return new Promise((r) => execFile('reg.exe', ['add', 'HKCU\\Control Panel\\Desktop', '/v', name, '/t', 'REG_SZ', '/d', value, '/f'], { windowsHide: true }, () => r()));
}

async function applyNovaWallpaper() {
  if (!cfg.wallpaper.applied) {
    let prev = native.getWallpaper();
    if (!prev) {
      const out = await ps("(Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Wallpapers').BackgroundHistoryPath0");
      prev = out.trim();
    }
    cfg.wallpaper.previous = prev;
  }
  const file = await makeWallpaper();
  await regSet('WallpaperStyle', '10');
  await regSet('TileWallpaper', '0');
  native.setWallpaper(file);
  cfg.wallpaper.applied = true;
  saveCfg();
  buildTrayMenu();
  sendGeom();
}

function restoreWallpaper() {
  if (cfg.wallpaper.previous && fs.existsSync(cfg.wallpaper.previous)) native.setWallpaper(cfg.wallpaper.previous);
  else native.setWallpaper('');
  cfg.wallpaper.applied = false;
  saveCfg();
  buildTrayMenu();
  sendGeom();
}

// ---------- avvio automatico ----------
function applyAutostart() {
  const opts = app.isPackaged
    ? { openAtLogin: cfg.autostart }
    : { openAtLogin: cfg.autostart, path: process.execPath, args: [path.resolve(__dirname)] };
  app.setLoginItemSettings(opts);
}

// ---------- icona nell'area di notifica ----------
function trayIcon() {
  const S = 32, buf = Buffer.alloc(S * S * 4);
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const dx = x - 15.5, dy = y - 15.5, r = Math.sqrt(dx * dx + dy * dy);
    let a = 0;
    if (r <= 14.5) a = 255; else if (r < 15.5) a = Math.round(255 * (15.5 - r));
    const ring = r > 8 && r < 11;
    const i = (y * S + x) * 4;
    const [R, G, B] = ring ? [255, 79, 139] : [24, 26, 34];
    buf[i] = B; buf[i + 1] = G; buf[i + 2] = R; buf[i + 3] = a;
  }
  return nativeImage.createFromBitmap(buf, { width: S, height: S });
}

function buildTrayMenu() {
  if (!tray) return;
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Apri ricerca  (Ctrl+Spazio)', click: openLauncher },
    { label: 'Mostra widget', type: 'checkbox', checked: !!(widgets && widgets.isVisible()), click: () => toggleWidgets() },
    { label: 'Rimetti i widget al loro posto', click: () => { const p = defaultWidgetPos(widgets.getSize()[1]); widgets.setPosition(p.x, p.y); cfg.widgetsPos = null; saveCfg(); } },
    { type: 'separator' },
    cfg.wallpaper.applied
      ? { label: 'Ripristina lo sfondo di prima', click: restoreWallpaper }
      : { label: 'Usa lo sfondo di Nova', click: applyNovaWallpaper },
    { label: 'Aggiorna elenco app', click: buildIndex },
    { label: 'Avvia con Windows', type: 'checkbox', checked: cfg.autostart, click: (m) => { cfg.autostart = m.checked; saveCfg(); applyAutostart(); } },
    { type: 'separator' },
    { label: 'Esci da Nova', click: () => { app.isQuitting = true; app.quit(); } },
  ]));
}

// ---------- meteo (Open-Meteo, gratis e senza account) ----------
let lastWeather = null;
async function getJson(url) {
  const r = await fetch(url, { headers: { 'User-Agent': 'Nova-desktop-widget' }, signal: AbortSignal.timeout(10000) });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return r.json();
}
async function locate() {
  if (cfg.weather && cfg.weather.lat != null) return cfg.weather;
  // posizione approssimativa dalla connessione internet
  try {
    const j = await getJson('https://ipwho.is/?fields=success,city,latitude,longitude&lang=it');
    if (j.success !== false && j.latitude != null) return { city: j.city, lat: j.latitude, lon: j.longitude, auto: true };
  } catch { }
  const j = await getJson('http://ip-api.com/json/?fields=status,city,lat,lon&lang=it');
  if (j.status === 'success') return { city: j.city, lat: j.lat, lon: j.lon, auto: true };
  throw new Error('posizione non trovata');
}
async function updateWeather() {
  try {
    const loc = await locate();
    if (!cfg.weather) { cfg.weather = loc; saveCfg(); }
    const u = `https://api.open-meteo.com/v1/forecast?latitude=${loc.lat}&longitude=${loc.lon}` +
      '&current=temperature_2m,weather_code,is_day&hourly=temperature_2m,weather_code,is_day' +
      '&daily=temperature_2m_max,temperature_2m_min&timezone=auto&forecast_days=2';
    const j = await getJson(u);
    const now = j.current.time.slice(0, 13); // "AAAA-MM-GGTHH"
    let start = j.hourly.time.findIndex((t) => t.slice(0, 13) === now);
    if (start < 0) start = 0;
    const hours = [];
    for (let i = start + 1; i < Math.min(j.hourly.time.length, start + 6); i++) {
      hours.push({ label: j.hourly.time[i].slice(11, 13), temp: j.hourly.temperature_2m[i], code: j.hourly.weather_code[i], isDay: !!j.hourly.is_day[i] });
    }
    lastWeather = {
      city: loc.city, temp: j.current.temperature_2m, code: j.current.weather_code, isDay: !!j.current.is_day,
      max: j.daily.temperature_2m_max[0], min: j.daily.temperature_2m_min[0], hours, at: Date.now(),
    };
  } catch (e) {
    log('meteo', String(e));
    if (!lastWeather) lastWeather = { error: 'Meteo non disponibile' };
  }
  if (widgets && !widgets.isDestroyed()) widgets.webContents.send('weather', lastWeather);
}
ipcMain.on('weather-city', async (_e, name) => {
  try {
    const j = await getJson('https://geocoding-api.open-meteo.com/v1/search?count=1&language=it&name=' + encodeURIComponent(String(name).slice(0, 80)));
    const r = j.results && j.results[0];
    if (!r) { widgets.webContents.send('weather', { ...lastWeather, error: undefined, city: 'Città non trovata' }); return; }
    cfg.weather = { city: r.name, lat: r.latitude, lon: r.longitude, auto: false };
    saveCfg();
    updateWeather();
  } catch (e) { log('meteo città', String(e)); }
});

// ---------- IPC ----------
function log(...a) {
  try { fs.appendFileSync(path.join(userDir(), 'nova.log'), new Date().toISOString() + ' ' + a.map((x) => typeof x === 'string' ? x : JSON.stringify(x)).join(' ') + '\n'); } catch { }
}
ipcMain.on('log', (_e, msg) => log('[ui]', msg));
ipcMain.on('launch', (_e, item) => { log('launch', item && item.id); launch(item); });
ipcMain.on('hide', () => hideLauncher());
ipcMain.on('media', (_e, cmd) => {
  log('media', cmd, 'helper:', !!(helper && helper.stdin.writable));
  if (['toggle', 'next', 'prev', 'mute'].includes(cmd)) helperSend(cmd);
  else if (/^vol (0(\.\d+)?|1(\.0+)?)$/.test(cmd)) helperSend(cmd);
});
ipcMain.on('action', (_e, cmd) => { log('action', cmd); runCommand(cmd); });
// Clic destro su un'app del dock: piccolo menu, così non si toglie per sbaglio.
ipcMain.on('dock-menu', (_e, id) => {
  const a = appById.get(id);
  if (!a || !widgets) return;
  const i = cfg.dock.indexOf(id);
  Menu.buildFromTemplate([
    { label: a.name, enabled: false },
    { type: 'separator' },
    { label: 'Apri', click: () => launch({ id, kind: 'app', fromDock: true }) },
    { label: 'Sposta a sinistra', enabled: i > 0, click: () => { cfg.dock.splice(i, 1); cfg.dock.splice(i - 1, 0, id); saveCfg(); pushDock(); } },
    { label: 'Sposta a destra', enabled: i < cfg.dock.length - 1, click: () => { cfg.dock.splice(i, 1); cfg.dock.splice(i + 1, 0, id); saveCfg(); pushDock(); } },
    { type: 'separator' },
    { label: 'Togli dal dock', click: () => { cfg.dock = cfg.dock.filter((x) => x !== id); saveCfg(); pushDock(); } },
  ]).popup({ window: widgets });
});
ipcMain.on('pin', (_e, id) => {
  if (!appById.has(id)) return;
  const i = cfg.dock.indexOf(id);
  if (i >= 0) cfg.dock.splice(i, 1); else cfg.dock.push(id);
  saveCfg();
  pushDock();
});
ipcMain.on('resize', (e, h) => {
  const win = BrowserWindow.fromWebContents(e.sender);
  if (!win || typeof h !== 'number') return;
  const b = win.getBounds();
  win.setBounds({ x: b.x, y: b.y, width: b.width, height: Math.max(60, Math.min(1000, Math.ceil(h))) });
});
ipcMain.on('notify', (_e, text) => {
  if (Notification.isSupported()) new Notification({ title: 'Nova', body: String(text).slice(0, 200), silent: false }).show();
});
ipcMain.handle('icon', (_e, id) => iconFor(String(id)));
ipcMain.handle('calc', (_e, s) => calc(s));

// ---------- avvio ----------
async function init() {
  loadCfg();
  try { setApps(JSON.parse(fs.readFileSync(indexPath(), 'utf8'))); } catch { }

  createWidgets();
  createLauncher();

  tray = new Tray(trayIcon());
  tray.setToolTip('Nova — Ctrl+Spazio per cercare');
  tray.on('click', openLauncher);
  buildTrayMenu();

  if (!globalShortcut.register(cfg.hotkey, openLauncher)) {
    new Notification({ title: 'Nova', body: 'Ctrl+Spazio è già usato da un altro programma. Uso Alt+Q.' }).show();
    globalShortcut.register('Alt+Q', openLauncher);
  }

  applyAutostart();
  startHelper();
  pollGpu();
  setInterval(pollGpu, 2000);
  setInterval(() => { if (widgets && widgets.isVisible()) widgets.webContents.send('stats', stats()); }, 1500);
  setInterval(() => { refreshWindows(); pushDock(); }, 3000);
  setInterval(buildIndex, 15 * 60 * 1000);
  updateWeather();
  setInterval(updateWeather, 15 * 60 * 1000);
  setInterval(trackForeground, 150);
  widgets.webContents.on('did-finish-load', () => { if (lastWeather) widgets.webContents.send('weather', lastWeather); });

  if (process.env.NOVA_SNAP) setTimeout(snapshot, 16000);

  await buildIndex();
  if (!cfg.wallpaper.applied && !cfg.wallpaper.declined) {
    cfg.wallpaper.declined = true; // solo al primo avvio
    await applyNovaWallpaper();
  }
}

// Solo per prove: salva un'immagine dei widget e della ricerca senza rubare il focus.
async function snapshot() {
  const dir = process.env.NOVA_SNAP;
  fs.writeFileSync(path.join(dir, 'widgets.png'), (await widgets.webContents.capturePage()).toPNG());
  if (process.env.NOVA_SNAP_ONLY_WIDGETS) { fs.writeFileSync(path.join(dir, 'weather.json'), JSON.stringify(lastWeather)); return; }
  snapMode = true;
  const t0 = Date.now();
  await openLauncher();
  await new Promise((r) => ipcMain.once('ready', r));
  const openMs = Date.now() - t0;
  await new Promise((r) => setTimeout(r, 900));
  fs.writeFileSync(path.join(dir, 'launcher-empty.png'), (await launcher.webContents.capturePage()).toPNG());
  await launcher.webContents.executeJavaScript("q.value='spo'; q.dispatchEvent(new Event('input'))");
  await new Promise((r) => setTimeout(r, 1500));
  fs.writeFileSync(path.join(dir, 'launcher-spo.png'), (await launcher.webContents.capturePage()).toPNG());
  fs.writeFileSync(path.join(dir, 'hl.json'), await launcher.webContents.executeJavaScript(
    "JSON.stringify({sel, hl: hl.style.transform, hlTop: hl.getBoundingClientRect().top, listTop: list.getBoundingClientRect().top, rows: [...list.querySelectorAll('.res')].map(r => [r.offsetTop, r.getBoundingClientRect().top, r.offsetParent && r.offsetParent.id, r.className])})"));
  await launcher.webContents.executeJavaScript("q.value='12*7+3'; q.dispatchEvent(new Event('input'))");
  await new Promise((r) => setTimeout(r, 800));
  fs.writeFileSync(path.join(dir, 'launcher-calc.png'), (await launcher.webContents.capturePage()).toPNG());
  hideLauncher();
  snapMode = false;
  fs.writeFileSync(path.join(dir, 'windows.json'), JSON.stringify({ openMs, widgetBounds: widgets.getBounds(), media: lastMedia, windows: lastWindows, dock: await dockPayload().then((d) => d.map((x) => ({ ...x, icon: !!x.icon }))), apps: apps.length }, null, 1));
}

if (gotLock) {
  app.on('second-instance', openLauncher);
  app.on('window-all-closed', () => { /* resta attivo nell'area di notifica */ });
  app.on('will-quit', () => {
    globalShortcut.unregisterAll();
    if (helper) { try { helper.stdin.end(); helper.kill(); } catch { } }
  });
  app.whenReady().then(init);
}
