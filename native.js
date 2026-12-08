'use strict';
// Chiamate dirette alle API di Windows (finestre, sfondo, tastiera) tramite koffi.
const koffi = require('koffi');

const user32 = koffi.load('user32.dll');
const kernel32 = koffi.load('kernel32.dll');
const dwmapi = koffi.load('dwmapi.dll');

const EnumWindowsProc = koffi.proto('bool __stdcall EnumWindowsProc(intptr_t hwnd, intptr_t lparam)');

const EnumWindows = user32.func('bool __stdcall EnumWindows(EnumWindowsProc *cb, intptr_t lp)');
const IsWindowVisible = user32.func('bool __stdcall IsWindowVisible(intptr_t h)');
const GetWindowTextLengthW = user32.func('int __stdcall GetWindowTextLengthW(intptr_t h)');
const GetWindowTextW = user32.func('int __stdcall GetWindowTextW(intptr_t h, void *buf, int n)');
const GetWindow = user32.func('intptr_t __stdcall GetWindow(intptr_t h, uint32_t cmd)');
const GetWindowLongPtrW = user32.func('intptr_t __stdcall GetWindowLongPtrW(intptr_t h, int idx)');
const SetWindowLongPtrW = user32.func('intptr_t __stdcall SetWindowLongPtrW(intptr_t h, int idx, intptr_t v)');
const SetWindowPos = user32.func('bool __stdcall SetWindowPos(intptr_t h, intptr_t after, int x, int y, int cx, int cy, uint32_t flags)');
const FindWindowW = user32.func('intptr_t __stdcall FindWindowW(str16 cls, str16 name)');
const GetWindowThreadProcessId = user32.func('uint32_t __stdcall GetWindowThreadProcessId(intptr_t h, _Out_ uint32_t *pid)');
const IsIconic = user32.func('bool __stdcall IsIconic(intptr_t h)');
const ShowWindow = user32.func('bool __stdcall ShowWindow(intptr_t h, int cmd)');
const SetForegroundWindow = user32.func('bool __stdcall SetForegroundWindow(intptr_t h)');
const keybd_event = user32.func('void __stdcall keybd_event(uint8_t vk, uint8_t scan, uint32_t flags, uintptr_t extra)');
const SystemParametersInfoW = user32.func('bool __stdcall SystemParametersInfoW(uint32_t action, uint32_t param, void *pv, uint32_t winini)');

const OpenProcess = kernel32.func('intptr_t __stdcall OpenProcess(uint32_t access, bool inherit, uint32_t pid)');
const QueryFullProcessImageNameW = kernel32.func('bool __stdcall QueryFullProcessImageNameW(intptr_t h, uint32_t flags, void *buf, _Inout_ uint32_t *size)');
const CloseHandle = kernel32.func('bool __stdcall CloseHandle(intptr_t h)');

const DwmGetWindowAttribute = dwmapi.func('int __stdcall DwmGetWindowAttribute(intptr_t h, uint32_t attr, void *pv, uint32_t cb)');

const GW_OWNER = 4;
const GWL_EXSTYLE = -20;
const GWLP_HWNDPARENT = -8;
const WS_EX_TOOLWINDOW = 0x80;
const DWMWA_CLOAKED = 14;
const HWND_BOTTOM = 1;
const SWP_NOSIZE = 0x1, SWP_NOMOVE = 0x2, SWP_NOACTIVATE = 0x10;

function hwndOf(win) {
  const b = win.getNativeWindowHandle();
  return Number(b.length >= 8 ? b.readBigUInt64LE(0) : b.readUInt32LE(0));
}

function exePath(pid) {
  const h = OpenProcess(0x1000, false, pid); // PROCESS_QUERY_LIMITED_INFORMATION
  if (!h) return '';
  try {
    const buf = Buffer.alloc(2080);
    const size = [1040];
    if (!QueryFullProcessImageNameW(h, 0, buf, size)) return '';
    return buf.toString('utf16le', 0, size[0] * 2);
  } finally {
    CloseHandle(h);
  }
}

// Elenco delle finestre "vere" (come in Alt+Tab).
function listWindows(excludePid) {
  const out = [];
  const exeCache = new Map();
  const cb = koffi.register((h) => {
    try {
      if (!IsWindowVisible(h)) return true;
      const len = GetWindowTextLengthW(h);
      if (len === 0) return true;
      if (GetWindow(h, GW_OWNER)) return true;
      if (Number(GetWindowLongPtrW(h, GWL_EXSTYLE)) & WS_EX_TOOLWINDOW) return true;
      const cloak = Buffer.alloc(4);
      DwmGetWindowAttribute(h, DWMWA_CLOAKED, cloak, 4);
      if (cloak.readUInt32LE(0)) return true;
      const pid = [0];
      GetWindowThreadProcessId(h, pid);
      if (pid[0] === excludePid) return true;
      const buf = Buffer.alloc((len + 1) * 2);
      const n = GetWindowTextW(h, buf, len + 1);
      const title = buf.toString('utf16le', 0, n * 2);
      if (!title || title === 'Program Manager') return true;
      if (!exeCache.has(pid[0])) exeCache.set(pid[0], exePath(pid[0]));
      out.push({ hwnd: Number(h), title, pid: pid[0], exe: exeCache.get(pid[0]), min: !!IsIconic(h) });
    } catch (e) { /* finestra sparita nel frattempo */ }
    return true;
  }, koffi.pointer(EnumWindowsProc));
  try { EnumWindows(cb, 0); } finally { koffi.unregister(cb); }
  return out;
}

function focusWindow(hwnd) {
  if (IsIconic(hwnd)) ShowWindow(hwnd, 9); // SW_RESTORE
  // Piccolo trucco: un tocco di Alt permette di portare in primo piano un'altra finestra.
  keybd_event(0x12, 0, 0, 0);
  keybd_event(0x12, 0, 2, 0);
  SetForegroundWindow(hwnd);
}

const GetForegroundWindow = user32.func('intptr_t __stdcall GetForegroundWindow()');
function foreground() { return Number(GetForegroundWindow()); }
function minimize(hwnd) { ShowWindow(hwnd, 6); } // SW_MINIMIZE
function isMinimized(hwnd) { return !!IsIconic(hwnd); }

// "Incolla" la finestra dei widget al desktop: resta sotto le altre e sopravvive a Win+D.
function pinToDesktop(hwnd) {
  const progman = FindWindowW('Progman', null);
  if (progman) SetWindowLongPtrW(hwnd, GWLP_HWNDPARENT, progman);
  toBottom(hwnd);
}

function toBottom(hwnd) {
  SetWindowPos(hwnd, HWND_BOTTOM, 0, 0, 0, 0, SWP_NOSIZE | SWP_NOMOVE | SWP_NOACTIVATE);
}

function pressWinV() {
  keybd_event(0x5B, 0, 0, 0);
  keybd_event(0x56, 0, 0, 0);
  keybd_event(0x56, 0, 2, 0);
  keybd_event(0x5B, 0, 2, 0);
}

function getWallpaper() {
  const buf = Buffer.alloc(1040);
  SystemParametersInfoW(0x73, 520, buf, 0); // SPI_GETDESKWALLPAPER
  const s = buf.toString('utf16le');
  const end = s.indexOf('\0');
  return end >= 0 ? s.slice(0, end) : s;
}

function setWallpaper(file) {
  const buf = Buffer.from(file + '\0', 'utf16le');
  return SystemParametersInfoW(20, 0, buf, 3); // SPI_SETDESKWALLPAPER, salva + notifica
}

// ---------- cattura veloce di una zona dello schermo (GDI) ----------
const gdi32 = koffi.load('gdi32.dll');
const GetDC = user32.func('intptr_t __stdcall GetDC(intptr_t h)');
const ReleaseDC = user32.func('int __stdcall ReleaseDC(intptr_t h, intptr_t dc)');
const CreateCompatibleDC = gdi32.func('intptr_t __stdcall CreateCompatibleDC(intptr_t dc)');
const CreateCompatibleBitmap = gdi32.func('intptr_t __stdcall CreateCompatibleBitmap(intptr_t dc, int w, int h)');
const SelectObject = gdi32.func('intptr_t __stdcall SelectObject(intptr_t dc, intptr_t obj)');
const BitBlt = gdi32.func('bool __stdcall BitBlt(intptr_t dst, int x, int y, int w, int h, intptr_t src, int sx, int sy, uint32_t rop)');
const StretchBlt = gdi32.func('bool __stdcall StretchBlt(intptr_t dst, int x, int y, int w, int h, intptr_t src, int sx, int sy, int sw, int sh, uint32_t rop)');
const SetStretchBltMode = gdi32.func('int __stdcall SetStretchBltMode(intptr_t dc, int mode)');
const GetDIBits = gdi32.func('int __stdcall GetDIBits(intptr_t dc, intptr_t bm, uint32_t start, uint32_t lines, void *bits, void *bmi, uint32_t usage)');
const DeleteObject = gdi32.func('bool __stdcall DeleteObject(intptr_t obj)');
const DeleteDC = gdi32.func('bool __stdcall DeleteDC(intptr_t dc)');

// Restituisce i pixel BGRA (già rimpiccioliti di "scale") della zona richiesta, in pixel fisici.
function captureRect(x, y, w, h, scale = 3) {
  const ow = Math.max(1, Math.round(w / scale)), oh = Math.max(1, Math.round(h / scale));
  const screenDC = GetDC(0);
  const memDC = CreateCompatibleDC(screenDC);
  const bmp = CreateCompatibleBitmap(screenDC, ow, oh);
  const old = SelectObject(memDC, bmp);
  try {
    SetStretchBltMode(memDC, 4); // HALFTONE: rimpicciolisce bene
    StretchBlt(memDC, 0, 0, ow, oh, screenDC, x, y, w, h, 0x00CC0020);
    const bmi = Buffer.alloc(64);
    bmi.writeUInt32LE(40, 0); bmi.writeInt32LE(ow, 4); bmi.writeInt32LE(-oh, 8);
    bmi.writeUInt16LE(1, 12); bmi.writeUInt16LE(32, 14); bmi.writeUInt32LE(0, 16);
    const bits = Buffer.alloc(ow * oh * 4);
    GetDIBits(memDC, bmp, 0, oh, bits, bmi, 0);
    for (let i = 3; i < bits.length; i += 4) bits[i] = 255; // GDI lascia l'alfa a 0
    return { width: ow, height: oh, bits };
  } finally {
    SelectObject(memDC, old);
    DeleteObject(bmp);
    DeleteDC(memDC);
    ReleaseDC(0, screenDC);
  }
}

module.exports = {
  captureRect, foreground, minimize, isMinimized, hwndOf, listWindows, focusWindow, pinToDesktop, toBottom, pressWinV, getWallpaper, setWallpaper };
