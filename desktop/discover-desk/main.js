// Discover Desk — the Newsdesk feed (~/newsdesk) in a phone-sized popup above the GNOME tray.
// Tray icon / `discover-desk --toggle` show and hide it; closing hides it.
//
// Stories open in a reader window laid over the popup (slim bar: back · title · open in browser ·
// close). Reading time is measured here — the time that window is actually focused — and handed
// to the feed page as a `nd:dwell` event when the story closes, which is more exact than the
// browser's "time away from the tab".
const { app, BaseWindow, BrowserWindow, WebContentsView, Tray, Menu, Notification, globalShortcut, shell, screen } = require('electron');
const { spawn } = require('child_process');
const net = require('net');
const path = require('path');
const fs = require('fs');
const os = require('os');

app.setName('Discover Desk');
// Matches StartupWMClass in the .desktop file.
app.commandLine.appendSwitch('class', 'discover-desk');
// XWayland, so the popup can be placed above the tray icon (Wayland forbids app-chosen positions).
app.commandLine.appendSwitch('ozone-platform', 'x11');

const HOME = process.env.NEWSDESK_URL || 'http://127.0.0.1:4600/';
const HOME_ORIGIN = new URL(HOME).origin;
// How to start Newsdesk when it isn't running: the installed `newsdesk start` (.deb), else a
// source checkout at ~/newsdesk.
const NEWSDESK_START = process.env.NEWSDESK_START
  || (fs.existsSync('/usr/bin/newsdesk') ? '/usr/bin/newsdesk' : path.join(os.homedir(), 'newsdesk', 'start.sh'));
const STATE_FILE = () => path.join(app.getPath('userData'), 'state.json');
const BAR_H = 44;
const MAX_DWELL_S = 600;

// Publishers serve their phone layout to a phone UA, which suits a 412px window.
const chromeMajor = process.versions.chrome.split('.')[0];
const MOBILE_UA = `Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chromeMajor}.0.0.0 Mobile Safari/537.36`;

let win, tray, reader = null, quitting = false;
let state = { width: 412, height: 880, alwaysOnTop: true, hideOnBlur: true };
const loadState = () => { try { Object.assign(state, JSON.parse(fs.readFileSync(STATE_FILE(), 'utf8'))); } catch {} };
const saveState = () => { try { fs.writeFileSync(STATE_FILE(), JSON.stringify(state)); } catch {} };

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', (_e, argv) => {
    if (argv.includes('--show')) show();
    else if (argv.includes('--hide')) hideAll();
    else toggle();
  });
  app.whenReady().then(start);
}

// Bottom-right of the work area = just above the tray on a bottom panel (dash-to-panel).
// The panel extension sends the icon's centre x, so the popup opens right above the icon.
let anchorX = null;
function trayBounds() {
  const wa = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
  const w = state.width, h = Math.min(state.height, wa.height - 16);
  const right = wa.x + wa.width - w - 8;
  const x = anchorX == null ? right : Math.max(wa.x + 8, Math.min(right, Math.round(anchorX - w / 2)));
  return { x, y: wa.y + wa.height - h - 8, width: w, height: h };
}

let lastHide = 0;
function show() {
  if (!win) return;
  if (reader) { reader.win.setBounds(trayBounds()); layoutReader(); reader.win.show(); reader.win.focus(); return; }
  win.setBounds(trayBounds());
  win.show();
  win.setSkipTaskbar(true);
  win.focus();
}
function hideAll() {
  if (reader) closeReader();
  if (win && win.isVisible()) { win.hide(); lastHide = Date.now(); }
}
function toggle() {
  if (!win) return;
  const visible = (reader && reader.win.isVisible()) || win.isVisible();
  // Clicking the tray icon blurs the popup first (hide-on-blur), then fires click:
  // a click right after that hide means "close", not "reopen".
  if (visible) hideAll();
  else if (Date.now() - lastHide > 300) show();
}

// ───────── feed window ─────────
let startedNewsdesk = false;
function createWindow() {
  win = new BrowserWindow({
    ...trayBounds(), minWidth: 320, minHeight: 480,
    title: 'Discover', frame: false, skipTaskbar: true, show: false,
    alwaysOnTop: state.alwaysOnTop, backgroundColor: '#f6f7f9',
    icon: path.join(__dirname, 'icon.png'),
    webPreferences: { partition: 'persist:newsdesk', contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  win.setMenu(null);
  win.loadURL(HOME);
  if (!process.argv.includes('--hidden')) win.once('ready-to-show', show);

  // Newsdesk not running: start it once, show a holding page, retry.
  win.webContents.on('did-fail-load', (_e, code, _desc, url, isMain) => {
    if (!isMain || !url.startsWith(HOME_ORIGIN) || code === -3) return;
    if (!startedNewsdesk && fs.existsSync(NEWSDESK_START)) {
      startedNewsdesk = true;
      spawn(NEWSDESK_START, NEWSDESK_START.endsWith('/newsdesk') ? ['start'] : [], { detached: true, stdio: 'ignore' }).unref();
    }
    win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(
      `<body style="font:15px system-ui;color:#5f6672;display:grid;place-items:center;height:90vh;text-align:center">
       <div>Starting Newsdesk…<br><small>${startedNewsdesk ? 'retrying in a few seconds' : 'run: newsdesk start'}</small></div></body>`));
    setTimeout(() => win.loadURL(HOME), 6000);
  });

  win.on('close', (e) => { if (!quitting) { e.preventDefault(); hideAll(); } });
  win.on('resize', () => { const [w, h] = win.getSize(); state.width = w; state.height = h; saveState(); });
  win.on('blur', () => { if (state.hideOnBlur && !reader) hideAll(); });

  win.webContents.on('before-input-event', (e, i) => {
    if (i.type !== 'keyDown') return;
    if (i.key === 'F5' || (i.control && i.key.toLowerCase() === 'r')) { win.webContents.reload(); e.preventDefault(); }
    else if (i.control && i.key.toLowerCase() === 'q') { quitting = true; app.quit(); }
    else if ((i.control && i.key.toLowerCase() === 'w') || (i.key === 'Escape' && !i.alt)) { /* page closes its own menus on Esc */ }
  });

  // Story links (target=_blank) → reader window. Newsdesk's own sign-in page → the real browser
  // (Google refuses sign-in inside embedded browsers). Other Newsdesk pages stay here.
  const isNewsdesk = (u) => { try { const x = new URL(u), h = new URL(HOME); return x.port === h.port && ['127.0.0.1', 'localhost', h.hostname].includes(x.hostname); } catch { return false; } };
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isNewsdesk(url)) {
      if (new URL(url).pathname.startsWith('/login')) shell.openExternal(url);
      else win.loadURL(url);
    } else if (/^https?:\/\//.test(url)) openReader(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith(HOME_ORIGIN) && !url.startsWith('data:')) { e.preventDefault(); if (/^https?:/.test(url)) openReader(url); }
  });
}

// ───────── reader window ─────────
const BAR_HTML = `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
  body{margin:0;height:${BAR_H}px;display:flex;align-items:center;gap:4px;padding:0 6px;font:13px system-ui,sans-serif;
       background:#fff;border-bottom:1px solid #e4e7ec;color:#1f2328;-webkit-user-select:none;overflow:hidden}
  a{display:grid;place-items:center;width:34px;height:34px;border-radius:50%;color:#5f6672;text-decoration:none;font-size:18px}
  a:hover{background:#f0f2f5} #t{flex:1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:#5f6672}
</style></head><body>
  <a href="dd://back" title="Back (Alt+←)">&#8592;</a><span id="t"></span>
  <a href="dd://external" title="Open in browser">&#8599;</a><a href="dd://close" title="Back to feed (Esc)">&#10005;</a>
</body></html>`;

function layoutReader() {
  if (!reader) return;
  const [w, h] = reader.win.getContentSize();
  reader.bar.setBounds({ x: 0, y: 0, width: w, height: BAR_H });
  reader.page.setBounds({ x: 0, y: BAR_H, width: w, height: h - BAR_H });
}

function openReader(url) {
  if (reader) { reader.page.webContents.loadURL(url); return; }
  const rwin = new BaseWindow({ ...trayBounds(), frame: false, skipTaskbar: true, show: false, alwaysOnTop: state.alwaysOnTop, backgroundColor: '#ffffff' });
  const bar = new WebContentsView({ webPreferences: { sandbox: true, contextIsolation: true, javascript: false } });
  const page = new WebContentsView({ webPreferences: { partition: 'persist:articles', sandbox: true, contextIsolation: true, nodeIntegration: false } });
  rwin.contentView.addChildView(page);
  rwin.contentView.addChildView(bar);
  reader = { win: rwin, bar, page, focusedMs: 0, focusSince: null };
  layoutReader();

  bar.webContents.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(BAR_HTML));
  bar.webContents.on('will-navigate', (e, target) => {
    e.preventDefault();
    if (target === 'dd://back') goBackOrClose();
    else if (target === 'dd://close') closeReader(true);
    else if (target === 'dd://external') shell.openExternal(page.webContents.getURL());
  });
  page.webContents.setUserAgent(MOBILE_UA);
  page.webContents.on('page-title-updated', (_e, title) => {
    bar.webContents.executeJavaScript(`document.getElementById('t').textContent = ${JSON.stringify(title)}`).catch(() => {});
  });
  page.webContents.setWindowOpenHandler(({ url: u }) => { if (/^https?:/.test(u)) page.webContents.loadURL(u); return { action: 'deny' }; });
  const keys = (e, i) => {
    if (i.type !== 'keyDown') return;
    if (i.key === 'Escape') { closeReader(true); e.preventDefault(); }
    else if (i.alt && i.key === 'ArrowLeft') { goBackOrClose(); e.preventDefault(); }
  };
  page.webContents.on('before-input-event', keys);
  bar.webContents.on('before-input-event', keys);

  rwin.on('focus', () => { reader && (reader.focusSince = Date.now()); });
  rwin.on('blur', () => {
    if (!reader) return;
    if (reader.focusSince) { reader.focusedMs += Date.now() - reader.focusSince; reader.focusSince = null; }
    // Clicked away from the popup while reading: close the story; the feed stays hidden.
    if (state.hideOnBlur) setTimeout(() => { if (reader && !reader.win.isFocused()) { closeReader(false); lastHide = Date.now(); } }, 50);
  });
  rwin.on('resize', layoutReader);
  rwin.on('close', (e) => { if (reader && !quitting) { e.preventDefault(); closeReader(true); } });

  page.webContents.loadURL(url);
  win.hide();
  rwin.show();
  rwin.focus();
}

function goBackOrClose() {
  const nav = reader?.page.webContents.navigationHistory;
  if (nav && nav.canGoBack()) nav.goBack(); else closeReader(true);
}

// Report focused reading time to the feed page, then tear the reader down.
function closeReader(returnToFeed) {
  if (!reader) return;
  const r = reader;
  reader = null;
  if (r.focusSince) r.focusedMs += Date.now() - r.focusSince;
  const secs = Math.min(MAX_DWELL_S, Math.round(r.focusedMs / 100) / 10);
  win.webContents.executeJavaScript(`window.dispatchEvent(new CustomEvent('nd:dwell', { detail: ${secs} }))`).catch(() => {});
  if (returnToFeed) { win.setBounds(r.win.getBounds()); win.show(); win.focus(); }
  r.page.webContents.close();
  r.bar.webContents.close();
  r.win.destroy();
}

// ───────── tray ─────────
function buildTray() {
  tray = new Tray(path.join(__dirname, 'tray.png'));
  tray.setToolTip('Newsdesk');
  tray.on('click', toggle);
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Show / Hide', click: toggle },
    { label: 'Feed', click: () => { closeReader(false); win.loadURL(HOME); show(); } },
    { label: 'Your interests', click: () => { closeReader(false); win.loadURL(HOME + '#me'); show(); } },
    { label: 'Reload', click: () => win.webContents.reload() },
    { label: 'Open Newsdesk in browser', click: () => shell.openExternal(HOME) },
    { type: 'separator' },
    { label: 'Always on top', type: 'checkbox', checked: state.alwaysOnTop,
      click: (m) => { state.alwaysOnTop = m.checked; win.setAlwaysOnTop(m.checked); saveState(); } },
    { label: 'Hide when focus is lost', type: 'checkbox', checked: state.hideOnBlur,
      click: (m) => { state.hideOnBlur = m.checked; saveState(); } },
    { label: 'Phone size (412 × 880)', click: () => { state.width = 412; state.height = 880; saveState(); win.setBounds(trayBounds()); } },
    { type: 'separator' },
    { label: 'Quit', click: () => { quitting = true; app.quit(); } },
  ]));
}

// ───────── notifications ─────────
// Every 5 minutes ask Newsdesk for notifications waiting for this user (the server decides
// whether anything is worth sending — at most 4 a day). The user id / session token live in the
// feed page's localStorage. Clicking one opens the story in the reader, counts the click, and
// tells the feed page so the reading time is recorded as usual.
const POLL_MS = 5 * 60e3;
const shownNotifications = [];   // keep references so click handlers survive GC
async function pollNotifications() {
  try {
    if (!win || win.webContents.getURL().indexOf(HOME_ORIGIN) !== 0) return;
    const who = await win.webContents.executeJavaScript(`({ user: localStorage.getItem('nd.user'), token: localStorage.getItem('nd.token') })`);
    if (!who?.user) return;
    const res = await fetch(`${HOME_ORIGIN}/api/notifications/pending?user=${encodeURIComponent(who.user)}`, { headers: who.token ? { 'x-nd-token': who.token } : {} });
    if (!res.ok) return;
    for (const n of await res.json()) {
      if (!Notification.isSupported()) break;
      const note = new Notification({ title: n.title, body: n.body, icon: path.join(__dirname, 'icon.png'), urgency: 'normal' });
      note.on('click', () => {
        fetch(`${HOME_ORIGIN}/api/notifications/${n.id}/opened`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ack: n.ack }) }).catch(() => {});
        win.webContents.executeJavaScript(`window.dispatchEvent(new CustomEvent('nd:open', { detail: { articleId: ${JSON.stringify(n.articleId)} } }))`).catch(() => {});
        if (/^https?:\/\//.test(n.url)) openReader(n.url);
      });
      note.show();
      shownNotifications.push(note);
      if (shownNotifications.length > 10) shownNotifications.shift();
    }
  } catch {}
}

// ───────── control socket (used by the GNOME panel extension) ─────────
// One command per line: toggle [x] | show | hide | feed | interests | reload | browser | quit |
// ontop on|off | hideonblur on|off | state | hello. `hello` means the extension's own panel
// icon is live, so the Electron tray icon (left-click opens a menu under GNOME's AppIndicator
// rules) is removed.
const SOCK = path.join(process.env.XDG_RUNTIME_DIR || os.tmpdir(), 'discover-desk.sock');
function startControlSocket() {
  try { fs.unlinkSync(SOCK); } catch {}
  const server = net.createServer((conn) => {
    let buf = '';
    conn.on('data', (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const [cmd, arg] = buf.slice(0, i).trim().split(/\s+/);
        buf = buf.slice(i + 1);
        const reply = control(cmd, arg);
        if (reply !== undefined) conn.write(JSON.stringify(reply) + '\n');
      }
    });
    conn.on('error', () => {});
  });
  server.listen(SOCK, () => { try { fs.chmodSync(SOCK, 0o600); } catch {} });
  app.on('will-quit', () => { try { fs.unlinkSync(SOCK); } catch {} });
}
function control(cmd, arg) {
  switch (cmd) {
    case 'toggle': anchorX = Number.isFinite(+arg) && arg !== undefined ? +arg : anchorX; toggle(); return;
    case 'show': show(); return;
    case 'hide': hideAll(); return;
    case 'feed': closeReader(false); win.loadURL(HOME); show(); return;
    case 'interests': closeReader(false); win.loadURL(HOME + '#me'); show(); return;
    case 'reload': win.webContents.reload(); return;
    case 'browser': shell.openExternal(HOME); return;
    case 'quit': quitting = true; app.quit(); return;
    case 'ontop': state.alwaysOnTop = arg === 'on'; win.setAlwaysOnTop(state.alwaysOnTop); saveState(); return;
    case 'hideonblur': state.hideOnBlur = arg === 'on'; saveState(); return;
    case 'state': return { alwaysOnTop: state.alwaysOnTop, hideOnBlur: state.hideOnBlur, visible: !!(win.isVisible() || (reader && reader.win.isVisible())) };
    case 'hello': if (tray) { tray.destroy(); tray = null; } return { ok: true };
    default: return { error: 'unknown command' };
  }
}

function start() {
  loadState();
  createWindow();
  startControlSocket();
  buildTray();
  setTimeout(pollNotifications, 30e3);
  setInterval(pollNotifications, POLL_MS);
  // Best effort on GNOME Wayland; the reliable route is a GNOME custom shortcut running
  // `discover-desk --toggle`.
  try { globalShortcut.register('Super+Alt+D', toggle); } catch {}
}

app.on('before-quit', () => { quitting = true; });
app.on('will-quit', () => globalShortcut.unregisterAll());
app.on('window-all-closed', (e) => e.preventDefault());
