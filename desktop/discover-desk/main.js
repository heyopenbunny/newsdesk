// Discover Desk — the Newsdesk feed (~/newsdesk) in a phone-sized popup above the GNOME tray.
// Tray icon / `discover-desk --toggle` show and hide it; closing hides it.
//
// Stories open in an in-page reader (public/app.js) that slides over the feed: nothing in the
// window hides or swaps, so there is no flicker, and reading time is measured by the page. This
// process lets publisher pages render inside that reader (drops X-Frame-Options / CSP
// frame-ancestors for frames in this window only) and relays: popup hidden → `nd:hidden`,
// popup shown again → `nd:shown`, desktop notification clicked → `nd:open-story`.
const crypto = require('crypto');
const { app, BrowserWindow, WebContentsView, webFrameMain, Tray, Menu, Notification, globalShortcut, shell, screen } = require('electron');
const { spawn, execFile } = require('child_process');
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
const MAX_DWELL_S = 600;

// Publishers serve their phone layout to a phone UA, which suits a 412px window.
const chromeMajor = process.versions.chrome.split('.')[0];
const MOBILE_UA = `Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chromeMajor}.0.0.0 Mobile Safari/537.36`;

let win, tray, quitting = false;
let hiddenAt = Date.now();
let state = { width: 412, height: 880, alwaysOnTop: true, hideOnBlur: true, autoUpdate: true, adsAllowed: ['forbes.com'] };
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
// Where the popup goes: wherever the user dragged it (remembered, kept on screen), otherwise the
// bottom-right corner of the screen above the panel.
function trayBounds() {
  const pos = state.pos;
  const display = pos ? screen.getDisplayNearestPoint({ x: pos.x, y: pos.y }) : screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  const wa = display.workArea;
  const w = Math.min(state.width, wa.width - 16), h = Math.min(state.height, wa.height - 16);
  if (pos) {
    return { x: Math.max(wa.x, Math.min(wa.x + wa.width - w, pos.x)), y: Math.max(wa.y, Math.min(wa.y + wa.height - h, pos.y)), width: w, height: h };
  }
  return { x: wa.x + wa.width - w - 8, y: wa.y + wa.height - h - 8, width: w, height: h };
}
// Our own setBounds also fires 'move'; only moves the user makes (dragging the header) are saved.
let placingUntil = 0;
function place() { placingUntil = Date.now() + 400; win.setBounds(trayBounds()); }
function resetPosition() { state.pos = null; saveState(); if (win.isVisible()) place(); }

let lastHide = 0;
function show() {
  if (!win) return;
  const wasHidden = !win.isVisible();
  place();
  win.show();
  win.setSkipTaskbar(true);
  win.focus();
  if (wasHidden) page('nd:shown', { hiddenMs: Date.now() - hiddenAt });
}
function hideAll() {
  if (win && win.isVisible()) {
    page('nd:hidden');            // the page closes an open story and records its reading time
    win.hide();
    lastHide = hiddenAt = Date.now();
    if (update.restartPending) setTimeout(() => { if (!win.isVisible()) restartAfterInstall(); }, 3e3);
    setTimeout(maybeAutoInstall, 10e3);   // a waiting update installs while the popup is away
  }
}
function toggle() {
  if (!win) return;
  const visible = win.isVisible();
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
    maximizable: false, fullscreenable: false,   // double-clicking the drag bar mustn't maximize
    title: 'Discover', frame: false, skipTaskbar: true, show: false,
    alwaysOnTop: state.alwaysOnTop, backgroundColor: '#f6f7f9',
    icon: path.join(__dirname, 'icon.png'),
    webPreferences: { partition: 'persist:newsdesk', contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  win.setMenu(null);
  allowFraming(win.webContents.session);
  watchStoryFrames();
  // The page's title says whether a story is open; when it isn't, drop any top-level story view.
  // "· menu" while a sheet is open: step the top-level story view aside so the sheet is visible.
  win.webContents.on('page-title-updated', (_e, title) => {
    if (!/reading/.test(title)) return closeTopLevel();
    if (!storyView) return;
    const attached = win.contentView.children.includes(storyView);
    if (/menu/.test(title) && attached) win.contentView.removeChildView(storyView);
    else if (!/menu/.test(title) && !attached && storyView.__shown) { win.contentView.addChildView(storyView); layoutStoryView(); }
  });
  win.on('resize', layoutStoryView);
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
  // The header is a drag area (public/app.css, in-app only). Remember where the user puts it.
  let moveSave;
  win.on('move', () => {
    if (Date.now() < placingUntil) return;
    clearTimeout(moveSave);
    moveSave = setTimeout(() => {
      const [x, y] = win.getPosition();
      // The window manager nudges a newly shown window: a position on (or within a few px of) the
      // default corner isn't a choice the user made, so don't pin it.
      const saved = state.pos; state.pos = null;
      const d = trayBounds();
      state.pos = Math.abs(d.x - x) <= 4 && Math.abs(d.y - y) <= 4 ? null : { x, y };
      if (JSON.stringify(saved) !== JSON.stringify(state.pos)) saveState();
    }, 300);
  });
  // Clicking away: close any open story (its reading time is recorded) and hide.
  win.on('blur', () => { if (state.hideOnBlur) hideAll(); });

  win.webContents.on('before-input-event', (e, i) => {
    if (i.type !== 'keyDown') return;
    if (i.key === 'F5' || (i.control && i.key.toLowerCase() === 'r')) { win.webContents.reload(); e.preventDefault(); }
    else if (i.control && i.key.toLowerCase() === 'q') { quitting = true; app.quit(); }
    else if ((i.control && i.key.toLowerCase() === 'w') || (i.key === 'Escape' && !i.alt)) { /* page closes its own menus on Esc */ }
  });

  // The page opens stories in its own reader; anything else that tries to open a window (the
  // reader's "open in browser", links inside publisher pages, sign-in) goes to the real browser.
  const isNewsdesk = (u) => { try { const x = new URL(u), h = new URL(HOME); return x.port === h.port && ['127.0.0.1', 'localhost', h.hostname].includes(x.hostname); } catch { return false; } };
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isNewsdesk(url)) {
      if (new URL(url).pathname.startsWith('/login')) shell.openExternal(url);
      else win.loadURL(url);
    } else if (/^(https?:\/\/|mailto:)/.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (!isNewsdesk(url) && !url.startsWith('data:')) { e.preventDefault(); if (/^https?:/.test(url)) shell.openExternal(url); }
  });
}

// ───────── page messages + framing ─────────
const page = (name, detail) => win?.webContents
  .executeJavaScript(`window.dispatchEvent(new CustomEvent(${JSON.stringify(name)}, { detail: ${JSON.stringify(detail ?? null)} }))`)
  .catch(() => {});

// Ads and trackers inside story pages are what makes opening a story slow and jerky (measured:
// up to 205 requests and 76 ad/tracking frames, each its own renderer process, for one story).
// Block the well-known ones in this window's session. Chromium only calls into this process for
// requests matching these patterns, so the check costs nothing for anything else.
const BLOCKED = [
  'doubleclick.net', 'googlesyndication.com', 'googleadservices.com', 'google-analytics.com', 'googletagmanager.com',
  'googletagservices.com', 'adservice.google.com', 'imasdk.googleapis.com', 'pagead2.googlesyndication.com',
  'criteo.com', 'criteo.net', 'taboola.com', 'outbrain.com', 'amazon-adsystem.com', 'adnxs.com', 'openx.net',
  'pubmatic.com', 'rubiconproject.com', 'casalemedia.com', 'indexww.com', 'scorecardresearch.com', 'quantserve.com',
  'quantcount.com', 'moatads.com', 'chartbeat.com', 'chartbeat.net', 'hotjar.com', 'connect.facebook.net',
  'ads-twitter.com', 'analytics.twitter.com', 'bidswitch.net', '3lift.com', 'sharethrough.com', 'teads.tv',
  'yieldmo.com', 'adsrvr.org', 'smartadserver.com', 'lijit.com', 'sovrn.com', 'media.net', 'contextweb.com',
  'gumgum.com', 'spotxchange.com', 'springserve.com', 'adform.net', 'mc.yandex.ru', 'izooto.com', 'onesignal.com',
  'pushengage.com', 'vdo.ai', 'colombiaonline.com', 'clmbtech.com', 'adsafeprotected.com', 'doubleverify.com',
  'permutive.com', 'permutive.app', 'liadm.com', 'demdex.net', 'everesttech.net', 'krxd.net', 'bluekai.com',
  'exelator.com', 'rlcdn.com', 'agkn.com', 'mathtag.com', 'tapad.com', 'crwdcntrl.net', 'zemanta.com', 'mgid.com',
  'revcontent.com', 'nativo.com', 'primis.tech', 'connatix.com', 'clarity.ms', 'bam.nr-data.net', 'inmobi.com',
  'vidoomy.com', 'unrulymedia.com', 'playwire.com', 'adpushup.com', 'adsco.re', 'scripts.mediavine.com',
  'browsi.com', 'cdn.digitru.st', 'id5-sync.com', 'sharedid.org', 'adlightning.com', 'confiant-integrations.net',
  'flashtalking.com', 'serving-sys.com', 'eyeota.net', 'ipredictive.com', 'w55c.net', 'dotomi.com', 'innovid.com',
];
const BLOCK_PATTERNS = BLOCKED.flatMap((d) => [`*://${d}/*`, `*://*.${d}/*`]);

// Sites with an ad-blocker wall (Forbes: "We see you're using an ad blocker") get their ads
// allowed — only them, remembered in state.adsAllowed. Every other story stays ad-free.
const siteOf = (url) => { try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return ''; } };
const allowsAds = (host) => (state.adsAllowed || []).some((d) => host === d || host.endsWith('.' + d));
// The story a request belongs to: walk up from the requesting frame to the story's own frame
// (a child of the app page), or the top of a top-level story view.
function adsAllowedFor(frame) {
  try {
    let f = frame;
    while (f && f.parent && f.parent !== win.webContents.mainFrame) f = f.parent;
    return f ? allowsAds(siteOf(f.url)) : false;
  } catch { return false; }
}
const AD_WALL = /using an ad ?blocker|disable (?:your )?ad ?block|turn off (?:your )?ad ?block|whitelist (?:us|our site|this site)|allow ads (?:on|for)|ad ?blocker (?:is )?(?:enabled|detected|on)/i;
async function checkAdWall(frame) {
  const host = siteOf(frame.url);
  if (!host || allowsAds(host)) return false;
  const text = await frame.executeJavaScript(`(document.body?.innerText || '').slice(0, 20000)`).catch(() => '');
  if (!AD_WALL.test(text)) return false;
  state.adsAllowed = [...new Set([...(state.adsAllowed || []), host])];
  saveState();
  frame.reload();
  return true;
}

function sameSiteNone(cookie) {
  const parts = cookie.split(';').map((p) => p.trim()).filter((p) => !/^samesite=/i.test(p));
  if (!parts.some((p) => /^secure$/i.test(p))) parts.push('Secure');
  parts.push('SameSite=None');
  return parts.join('; ');
}

// Story pages that refuse to work in a frame (bot challenges, hard blocks): tell the page, which
// shows "Open in browser" instead of a broken screen.
const BLOCK_PAGE = /checking your browser|just a moment|attention required|access denied|enable (?:javascript and )?cookies|verify you are (?:a )?human|are you a robot|request blocked|unusual traffic/i;
// Tell the page when the story frame has actually painted readable content, so it can drop its
// preview without revealing a blank or half-drawn page (the swap used to flash).
const READY_JS = `new Promise((r) => { const t = document.body && document.body.innerText.trim().length > 150;
  if (!t) return r(false); requestAnimationFrame(() => requestAnimationFrame(() => r(true))); })`;
async function pollReady(frame, url) {
  const until = Date.now() + 8000;
  while (Date.now() < until) {
    if (frame.isDestroyed?.()) return;
    const ok = await frame.executeJavaScript(READY_JS).catch(() => false);
    if (ok) { page('nd:story-ready', { url }); return; }
    await new Promise((r) => setTimeout(r, 120));
  }
}
function watchStoryFrames() {
  win.webContents.on('did-frame-navigate', (_e, url, _code, _text, isMain, pid, routingId) => {
    if (isMain || !/^https?:/.test(url)) return;
    try {
      const frame = webFrameMain.fromId(pid, routingId);
      if (frame && frame.parent === win.webContents.mainFrame) pollReady(frame, url);
    } catch {}
  });
  win.webContents.on('did-frame-finish-load', async (_e, isMain, pid, routingId) => {
    if (isMain) return;
    try {
      const frame = webFrameMain.fromId(pid, routingId);
      if (!frame || frame.parent !== win.webContents.mainFrame) return;   // only the story frame itself
      const text = await frame.executeJavaScript(`(document.title + ' ' + (document.body?.innerText || '').slice(0, 400))`);
      if (BLOCK_PAGE.test(text) && String(text).length < 600) { openTopLevel(frame.url); return; }
      // Ad-blocker walls often appear a moment after load, so look now and again shortly.
      if (!(await checkAdWall(frame))) setTimeout(() => { if (!frame.isDestroyed?.()) checkAdWall(frame).catch(() => {}); }, 3000);
    } catch {}
  });
}

// Some sites only refuse because they're embedded (bot checks look for a top-level page with
// first-party cookies — the same site opens fine in Chrome). For those, load the story as a real
// top-level page in a view covering just the reader body, under the page's own reader bar. Only
// part of the window is covered, so the feed page never goes hidden (no flicker). The page
// signals that the reader closed by changing its title back from "Newsdesk — reading".
const READER_BAR_H = 56;
let storyView = null;
function layoutStoryView() {
  if (!storyView) return;
  const [w, h] = win.getContentSize();
  storyView.setBounds({ x: 0, y: READER_BAR_H, width: w, height: Math.max(0, h - READER_BAR_H) });
}
function openTopLevel(url) {
  if (!/^https?:/.test(url)) return;
  closeTopLevel();
  storyView = new WebContentsView({ webPreferences: { partition: 'persist:newsdesk', sandbox: true, contextIsolation: true, nodeIntegration: false } });
  storyView.setBackgroundColor('#ffffff');
  const wc = storyView.webContents;
  wc.setUserAgent(MOBILE_UA);
  wc.setWindowOpenHandler(({ url: u }) => { if (/^https?:/.test(u)) wc.loadURL(u); return { action: 'deny' }; });
  wc.on('before-input-event', (e, i) => {
    if (i.type === 'keyDown' && i.key === 'Escape') { page('nd:close-story'); e.preventDefault(); }
    else if (i.type === 'keyDown' && i.alt && i.key === 'ArrowLeft') { if (wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack(); else page('nd:close-story'); e.preventDefault(); }
  });
  wc.loadURL(url);
  // Show the view only once it has painted content; the page's preview covers until then.
  const view = storyView;
  let shown = false;
  const show = () => {
    if (shown || storyView !== view) return;
    shown = true;
    view.__shown = true;
    win.contentView.addChildView(view);
    layoutStoryView();
    page('nd:story-native', { url });
  };
  wc.once('dom-ready', () => pollReady(wc.mainFrame, url).then(show));
  setTimeout(show, 8000);
}
function closeTopLevel() {
  if (!storyView) return;
  try { win.contentView.removeChildView(storyView); } catch {}
  storyView.webContents.close();
  storyView = null;
}

// Let publisher pages render in the in-page reader: for sub-frames of this window only, drop the
// headers that forbid framing, and ask for the phone layout (the reader is phone-sized). The
// iframe is sandboxed without allow-top-navigation, so a page can't navigate the app away.
function allowFraming(ses) {
  ses.webRequest.onHeadersReceived((d, cb) => {
    const isApp = d.url.startsWith(HOME_ORIGIN);
    const cookies = !isApp && /^https:/.test(d.url);
    if (d.resourceType !== 'subFrame' && !cookies) return cb({});
    const headers = {};
    for (const [k, v] of Object.entries(d.responseHeaders || {})) {
      const key = k.toLowerCase();
      // Story pages run inside the app's page, i.e. cross-site: cookies without SameSite=None
      // aren't sent back, so bot checks ("needs cookies") loop. Mark them usable in a frame.
      if (key === 'set-cookie' && cookies) { headers[k] = v.map(sameSiteNone); continue; }
      if (d.resourceType !== 'subFrame') { headers[k] = v; continue; }
      if (key === 'x-frame-options') continue;
      if (key === 'content-security-policy') {
        headers[k] = v.map((p) => p.split(';').filter((x) => !/^\s*frame-ancestors\b/i.test(x)).join(';'));
        continue;
      }
      headers[k] = v;
    }
    cb({ responseHeaders: headers });
  });
  ses.webRequest.onBeforeRequest({ urls: BLOCK_PATTERNS }, (d, cb) => cb({ cancel: !adsAllowedFor(d.frame) }));
  ses.webRequest.onBeforeSendHeaders((d, cb) => {
    if (d.resourceType === 'subFrame') d.requestHeaders['User-Agent'] = MOBILE_UA;
    cb({ requestHeaders: d.requestHeaders });
  });
}

// ───────── tray ─────────
function buildTray() {
  tray = new Tray(path.join(__dirname, 'tray.png'));
  tray.setToolTip('Newsdesk');
  tray.on('click', toggle);
  refreshTrayMenu();
}
function refreshTrayMenu() {
  if (!tray) return;
  tray.setContextMenu(Menu.buildFromTemplate([
    // (Under GNOME's AppIndicator a left-click opens this menu, so "open" comes first.)
    { label: 'Open Newsdesk', click: show },
    { label: 'Hide', click: hideAll },
    { type: 'separator' },
    { label: 'Feed', click: () => { win.loadURL(HOME); show(); } },
    { label: 'Your interests', click: () => { win.loadURL(HOME + '#me'); show(); } },
    { label: 'Reload', click: () => win.webContents.reload() },
    { label: 'Open Newsdesk in browser', click: () => shell.openExternal(HOME) },
    { type: 'separator' },
    { label: 'Always on top', type: 'checkbox', checked: state.alwaysOnTop,
      click: (m) => { state.alwaysOnTop = m.checked; win.setAlwaysOnTop(m.checked); saveState(); } },
    { label: 'Hide when focus is lost', type: 'checkbox', checked: state.hideOnBlur,
      click: (m) => { state.hideOnBlur = m.checked; saveState(); } },
    { label: 'Phone size (412 × 880)', click: () => { state.width = 412; state.height = 880; saveState(); place(); } },
    { label: 'Reset position (bottom-right)', click: resetPosition },
    { label: 'Start at login', type: 'checkbox', checked: autostartOn(), click: (m) => setAutostart(m.checked) },
    ...(autoCapable() ? [{ label: 'Install updates automatically', type: 'checkbox', checked: state.autoUpdate, click: (m) => setAutoUpdate(m.checked) }] : []),
    { type: 'separator' },
    ...(PACKAGED ? [{ label: update.ready ? `Update to ${update.ready.version}…` : 'Check for updates', click: () => update.ready ? installUpdate() : checkForUpdate(true) }] : []),
    { label: `Quit (v${VERSION})`, click: () => { quitting = true; app.quit(); } },
  ]));
}

// ───────── start at login (on by default) ─────────
// An XDG autostart entry starts the popup hidden at login; the popup starts the feed server.
// Switched on once on first run; the menu switch turns it off for good.
const AUTOSTART_DIR = path.join(os.homedir(), '.config', 'autostart');
const AUTOSTART_FILES = ['newsdesk.desktop', 'discover-desk.desktop'].map((f) => path.join(AUTOSTART_DIR, f));
const TEST = !!process.env.NEWSDESK_TEST;
const PACKAGED = __dirname.startsWith('/opt/newsdesk/') || (TEST && !!process.env.NEWSDESK_TEST_PACKAGED);
const VERSION = (TEST && process.env.NEWSDESK_TEST_VERSION) || app.getVersion();
const LAUNCHER = PACKAGED ? '/usr/bin/discover-desk' : path.join(os.homedir(), '.local', 'bin', 'discover-desk');
const autostartOn = () => AUTOSTART_FILES.some((f) => { try { return !/^Hidden=true/m.test(fs.readFileSync(f, 'utf8')); } catch { return false; } });
function setAutostart(on) {
  try {
    if (on) {
      fs.mkdirSync(AUTOSTART_DIR, { recursive: true });
      fs.writeFileSync(AUTOSTART_FILES[0], `[Desktop Entry]\nType=Application\nName=Newsdesk\nComment=Personalised news popup\nExec=${LAUNCHER} --hidden\nIcon=${PACKAGED ? 'newsdesk' : path.join(__dirname, 'icon.png')}\nX-GNOME-Autostart-enabled=true\nNoDisplay=true\n`);
    } else {
      for (const f of AUTOSTART_FILES) try { fs.unlinkSync(f); } catch {}
    }
  } catch (e) { console.error('autostart:', e.message); }
  refreshTrayMenu();
}
function ensureAutostartDefault() {
  if (state.autostartSet) return;
  state.autostartSet = true; saveState();
  if (!autostartOn() && !TEST) setAutostart(true);
}

// ───────── updates (the .deb install only) ─────────
// Every 6 hours look at the GitHub releases.
// Automatic (default, 0.2.6+): the .deb ships a root helper and a polkit rule that lets the person
// at the desktop run it without a password. The helper takes no input — it downloads the newest
// release itself, checks it against SHA256SUMS and installs only a newer newsdesk package — so
// this process just runs `pkexec newsdesk-update` while the popup is hidden, then restarts
// Newsdesk and says once that it was updated. Switch: "Install updates automatically".
// Manual (switch off, or the helper refused): a newer .deb is downloaded in the background and
// checked against SHA256SUMS; one notification offers to install it (pkexec asks for the
// password). After it, Newsdesk restarts itself.
const REPO_API = 'https://api.github.com/repos/newsdesk-oss/newsdesk/releases?per_page=10';
const UPDATE_DIR = path.join(os.homedir(), '.cache', 'newsdesk', 'updates');
const update = { ready: null, busy: false, pendingAuto: null, autoRefused: false };
const UPDATE_HELPER = '/opt/newsdesk/bin/newsdesk-update';
const UPDATE_POLICY = '/usr/share/polkit-1/actions/io.github.newsdesk_oss.newsdesk.update.policy';
const autoCapable = () => PACKAGED && fs.existsSync(UPDATE_HELPER) && fs.existsSync(UPDATE_POLICY);
function setAutoUpdate(on) {
  state.autoUpdate = !!on; update.autoRefused = false; saveState(); refreshTrayMenu();
  if (on) checkForUpdate();
}
const vnum = (v) => String(v).replace(/^v/, '').split(/[.-]/).slice(0, 3).map((n) => parseInt(n, 10) || 0);
const newer = (a, b) => { const x = vnum(a), y = vnum(b); for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i]; return false; };
function notify(body, onClick) {
  if (!Notification.isSupported()) return;
  const n = new Notification({ title: 'Newsdesk', body, icon: path.join(__dirname, 'icon.png') });
  if (onClick) n.on('click', onClick);
  shownNotifications.push(n); if (shownNotifications.length > 20) shownNotifications.shift();
  n.show();
}
async function checkForUpdate(manual = false) {
  if (!PACKAGED || update.busy) return;
  update.busy = true;
  try {
    const res = await fetch(REPO_API, { headers: { 'User-Agent': 'newsdesk-updater', Accept: 'application/vnd.github+json' } });
    if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
    const rel = (await res.json()).filter((r) => !r.draft && !r.prerelease && newer(r.tag_name, VERSION))
      .sort((a, b) => (newer(a.tag_name, b.tag_name) ? -1 : 1))[0];
    if (!rel) { if (manual) notify(`You have the latest version (${VERSION}).`); return; }
    const version = rel.tag_name.replace(/^v/, '');
    if (state.autoUpdate && autoCapable() && !update.autoRefused) {
      update.pendingAuto = version;
      if (manual) { notify(`Updating to ${version}…`); autoInstall(); } else maybeAutoInstall();
      return;
    }
    const deb = rel.assets.find((a) => /_amd64\.deb$/.test(a.name));
    const sums = rel.assets.find((a) => a.name === 'SHA256SUMS');
    if (!deb || !sums) throw new Error(`release ${version} has no .deb or SHA256SUMS`);
    const file = path.join(UPDATE_DIR, deb.name);
    const want = (await (await fetch(sums.browser_download_url)).text()).split('\n')
      .map((l) => l.trim().split(/\s+/)).find(([, n]) => n === deb.name)?.[0];
    if (!/^[0-9a-f]{64}$/.test(want || '')) throw new Error('no checksum for ' + deb.name);
    const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
    if (!(fs.existsSync(file) && sha(file) === want)) {
      fs.mkdirSync(UPDATE_DIR, { recursive: true });
      for (const f of fs.readdirSync(UPDATE_DIR)) fs.rmSync(path.join(UPDATE_DIR, f), { force: true });   // old downloads
      const dl = await fetch(deb.browser_download_url, { headers: { 'User-Agent': 'newsdesk-updater' } });
      if (!dl.ok) throw new Error(`download answered ${dl.status}`);
      fs.writeFileSync(file + '.part', Buffer.from(await dl.arrayBuffer()));
      if (sha(file + '.part') !== want) { fs.rmSync(file + '.part', { force: true }); throw new Error('checksum mismatch — download discarded'); }
      fs.renameSync(file + '.part', file);
    }
    update.ready = { version, file };
    refreshTrayMenu();
    if (manual || state.updateNotified !== version) {
      state.updateNotified = version; saveState();
      notify(`Version ${version} is ready — click to install (asks for your password).`, installUpdate);
    }
  } catch (e) {
    console.error('update check:', e.message);
    if (manual) notify(`Couldn't check for updates: ${e.message}`);
  } finally { update.busy = false; }
}
function maybeAutoInstall() {
  if (!update.pendingAuto || update.installing || !win || win.isVisible()) return;
  autoInstall();
}
function autoInstall() {
  if (update.installing) return;
  const version = update.pendingAuto;
  if (TEST) { console.log('[test] would run: pkexec', UPDATE_HELPER); update.pendingAuto = null; return; }
  update.installing = true;
  execFile('pkexec', [UPDATE_HELPER], { timeout: 15 * 60e3 }, (err, _out, errOut) => {
    update.installing = false; update.pendingAuto = null;
    if (!err) { state.updatedTo = version; saveState(); restartWhenHidden(); return; }
    if (err.code === 3) {                 // nothing newer — but the package may already be newer than us
      if (newer(installedVersion(), VERSION)) restartWhenHidden();
      return;
    }
    console.error('auto update:', String(errOut || err.message).trim().split('\n').pop());
    // Refused (126/127: not the active session, or the rule was changed): offer the
    // download-and-ask route for the rest of this session. Anything else (network, a busy package
    // manager) is tried again at the next check.
    if (err.code === 126 || err.code === 127) { update.autoRefused = true; checkForUpdate(); }
  });
}
function installedVersion() {
  try { return require('child_process').execFileSync('dpkg-query', ['-W', '-f=${Version}', 'newsdesk'], { encoding: 'utf8' }).trim(); }
  catch { return VERSION; }
}
// The install takes minutes; if the popup was opened meanwhile, restart only once it is hidden.
function restartWhenHidden() {
  if (win && win.isVisible()) { update.restartPending = true; return; }
  restartAfterInstall();
}
// After an install: restart the feed server on the new code, then this app.
function restartAfterInstall(file) {
  execFile('/usr/bin/newsdesk', ['stop'], () => {
    spawn('/usr/bin/newsdesk', ['start'], { detached: true, stdio: 'ignore' }).unref();
    if (file) try { fs.rmSync(file, { force: true }); } catch {}
    restartSelf();
  });
}
function announceUpdated() {
  if (!state.updatedTo) return;
  if (state.updatedTo === VERSION) notify(`Newsdesk updated to ${VERSION}.`);
  delete state.updatedTo; saveState();
}
// Start the new version only once this process has gone. app.relaunch() started it while we were
// still exiting: it saw "already running", handed over to us and quit, leaving no popup at all.
function restartSelf() {
  quitting = true;
  const mode = win.isVisible() ? '--show' : '--hidden';
  const launcher = (TEST && process.env.NEWSDESK_TEST_LAUNCHER) || LAUNCHER;
  spawn('/bin/sh', ['-c', `while kill -0 ${process.pid} 2>/dev/null; do sleep 0.2; done; exec ${launcher} ${mode}`],
    { detached: true, stdio: 'ignore', env: process.env }).unref();
  app.exit(0);
}

function installUpdate() {
  if (!update.ready || update.installing) return;
  const { version, file } = update.ready;
  if (TEST) { console.log('[test] would run: pkexec apt-get install -y', file); return; }
  update.installing = true;
  // pkexec shows the desktop's password dialog; apt-get resolves dependencies like `apt install`.
  execFile('pkexec', ['apt-get', 'install', '-y', '--allow-downgrades', file], { timeout: 15 * 60e3 }, (err, _out, errOut) => {
    update.installing = false;
    if (err) {
      // 126/127: the password dialog was cancelled or refused — not an error worth shouting about.
      if (err.code !== 126 && err.code !== 127) notify(`Update to ${version} failed: ${String(errOut || err.message).trim().split('\n').pop()}`);
      return;
    }
    restartAfterInstall(file);
  });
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
      // Some Linux notification servers read the body as markup: show feed text as plain text.
      const plain = (t) => String(t || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
      const note = new Notification({ title: n.title, body: plain(n.body), icon: path.join(__dirname, 'icon.png'), urgency: 'normal' });
      note.on('click', () => {
        fetch(`${HOME_ORIGIN}/api/notifications/${n.id}/opened`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ack: n.ack }) }).catch(() => {});
        show();
        page('nd:open-story', { articleId: n.articleId, url: n.url, title: n.title });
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
    case 'toggle': toggle(); return;          // (the icon's x is ignored: default is the right corner)
    case 'resetpos': resetPosition(); return;
    // Test hook (NEWSDESK_TEST=1 only): move the window the way a drag would.
    case 'testmove': if (process.env.NEWSDESK_TEST) { const [x, y] = String(arg).split(',').map(Number); win.setPosition(x, y); } return;
    case 'show': show(); return;
    case 'hide': hideAll(); return;
    case 'feed': win.loadURL(HOME); show(); return;
    case 'interests': win.loadURL(HOME + '#me'); show(); return;
    case 'reload': win.webContents.reload(); return;
    case 'browser': shell.openExternal(HOME); return;
    case 'quit': quitting = true; app.quit(); return;
    case 'ontop': state.alwaysOnTop = arg === 'on'; win.setAlwaysOnTop(state.alwaysOnTop); saveState(); return;
    case 'hideonblur': state.hideOnBlur = arg === 'on'; saveState(); return;
    case 'autostart': setAutostart(arg === 'on'); return;
    case 'update': if (update.ready) installUpdate(); else checkForUpdate(true); return;
    case 'autoupdate': setAutoUpdate(arg === 'on'); return;
    case 'testrestart': if (TEST) restartSelf(); return;            // the restart step of an update, for tests
    case 'state': return { autostart: autostartOn(), packaged: PACKAGED, version: VERSION, updateReady: update.ready?.version || null, autoUpdate: !!state.autoUpdate, autoUpdateCapable: autoCapable(), alwaysOnTop: state.alwaysOnTop, hideOnBlur: state.hideOnBlur, visible: win.isVisible(), bounds: win.getBounds(), workArea: screen.getDisplayMatching(win.getBounds()).workArea, savedPos: state.pos || null };
    case 'hello': if (tray) { tray.destroy(); tray = null; } return { ok: true };
    default: return { error: 'unknown command' };
  }
}

// ───────── GNOME panel extension: switch it on for this user, once ─────────
// The .deb installs the newsdesk-tray extension (left-click opens the feed), but GNOME needs it in
// the user's enabled-extensions list and only loads new extensions at login. On first start, add
// it to the list (append, never replace) and say once that a re-login finishes the job. Done only
// once per user, so turning the extension off later sticks.
const EXT_UUID = 'newsdesk-tray@local';
const EXT_DIRS = ['/usr/share/gnome-shell/extensions', path.join(os.homedir(), '.local/share/gnome-shell/extensions')].map((d) => path.join(d, EXT_UUID));
// "['a@x', 'b@y']" or "@as []" → ['a@x', 'b@y']
const parseList = (out) => [...String(out).matchAll(/'([^']*)'/g)].map((m) => m[1]);
const toList = (items) => `[${items.map((x) => `'${x.replace(/'/g, '')}'`).join(', ')}]`;
function ensureGnomeExtension() {
  if (state.extensionOffered || !/gnome/i.test(process.env.XDG_CURRENT_DESKTOP || '')) return;
  if (!EXT_DIRS.some((d) => fs.existsSync(d))) return;
  const dry = !!process.env.NEWSDESK_TEST;   // tests never touch the real settings
  execFile('gsettings', ['get', 'org.gnome.shell', 'enabled-extensions'], (err, out) => {
    if (err) return;
    const list = parseList(out);
    state.extensionOffered = true;
    saveState();
    if (list.includes(EXT_UUID)) return;
    const next = toList([...list, EXT_UUID]);
    if (dry) { console.log('[test] would set enabled-extensions to', next); return; }
    execFile('gsettings', ['set', 'org.gnome.shell', 'enabled-extensions', next], (e2) => {
      if (e2 || !Notification.isSupported()) return;
      new Notification({ title: 'Newsdesk', body: 'Log out and back in once to get the Newsdesk panel icon — left-click opens your feed.', icon: path.join(__dirname, 'icon.png') }).show();
    });
  });
}
module.exports.__test = { parseList, toList };

function start() {
  loadState();
  ensureGnomeExtension();
  ensureAutostartDefault();
  announceUpdated();
  createWindow();
  startControlSocket();
  buildTray();
  setTimeout(pollNotifications, 30e3);
  setInterval(pollNotifications, POLL_MS);
  if (PACKAGED) { setTimeout(checkForUpdate, 2 * 60e3); setInterval(checkForUpdate, 6 * 3600e3); }
  // Best effort on GNOME Wayland; the reliable route is a GNOME custom shortcut running
  // `discover-desk --toggle`.
  try { globalShortcut.register('Super+Alt+D', toggle); } catch {}
}

app.on('before-quit', () => { quitting = true; });
app.on('will-quit', () => globalShortcut.unregisterAll());
app.on('window-all-closed', (e) => e.preventDefault());
