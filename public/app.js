// Newsdesk client: onboarding, Days feed with automatic paging, interaction tracking, refresh,
// in-page story reader (desktop popup), themes. All feed text is set with textContent (titles come
// from third-party RSS); innerHTML is used only for the static icon markup below.

const PAGE_SIZE = 50;
const PREFETCH_FROM_END = 3;          // load the next page when the 3rd-last card comes into view
const SKELETON_DELAY_MS = 150;        // show placeholders only if the first load is slower than this
const UNDO_MS = 4000;                 // "Hidden · Undo" window before a hide is sent
const AUTO_REFRESH_AFTER_MS = 10 * 3600e3; // a feed last refreshed this long ago refreshes by itself
const TILE_EMPTY_AFTER_MS = 8 * 3600e3;    // the refresh tile drains as the feed ages: empty after this
const IDLE_BEFORE_REFRESH_MS = 60e3;       // …but never while the person is scrolling or tapping
const REVEAL_MAX_MS = 8000;           // backstop only: normally the app reports when the page has painted
const IN_APP = navigator.userAgent.includes('Electron');   // desktop popup: stories open in-page
if (IN_APP) document.documentElement.classList.add('in-app');   // header becomes the window's drag bar

const view = document.getElementById('view');
const menuRoot = document.getElementById('menu-root');
const readerRoot = document.getElementById('reader-root');
const toastRoot = document.getElementById('toast-root');
const bar = document.getElementById('bar');

// ───────── tiny DOM helpers ─────────
function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat()) if (c != null) el.append(c.nodeType ? c : document.createTextNode(String(c)));
  return el;
}
const svg = (d, size = 20) => {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('width', size); s.setAttribute('height', size); s.setAttribute('aria-hidden', 'true');
  s.innerHTML = d; // static icon markup only
  return s;
};
const STROKE = 'fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"';
const ICON = {
  heart: `<path ${STROKE} d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z"/>`,
  heartOn: '<path fill="currentColor" d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z"/>',
  more: '<circle cx="5" cy="12" r="1.8" fill="currentColor"/><circle cx="12" cy="12" r="1.8" fill="currentColor"/><circle cx="19" cy="12" r="1.8" fill="currentColor"/>',
  spark: '<path fill="currentColor" d="M12 2l2.2 6.6L21 11l-6.8 2.4L12 20l-2.2-6.6L3 11l6.8-2.4z"/>',
  bookmark: `<path ${STROKE} d="M6 4h12v17l-6-4-6 4z"/>`,
  share: `<path ${STROKE} d="M12 3v12M7 8l5-5 5 5M5 13v6a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6"/>`,
  thumbDown: `<path ${STROKE} d="M10 15v4a3 3 0 0 0 3 3l4-9V2H6.7a2 2 0 0 0-2 1.7l-1.4 9A2 2 0 0 0 5.3 15zM17 2h3v11h-3"/>`,
  tagOff: `<path ${STROKE} d="M3 3l18 18M7.5 7.5L3 12l9 9 4.5-4.5M10 3h8a3 3 0 0 1 3 3v8"/>`,
  ban: `<circle ${STROKE} cx="12" cy="12" r="9"/><path ${STROKE} d="M5.6 5.6l12.8 12.8"/>`,
  back: `<path ${STROKE} d="M15 18l-6-6 6-6"/>`,
  external: `<path ${STROKE} d="M14 4h6v6M20 4l-9 9M19 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1h5"/>`,
  close: `<path ${STROKE} d="M6 6l12 12M18 6L6 18"/>`,
  search: `<circle ${STROKE} cx="11" cy="11" r="6.5"/><path ${STROKE} d="M20 20l-4.2-4.2"/>`,
  plus: `<path ${STROKE} d="M12 5v14M5 12h14"/>`,
  related: `<path ${STROKE} d="M4 6h10M4 12h16M4 18h12"/>`,
  chevron: `<path ${STROKE} d="M9 6l6 6-6 6"/>`,
  alert: `<circle ${STROKE} cx="12" cy="12" r="9"/><path ${STROKE} d="M12 8v5M12 16.5v.01"/>`,
  inbox: `<path ${STROKE} d="M4 13l2.5-7h11L20 13v6H4zM4 13h5l1 2h4l1-2h5"/>`,
  clock: `<circle ${STROKE} cx="12" cy="12" r="9"/><path ${STROKE} d="M12 7v5l3 2"/>`,
  layers: `<path ${STROKE} d="M12 3l9 5-9 5-9-5zM3 13l9 5 9-5"/>`,
  monitor: `<rect ${STROKE} x="3" y="4" width="18" height="12" rx="2"/><path ${STROKE} d="M8 20h8M12 16v4"/>`,
  sun: `<circle ${STROKE} cx="12" cy="12" r="4"/><path ${STROKE} d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>`,
  moon: `<path ${STROKE} d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z"/>`,
  bell: `<path ${STROKE} d="M6 16V11a6 6 0 1 1 12 0v5l2 2H4zM10 21h4"/>`,
  link: `<path ${STROKE} d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>`,
  chat: `<path ${STROKE} d="M4 20l1.4-4A8 8 0 1 1 8 18.6z"/>`,
  send: `<path ${STROKE} d="M21 3L3 10.5l7 2.5 2.5 7z"/><path ${STROKE} d="M21 3l-11 10"/>`,
  xmark: `<path ${STROKE} d="M4 4l16 16M20 4L4 20"/>`,
  mail: `<rect ${STROKE} x="3" y="5" width="18" height="14" rx="2"/><path ${STROKE} d="M3 7l9 6 9-6"/>`,
  bellOff: `<path ${STROKE} d="M3 3l18 18M8.7 5.3A6 6 0 0 1 18 11v4M6 11v5l-2 2h14M10 21h4"/>`,
};
const safeUrl = (u) => (/^https?:\/\//i.test(u || '') ? u : null);
const hostOf = (u) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return ''; } };
function ago(iso) {
  const m = Math.round((Date.now() - new Date(iso)) / 60000);
  if (m < 60) return `${Math.max(m, 1)}m`;
  if (m < 1440) return `${Math.round(m / 60)}h`;
  return `${Math.round(m / 1440)}d`;
}

// One toast at a time; optional action button (Undo, Retry).
let toastTimer;
function toast(msg, action, ms = 2400) {
  clearTimeout(toastTimer);
  const t = h('div', { class: 'toast' }, h('span', { text: msg }),
    action ? h('button', { text: action.label, onclick: () => { toastRoot.replaceChildren(); clearTimeout(toastTimer); action.run(); } }) : null);
  toastRoot.replaceChildren(t);
  toastTimer = setTimeout(() => { toastRoot.replaceChildren(); action?.expire?.(); }, ms);
}

// ───────── theme ─────────
function applyTheme(t) {
  if (t === 'light' || t === 'dark') document.documentElement.dataset.theme = t; else delete document.documentElement.dataset.theme;
  const dark = t === 'dark' || (t !== 'light' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.querySelector('meta[name="theme-color"]').content = dark ? '#161b22' : '#ffffff';
}
const theme = () => localStorage.getItem('nd.theme') || 'system';
applyTheme(theme());
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => applyTheme(theme()));

// ───────── API ─────────
let userId = localStorage.getItem('nd.user');
let token = localStorage.getItem('nd.token');
const api = async (path, opts = {}) => {
  // Only label a request as JSON when it has a body: the server rejects an empty "JSON" body,
  // which silently broke body-less calls like Reset my history and Sign out.
  const headers = opts.body ? { 'Content-Type': 'application/json' } : {};
  if (token) headers['x-nd-token'] = token;
  const res = await fetch(path, { headers, ...opts, body: opts.body ? JSON.stringify(opts.body) : undefined });
  if (!res.ok) {
    let message = '';
    try { message = (await res.json()).error || ''; } catch {}
    throw Object.assign(new Error(message || `HTTP ${res.status}`), { status: res.status, message });
  }
  return res.json();
};

// ───────── event queue ─────────
const queue = [];
function track(type, articleId, value, meta) {
  queue.push({ type, articleId, value: value == null ? undefined : Math.round(value * 10) / 10, meta });
}
function flush(useBeacon = false) {
  if (!queue.length || !userId) return;
  const body = JSON.stringify({ user: userId, token: token || undefined, events: queue.splice(0, queue.length) });
  if (useBeacon && navigator.sendBeacon) navigator.sendBeacon('/api/events', new Blob([body], { type: 'text/plain' }));
  else return fetch('/api/events', { method: 'POST', headers: { 'Content-Type': 'application/json', ...(token ? { 'x-nd-token': token } : {}) }, body, keepalive: true }).catch(() => {});
}
setInterval(flush, 5000);

// Card visibility time → impression events (once per card, when it leaves the screen).
const visibleSince = new Map();
const served = new Map();   // card id -> { f: ranking features, pos } echoed back for training
const impressed = new Set();
let covered = false;         // the story reader is over the feed: cards aren't being looked at
const impressionObserver = new IntersectionObserver((entries) => {
  for (const e of entries) {
    const id = e.target.dataset.id;
    if (e.isIntersecting) { if (!covered) visibleSince.set(id, performance.now()); }
    else if (visibleSince.has(id)) settleCard(id);
  }
}, { threshold: 0.5 });
function settleCard(id) {
  const secs = (performance.now() - visibleSince.get(id)) / 1000;
  visibleSince.delete(id);
  if (secs >= 0.5 && !impressed.has(id)) { impressed.add(id); track('impression', id, secs, served.get(id)); rememberShown(id); }
}
// Stories that have been on screen (kept on this device). When the feed is opened again, new
// stories come first and a "Seen before" line marks where the already-skimmed ones start.
const shownIds = new Set(JSON.parse(localStorage.getItem('nd.shown') || '[]'));
let shownSave;
function rememberShown(id) {
  shownIds.delete(id); shownIds.add(id);
  clearTimeout(shownSave);
  shownSave = setTimeout(() => localStorage.setItem('nd.shown', JSON.stringify([...shownIds].slice(-1500))), 1000);
}
const settleVisibleCards = () => { for (const id of [...visibleSince.keys()]) settleCard(id); };
function resumeVisibleCards() {
  if (!feed) return;
  for (const el of feed.list.querySelectorAll('.card[data-id]')) {
    const r = el.getBoundingClientRect();
    if (r.top < innerHeight && r.bottom > 0) visibleSince.set(el.dataset.id, performance.now());
  }
}

// Reading time in a normal browser tab: from opening a story until the user is back on this tab.
let reading = null;
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && reading && !IN_APP) {
    track('dwell', reading.id, (Date.now() - reading.at) / 1000);
    if (Date.now() - reading.at >= RELATED_AFTER_MS) showRelated(reading.id);
    reading = null;
    flush();
  }
  if (document.visibilityState === 'hidden') { settleVisibleCards(); runPendingHide(); flush(true); }
});
addEventListener('pagehide', () => { runPendingHide(); flush(true); });

// ───────── story reader (desktop popup only) ─────────
// The story slides in over the feed inside this page, so nothing in the window hides or reloads
// (no flicker) and the feed keeps its scroll position. Reading time = seconds the reader was open
// while the popup was visible and focused.
let reader = null;
// external: a page that isn't a Newsdesk story (a Google News result, a Google search) — opened in
// the reader but not counted as reading.
function openStory(item, { fromNotification = false, external = false } = {}) {
  if (!external) markSeen(item.id);
  const url = safeUrl(item.url);
  if (!url) return;
  if (reader) closeStory(false);
  settleVisibleCards();
  covered = true;
  if (!fromNotification && !external) track('click', item.id);   // the server already counted a notification open
  flush();
  const progress = h('div', { class: 'reader-progress loading' });
  const frame = h('iframe', {
    src: url, title: item.title, referrerpolicy: 'no-referrer',
    // No allow-top-navigation: a publisher page can't navigate the app away.
    sandbox: 'allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox',
  });
  // Instant preview from the feed's own data (photo, headline, summary) while the publisher's page
  // loads underneath; it fades away once the page has loaded, or after REVEAL_MAX_MS at most.
  const img = safeUrl(item.image);
  const preview = h('div', { class: 'reader-preview', 'aria-hidden': 'true' },
    img ? h('div', { class: 'pv-img' }, h('img', { src: img, alt: '', referrerpolicy: 'no-referrer' })) : null,
    h('div', { class: 'pv-body' },
      h('div', { class: 'pv-meta', text: `${item.publisher || hostOf(url)}${item.publishedAt ? ' · ' + ago(item.publishedAt) : ''}` }),
      h('h1', { lang: item.lang, text: item.title }),
      usefulSummary(item) ? h('p', { lang: item.lang, text: item.summary }) : null,
      h('div', { class: 'pv-loading' }, h('div', { class: 'spinner' }), h('span', { text: 'Opening the full story…' }))));
  let revealed = false;
  const reveal = () => { if (revealed) return; revealed = true; frame.classList.add('shown'); preview.classList.add('gone'); setTimeout(() => preview.remove(), 400); };
  const revealTimer = setTimeout(reveal, REVEAL_MAX_MS);
  let navs = -1;
  // Reveal when the page has painted (the desktop app reports it), or at the frame's load event.
  frame.addEventListener('load', () => { navs++; progress.className = 'reader-progress done'; reveal(); });
  const btn = (icon, label, fn) => h('button', { class: 'icon-btn', 'aria-label': label, title: label, onclick: fn }, svg(icon, 22));
  const el = h('div', { class: 'reader', role: 'dialog', 'aria-modal': 'true', 'aria-label': item.title, tabindex: '-1' },
    h('div', { class: 'reader-bar' },
      btn(ICON.back, 'Back', () => { if (navs > 0) { navs -= 2; history.back(); } else closeStory(true); }),
      h('div', { class: 'txt' }, h('div', { class: 't', lang: item.lang, text: item.title }), h('div', { class: 'host', text: `${item.publisher} · ${hostOf(url)}` })),
      btn(ICON.share, 'Share', (e) => shareStory(item, e.currentTarget)),
      btn(ICON.external, 'Open in browser', () => window.open(url, '_blank', 'noopener')),
      btn(ICON.close, 'Back to feed (Esc)', () => closeStory(true)),
      progress,
    ),
    h('div', { class: 'reader-body' }, frame, preview),
  );
  readerRoot.replaceChildren(el);
  document.title = 'Newsdesk — reading';
  reader = { el, id: external ? null : item.id, ms: 0, last: performance.now(), returnFocus: document.activeElement, revealTimer, reveal };
  reader.timer = setInterval(tickReader, 1000);
  el.focus({ preventScroll: true });   // keyboard users land in the reader; no ring on a button
}
function tickReader() {
  if (!reader) return;
  const now = performance.now();
  // A top-level story view takes keyboard focus from this page, so there only visibility counts.
  if (document.visibilityState === 'visible' && (reader.native || document.hasFocus())) reader.ms += now - reader.last;
  reader.last = now;
}
function closeStory(animate = true) {
  if (!reader) return;
  tickReader();
  clearInterval(reader.timer);
  clearTimeout(reader.revealTimer);
  const r = reader;
  reader = null;
  document.title = 'Newsdesk';     // tells the desktop app to remove a top-level story view
  if (r.id) track('dwell', r.id, Math.min(600, r.ms / 1000));
  flush();
  if (r.id && r.ms >= RELATED_AFTER_MS) showRelated(r.id);
  covered = false;
  resumeVisibleCards();
  if (animate && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
    r.el.classList.add('closing');
    r.el.addEventListener('animationend', () => r.el.remove(), { once: true });
    setTimeout(() => r.el.remove(), 300);   // animations can be paused (window in the background)
  } else r.el.remove();
  if (r.returnFocus?.isConnected) r.returnFocus.focus({ preventScroll: true });
}
// Messages from the desktop app (desktop/discover-desk/main.js).
addEventListener('nd:hidden', () => closeStory(false));          // popup hid itself (clicked away)
addEventListener('nd:open-story', (e) => {                        // a desktop notification was clicked
  const d = e.detail || {};
  if (/^\d+$/.test(String(d.articleId)) && safeUrl(d.url)) openStory({ id: String(d.articleId), url: d.url, title: d.title || '', publisher: d.publisher || hostOf(d.url), lang: d.lang }, { fromNotification: true });
});
// The app opened the story as a top-level page under our reader bar (the site refuses to run
// embedded). Keep the bar; drop our frame and preview; keep counting reading time.
addEventListener('nd:story-ready', () => reader?.reveal());
addEventListener('nd:story-native', () => {
  if (!reader) return;
  reader.native = true;
  clearTimeout(reader.revealTimer);
  reader.el.querySelector('.reader-body').replaceChildren();
  reader.el.querySelector('.reader-progress').className = 'reader-progress done';
});
addEventListener('nd:close-story', () => closeStory(true));
// ───────── refreshing: three ways only ─────────
// The feed reloads only when:
//   1. the person presses ↻ (or a Retry button);
//   2. it was last refreshed AUTO_REFRESH_AFTER_MS (10 h) ago or more — checked every minute, when
//      the popup opens again and when a browser tab comes back; never while a story, search or menu
//      is open, and never while the person is scrolling or tapping (it waits until they've been
//      still for a minute);
//   3. after a start or a sleep the collector is catching up: "Getting today's news…", then one
//      refresh once fresh news is in (waitForFresh, below).
let lastInput = Date.now();
for (const t of ['pointerdown', 'keydown', 'wheel', 'touchstart']) addEventListener(t, () => { lastInput = Date.now(); }, { passive: true, capture: true });
addEventListener('scroll', () => { lastInput = Date.now(); }, { passive: true });
function autoRefreshDue({ checkIdle = true } = {}) {
  if (!feed || reader || searchOpen || location.hash || refreshing || menuRoot.firstChild) return false;
  if (Date.now() - feed.loadedAt < AUTO_REFRESH_AFTER_MS) return false;
  return !checkIdle || Date.now() - lastInput >= IDLE_BEFORE_REFRESH_MS;
}
// Popup opened again / tab back: the 10-hour refresh if due; and after a sleep (the collector hasn't
// fetched for a while), wait for fresh news.
const onBack = () => { if (autoRefreshDue({ checkIdle: false })) refreshFeed({ quiet: true }).then(waitForFresh); else waitForFresh(); };
addEventListener('nd:shown', onBack);
document.addEventListener('visibilitychange', () => { if (!IN_APP && document.visibilityState === 'visible') onBack(); });
setInterval(() => { if (document.visibilityState === 'visible' && autoRefreshDue()) refreshFeed({ quiet: true }).then(waitForFresh); }, 60e3);

// ───────── catching up after sleep ─────────
// If the collector hasn't fetched for a while (the laptop was asleep or just booted), say so and
// refresh by itself once a fresh fetch has been processed — instead of showing yesterday's feed.
const STALE_FETCH_MS = 15 * 60e3;
let waitingFresh = false;
async function waitForFresh() {
  if (waitingFresh || !feed) return;
  let s;
  try { s = await api('/api/stats'); } catch { return; }
  // last_ready: newest article that's been processed (only those can be shown). After a long
  // sleep the catch-up fetch brings thousands, which take a few minutes to process.
  const last = Date.parse(s.last_ready || 0);
  if (Date.now() - last < STALE_FETCH_MS) return;
  waitingFresh = true;
  toast("Getting today's news…", null, 60e3);
  try {
    for (let i = 0; i < 60; i++) {                                  // up to 10 minutes
      await new Promise((r) => setTimeout(r, 10e3));
      try { s = await api('/api/stats'); } catch { continue; }
      if (Date.now() - Date.parse(s.last_ready || 0) < STALE_FETCH_MS && s.pending_embed < 100) {
        if (!reader) await refreshFeed();                           // toasts "N new stories"
        else feed.loadedAt = 0;                                     // refresh when the reader closes
        return;
      }
      if (i % 5 === 4) toast("Getting today's news…", null, 60e3);
    }
    toast("Couldn't get fresh news — check your connection", { label: 'Retry', run: () => refreshFeed() }, 5000);
  } finally { waitingFresh = false; }
}

// ───────── hide with undo ─────────
let pendingHide = null;
function runPendingHide() {
  if (!pendingHide) return;
  const p = pendingHide;
  pendingHide = null;
  p.commit();
  flush();
}
function hideCard(cardEl, label, commit) {
  runPendingHide();
  const next = cardEl.nextElementSibling;
  const parent = cardEl.parentNode;
  const focusTarget = cardEl.nextElementSibling?.querySelector?.('.card-link') || cardEl.previousElementSibling?.querySelector?.('.card-link');
  if (visibleSince.has(cardEl.dataset.id)) settleCard(cardEl.dataset.id);
  impressionObserver.unobserve(cardEl);
  cardEl.remove();
  focusTarget?.focus({ preventScroll: true });
  pendingHide = { commit };
  toast(label, {
    label: 'Undo',
    run: () => { pendingHide = null; parent.insertBefore(cardEl, next && next.parentNode === parent ? next : null); impressionObserver.observe(cardEl); cardEl.querySelector('.card-link')?.focus({ preventScroll: true }); },
    expire: runPendingHide,
  }, UNDO_MS);
}

// ───────── share ─────────
// Phones with a system share menu get it; the desktop popup (no share menu on Linux) gets a sheet
// with the usual targets, each opened in the system browser / mail app.
async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch {}
  const ta = h('textarea', { style: 'position:fixed;opacity:0' }); ta.value = text; document.body.append(ta); ta.select();
  const ok = document.execCommand('copy'); ta.remove(); return ok;
}
async function shareStory(item, opener) {
  const url = safeUrl(item.url);
  if (!url) return;
  if (item.id) track('share', item.id);   // (a Google News result isn't a Newsdesk story)
  flush();
  if (!IN_APP && navigator.share) { try { await navigator.share({ title: item.title, url }); } catch {} return; }
  const text = item.title ? `${item.title} ${url}` : url;
  const q = encodeURIComponent;
  const targets = [
    [ICON.link, 'Copy link', async () => toast((await copyText(url)) ? 'Link copied' : "Couldn't copy the link")],
    [ICON.chat, 'WhatsApp', () => window.open(`https://wa.me/?text=${q(text)}`, '_blank', 'noopener')],
    [ICON.send, 'Telegram', () => window.open(`https://t.me/share/url?url=${q(url)}&text=${q(item.title || '')}`, '_blank', 'noopener')],
    [ICON.xmark, 'X', () => window.open(`https://x.com/intent/post?url=${q(url)}&text=${q(item.title || '')}`, '_blank', 'noopener')],
    [ICON.mail, 'Email', () => window.open(`mailto:?subject=${q(item.title || 'Story')}&body=${q(url)}`, '_blank')],
  ];
  const close = () => { menuRoot.replaceChildren(); sheetClosed(); if (opener?.isConnected) opener.focus({ preventScroll: true }); };
  const sheet = h('div', { class: 'sheet share', role: 'menu', 'aria-label': 'Share story' },
    h('div', { class: 'why' }, h('div', { class: 'sheet-title', lang: item.lang, text: item.title || url })),
    h('div', { class: 'share-row' }, targets.map(([icon, label, run]) => h('button', { role: 'menuitem', onclick: () => { menuRoot.replaceChildren(); sheetClosed(); run(); } }, h('span', { class: 'disc' }, svg(icon)), h('span', { text: label })))));
  sheet.addEventListener('keydown', (e) => {
    const items = [...sheet.querySelectorAll('[role="menuitem"]')];
    const i = items.indexOf(document.activeElement);
    if (e.key === 'ArrowDown' || e.key === 'ArrowRight') { items[(i + 1) % items.length].focus(); e.preventDefault(); }
    else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') { items[(i - 1 + items.length) % items.length].focus(); e.preventDefault(); }
    else if (e.key === 'Tab') e.preventDefault();
  });
  toastRoot.replaceChildren();
  menuRoot.replaceChildren(h('div', { class: 'sheet-backdrop', onclick: close }), sheet);
  menuRoot.close = close;
  sheetOpened();
  sheet.querySelector('[role="menuitem"]').focus();
}
// While a sheet is open over a story shown by the desktop app's top-level view, the title tells
// the app to step that view aside (it sits above this page).
function sheetOpened() { if (reader?.native) document.title = 'Newsdesk — reading · menu'; }
function sheetClosed() { if (reader?.native) document.title = 'Newsdesk — reading'; }

// ───────── overflow menu ─────────
function openMenu(item, cardEl, opener) {
  const close = () => { menuRoot.replaceChildren(); if (opener.isConnected) opener.focus({ preventScroll: true }); };
  const act = (fn) => () => { menuRoot.replaceChildren(); fn(); flush(); };
  const mi = (icon, text, fn) => h('button', { role: 'menuitem', onclick: act(fn) }, svg(icon), h('span', { lang: item.lang, text }));
  const sheet = h('div', { class: 'sheet', role: 'menu', 'aria-label': 'Story options' },
    h('div', { class: 'why' }, h('div', { class: 'sheet-title', lang: item.lang, text: item.title }), item.reason ? `Why you're seeing this: ${item.reason}` : item.publisher),
    mi(ICON.bookmark, 'Save', () => { track('save', item.id); toast('Saved', { label: 'View', run: () => { location.hash = '#saved'; } }, 3500); }),
    mi(ICON.share, 'Share', () => shareStory(item, opener)),
    mi(ICON.related, 'More like this', () => showRelated(item.id, { scroll: true, fromMenu: true })),
    h('hr'),
    mi(ICON.thumbDown, 'Not interested in this story', () => hideCard(cardEl, 'Fewer stories like this', () => track('dislike', item.id))),
    mi(ICON.tagOff, `Don't show ${item.topicLabel}`, () => hideCard(cardEl, `${item.topicLabel} hidden`, () => track('hide_topic', item.id, null, { topic: item.topics[0] }))),
    mi(ICON.ban, `Hide stories from ${item.publisher}`, () => hideCard(cardEl, `${item.publisher} hidden`, () => track('hide_source', item.id, null, { publisher: item.publisher }))),
  );
  sheet.addEventListener('keydown', (e) => {
    const items = [...sheet.querySelectorAll('[role="menuitem"]')];
    const i = items.indexOf(document.activeElement);
    if (e.key === 'ArrowDown') { items[(i + 1) % items.length].focus(); e.preventDefault(); }
    else if (e.key === 'ArrowUp') { items[(i - 1 + items.length) % items.length].focus(); e.preventDefault(); }
    else if (e.key === 'Tab') e.preventDefault();
  });
  toastRoot.replaceChildren();   // a leftover toast must not cover menu items
  menuRoot.replaceChildren(h('div', { class: 'sheet-backdrop', onclick: close }), sheet);
  menuRoot.close = close;
  sheet.querySelector('[role="menuitem"]').focus();
}

// The ⋮ menu in the top bar: the app's pages.
const PERSON = `<circle ${STROKE} cx="12" cy="8" r="4"/><path ${STROKE} d="M4 20c1.5-4 4.5-6 8-6s6.5 2 8 6"/>`;
const SLIDERS = `<path ${STROKE} d="M4 7h10M18 7h2M4 17h4M12 17h8"/><circle ${STROKE} cx="16" cy="7" r="2"/><circle ${STROKE} cx="10" cy="17" r="2"/>`;
function openPageMenu(opener) {
  const close = () => { menuRoot.replaceChildren(); if (opener.isConnected) opener.focus({ preventScroll: true }); };
  const go = (hash) => () => { menuRoot.replaceChildren(); if (searchOpen) closeSearch(); location.hash = hash; };
  const mi = (icon, text, fn, current) => h('button', { role: 'menuitem', 'aria-current': current ? 'page' : null, onclick: fn }, svg(icon), h('span', { text }));
  const sheet = h('div', { class: 'sheet page-menu', role: 'menu', 'aria-label': 'Menu' },
    mi(ICON.layers, 'Feed', go(''), !location.hash && !searchOpen),
    mi(PERSON, 'Your interests', go('#me'), location.hash === '#me'),
    mi(ICON.bookmark, 'Saved stories', go('#saved'), location.hash === '#saved'),
    mi(SLIDERS, 'Advanced settings', go('#advanced'), ['#advanced', '#publishers', '#feeds', '#add-feed'].includes(location.hash)));
  sheet.addEventListener('keydown', (e) => {
    const items = [...sheet.querySelectorAll('[role="menuitem"]')];
    const i = items.indexOf(document.activeElement);
    if (e.key === 'ArrowDown') { items[(i + 1) % items.length].focus(); e.preventDefault(); }
    else if (e.key === 'ArrowUp') { items[(i - 1 + items.length) % items.length].focus(); e.preventDefault(); }
    else if (e.key === 'Tab') e.preventDefault();
  });
  toastRoot.replaceChildren();
  menuRoot.replaceChildren(h('div', { class: 'sheet-backdrop page-menu-backdrop', onclick: close }), sheet);
  menuRoot.close = close;
  sheet.querySelector('[role="menuitem"]').focus();
}

// ───────── feed ─────────
let feed = null;
// Pressing on a card starts connecting to the publisher (DNS + TLS) before the click completes.
const warmed = new Set(), prefetched = new Set();
const MAX_PREFETCH = 12;              // per visit: hovering over many cards mustn't burn data
function warmUp(e) {
  if (!IN_APP) return;
  let url;
  try { url = new URL(e.currentTarget.href); } catch { return; }
  if (!warmed.has(url.origin)) { warmed.add(url.origin); document.head.append(h('link', { rel: 'preconnect', href: url.origin })); }
  // Fetch the article page itself, so the reader loads it from cache when the click lands.
  if (!prefetched.has(url.href) && prefetched.size < MAX_PREFETCH) {
    prefetched.add(url.href);
    document.head.append(h('link', { rel: 'prefetch', href: url.href, as: 'document' }));
  }
}
// Mouse resting on a card for 120 ms counts as intent (touch uses pointerdown).
let hoverTimer;
function hoverIntent(e) {
  if (e.pointerType !== 'mouse') return;
  clearTimeout(hoverTimer);
  const target = e.currentTarget;
  hoverTimer = setTimeout(() => warmUp({ currentTarget: target }), 120);
}
// Many feeds send the headline again as the summary (verbatim or lightly reworded); show a summary
// only if it adds at least 6 words the headline doesn't already have.
const wordsOf = (t) => String(t || '').toLowerCase().replace(/[^\p{L}\p{N}\p{M}]+/gu, ' ').trim().split(' ').filter(Boolean);
function usefulSummary(item) {
  const sw = wordsOf(item.summary);
  if (sw.length < 6) return false;
  const tw = new Set(wordsOf(item.title));
  return sw.filter((w) => !tw.has(w)).length >= 6;
}
// Stories already opened look read (dimmed headline), like visited links. Kept on this device.
const seen = new Set(JSON.parse(localStorage.getItem('nd.seen') || '[]'));
function markSeen(id) {
  id = String(id);
  if (seen.has(id)) return;
  seen.add(id);
  localStorage.setItem('nd.seen', JSON.stringify([...seen].slice(-600)));
  document.querySelector(`.card[data-id="${CSS.escape(id)}"]`)?.classList.add('seen');
}

function card(item, lead) {
  const url = safeUrl(item.url);
  const img = safeUrl(item.image);
  const onClick = (e) => {
    if (IN_APP) { e.preventDefault(); openStory(item); return; }
    track('click', item.id);
    markSeen(item.id);
    reading = { id: item.id, at: Date.now() };
    flush();
  };
  const likeBtn = h('button', { class: 'icon-btn', 'aria-label': 'Like', 'aria-pressed': 'false' }, svg(ICON.heart));
  likeBtn.addEventListener('click', () => {
    const on = likeBtn.getAttribute('aria-pressed') !== 'true';
    likeBtn.setAttribute('aria-pressed', String(on));
    likeBtn.classList.toggle('on', on);
    likeBtn.replaceChildren(svg(on ? ICON.heartOn : ICON.heart));
    if (on) {
      track('like', item.id); flush();
      // ♡ reads as "save" to many people: say once what it does.
      if (!localStorage.getItem('nd.likeHint')) { localStorage.setItem('nd.likeHint', '1'); toast('Liked — you’ll see more like this. To keep a story, use ⋯ → Save.', null, 4500); }
    }
  });
  const showOutlets = item.outlets > 1 && !/sources/.test(item.reason || '');
  // Time and coverage as small icons (tooltips + screen-reader labels carry the words).
  // "5h · +3 sources" in plain words: no icons to decode.
  const more = item.outlets - 1;
  const when = () => h('span', { class: 'when' },
    h('span', { title: new Date(item.publishedAt).toLocaleString(), 'aria-label': `${ago(item.publishedAt)} ago` }, ago(item.publishedAt)),
    showOutlets ? h('span', { class: 'more', title: `Also covered by ${more} more ${more === 1 ? 'source' : 'sources'}` }, `+${more} ${more === 1 ? 'source' : 'sources'}`) : null);
  const image = h('img', {
    src: img, alt: '', loading: lead ? 'eager' : 'lazy', decoding: 'async', referrerpolicy: 'no-referrer',
    // Photos the server couldn't measure are checked here: a blurry one drops its story too.
    onload: (e) => {
      const im = e.target;
      if (im.naturalWidth < MIN_W || im.naturalHeight < MIN_H) { if (visibleSince.has(item.id)) settleCard(item.id); impressionObserver.unobserve(el); el.remove(); return; }
      if (lead && !shapeKnown) im.closest('.img-wrap').style.aspectRatio = leadShape(im.naturalWidth, im.naturalHeight);
      if (!lead && im.naturalWidth > im.naturalHeight) im.classList.add('wide');
      im.classList.add('loaded');
    },
    // A story whose photo won't load is dropped, like stories without one.
    onerror: () => { if (visibleSince.has(item.id)) settleCard(item.id); impressionObserver.unobserve(el); el.remove(); },
  });
  const title = h('h3', { class: 'card-title', lang: item.lang, text: item.title });
  // The big photo keeps its own shape, up to square; a taller one has its bottom trimmed. Known sizes
  // reserve the space up front; unknown ones settle when the photo loads.
  const shapeKnown = !!(item.imageW && item.imageH);
  const wrapStyle = lead && shapeKnown ? `aspect-ratio: ${leadShape(item.imageW, item.imageH)}` : null;
  const explore = item.reason === 'Something new for you';
  const el = h('article', { class: `card ${lead ? 'lead' : 'row'}${seen.has(String(item.id)) ? ' seen' : ''}`, 'data-id': item.id },
    lead
      ? h('a', { class: 'card-link', href: url, target: '_blank', rel: 'noopener noreferrer', onclick: onClick, onpointerdown: warmUp, onpointerenter: hoverIntent, onpointerleave: () => clearTimeout(hoverTimer) },
          h('div', { class: 'img-wrap', style: wrapStyle }, image,
            h('div', { class: 'overlay' }, item.breaking ? h('span', { class: 'breaking', text: 'Breaking' }) : null, h('span', { class: 'pub', text: item.publisher }), when())),
          h('div', { class: 'body' }, title, usefulSummary(item) ? h('p', { class: 'summary', lang: item.lang, text: item.summary }) : null))
      : h('a', { class: 'card-link', href: url, target: '_blank', rel: 'noopener noreferrer', onclick: onClick, onpointerdown: warmUp, onpointerenter: hoverIntent, onpointerleave: () => clearTimeout(hoverTimer) },
          // Breaking sits above the headline as a small kicker (on the footer line it crowded out the time).
          h('div', { class: 'text' }, item.breaking ? h('span', { class: 'breaking kicker', text: 'Breaking' }) : null, title),
          h('div', { class: 'img-wrap' }, image)),
    h('div', { class: 'foot' },
      // Row cards: the headline leads; source and time sit quietly down here (the lead card shows
      // them on its photo).
      lead ? h('span', { class: 'src' }) : h('span', { class: 'src' }, h('span', { class: 'pub', text: item.publisher }), when()),
      // Why it's here lives in the ⋯ sheet. Only "something new" gets a mark.
      explore ? h('span', { class: 'reason explore', 'aria-label': item.reason }, svg(ICON.spark, 12)) : null,
      h('div', { class: 'actions' }, likeBtn,
        h('button', { class: 'icon-btn', 'aria-label': 'More options', 'aria-haspopup': 'menu', onclick: (e) => openMenu(item, el, e.currentTarget) }, svg(ICON.more)))),
  );
  served.set(item.id, { f: item.f, pos: feed?.count ?? 0 });
  impressionObserver.observe(el);
  return el;
}

function skeletons() {
  const sk = (cls) => h('div', { class: `sk ${cls}` });
  const row = () => h('div', { class: 'card skeleton row' }, h('div', {}, sk('line'), sk('line'), sk('line short')), sk('thumb'));
  return h('div', { 'aria-hidden': 'true' },
    h('div', { class: 'card skeleton lead' }, sk('img'), sk('line'), sk('line'), sk('line short')),
    row(), row(), row(), row());
}

function stateView(icon, title, text, buttons) {
  return h('div', { class: 'state' }, h('div', { style: 'display:inline-block;color:var(--faint)' }, svg(icon, 40)), h('h2', { text: title }), h('p', { text }), h('div', { class: 'btn-row' }, buttons));
}

// Add a page of items: day headings, lead card for each new day, skip anything already shown.
// The lead needs a sharp photo (≥ 640px wide, measured at ingest); if the day's first story's photo
// isn't, one of the next two that is takes the lead spot.
const LEAD_MIN_W = 640, MIN_W = 300, MIN_H = 170;
const BIG_TOP = 10;   // the feed's first 10 stories get the full-width photo (if it's sharp enough), like each day's first
const leadable = (it) => (it.imageW || 0) >= LEAD_MIN_W;
// The big photo's frame: the photo's own shape, but never taller than square.
const leadShape = (w, hgt) => (w > 0 && hgt > 0 ? String(Math.max(1, w / hgt).toFixed(3)) : '16 / 9');
function renderItems(items) {
  items = [...items];
  // First page of a fresh feed: within the first day, unseen stories first, then the ones already
  // shown on an earlier visit, behind a quiet divider.
  let dividerBefore = null;
  if (!feed.count && feed.seenBefore.size) {
    const day = items[0]?.day;
    const first = items.filter((it) => it.day === day), rest = items.slice(first.length);
    const fresh = first.filter((it) => !feed.seenBefore.has(it.id)), old = first.filter((it) => feed.seenBefore.has(it.id));
    if (fresh.length >= 3 && old.length) { items = [...fresh, ...old, ...rest]; dividerBefore = old[0].id; }
  }
  for (let i = 0; i < items.length; i++) {
    const newDay = items[i].day !== (i ? items[i - 1].day : feed.lastDay);
    if (!newDay || leadable(items[i])) continue;
    const j = [i + 1, i + 2, i + 3, i + 4].find((k) => items[k] && items[k].day === items[i].day && leadable(items[k]));
    if (j) items.splice(i, 0, items.splice(j, 1)[0]);
  }
  const frag = document.createDocumentFragment();
  for (const item of items) {
    if (feed.ids.has(item.id) || !safeUrl(item.image)) continue;
    feed.ids.add(item.id);
    const newDay = item.day !== feed.lastDay;
    if (newDay) { feed.lastDay = item.day; frag.append(h('h2', { class: 'day', text: item.dayLabel })); }
    if (item.id === dividerBefore) frag.append(h('div', { class: 'seen-divider', role: 'separator' }, h('span', { text: 'Seen before' })));
    frag.append(card(item, (newDay || feed.count < BIG_TOP) && leadable(item)));
    feed.count++;
  }
  feed.list.append(frag);
}

// Fires when the 3rd-from-last loaded card scrolls into view: no button, no click.
const prefetchObserver = new IntersectionObserver((entries) => {
  if (entries.some((e) => e.isIntersecting)) loadMore();
}, { rootMargin: '0px 0px 300px 0px' });
function armPrefetch() {
  prefetchObserver.disconnect();
  if (feed.done || feed.paused) return;
  const cards = feed.list.querySelectorAll('.card');
  const trigger = cards[Math.max(0, cards.length - PREFETCH_FROM_END)];
  if (trigger) prefetchObserver.observe(trigger);
  prefetchObserver.observe(feed.sentinel);   // backstop: a fast fling can skip the trigger card
}

const feedUrl = (session, offset) => `/api/feed?user=${userId}&session=${session}&offset=${offset}&limit=${PAGE_SIZE}&tz=${-new Date().getTimezoneOffset()}`;

async function loadMore() {
  if (!feed || feed.loading || feed.done || feed.paused) return;
  feed.loading = true;
  feed.tail.replaceChildren(h('div', { class: 'loader', 'aria-label': 'Loading more stories' }, h('div', { class: 'spinner' })));
  try {
    const r = await api(feedUrl(feed.session, feed.offset));
    renderItems(r.items);
    feed.offset = r.nextOffset;
    feed.done = r.done;
    feed.tail.replaceChildren(feed.done ? h('p', { class: 'end', text: "You're all caught up" }) : '');
  } catch (e) {
    if (e.status === 404) { forget(); return route(); }
    // Pause auto-paging until the user retries, so a dead connection doesn't loop.
    feed.paused = true;
    feed.tail.replaceChildren(h('div', { class: 'inline-state' }, h('span', { text: "Couldn't load more stories" }),
      h('button', { class: 'btn', text: 'Retry', onclick: () => { feed.paused = false; loadMore(); } })));
  } finally {
    feed.loading = false;
    armPrefetch();
  }
}

function newFeedState(session) {
  const list = h('div', { class: 'feed' });
  const tail = h('div');
  const sentinel = h('div', { style: 'height:1px', 'aria-hidden': 'true' });
  return { list, tail, sentinel, session, offset: 0, done: false, loading: false, paused: false, lastDay: null, ids: new Set(), count: 0, loadedAt: Date.now(), seenBefore: new Set(shownIds) };
}

// The feed refreshes only on ↻ or the 10-hour auto-refresh. Opening another page (Your interests,
// Saved, Advanced settings) parks it; coming back puts the same list back at the same place.
let parked = null;                 // { f: feed state, y: scroll position }
function parkFeed() {
  if (feed && feed.list.isConnected && !view.hidden) parked = { f: feed, y: scrollY };
  else if (feed && feed.list.isConnected) parked = { f: feed, y: feedScroll };
  feed = null;
}
function restoreFeed() {
  if (!parked || !parked.f.count) { parked = null; return false; }
  const { f, y } = parked;
  parked = null;
  feed = f;
  view.replaceChildren(f.list, f.tail, f.sentinel);
  scrollTo(0, y);
  armPrefetch();
  drawTileLevel();
  return true;
}
async function showFeed() {
  parked = null;
  feed = newFeedState(crypto.randomUUID());
  const f = feed;
  view.replaceChildren(f.list, f.tail, f.sentinel);
  scrollTo(0, 0);
  f.loading = true;
  const sk = setTimeout(() => { if (feed === f && !f.count) f.list.replaceChildren(skeletons()); }, SKELETON_DELAY_MS);
  setRefreshing(true);
  try {
    const r = await api(feedUrl(f.session, 0));
    clearTimeout(sk);
    if (feed !== f) return;
    f.list.replaceChildren();
    renderItems(r.items);
    f.offset = r.nextOffset;
    f.done = r.done;
    if (!f.count) {
      f.done = true;
      f.list.replaceChildren(stateView(ICON.inbox, 'No stories yet', 'Newsdesk may still be fetching, or your languages, topics and hidden items leave nothing to show.', [
        h('button', { class: 'btn', text: 'Refresh', onclick: () => refreshFeed() }),
        h('button', { class: 'btn', text: 'Your interests', onclick: () => { location.hash = '#me'; } }),
      ]));
    } else if (f.done) f.tail.replaceChildren(h('p', { class: 'end', text: "You're all caught up" }));
  } catch (e) {
    clearTimeout(sk);
    if (feed !== f) return;
    if (e.status === 404) { forget(); return route(); }
    f.done = true;
    f.list.replaceChildren(stateView(ICON.alert, "Couldn't load stories", 'Check that Newsdesk is running, then try again.', [h('button', { class: 'btn', text: 'Try again', onclick: () => showFeed() })]));
  } finally {
    if (feed === f) { f.loading = false; armPrefetch(); }
    setRefreshing(false);
  }
  if (feed === f) waitForFresh();      // just started / woke up: fresh news is on its way
  if (feed === f && f.count) offerSuggestion(f);
}

// Refresh: keep the current cards until the new list arrives, then swap and report what changed.
let refreshing = false;
const refreshBtn = document.getElementById('refresh-btn');
// The refresh tile's fill takes 1.8 s; a refresh is often quicker, so the animation always finishes
// the fill it's in rather than stopping half-full.
const TILE_FILL_MS = 1800;
let tileStart = 0, tileStop = 0;
// How fresh the feed is, at a glance: the tile is full just after a refresh and drains to empty over
// TILE_EMPTY_AFTER_MS. Updated every minute and after each refresh; the button's label says the age.
let lastRefreshAt = Date.now();
function drawTileLevel() {
  if (feed?.loadedAt) lastRefreshAt = feed.loadedAt;
  const age = Date.now() - lastRefreshAt;
  const level = Math.max(0, Math.min(1, 1 - age / TILE_EMPTY_AFTER_MS));
  // Water surface at 22 − 20 × level (the tile spans 2…22): even steps; empty = wholly below the tile.
  refreshBtn.style.setProperty('--rt-y', `${(level <= 0 ? 22 : 18 - 21 * level).toFixed(2)}px`);
  const mins = Math.round(age / 60e3);
  const when = mins < 1 ? 'just now' : mins < 60 ? `${mins} min ago` : `${Math.round(mins / 60)} h ago`;
  refreshBtn.title = `Refresh (last refreshed ${when})`;
  refreshBtn.setAttribute('aria-label', `Refresh the feed, last refreshed ${when}`);
}
setInterval(drawTileLevel, 60e3);
function setRefreshing(on) {
  refreshing = on;
  refreshBtn.setAttribute('aria-busy', String(on));
  clearTimeout(tileStop);
  if (on) {
    if (!refreshBtn.classList.contains('refreshing')) { tileStart = Date.now(); refreshBtn.classList.add('refreshing'); }
  } else {
    const left = TILE_FILL_MS - ((Date.now() - tileStart) % TILE_FILL_MS);
    tileStop = setTimeout(() => { drawTileLevel(); refreshBtn.classList.remove('refreshing'); }, left);
  }
}
async function refreshFeed({ quiet = false } = {}) {
  if (refreshing) return;
  if (!userId) return route();
  if (!feed || location.hash) { if (location.hash) location.hash = ''; else showFeed(); return; }
  const old = feed;
  if (old.loading) return;
  setRefreshing(true);
  const next = newFeedState(crypto.randomUUID());
  try {
    const r = await api(feedUrl(next.session, 0));
    settleVisibleCards();
    const before = old.ids;
    feed = next;
    renderItems(r.items);
    next.offset = r.nextOffset;
    next.done = r.done;
    if (!next.count) { feed = old; if (!quiet) toast("You're up to date"); return; }
    for (const el of old.list.querySelectorAll('.card')) impressionObserver.unobserve(el);
    view.replaceChildren(next.list, next.tail, next.sentinel);
    if (next.done) next.tail.replaceChildren(h('p', { class: 'end', text: "You're all caught up" }));
    scrollTo({ top: 0 });
    armPrefetch();
    if (!quiet) {
      const fresh = [...next.ids].filter((id) => !before.has(id)).length;
      toast(fresh ? `${fresh} new ${fresh === 1 ? 'story' : 'stories'}` : "You're up to date");
    }
  } catch (e) {
    feed = old;
    if (e.status === 404) { forget(); return route(); }
    if (!quiet) toast("Couldn't refresh", { label: 'Retry', run: () => refreshFeed() }, 5000);
  } finally {
    setRefreshing(false);
  }
}

// ───────── Google sign-in (one-time link, finished in the real browser) ─────────
function forget() {
  localStorage.removeItem('nd.user'); localStorage.removeItem('nd.token');
  userId = null; token = null; parked = null;
}
let signingIn = false;
async function startSignIn() {
  if (signingIn) return;
  signingIn = true;
  try {
    const { code, expiresInMinutes } = await api('/api/auth/link', { method: 'POST', body: { anonId: userId } });
    // Google only accepts http://localhost (not a bare IP) as a local sign-in origin.
    const origin = location.origin.replace('://127.0.0.1', '://localhost');
    window.open(`${origin}/login?link=${encodeURIComponent(code)}`, '_blank', 'noopener');
    toast('Finish signing in in your browser…', null, 6000);
    const until = Date.now() + expiresInMinutes * 60e3;
    while (Date.now() < until) {
      await new Promise((r) => setTimeout(r, 2000));
      let r;
      try { r = await api(`/api/auth/link/${encodeURIComponent(code)}`); } catch { break; }
      if (r.token) {
        flush();
        userId = r.id; token = r.token;
        localStorage.setItem('nd.user', userId); localStorage.setItem('nd.token', token);
        toast('Signed in');
        location.hash = '';
        return route();
      }
    }
    toast('Sign-in timed out');
  } finally {
    signingIn = false;
  }
}
async function signOut() {
  flush();
  await api('/api/auth/logout', { method: 'POST' }).catch(() => {});
  forget();
  location.hash = '';
  route();
}
let authConfig = null;
const getAuthConfig = async () => (authConfig ??= await api('/api/auth/config'));

// ───────── browser notifications (Web Push) ─────────
const pushSupported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
const b64ToBytes = (b64) => Uint8Array.from(atob(b64.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (b64.length % 4)) % 4)), (c) => c.charCodeAt(0));
async function enablePush() {
  if (!pushSupported()) { toast('This browser does not support notifications'); return false; }
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') { toast('Notifications are blocked for this site'); return false; }
  const reg = await navigator.serviceWorker.register('/sw.js');
  await navigator.serviceWorker.ready;
  const { publicKey } = await api('/api/push/key');
  const sub = (await reg.pushManager.getSubscription()) || await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(publicKey) });
  await api('/api/push/subscribe', { method: 'POST', body: { user: userId, subscription: sub.toJSON() } });
  return true;
}
// Keep an existing subscription registered with the server (it can change).
async function refreshPush() {
  if (!userId || !pushSupported() || Notification.permission !== 'granted' || IN_APP) return;
  try { await enablePush(); } catch {}
}

// ───────── onboarding ─────────
// Topic tiles: icon + English name + Hindi name. The action bar stays pinned at the bottom so
// "Show my feed" is always in reach, with a live count.
const TOPIC_ICON = {
  'india-politics': '🏛️', world: '🌍', 'us-politics': '🇺🇸', business: '💼', markets: '📈', tech: '💻', ai: '🤖',
  science: '🔭', health: '🩺', environment: '🌱', cricket: '🏏', football: '⚽', sports: '🏅', bollywood: '🎬',
  'us-sports': '🏈', motorsport: '🏎️', entertainment: '📺', gaming: '🎮', auto: '🚗', crime: '⚖️', states: '🏙️', education: '🎓', religion: '🛕', lifestyle: '🍽️',
};
const CHECK = `<path ${STROKE} d="M5 12.5l4.5 4.5L19 7.5"/>`;
// Language grid: native name, English name underneath. Used by onboarding and the interests page.
// { show: n }: only the picked languages and the first n, plus a "More languages" button.
// Up front on the welcome screen, in this order (the rest are under "More languages").
const LANG_FIRST = ['en', 'hi', 'pa', 'bn', 'ta', 'te'];
function languageGrid(languages, selected, onChange, { show } = {}) {
  if (show) {
    const rank = (l) => (selected.has(l.id) ? -1 : 0) + (LANG_FIRST.includes(l.id) ? LANG_FIRST.indexOf(l.id) / 100 : 1);
    languages = [...languages].sort((a, b) => rank(a) - rank(b));
  }
  const first = show ? new Set(languages.slice(0, Math.max(show, selected.size)).map((l) => l.id)) : null;
  const grid = h('div', { class: 'langs' }, languages.map((l) => {
    const b = h('button', { class: 'lang', 'aria-pressed': String(selected.has(l.id)), lang: l.id, title: `${l.name} · ${l.feeds} sources` },
      h('span', { class: 'tick' }, svg(CHECK, 14)),
      h('span', { class: 'names' }, h('span', { class: 'native', text: l.native }), l.native !== l.name ? h('span', { class: 'en', lang: 'en', text: l.name }) : null));
    b.onclick = () => {
      if (selected.has(l.id) && selected.size === 1) { toast('Keep at least one language'); return; }
      selected.has(l.id) ? selected.delete(l.id) : selected.add(l.id);
      b.setAttribute('aria-pressed', String(selected.has(l.id)));
      onChange?.();
    };
    if (first && !first.has(l.id)) b.hidden = true;
    return b;
  }));
  const hiddenCount = first ? languages.length - first.size : 0;
  if (!hiddenCount) return grid;
  const more = h('button', { class: 'link more-langs', text: `More languages (${hiddenCount})`, onclick: () => {
    for (const b of grid.querySelectorAll('.lang[hidden]')) b.hidden = false;
    more.remove();
  } });
  return h('div', {}, grid, more);
}
// First-run default: English only. Other languages are one tap away on the welcome screen.
function defaultLangs(languages) {
  return new Set(languages.some((l) => l.id === 'en') ? ['en'] : [languages[0]?.id].filter(Boolean));
}

// Topic tile (icon, English + Hindi name, tick). Used by onboarding and the interests page.
function topicTile(t, selected, onChange) {
  const b = h('button', { class: 'tile', 'aria-pressed': String(selected.has(t.id)) },
    h('span', { class: 'emoji', 'aria-hidden': 'true', text: TOPIC_ICON[t.id] || '📰' }),
    h('span', { class: 'names' }, h('span', { class: 'en', text: t.label }), h('span', { class: 'hi', lang: 'hi', text: t.hi })),
    h('span', { class: 'tick' }, svg(CHECK, 16)));
  b.onclick = () => {
    selected.has(t.id) ? selected.delete(t.id) : selected.add(t.id);
    b.setAttribute('aria-pressed', String(selected.has(t.id)));
    onChange?.();
  };
  return b;
}

async function showOnboarding() {
  feed = null;
  const [topics, languages] = await Promise.all([api('/api/topics'), api('/api/languages')]);
  const langs = defaultLangs(languages);
  const followed = new Set();
  // Topics are optional: the feed starts from popular stories and learns from reading anyway.
  const go = h('button', { class: 'btn primary', disabled: true });
  const count = h('span', { class: 'count' });
  const update = () => {
    const n = followed.size;
    go.disabled = !langs.size;
    go.textContent = !langs.size ? 'Pick a language' : 'Show my feed';
    count.textContent = n ? `${n} ${n === 1 ? 'topic' : 'topics'} picked` : 'Topics are optional';
  };
  go.onclick = async () => {
    go.disabled = true;
    try {
      const r = await api('/api/users', { method: 'POST', body: { langs: [...langs], followed: [...followed] } });
      userId = r.id;
      localStorage.setItem('nd.user', userId);
      route();
    } catch { update(); toast("Couldn't create your feed. Is Newsdesk running?"); }
  };
  update();
  const signIn = (await getAuthConfig()).googleClientId
    ? h('button', { class: 'link', text: 'Already have an account? Sign in', onclick: startSignIn }) : null;
  view.replaceChildren(
    h('section', { class: 'onboard' },
      h('div', { class: 'welcome' },
        h('h1', { text: 'Welcome to Newsdesk' }),
        h('p', { text: 'Your feed learns from what you read — and how long you read it.' })),
      h('h2', { text: 'Languages' }),
      languageGrid(languages, langs, update, { show: 6 }),
      h('h2', {}, 'Topics ', h('span', { class: 'sub', text: '· optional' })),
      h('div', { class: 'tiles' }, topics.map((t) => topicTile(t, followed, update))),
      signIn),
    h('div', { class: 'actionbar' }, count, go));
}

// ───────── "your interests" page ─────────
// ───────── more like this ─────────
// After a story has really been read (8 s+), up to 3 related ones appear right under its card —
// related, not the same story reworded. Also from the card's ⋯ menu.
const RELATED_AFTER_MS = 8000;
async function showRelated(id, { scroll = false, fromMenu = false } = {}) {
  const cardEl = feed?.list.querySelector(`.card[data-id="${CSS.escape(String(id))}"]`);
  if (!cardEl || cardEl.nextElementSibling?.classList.contains('related')) return;
  let items;
  try { ({ items } = await api(`/api/related?user=${encodeURIComponent(userId)}&id=${encodeURIComponent(id)}`)); } catch { return; }
  if (!items.length) { if (fromMenu) toast('Nothing closely related right now'); return; }
  if (!cardEl.isConnected || cardEl.nextElementSibling?.classList.contains('related')) return;
  const box = h('section', { class: 'related', 'aria-label': 'More like this' },
    h('div', { class: 'related-head' }, h('span', { text: 'More like this' }),
      h('button', { class: 'icon-btn', 'aria-label': 'Close', title: 'Close', onclick: () => box.remove() }, svg(ICON.close, 16))),
    ...items.map((it) => miniRow(it)));
  cardEl.after(box);
  if (scroll) box.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}

// A compact story row (thumbnail, headline, source · time): related stories, search results.
function miniRow(it, { meta, words } = {}) {
  const url = safeUrl(it.url), img = safeUrl(it.image);
  const open = (e) => {
    markSeen(it.id);
    if (IN_APP) { e.preventDefault(); openStory({ ...it, outlets: 1 }); return; }
    track('click', it.id); flush();
    reading = { id: it.id, at: Date.now() };
  };
  return h('a', { class: 'mini-row', href: url, target: '_blank', rel: 'noopener noreferrer', onclick: open, onpointerdown: warmUp },
    h('span', { class: 'saved-text' },
      h('span', { class: 'saved-title', lang: it.lang }, ...highlight(it.title, words)),
      h('span', { class: 'saved-meta', text: meta || `${it.publisher} · ${ago(it.publishedAt)}` })),
    // Photo on the right, as in the feed; none (or a broken one): the headline takes the width.
    img ? h('img', { src: img, alt: '', loading: 'lazy', referrerpolicy: 'no-referrer', onerror: (e) => e.target.remove() }) : null);
}

// ───────── search ─────────
// Inline: the header turns into the search box. Typing only offers completions; the search runs on
// Enter or when a suggestion is picked (half-typed words like "tru" found nothing). Then results
// take the feed's place, and clearing
// the box, ×, Esc or Back brings the feed back where it was. While typing, a dropdown completes
// words and names from recent headlines, followed searches first. Misspellings are corrected
// ("Showing results for …"). A search, or the topic a query names, can be followed.
const searchInput = document.getElementById('search-input');
const searchView = document.getElementById('search-view');
let searchOpen = false, searchSeq = 0, searchTimer, suggestTimer, suggestSeq = 0, feedScroll = 0, searchAbort = null;
const suggestBox = h('div', { class: 'suggest-box', role: 'listbox', id: 'suggest-box', hidden: true });
document.body.append(suggestBox);
searchInput.setAttribute('aria-controls', 'suggest-box');
searchInput.setAttribute('aria-autocomplete', 'list');

function openSearch(initial = '') {
  if (!userId) return;
  if (!searchOpen) {
    // From Saved / Your interests: back to the feed without a hash change (which would re-route
    // and close search straight away).
    if (location.hash) { history.replaceState(null, '', location.pathname); if (!restoreFeed()) showFeed(); }
    searchOpen = true;
    history.pushState({ search: true }, '');            // Back closes search
    bar.classList.add('searching');
    document.getElementById('bar-search').hidden = false;
    document.getElementById('search-close').hidden = false;
  }
  searchInput.value = initial;
  if (document.activeElement === searchInput) updateSuggestions(); else searchInput.focus();   // focus → suggestions
  if (initial) runSearch();
}
function showResultsView() {
  if (!view.hidden) { feedScroll = scrollY; view.hidden = true; searchView.hidden = false; scrollTo(0, 0); }
}
function showFeedView() {
  searchSeq++; searchAbort?.abort();
  if (view.hidden) { searchView.hidden = true; searchView.replaceChildren(); view.hidden = false; scrollTo(0, feedScroll); }
}
// fromHistory: Back was pressed (the history entry is already gone).
function closeSearch(fromHistory = false) {
  if (!searchOpen) return;
  searchOpen = false;
  clearTimeout(searchTimer); clearTimeout(suggestTimer); suggestSeq++;
  hideSuggestions();
  bar.classList.remove('searching');
  document.getElementById('bar-search').hidden = true;
  document.getElementById('search-close').hidden = true;
  searchInput.value = '';
  searchInput.blur();
  showFeedView();
  if (!fromHistory && history.state?.search) history.back();
}
addEventListener('popstate', () => { if (searchOpen && !history.state?.search) closeSearch(true); });

// ── autocomplete ──
let suggestItems = [], suggestActive = -1;
function hideSuggestions() { suggestBox.hidden = true; suggestActive = -1; searchInput.removeAttribute('aria-activedescendant'); }
function markSuggestion(i) {
  suggestActive = i;
  [...suggestBox.querySelectorAll('.suggest-item')].forEach((el, k) => el.setAttribute('aria-selected', String(k === i)));
  if (i >= 0) searchInput.setAttribute('aria-activedescendant', `sg-${i}`); else searchInput.removeAttribute('aria-activedescendant');
}
function pickSuggestion(text) {
  searchInput.value = text;
  hideSuggestions();
  searchInput.blur();                 // searched: the box steps back (tap it to edit)
  clearTimeout(searchTimer);
  runSearch();
}
async function updateSuggestions() {
  const text = searchInput.value;
  const my = ++suggestSeq;
  let r;
  try { r = await api(`/api/suggest?user=${encodeURIComponent(userId)}&q=${encodeURIComponent(text)}`); } catch { return; }
  if (my !== suggestSeq || !searchOpen || document.activeElement !== searchInput || searchInput.value !== text) return;
  suggestItems = [...r.followed.map((t) => ({ t, followed: true })), ...(r.topics || []).map((x) => ({ t: x.label, topic: x })), ...r.words.map((t) => ({ t }))];
  if (!suggestItems.length) return hideSuggestions();
  const typed = text.trim().toLowerCase();
  const label = (t) => {         // the part already typed stays plain; the completion is bold
    const i = typed ? t.toLowerCase().indexOf(typed) : -1;
    return i < 0 ? [h('b', { text: t })] : [t.slice(0, i), h('span', { class: 'typed', text: t.slice(i, i + typed.length) }), h('b', { text: t.slice(i + typed.length) })];
  };
  const followedRows = suggestItems.filter((s) => s.followed).length;
  suggestBox.replaceChildren(...suggestItems.flatMap((s, i) => [
    ...(i === 0 && followedRows ? [h('div', { class: 'suggest-head', text: 'Searches you follow' })] : []),
    ...(i === followedRows && i > 0 ? [h('div', { class: 'suggest-sep' })] : []),
    h('div', {
      class: `suggest-item${s.followed ? ' followed' : ''}`, role: 'option', id: `sg-${i}`, 'aria-selected': 'false',
      onpointerdown: (e) => { e.preventDefault(); pickSuggestion(s.t); },   // before the input loses focus
    }, s.topic ? h('span', { class: 'suggest-emoji', 'aria-hidden': 'true', text: TOPIC_ICON[s.topic.id] || '📰' }) : svg(s.followed ? CHECK : ICON.search, 16),
      h('span', { class: 'suggest-text' }, ...label(s.t)),
      s.topic ? h('span', { class: 'suggest-tag', text: s.topic.followed ? 'Topic · followed' : 'Topic' }) : null),
  ]));
  suggestActive = -1;
  suggestBox.hidden = false;
}

// ── results ──
function searchSkeleton() {
  showResultsView();
  if (searchView.querySelector('.search-results')) { searchView.querySelector('.search-list')?.classList.add('loading'); return; }
  const row = () => h('div', { class: 'mini-row skeleton' }, h('span', { class: 'saved-text' }, h('div', { class: 'sk line' }), h('div', { class: 'sk line short' })), h('div', { class: 'sk thumb' }));
  searchView.replaceChildren(h('section', { class: 'search-results', 'aria-busy': 'true' }, h('div', { class: 'search-list' }, row(), row(), row(), row())));
}
// Bold the query's words in a headline (word starts for Latin, as written for other scripts).
function highlight(text, words) {
  if (!words?.length) return [text];
  const esc = (w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`(${words.map((w) => (/^[a-z0-9]+$/.test(w) ? `\\b${esc(w)}[\\p{L}\\p{N}]*` : esc(w))).join('|')})`, 'giu');
  return text.split(re).map((part, i) => (i % 2 ? h('mark', { text: part }) : part));
}
async function runSearch() {
  const text = searchInput.value.trim();
  if ([...text].length < 2) { if (!text) showFeedView(); return; }
  const my = ++searchSeq;
  searchAbort?.abort(); searchAbort = new AbortController();
  searchSkeleton();
  // Google News is asked at the same time (it often answers first), but shown only under Newsdesk's
  // own results, which appear the moment they're ready.
  const webAsk = api(`/api/websearch?user=${encodeURIComponent(userId)}&q=${encodeURIComponent(text)}`, { signal: searchAbort.signal }).catch(() => null);
  let r;
  try { r = await api(`/api/search?user=${encodeURIComponent(userId)}&q=${encodeURIComponent(text)}`, { signal: searchAbort.signal }); }
  catch (e) {
    if (e.name === 'AbortError' || my !== searchSeq) return;
    searchView.replaceChildren(h('section', { class: 'search-results' }, h('p', { class: 'note', text: "Couldn't search right now." })));
    return;
  }
  if (my !== searchSeq || !searchOpen) return;
  if (searchInput.value.trim() === text) hideSuggestions();      // results are in: the dropdown makes way
  showResultsView();
  const q = r.query;                                           // corrected spelling, if any
  const head = h('div', { class: 'search-head' });
  const count = h('span', { class: 'search-count' }, h('b', { text: q }), r.items.length ? ` · ${r.items.length >= 30 ? '30+' : r.items.length} ${r.items.length === 1 ? 'story' : 'stories'}` : '');
  const follow = h('button', { class: 'chip follow-chip' });
  if (r.topic) {
    // "ai" is the AI topic: follow/unfollow the topic itself, no separate saved search.
    let on = r.topic.followed;
    const draw = () => { follow.replaceChildren(svg(on ? CHECK : ICON.plus, 14), h('span', { text: on ? `Following ${r.topic.label}` : `Follow ${r.topic.label}` })); follow.setAttribute('aria-pressed', String(on)); follow.title = on ? `You follow the ${r.topic.label} topic — tap to unfollow` : `Follow the ${r.topic.label} topic`; };
    follow.onclick = async () => {
      try {
        const u = await api(`/api/users/${userId}`);
        const set = new Set(u.followed);
        if (on) set.delete(r.topic.id); else set.add(r.topic.id);
        await api(`/api/users/${userId}`, { method: 'PATCH', body: { followed: [...set] } });
        on = !on; draw();
        toast(on ? `Following ${r.topic.label} — more of it from your next refresh` : `Stopped following ${r.topic.label}`);
      } catch (e) { toast(e.message || "Couldn't change this topic"); }
    };
    draw();
  } else if (r.canFollow) {
    let saved = r.saved;                                       // { id } or null
    const draw = () => { follow.replaceChildren(svg(saved ? CHECK : ICON.plus, 14), h('span', { text: saved ? 'Following' : 'Follow' })); follow.setAttribute('aria-pressed', String(!!saved)); follow.title = saved ? 'Matching stories rise in your feed — tap to stop' : 'Matching stories will rise in your feed'; };
    follow.onclick = async () => {
      try {
        if (saved) {
          await api(`/api/users/${userId}/searches/${saved.id}`, { method: 'DELETE' });
          saved = null; toast(`Stopped following “${q}”`);
        } else {
          const { searches } = await api(`/api/users/${userId}/searches`, { method: 'POST', body: { query: q } });
          saved = searches.find((s) => s.query.toLowerCase() === q.toLowerCase()) || null;
          toast(`Following “${q}” — matching stories rise from your next refresh. Manage in ⋮ → Your interests`, null, 4000);
        }
        draw();
      } catch (e) { toast(e.message || "Couldn't change this search"); }
    };
    draw();
  }
  head.append(count, (r.topic || r.canFollow) ? follow : '');
  const fixedNote = r.correctedFrom ? h('p', { class: 'search-fixed' }, 'Showing results for ', h('b', { text: q }), ' · ',
    h('button', { class: 'link-inline', text: `Search “${r.correctedFrom}” instead`, onclick: () => { searchInput.value = r.correctedFrom; runSearch(); } })) : null;
  const hiddenNote = r.topic?.hidden ? h('p', { class: 'note', text: `You've hidden ${r.topic.label} — its stories are left out. Unhide it in ⋮ → Your interests.` }) : null;
  const list = r.items.length
    ? h('div', { class: 'search-list' }, ...r.items.map((it) => miniRow(it, { words: r.words })))
    : h('p', { class: 'search-none', text: r.canFollow && !r.saved && !r.topic
        ? 'No stories in Newsdesk from the last two weeks. Follow it to see matching stories in your feed when they appear.'
        : 'No stories in Newsdesk from the last two weeks.' });
  const web = h('div', { class: 'web-results' });
  searchView.replaceChildren(h('section', { class: 'search-results' }, head, fixedNote, hiddenNote, list, web));
  scrollTo(0, 0);
  showWebResults(web, text, r.items, my, webAsk, searchAbort.signal);
}

// Under the stories Newsdesk has: Google News results for the same words (switch in Advanced
// settings), as plain rows under a small heading, then a link to the full Google search.
async function showWebResults(box, q, local, my, webAsk, signal) {
  box.replaceChildren(h('div', { class: 'web-head' }, h('span', { text: 'From Google News' })), h('p', { class: 'note web-wait', text: 'Looking…' }));
  const r = await webAsk;
  if (my !== searchSeq || !box.isConnected) return;
  if (!r || !r.enabled) { box.replaceChildren(); return; }
  const norm = (t) => String(t).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  const have = new Set(local.map((it) => norm(it.title)));
  const items = r.items.filter((it) => !have.has(norm(it.title)));
  const google = `https://www.google.com/search?q=${encodeURIComponent(q)}`;
  const open = (it) => (e) => { if (IN_APP) { e.preventDefault(); openStory({ ...it, outlets: 1 }, { external: true }); } };
  // Only results with the story's own photo are shown (found on the source's site), at most 5, in
  // Google's order; each appears as soon as its photo is found. Results without one are skipped.
  const SHOW = 5;
  const list = h('div', { class: 'web-list' });
  const wait = h('p', { class: 'note web-wait', text: 'Looking for stories with photos…' });
  const shown = [];                                  // [index, row]
  const live = () => my === searchSeq && box.isConnected;
  const add = (i, it, photo) => {
    if (!live() || shown.length >= SHOW) return;
    const entry = [i, null];
    const row = h('a', { class: 'mini-row web-row', href: it.url, target: '_blank', rel: 'noopener noreferrer', onclick: open({ ...it, image: photo }) },
      h('span', { class: 'saved-text' }, h('span', { class: 'saved-title', text: it.title }),
        h('span', { class: 'saved-meta', text: `${it.publisher}${it.publishedAt ? ' · ' + ago(it.publishedAt) : ''}` })),
      h('img', { class: 'web-photo', src: photo, alt: '', referrerpolicy: 'no-referrer', onerror: () => {
        // A photo that won't load drops its row (and its place in the count); the next found takes it.
        row.remove(); shown.splice(shown.indexOf(entry), 1);
        if (!shown.length && !wait.isConnected && live()) { wait.textContent = 'No Google News stories with photos for this. More on Google above.'; list.after(wait); }
        next();
      } }));
    entry[1] = row;
    const after = shown.filter(([j]) => j < i).length;          // keep Google's order
    shown.splice(after, 0, entry);
    list.insertBefore(row, list.children[after] || null);
    wait.remove();
  };
  // Photo lookups: at most 6 at a time, none once 5 rows are shown, all stopped when the search
  // changes (they'd otherwise hold the browser's connections to Newsdesk).
  const queue = items.map((it, i) => [i, it]);
  let running = 0, finished = 0;
  const done = () => { if (++finished === items.length && !shown.length && live()) wait.textContent = 'No Google News stories with photos for this. More on Google above.'; };
  const next = () => {
    while (running < 6 && queue.length && shown.length < SHOW && live()) {
      const [i, it] = queue.shift();
      if (safeUrl(it.image)) { add(i, it, it.image); done(); continue; }
      if (it.done) { done(); continue; }
      running++;
      api(`/api/webphoto?user=${encodeURIComponent(userId)}&url=${encodeURIComponent(it.url)}`, { signal })
        .then((p) => { const photo = safeUrl(p.image); if (photo) add(i, it, photo); })
        .catch(() => {}).finally(() => { running--; done(); next(); });
    }
  };
  next();
  if (!items.length) wait.textContent = r.error ? `${r.error}.` : 'Nothing more on Google News.';
  box.replaceChildren(
    h('div', { class: 'web-head' }, h('span', { text: 'From Google News' }),
      // Google search opens in the real browser (signed in, its own cookies): embedded in the reader,
      // Google treats it as unusual traffic and asks for a CAPTCHA.
      h('a', { class: 'web-more', href: google, target: '_blank', rel: 'noopener noreferrer', title: 'Opens in your browser' }, 'More on Google ', svg(ICON.external, 13))),
    list, wait,
    h('p', { class: 'web-note', text: 'Your search words were sent to Google to get these, and the news sites were asked for their photos. Switch this off in Advanced settings.' }));
}
searchInput.addEventListener('input', () => {
  clearTimeout(searchTimer); clearTimeout(suggestTimer);
  suggestTimer = setTimeout(updateSuggestions, 120);
  if (!searchInput.value.trim()) { suggestSeq++; showFeedView(); }        // cleared: the feed is back
});
searchInput.addEventListener('focus', () => { if (searchOpen) updateSuggestions(); });
searchInput.addEventListener('blur', () => setTimeout(hideSuggestions, 0));
searchInput.addEventListener('keydown', (e) => {
  const open = !suggestBox.hidden && suggestItems.length;
  if (e.key === 'ArrowDown' && open) { e.preventDefault(); markSuggestion((suggestActive + 1) % suggestItems.length); }
  else if (e.key === 'ArrowUp' && open) { e.preventDefault(); markSuggestion(suggestActive <= 0 ? suggestItems.length - 1 : suggestActive - 1); }
  else if (e.key === 'Enter') {
    e.preventDefault();
    if (open && suggestActive >= 0) pickSuggestion(suggestItems[suggestActive].t);
    else { hideSuggestions(); clearTimeout(searchTimer); searchInput.blur(); runSearch(); }
  } else if (e.key === 'Escape') {
    e.preventDefault(); e.stopPropagation();
    if (open) hideSuggestions();                                                    // 1st: dropdown
    else if (searchInput.value) { searchInput.value = ''; suggestSeq++; showFeedView(); }   // 2nd: clear
    else closeSearch();                                                             // 3rd: close
  }
});
document.getElementById('search-close').onclick = () => closeSearch();

// ───────── interest discovery ─────────
// At most once a week the server may suggest following a topic the user keeps reading.
async function offerSuggestion(f) {
  let s;
  try { ({ suggestion: s } = await api(`/api/users/${userId}/suggestion`)); } catch { return; }
  if (!s || feed !== f || f.list.querySelector('.suggest')) return;
  const answer = async (follow) => {
    card.remove();
    try { await api(`/api/users/${userId}/suggestion`, { method: 'POST', body: { topic: s.topic, follow } }); } catch {}
    if (follow) toast(`Following ${s.label}`);
  };
  const card = h('section', { class: 'suggest', role: 'region', 'aria-label': 'Suggestion' },
    h('span', { class: 'emoji', 'aria-hidden': 'true', text: TOPIC_ICON[s.topic] || '📰' }),
    h('p', {}, `You've read ${s.reads} ${s.label} stories this week. Follow ${s.label}?`),
    h('div', { class: 'suggest-actions' },
      h('button', { class: 'btn', text: 'Not now', onclick: () => answer(false) }),
      h('button', { class: 'btn primary', text: 'Follow', onclick: () => answer(true) })));
  const firstDay = f.list.querySelector('.day');
  if (firstDay) firstDay.after(card); else f.list.prepend(card);
}

// ───────── saved stories ─────────
async function showSaved() {
  parkFeed();
  const { items } = await api(`/api/users/${userId}/saved`);
  const list = h('div', { class: 'saved-list' });
  const empty = () => h('p', { class: 'note', text: 'Nothing saved yet. Use ⋯ → Save on a story to keep it here.' });
  for (const it of items) {
    const url = safeUrl(it.url), img = safeUrl(it.image);
    const open = (e) => {
      if (IN_APP) { e.preventDefault(); openStory({ ...it, outlets: 1 }); return; }
      track('click', it.id); flush();
    };
    const row = h('div', { class: 'saved-row' },
      h('a', { class: 'saved-link', href: url, target: '_blank', rel: 'noopener noreferrer', onclick: open },
        img ? h('img', { src: img, alt: '', loading: 'lazy', referrerpolicy: 'no-referrer', onerror: (e) => e.target.remove() }) : h('span', { class: 'thumb-blank' }),
        h('span', { class: 'saved-text' },
          h('span', { class: 'saved-title', lang: it.lang, text: it.title }),
          h('span', { class: 'saved-meta', text: `${it.publisher} · saved ${ago(it.savedAt)} ago` }))),
      h('button', { class: 'icon-btn', 'aria-label': 'Remove from saved', title: 'Remove from saved', onclick: () => {
        track('unsave', it.id); flush();
        row.remove();
        if (!list.children.length) list.replaceChildren(empty());
        toast('Removed', { label: 'Undo', run: async () => { track('save', it.id); await flush(); showSaved(); } }, 4000);
      } }, svg(ICON.close, 18)));
    list.append(row);
  }
  if (!items.length) list.append(empty());
  view.replaceChildren(h('section', { class: 'panel' },
    h('div', { class: 'panel-head' },
      h('button', { class: 'icon-btn', 'aria-label': 'Back', title: 'Back', onclick: () => history.length > 1 ? history.back() : (location.hash = '') }, svg(ICON.back, 22)),
      h('h1', { text: 'Saved' })),
    list));
  scrollTo(0, 0);
}

// "Up to N a day" with − / +: saved straight away; the times below update.
function perDayStepper(n) {
  let v = n.perDay;
  const label = h('span', { class: 'stepper-value', 'aria-live': 'polite' });
  const draw = () => { label.textContent = `Up to ${v} a day`; dec.disabled = v <= n.min; inc.disabled = v >= n.max; };
  const change = async (d) => {
    v = Math.min(n.max, Math.max(n.min, v + d)); draw();
    clearTimeout(perDayStepper.t);
    perDayStepper.t = setTimeout(async () => {
      try { await api(`/api/users/${userId}`, { method: 'PATCH', body: { notifyPerDay: v } }); }
      catch { toast("Couldn't save — try again"); }
      showMe();
    }, 500);
  };
  const dec = h('button', { class: 'icon-btn stepper-btn', 'aria-label': 'Fewer a day', onclick: () => change(-1) }, svg(`<path ${STROKE} d="M6 12h12"/>`, 18));
  const inc = h('button', { class: 'icon-btn stepper-btn', 'aria-label': 'More a day', onclick: () => change(1) }, svg(ICON.plus, 18));
  draw();
  return h('div', { class: 'stepper', role: 'group', 'aria-label': 'Notifications a day' }, dec, label, inc);
}

function hiddenChip(label, body) {
  return h('button', { class: 'chip', 'aria-label': `Unhide ${label}`, onclick: async () => {
    await api(`/api/users/${userId}`, { method: 'PATCH', body });
    toast(`${label} is back in your feed`);
    showMe();
  } }, h('span', { text: label }), svg(ICON.close, 14));
}

async function showMe() {
  flush();
  parkFeed();
  const [me, cfg, languages, topics] = await Promise.all([api(`/api/users/${userId}`), getAuthConfig(), api('/api/languages'), api('/api/topics')]);
  const myTopics = new Set(me.followed);
  let topicSave;
  const saveTopics = () => {
    clearTimeout(topicSave);
    topicSave = setTimeout(async () => {
      try { await api(`/api/users/${userId}`, { method: 'PATCH', body: { followed: [...myTopics] } }); toast('Topics updated — refresh to see the change'); }
      catch { toast("Couldn't save your topics"); }
    }, 600);
  };
  const myLangs = new Set(me.langs);
  let langSave;
  const saveLangs = () => {
    clearTimeout(langSave);
    langSave = setTimeout(async () => { await api(`/api/users/${userId}`, { method: 'PATCH', body: { langs: [...myLangs] } }); toast('Languages updated'); }, 600);
  };
  const max = Math.max(1, ...me.profile.topTopics.map((t) => Math.abs(t.score)));
  const rows = (list, label) => list.length
    ? list.map((t) => h('div', { class: 'row-item' },
        h('div', { class: 'grow' }, h('div', { text: label(t) }), h('div', { class: 'bar-meter', style: `width:${Math.max(4, (Math.max(t.score, 0) / max) * 100)}%` }))))
    : [h('p', { class: 'note', text: 'Nothing yet — read a few stories.' })];
  const hidden = [...me.profile.hiddenTopics, ...me.profile.hiddenSources];

  view.replaceChildren(h('section', { class: 'panel' },
    h('div', { class: 'panel-head' },
      h('button', { class: 'icon-btn', 'aria-label': 'Back to feed', title: 'Back to feed', onclick: () => { location.hash = ''; } }, svg(ICON.back, 22)),
      h('h1', { text: 'Your interests' })),
    h('p', { text: `Learned from ${me.profile.events} interactions. Recent reading counts most; older interests fade over about a week.` }),
    h('button', { class: 'nav-row', onclick: () => { location.hash = '#saved'; } }, svg(ICON.bookmark, 20), h('span', { text: 'Saved stories' }), svg(ICON.chevron, 18)),
    h('h2', { text: 'Languages' }),
    languageGrid(languages, myLangs, saveLangs),

    h('h2', { text: 'Topics' }),
    h('div', { class: 'list-key', 'aria-hidden': 'true' }, h('span', { text: 'Bar = how much you read it lately' }), h('span', { text: 'Follow' })),
    topicList(topics, me.profile.topTopics, myTopics, saveTopics),

    h('h2', { text: 'Searches you follow' }),
    h('p', { class: 'note', text: me.searches.length ? 'Stories matching these rise in your feed. Tap × to stop.' : 'Follow a person, place or subject: search for it, then tap Follow.' }),
    h('div', { class: 'chips' },
      ...me.searches.map((s) => h('button', { class: 'chip', 'aria-label': `Stop following ${s.query}`, onclick: async () => {
        await api(`/api/users/${userId}/searches/${s.id}`, { method: 'DELETE' });
        toast(`Stopped following “${s.query}”`); showMe();
      } }, h('span', { text: s.query }), svg(ICON.close, 14))),
      h('button', { class: 'chip add-chip', onclick: () => openSearch() }, svg(ICON.search, 14), h('span', { text: 'Follow a search' }))),

    h('h2', { text: 'Notifications' }),
    h('p', { class: 'note', text: `Only for a fresh story we're confident you'll like, or big breaking news. Ignored ones make us pickier.` }),
    me.notify.enabled ? h('p', { class: `note notify-status ${me.notify.reads >= me.notify.needed ? 'on' : 'waiting'}` }, me.notify.reads >= me.notify.needed
      ? 'On — we have enough reading to pick well.'
      : `Starts after ${me.notify.needed} stories read for ${me.notify.readSecs}+ seconds — ${me.notify.reads} so far.`) : null,
    h('div', { class: 'btn-row' },
      seg(me.notify.enabled ? 'on' : 'off', [['on', 'On'], ['off', 'Off']], async (v) => { await api(`/api/users/${userId}`, { method: 'PATCH', body: { notify: v === 'on' } }); showMe(); }, 'Notifications'),
      me.notify.enabled ? perDayStepper(me.notify) : null),
    me.notify.enabled ? h('p', { class: 'note notify-times', text: `Including breaking news. Usually around ${me.notify.slots.join(', ')} your time; never 22:00–07:00.` }) : null,
    me.notify.enabled ? h('div', { class: 'btn-row breaking-row' },
      h('span', { class: 'note', text: 'Breaking news alerts' }),
      seg(me.notify.breaking ? 'on' : 'off', [['on', 'On'], ['off', 'Off']], async (v) => {
        try { await api(`/api/users/${userId}`, { method: 'PATCH', body: { breakingAlerts: v === 'on' } }); } catch { toast("Couldn't save — try again"); }
        showMe();
      }, 'Breaking news alerts')) : null,
    h('div', { class: 'btn-row' },
      me.notify.enabled && pushSupported() && Notification.permission !== 'granted' && !IN_APP
        ? h('button', { class: 'btn', text: 'Also notify me in this browser', onclick: async () => { if (await enablePush()) { toast('Browser notifications on'); showMe(); } } })
        : null),

    h('h2', { text: 'Calm mode' }),
    h('p', { class: 'note', text: 'Leaves out violent crime, deadly accidents, disasters and war casualties. Court and policy news stays.' }),
    seg(me.calm ? 'on' : 'off', [['on', 'On'], ['off', 'Off']], async (v) => { await api(`/api/users/${userId}`, { method: 'PATCH', body: { calm: v === 'on' } }); toast(v === 'on' ? 'Calm mode on' : 'Calm mode off'); showMe(); }, 'Calm mode'),

    h('h2', { text: 'Appearance' }),
    seg(theme(), [['system', 'Auto'], ['light', 'Light'], ['dark', 'Dark']], (v) => { localStorage.setItem('nd.theme', v); applyTheme(v); showMe(); }, 'Theme'),

    h('h2', { text: 'Sources you read most' }),
    h('p', { class: 'note', text: 'To see more or less of a source, go to Advanced settings → Sources, or use ⋯ on one of its stories to hide it.' }),
    ...rows(me.profile.topSources, (t) => t.key),
    hidden.length ? h('div', {},
      h('h2', { text: 'Hidden' }),
      h('p', { class: 'note', text: 'Tap × to see it in your feed again.' }),
      h('div', { class: 'chips' },
        ...me.profile.hiddenTopics.map((t) => hiddenChip(topics.find((x) => x.id === t)?.label || t, { unhideTopic: t })),
        ...me.profile.hiddenSources.map((s) => hiddenChip(s, { unhideSource: s }))),
      hidden.length > 2 ? h('div', { class: 'btn-row' }, h('button', { class: 'btn', text: 'Unhide all', onclick: async () => { await api(`/api/users/${userId}`, { method: 'PATCH', body: { unhide: true } }); toast('Everything is visible again'); showMe(); } })) : null) : null,

    h('h2', { text: 'Sources and feeds' }),
    navRow('Advanced settings', 'See more or less of a source, switch feeds, add an RSS feed', '#advanced'),

    me.account || cfg.googleClientId ? h('h2', { text: 'Account' }) : null,
    me.account
      ? h('div', { class: 'row-item' }, h('span', { class: 'grow', text: `${me.account.name || ''} · ${me.account.email}` }), h('button', { class: 'btn', text: 'Sign out', onclick: signOut }))
      : cfg.googleClientId
        ? h('button', { class: 'btn', text: 'Sign in with Google to keep your feed on every device', onclick: startSignIn })
        : null,

    h('div', { class: 'btn-row', style: 'margin-top:28px' },
      h('button', { class: 'btn danger', text: 'Reset my history', onclick: (e) => confirmReset(e.currentTarget) })),
  ));
}

// One list for topics: how much you read each (bar + score, learned) and whether you follow it
// (tick; tap the row). Most-read first, then followed, then the rest.
function topicList(topics, learned, followed, onChange) {
  const score = Object.fromEntries(learned.map((t) => [t.key, t.score]));
  const max = Math.max(1, ...learned.map((t) => Math.max(t.score, 0)));
  const order = [...topics].sort((a, b) => ((score[b.id] || 0) - (score[a.id] || 0))
    || (followed.has(b.id) - followed.has(a.id)) || a.label.localeCompare(b.label));
  return h('div', { class: 'topic-list' }, order.map((t) => {
    const s = score[t.id] || 0;
    const row = h('button', { class: 'topic-row', 'aria-pressed': String(followed.has(t.id)), title: followed.has(t.id) ? 'Following — tap to unfollow' : 'Tap to follow' },
      h('span', { class: 'emoji', 'aria-hidden': 'true', text: TOPIC_ICON[t.id] || '📰' }),
      h('span', { class: 'names' },
        h('span', { class: 'en' }, t.label, h('span', { class: 'hi', lang: 'hi', text: ` · ${t.hi}` })),
        s > 0 ? h('span', { class: 'bar-meter', style: `width:${Math.max(4, (s / max) * 100)}%` }) : null),
      h('span', { class: 'tick' }, svg(CHECK, 14)));
    row.onclick = () => {
      followed.has(t.id) ? followed.delete(t.id) : followed.add(t.id);
      row.setAttribute('aria-pressed', String(followed.has(t.id)));
      row.title = followed.has(t.id) ? 'Following — tap to unfollow' : 'Tap to follow';
      onChange?.();
    };
    return row;
  }));
}

// Reset is permanent, so it asks first (an in-page sheet, not a browser dialog).
function confirmReset(opener) {
  const close = () => { menuRoot.replaceChildren(); if (opener?.isConnected) opener.focus({ preventScroll: true }); };
  const go = h('button', { class: 'btn danger', text: 'Reset' });
  go.onclick = async () => {
    go.disabled = true;
    try {
      await api(`/api/users/${userId}/reset`, { method: 'POST' });
      menuRoot.replaceChildren();
      toast('History cleared — your feed starts fresh');
      showMe();
    } catch { go.disabled = false; toast("Couldn't reset. Is Newsdesk running?"); }
  };
  const sheet = h('div', { class: 'sheet confirm', role: 'alertdialog', 'aria-modal': 'true', 'aria-label': 'Reset your history?' },
    h('h2', { text: 'Reset your history?' }),
    h('p', { text: 'Everything Newsdesk learned from your reading — interests, sources, hidden topics — is deleted. Your languages and followed topics stay. This can\u2019t be undone.' }),
    h('div', { class: 'btn-row' }, h('button', { class: 'btn', text: 'Cancel', onclick: close }), go));
  toastRoot.replaceChildren();
  menuRoot.replaceChildren(h('div', { class: 'sheet-backdrop', onclick: close }), sheet);
  menuRoot.close = close;
  sheet.querySelector('.btn').focus();
}

// ───────── Advanced settings: publisher trust, outlets, feeds, adding a feed ─────────
const panelHead = (title, back) => h('div', { class: 'panel-head' },
  h('button', { class: 'icon-btn', 'aria-label': 'Back', title: 'Back', onclick: () => { location.hash = back; } }, svg(ICON.back, 22)),
  h('h1', { text: title }));
const navRow = (title, sub, hash) => h('button', { class: 'nav-row two', onclick: () => { location.hash = hash; } },
  h('span', {}, h('b', { text: title }), h('small', { text: sub })), svg(ICON.chevron, 18));
const seg = (current, options, onPick, groupLabel) => h('div', { class: 'segmented', role: 'group', 'aria-label': groupLabel },
  options.map(([v, label, icon]) => h('button', { 'aria-pressed': String(current === v), 'aria-label': label, title: label, class: icon ? 'icon-seg' : null, onclick: () => onPick(v) }, icon ? svg(icon, 18) : label)));
const filterChips = (options, current, onPick) => h('div', { class: 'chips filter-chips', role: 'group', 'aria-label': 'Show' },
  options.map(([v, label]) => h('button', { class: 'chip', 'aria-pressed': String(current === v), onclick: () => onPick(v) }, label)));
const plural = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;
// A feed's last error in plain words (the raw text stays in the row's tooltip).
const feedProblem = (e) => !e ? 'no answer' : /HTTP 404|HTTP 410/.test(e) ? 'the feed moved or was removed'
  : /HTTP 40[13]|HTTP 429|bot check/i.test(e) ? 'the site is refusing Newsdesk for now' : /within|timeout|abort/i.test(e) ? 'the site is too slow to answer'
  : /not a feed|unknown feed/i.test(e) ? 'it no longer sends a feed' : /ENOTFOUND|couldn.t find/i.test(e) ? 'the site can\u2019t be found' : 'it can\u2019t be read right now';
const langNamer = (languages) => (id) => languages.find((l) => l.id === id)?.name || id;

async function showAdvanced() {
  flush();
  parkFeed();
  const a = await api(`/api/users/${userId}/advanced`);
  const ready = a.historyDays >= a.needDays;
  const trust = a.trust || 'light';                       // not chosen yet → the default, Light
  view.replaceChildren(h('section', { class: 'panel' },
    panelHead('Advanced settings', '#me'),
    h('h2', { text: 'Sources and feeds' }),
    navRow('Sources', `${plural(a.publishers.total, 'source')}${a.publishers.set ? ` · ${a.publishers.set} set by you` : ''}`, '#publishers'),
    navRow('Feeds', [plural(a.feeds.total, 'feed'), a.feeds.off ? `${a.feeds.off} off` : '', a.feeds.mine ? `${a.feeds.mine} added by you` : ''].filter(Boolean).join(' · '), '#feeds'),
    navRow('Add an RSS feed', 'Any site with an RSS or Atom feed', '#add-feed'),
    h('h2', { text: 'Search' }),
    h('p', { class: 'note', text: 'Show Google News results under your search results. Your search words are sent to Google, and Google sees which result you open. To find each story\u2019s photo, Newsdesk also visits those news sites.' }),
    h('div', { class: 'btn-row' }, seg(a.webNews ? 'on' : 'off', [['on', 'On'], ['off', 'Off']], async (v) => {
      try { await api(`/api/users/${userId}`, { method: 'PATCH', body: { webNews: v === 'on' } }); } catch { toast("Couldn't save — try again"); }
      showAdvanced();
    }, 'Google News results in search')),
    h('h2', {}, 'Source trust ', h('span', { class: 'sub', text: ready ? '' : '· not active yet' })),
    h('p', { class: 'note', text: 'Gives a small boost to sources that are often first to report a story and mostly write their own, compared with other sources in the same language. Light: up to 10% higher in your feed. Strong: up to 20%. Sources you already read a lot get less. Anything you set under Sources always wins.' }),
    h('div', { class: 'btn-row' }, seg(trust, [['off', 'Off'], ['light', 'Light'], ['strong', 'Strong']], async (v) => {
      try { await api(`/api/users/${userId}`, { method: 'PATCH', body: { trust: v } }); } catch { toast("Couldn't save — try again"); }
      showAdvanced();
    }, 'Source trust')),
    h('p', { class: 'note history-note', text: ready
      ? `Newsdesk has ${a.historyDays} days of source history. Trust will be used once an update switches it on.`
      : `Not active yet. Newsdesk needs ${a.needDays} days of source history and has ${a.historyDays} so far. ${a.trust ? 'Your choice is saved.' : 'Light is the default; you can change it now.'}` })));
  scrollTo(0, 0);
}

const STEPS = [['hide', 'Hide'], ['less', 'Less'], ['normal', 'Normal'], ['more', 'More'], ['top', 'Top']];
const STEP_TOAST = { hide: 'hidden from your feed and search', less: 'shown less', normal: 'back to normal', more: 'shown more', top: 'shown much more' };
async function showPublishers() {
  flush();
  parkFeed();
  const [{ items }, me, languages] = await Promise.all([api(`/api/users/${userId}/publishers`), api(`/api/users/${userId}`), api('/api/languages')]);
  const langName = langNamer(languages);
  const mine = new Set(me.langs);
  let filter = 'mine', text = '';
  const list = h('div', { class: 'pub-list' });
  const count = h('p', { class: 'note list-count', 'aria-live': 'polite' });
  const setStep = async (it, step, group) => {
    const before = it.position;
    it.position = step;
    for (const b of group.children) b.setAttribute('aria-pressed', String(b.dataset.step === step));
    try { await api(`/api/users/${userId}/publishers`, { method: 'PUT', body: { publisher: it.publisher, position: step } }); }
    catch { it.position = before; for (const b of group.children) b.setAttribute('aria-pressed', String(b.dataset.step === before)); toast("Couldn't save — try again"); return; }
    toast(`${it.publisher}: ${STEP_TOAST[step]}`, { label: 'Undo', run: () => setStep(it, before, group) }, 7000);
  };
  const row = (it) => {
    const group = h('div', { class: 'steps', role: 'group', 'aria-label': `How much of ${it.publisher} to show` },
      STEPS.map(([v, label]) => h('button', { 'data-step': v, 'aria-pressed': String(it.position === v), onclick: () => setStep(it, v, group) }, label)));
    return h('div', { class: 'pub-row' },
      h('div', { class: 'pub-name' }, h('b', { text: it.publisher }), h('small', { text: `${it.langs.map(langName).join(', ')} · ${plural(it.stories, 'story', 'stories')} in 2 weeks` })),
      group);
  };
  const draw = () => {
    const t = text.trim().toLowerCase();
    const shown = items.filter((it) => (filter === 'all' || (filter === 'set' ? it.position !== 'normal' : it.langs.some((l) => mine.has(l))))
      && (!t || it.publisher.toLowerCase().includes(t)));
    list.replaceChildren(...(shown.length ? shown.map(row) : [h('p', { class: 'note empty', text: !t && filter === 'set' ? 'You haven\u2019t set any source yet.' : 'No source matches.' })]));
    count.textContent = `${shown.length} of ${plural(items.length, 'source')}`;
  };
  const search = h('input', { type: 'search', class: 'panel-search', placeholder: 'Search sources', 'aria-label': 'Search sources', autocomplete: 'off' });
  search.addEventListener('input', () => { text = search.value; draw(); });
  const chips = () => filterChips([['mine', 'Your languages'], ['all', 'All languages'], ['set', 'Set by you']], filter, (v) => { filter = v; chipBox.replaceChildren(chips()); draw(); });
  const chipBox = h('div', {}, chips());
  view.replaceChildren(h('section', { class: 'panel' },
    panelHead('Sources', '#advanced'),
    h('p', { class: 'note', text: 'Choose how much of each source you see. Less pushes its stories down; More lifts them; Top lifts them the most; Hide removes them from your feed and search (the same as Hidden on Your interests).' }),
    search, chipBox, count, list));
  draw();
  scrollTo(0, 0);
}

async function showFeeds() {
  flush();
  parkFeed();
  const [{ items }, me, languages] = await Promise.all([api(`/api/users/${userId}/feeds`), api(`/api/users/${userId}`), api('/api/languages')]);
  const langName = langNamer(languages);
  const mine = new Set(me.langs);
  let filter = 'mine', text = '';
  const broken = (f) => f.errorCount >= 3;
  const section = (f) => {
    // "ABC News: Top Stories" under ABC News → "Top Stories"
    const esc = f.publisher.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const t = (f.title || '').replace(/\s+/g, ' ').trim().replace(new RegExp(`^${esc}\\s*[:|\\-–—·]?\\s*`, 'i'), '');
    if (t && t.length <= 32 && t.toLowerCase() !== f.publisher.toLowerCase()) return t;
    return f.custom ? '' : (f.category ? f.category[0].toUpperCase() + f.category.slice(1) : '');
  };
  const list = h('div', { class: 'feed-list' });
  const count = h('p', { class: 'note list-count', 'aria-live': 'polite' });
  const row = (f) => {
    const name = [f.publisher, section(f)].filter(Boolean).join(' · ');
    const sw = h('button', { class: 'switch', role: 'switch', 'aria-checked': String(f.on), 'aria-label': name });
    const setOn = async (on) => {
      f.on = on; sw.setAttribute('aria-checked', String(on));
      try { await api(`/api/users/${userId}/feeds/${f.id}`, { method: 'PUT', body: { on } }); }
      catch { f.on = !on; sw.setAttribute('aria-checked', String(!on)); toast("Couldn't save — try again"); return; }
      toast(on ? `${name} is on` : `${name} is off. Its stories are hidden from your feed and search.`, { label: 'Undo', run: () => setOn(!on) }, 7000);
    };
    sw.onclick = () => setOn(!f.on);
    const meta = broken(f)
      ? h('small', { class: 'warn', title: f.lastError || '', text: `Not working${f.lastOkAt ? ` since ${new Date(f.lastOkAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}` : ''} · ${feedProblem(f.lastError)}` })
      : h('small', { text: (f.lastOkAt
        ? [langName(f.lang), f.perDay ? (f.perDay < 1 ? 'fewer than 1 story a day' : `${Math.round(f.perDay)} stories a day`) : 'no stories this week', `updated ${ago(f.lastOkAt)} ago`]
        : [langName(f.lang), 'first check within 10 minutes']).join(' · ') });
    return h('div', { class: 'feed-row' },
      h('div', { class: 'feed-name' }, h('b', {}, name, f.custom ? h('span', { class: 'tag', text: f.mine ? 'Added by you' : 'Added on this computer' }) : null), meta),
      f.canRemove ? h('button', { class: 'btn small', 'aria-label': `Remove ${name}`, text: 'Remove', onclick: (e) => confirmRemoveFeed(f, name, e.currentTarget) }) : null,
      sw);
  };
  const draw = () => {
    const t = text.trim().toLowerCase();
    const keep = { mine: (f) => mine.has(f.lang), all: () => true, off: (f) => !f.on, broken, added: (f) => f.custom }[filter];
    const shown = items.filter((f) => keep(f) && (!t || `${f.publisher} ${f.title} ${f.category}`.toLowerCase().includes(t)));
    list.replaceChildren(...(shown.length ? shown.map(row) : [h('p', { class: 'note empty', text: (!t && { off: 'All your feeds are on.', broken: 'Every feed is working.', added: 'No feeds added yet.' }[filter]) || 'No feed matches.' })]));
    count.textContent = `${shown.length} of ${plural(items.length, 'feed')}`;
  };
  const search = h('input', { type: 'search', class: 'panel-search', placeholder: 'Search feeds', 'aria-label': 'Search feeds', autocomplete: 'off' });
  search.addEventListener('input', () => { text = search.value; draw(); });
  const chips = () => filterChips([['mine', 'Your languages'], ['all', 'All'], ['off', 'Off'], ['broken', 'Not working'], ['added', 'Added']], filter, (v) => { filter = v; chipBox.replaceChildren(chips()); draw(); });
  const chipBox = h('div', {}, chips());
  view.replaceChildren(h('section', { class: 'panel' },
    panelHead('Feeds', '#advanced'),
    h('p', { class: 'note', text: 'Switching a feed off hides its stories, including ones you already saw, from your feed and search. Saved stories stay. Switch it back on to see them again.' }),
    h('div', { class: 'btn-row' }, h('button', { class: 'btn', onclick: () => { location.hash = '#add-feed'; } }, svg(ICON.plus, 16), 'Add an RSS feed')),
    search, chipBox, count, list));
  draw();
  scrollTo(0, 0);
}

function confirmRemoveFeed(f, name, opener) {
  const close = () => { menuRoot.replaceChildren(); if (opener?.isConnected) opener.focus({ preventScroll: true }); };
  const go = h('button', { class: 'btn danger', text: 'Remove' });
  go.onclick = async () => {
    go.disabled = true;
    try { await api(`/api/users/${userId}/feeds/${f.id}`, { method: 'DELETE' }); menuRoot.replaceChildren(); toast(`${name} removed`); showFeeds().catch(() => toast("Couldn't reload your feeds")); }
    catch { go.disabled = false; toast("Couldn't remove it — try again"); }
  };
  const sheet = h('div', { class: 'sheet confirm', role: 'alertdialog', 'aria-modal': 'true', 'aria-label': `Remove ${name}?` },
    h('h2', { text: `Remove ${name}?` }),
    h('p', { text: 'Newsdesk stops collecting this feed and its stories disappear, also for anyone else on this computer who switched it on. Saved stories stay. To stop seeing it only yourself, switch it off instead. You can add it again later.' }),
    h('div', { class: 'btn-row' }, h('button', { class: 'btn', text: 'Cancel', onclick: close }), go));
  toastRoot.replaceChildren();
  menuRoot.replaceChildren(h('div', { class: 'sheet-backdrop', onclick: close }), sheet);
  menuRoot.close = close;
  sheet.querySelector('.btn').focus();
}

async function showAddFeed() {
  flush();
  parkFeed();
  const languages = await api('/api/languages');
  const input = h('input', { type: 'url', id: 'feed-url', class: 'panel-search', placeholder: 'https://example.com/feed', 'aria-label': 'Feed or website address', autocomplete: 'off', inputmode: 'url', spellcheck: 'false' });
  const err = h('p', { class: 'form-error', role: 'alert' });
  const result = h('div', {});
  const check = h('button', { class: 'btn primary-inline', type: 'submit', text: 'Check' });
  const busy = (b, label) => { check.disabled = b; check.textContent = b ? label : 'Check'; };
  const form = h('form', { class: 'add-feed', novalidate: true }, input, check);
  form.onsubmit = async (e) => {
    e.preventDefault();
    err.textContent = ''; result.replaceChildren();
    if (!input.value.trim()) { err.textContent = 'Paste a feed or website address.'; input.focus(); return; }
    busy(true, 'Checking…');
    try { showPreview(await api(`/api/users/${userId}/feeds/preview`, { method: 'POST', body: { url: input.value } })); }
    catch (x) { err.textContent = x.message || "Couldn't check that address."; }
    finally { busy(false); }
  };
  const showPreview = (p) => {
    const lang = h('select', { id: 'feed-lang', 'aria-label': 'Language of this feed' }, languages.map((l) => h('option', { value: l.id, selected: l.id === p.lang, text: l.name })));
    const name = h('input', { id: 'feed-name', type: 'text', value: p.name, maxlength: '60', 'aria-label': 'Name shown on its stories', autocomplete: 'off' });
    const add = h('button', { class: 'btn primary-inline', text: p.existing ? 'Switch it on' : 'Add feed' });
    const addErr = h('p', { class: 'form-error', role: 'alert' });
    add.onclick = async () => {
      add.disabled = true; add.textContent = 'Adding…';
      try {
        const r = await api(`/api/users/${userId}/feeds`, { method: 'POST', body: { url: p.url, lang: lang.value, title: name.value } });
        keepToast = true;
        location.hash = '#feeds';
        toast(r.existed ? `${r.publisher || p.name} is on` : `${r.publisher || p.name} added. New stories from it reach your feed within about 10 minutes.`, null, 6000);
      } catch (x) { add.disabled = false; add.textContent = p.existing ? 'Switch it on' : 'Add feed'; addErr.textContent = x.message || "Couldn't add it."; }
    };
    const facts = [p.perDay ? (p.perDay < 1 ? 'fewer than 1 story a day' : `about ${Math.round(p.perDay)} stories a day`) : 'no new stories this week',
      `${p.withPhotos} of the latest ${p.count} have photos`];
    result.replaceChildren(h('div', { class: 'feed-preview' },
      h('h3', { text: p.existing ? p.existing.publisher : p.name }),
      p.title !== p.name && !p.existing ? h('p', { class: 'note feed-title', text: p.title }) : null,
      p.existing ? h('p', { class: 'note', text: `Already in Newsdesk as ${p.existing.publisher}. Switching it on adds it to your feed.` }) : h('p', { class: 'note', text: facts.join(' · ') }),
      p.sameAs && !p.existing ? h('p', { class: 'note warn-note', text: `Newsdesk already collects these stories from ${p.sameAs}. Adding this feed won\u2019t bring new ones; check that ${p.sameAs} is switched on in Feeds instead.` }) : null,
      p.withPhotos < p.count && !p.existing ? h('p', { class: 'note', text: 'Stories without a photo aren\u2019t shown in your feed. Newsdesk looks for a photo on each story\u2019s page.' }) : null,
      h('ul', { class: 'latest' }, p.latest.map((t) => h('li', { text: t }))),
      p.existing ? null : h('label', { class: 'lang-pick' }, h('span', { text: 'Name' }), name),
      p.existing ? null : h('label', { class: 'lang-pick' }, h('span', { text: 'Language' }), lang),
      h('div', { class: 'btn-row' }, add, h('button', { class: 'btn', text: 'Cancel', onclick: () => { result.replaceChildren(); input.focus(); } })),
      addErr));
  };
  view.replaceChildren(h('section', { class: 'panel' },
    panelHead('Add an RSS feed', '#feeds'),
    h('p', { class: 'note', text: 'Paste a feed address, or a site\u2019s home page and Newsdesk will look for its feed. Feeds you add are on for you. Anyone else using Newsdesk on this computer can switch them on in Feeds.' }),
    form, err, result,
    h('p', { class: 'note small-print', text: 'Only public web addresses: feeds on this computer or your local network (for example a self-hosted RSS-Bridge) aren\u2019t allowed. Very large or very slow feeds are skipped. You can add up to 50 feeds.' })));
  input.focus();
}

// ───────── routing ─────────
let keepToast = false;            // a toast meant for the screen being opened (e.g. "added")
function route() {
  menuRoot.replaceChildren();
  if (!keepToast) { toastRoot.replaceChildren(); clearTimeout(toastTimer); }
  keepToast = false;
  closeSearch();
  closeStory(false);
  document.body.classList.toggle('onboarding', !userId);
  if (!userId) return showOnboarding().catch(() => view.replaceChildren(stateView(ICON.alert, "Couldn't reach Newsdesk", 'Check that it is running, then try again.', [h('button', { class: 'btn', text: 'Try again', onclick: route })])));
  if (location.hash.startsWith('#search')) {                     // old links: open the inline search
    let initial = '';
    try { initial = decodeURIComponent(location.hash.slice(8)); } catch {}   // a malformed old link
    history.replaceState(null, '', location.pathname); if (!restoreFeed()) showFeed(); return openSearch(initial);
  }
  if (location.hash === '#saved') return showSaved().catch((e) => { if (e.status === 404) { forget(); route(); } else toast("Couldn't load saved stories"); });
  if (location.hash === '#me') return showMe().catch((e) => { if (e.status === 404) { forget(); route(); } else toast("Couldn't load your interests"); });
  const advanced = { '#advanced': showAdvanced, '#publishers': showPublishers, '#feeds': showFeeds, '#add-feed': showAddFeed }[location.hash];
  if (advanced) return advanced().catch((e) => { if (e.status === 404) { forget(); route(); } else toast("Couldn't load advanced settings"); });
  if (!restoreFeed()) showFeed();
}
addEventListener('hashchange', route);
// Refresh: from search or another page, back to the feed; on the feed, to the top with fresh stories.
refreshBtn.onclick = () => {
  if (searchOpen) closeSearch();
  if (location.hash) { location.hash = ''; return; }
  scrollTo({ top: 0, behavior: 'smooth' });
  refreshFeed();
};
document.getElementById('more-btn').onclick = (e) => openPageMenu(e.currentTarget);
document.getElementById('search-btn').onclick = () => { if (searchOpen) closeSearch(); else openSearch(); };
let scrollFade;
addEventListener('scroll', () => {
  bar.classList.toggle('scrolled', scrollY > 4);
  document.documentElement.classList.add('scrolling');
  clearTimeout(scrollFade);
  scrollFade = setTimeout(() => document.documentElement.classList.remove('scrolling'), 900);
}, { passive: true });
addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  if (menuRoot.firstChild) menuRoot.close?.();
  else if (reader) closeStory(true);
  else if (searchOpen) closeSearch();
});
refreshPush();
route();
drawTileLevel();
