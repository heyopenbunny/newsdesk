// Newsdesk client: onboarding, Days feed with automatic paging, interaction tracking, refresh,
// in-page story reader (desktop popup), themes. All feed text is set with textContent (titles come
// from third-party RSS); innerHTML is used only for the static icon markup below.

const PAGE_SIZE = 50;
const PREFETCH_FROM_END = 3;          // load the next page when the 3rd-last card comes into view
const SKELETON_DELAY_MS = 150;        // show placeholders only if the first load is slower than this
const UNDO_MS = 4000;                 // "Hidden · Undo" window before a hide is sent
const AUTO_REFRESH_AFTER_MS = 30 * 60e3;
const IN_APP = navigator.userAgent.includes('Electron');   // desktop popup: stories open in-page

const view = document.getElementById('view');
const menuRoot = document.getElementById('menu-root');
const readerRoot = document.getElementById('reader-root');
const toastRoot = document.getElementById('toast-root');
const bar = document.getElementById('bar');
const refreshBtn = document.getElementById('refresh-btn');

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
  alert: `<circle ${STROKE} cx="12" cy="12" r="9"/><path ${STROKE} d="M12 8v5M12 16.5v.01"/>`,
  inbox: `<path ${STROKE} d="M4 13l2.5-7h11L20 13v6H4zM4 13h5l1 2h4l1-2h5"/>`,
  clock: `<circle ${STROKE} cx="12" cy="12" r="9"/><path ${STROKE} d="M12 7v5l3 2"/>`,
  layers: `<path ${STROKE} d="M12 3l9 5-9 5-9-5zM3 13l9 5 9-5"/>`,
  monitor: `<rect ${STROKE} x="3" y="4" width="18" height="12" rx="2"/><path ${STROKE} d="M8 20h8M12 16v4"/>`,
  sun: `<circle ${STROKE} cx="12" cy="12" r="4"/><path ${STROKE} d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>`,
  moon: `<path ${STROKE} d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z"/>`,
  bell: `<path ${STROKE} d="M6 16V11a6 6 0 1 1 12 0v5l2 2H4zM10 21h4"/>`,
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
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers['x-nd-token'] = token;
  const res = await fetch(path, { headers, ...opts, body: opts.body ? JSON.stringify(opts.body) : undefined });
  if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status });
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
  else fetch('/api/events', { method: 'POST', headers: { 'Content-Type': 'application/json', ...(token ? { 'x-nd-token': token } : {}) }, body, keepalive: true }).catch(() => {});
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
  if (secs >= 0.5 && !impressed.has(id)) { impressed.add(id); track('impression', id, secs, served.get(id)); }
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
function openStory(item, { fromNotification = false } = {}) {
  const url = safeUrl(item.url);
  if (!url) return;
  if (reader) closeStory(false);
  settleVisibleCards();
  covered = true;
  if (!fromNotification) track('click', item.id);   // the server already counted a notification open
  flush();
  const progress = h('div', { class: 'reader-progress loading' });
  const frame = h('iframe', {
    src: url, title: item.title, referrerpolicy: 'no-referrer',
    // No allow-top-navigation: a publisher page can't navigate the app away.
    sandbox: 'allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox',
  });
  let navs = -1;
  frame.addEventListener('load', () => { navs++; progress.className = 'reader-progress done'; });
  const btn = (icon, label, fn) => h('button', { class: 'icon-btn', 'aria-label': label, title: label, onclick: fn }, svg(icon, 22));
  const el = h('div', { class: 'reader', role: 'dialog', 'aria-modal': 'true', 'aria-label': item.title, tabindex: '-1' },
    h('div', { class: 'reader-bar' },
      btn(ICON.back, 'Back', () => { if (navs > 0) { navs -= 2; history.back(); } else closeStory(true); }),
      h('div', { class: 'txt' }, h('div', { class: 't', lang: item.lang, text: item.title }), h('div', { class: 'host', text: `${item.publisher} · ${hostOf(url)}` })),
      btn(ICON.external, 'Open in browser', () => window.open(url, '_blank', 'noopener')),
      btn(ICON.close, 'Back to feed (Esc)', () => closeStory(true)),
      progress,
    ),
    frame,
  );
  readerRoot.replaceChildren(el);
  reader = { el, id: item.id, ms: 0, last: performance.now(), returnFocus: document.activeElement };
  reader.timer = setInterval(tickReader, 1000);
  el.focus({ preventScroll: true });   // keyboard users land in the reader; no ring on a button
}
function tickReader() {
  if (!reader) return;
  const now = performance.now();
  if (document.visibilityState === 'visible' && document.hasFocus()) reader.ms += now - reader.last;
  reader.last = now;
}
function closeStory(animate = true) {
  if (!reader) return;
  tickReader();
  clearInterval(reader.timer);
  const r = reader;
  reader = null;
  track('dwell', r.id, Math.min(600, r.ms / 1000));
  flush();
  covered = false;
  resumeVisibleCards();
  if (animate && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
    r.el.classList.add('closing');
    r.el.addEventListener('animationend', () => r.el.remove(), { once: true });
  } else r.el.remove();
  if (r.returnFocus?.isConnected) r.returnFocus.focus({ preventScroll: true });
}
// Messages from the desktop app (desktop/discover-desk/main.js).
addEventListener('nd:hidden', () => closeStory(false));          // popup hid itself (clicked away)
addEventListener('nd:open-story', (e) => {                        // a desktop notification was clicked
  const d = e.detail || {};
  if (/^\d+$/.test(String(d.articleId)) && safeUrl(d.url)) openStory({ id: String(d.articleId), url: d.url, title: d.title || '', publisher: d.publisher || hostOf(d.url), lang: d.lang }, { fromNotification: true });
});
addEventListener('nd:shown', (e) => {                              // popup shown again
  if (feed && !reader && (e.detail?.hiddenMs || 0) > AUTO_REFRESH_AFTER_MS && scrollY < 200) refreshFeed({ quiet: true });
});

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

// ───────── overflow menu ─────────
function openMenu(item, cardEl, opener) {
  const close = () => { menuRoot.replaceChildren(); if (opener.isConnected) opener.focus({ preventScroll: true }); };
  const act = (fn) => () => { menuRoot.replaceChildren(); fn(); flush(); };
  const mi = (icon, text, fn) => h('button', { role: 'menuitem', onclick: act(fn) }, svg(icon), h('span', { lang: item.lang, text }));
  const sheet = h('div', { class: 'sheet', role: 'menu', 'aria-label': 'Story options' },
    h('div', { class: 'why' }, item.reason ? `Why you're seeing this: ${item.reason}` : item.publisher),
    mi(ICON.bookmark, 'Save', () => { track('save', item.id); toast('Saved'); }),
    mi(ICON.share, 'Share', async () => {
      track('share', item.id);
      try { if (navigator.share) await navigator.share({ title: item.title, url: item.url }); else { await navigator.clipboard.writeText(item.url); toast('Link copied'); } } catch {}
    }),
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

// ───────── feed ─────────
let feed = null;
// Many feeds send the headline again as the summary; show a summary only if it adds something.
const norm = (t) => String(t || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
function usefulSummary(item) {
  const s = norm(item.summary), t = norm(item.title);
  if (s.length < 30 || !t) return false;
  return !(s === t || s.startsWith(t) || t.startsWith(s));
}
function card(item, lead) {
  const url = safeUrl(item.url);
  const img = safeUrl(item.image);
  const onClick = (e) => {
    if (IN_APP) { e.preventDefault(); openStory(item); return; }
    track('click', item.id);
    reading = { id: item.id, at: Date.now() };
    flush();
  };
  const likeBtn = h('button', { class: 'icon-btn', 'aria-label': 'Like', 'aria-pressed': 'false' }, svg(ICON.heart));
  likeBtn.addEventListener('click', () => {
    const on = likeBtn.getAttribute('aria-pressed') !== 'true';
    likeBtn.setAttribute('aria-pressed', String(on));
    likeBtn.classList.toggle('on', on);
    likeBtn.replaceChildren(svg(on ? ICON.heartOn : ICON.heart));
    if (on) { track('like', item.id); flush(); }
  });
  const showOutlets = item.outlets > 1 && !/sources/.test(item.reason || '');
  // Time and coverage as small icons (tooltips + screen-reader labels carry the words).
  const when = () => h('span', { class: 'when' },
    h('span', { class: 'ic', title: new Date(item.publishedAt).toLocaleString(), 'aria-label': `${ago(item.publishedAt)} ago` }, svg(ICON.clock, 12), ago(item.publishedAt)),
    showOutlets ? h('span', { class: 'ic', title: `Also covered by ${item.outlets - 1} more ${item.outlets === 2 ? 'source' : 'sources'}`, 'aria-label': `${item.outlets - 1} more sources` }, svg(ICON.layers, 12), String(item.outlets - 1)) : null);
  const image = h('img', {
    src: img, alt: '', loading: lead ? 'eager' : 'lazy', decoding: 'async', referrerpolicy: 'no-referrer',
    onload: (e) => e.target.classList.add('loaded'),
    // A story whose photo won't load is dropped, like stories without one.
    onerror: () => { if (visibleSince.has(item.id)) settleCard(item.id); impressionObserver.unobserve(el); el.remove(); },
  });
  const title = h('h3', { class: 'card-title', lang: item.lang, text: item.title });
  const explore = item.reason === 'Something new for you';
  const el = h('article', { class: `card ${lead ? 'lead' : 'row'}`, 'data-id': item.id },
    lead
      ? h('a', { class: 'card-link', href: url, target: '_blank', rel: 'noopener noreferrer', onclick: onClick },
          h('div', { class: 'img-wrap' }, image,
            h('div', { class: 'overlay' }, h('span', { class: 'pub', text: item.publisher }), when())),
          h('div', { class: 'body' }, title, usefulSummary(item) ? h('p', { class: 'summary', lang: item.lang, text: item.summary }) : null))
      : h('a', { class: 'card-link', href: url, target: '_blank', rel: 'noopener noreferrer', onclick: onClick },
          h('div', { class: 'text' },
            h('div', { class: 'meta' }, h('span', { class: 'pub', text: item.publisher }), when()),
            title),
          h('div', { class: 'img-wrap' }, image)),
    h('div', { class: 'foot' },
      h('span', { class: `reason${explore ? ' explore' : ''}`, title: item.reason || '' }, svg(ICON.spark, 12), h('span', { text: item.reason || '' })),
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
function renderItems(items) {
  const frag = document.createDocumentFragment();
  for (const item of items) {
    if (feed.ids.has(item.id) || !safeUrl(item.image)) continue;
    feed.ids.add(item.id);
    const newDay = item.day !== feed.lastDay;
    if (newDay) { feed.lastDay = item.day; frag.append(h('h2', { class: 'day', text: item.dayLabel })); }
    frag.append(card(item, newDay));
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
  return { list, tail, sentinel, session, offset: 0, done: false, loading: false, paused: false, lastDay: null, ids: new Set(), count: 0, loadedAt: Date.now() };
}

async function showFeed() {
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
}

// Refresh: keep the current cards until the new list arrives, then swap and report what changed.
let refreshing = false;
function setRefreshing(on) {
  refreshing = on;
  refreshBtn.classList.toggle('spinning', on);
  refreshBtn.disabled = on;
  refreshBtn.setAttribute('aria-busy', String(on));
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
  userId = null; token = null;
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
async function showOnboarding() {
  feed = null;
  const topics = await api('/api/topics');
  const langs = new Set(['en', 'hi']);
  const followed = new Set();
  const go = h('button', { class: 'btn primary', disabled: true, text: 'Show my feed' });
  const toggle = (set, key, btn, after) => () => { set.has(key) ? set.delete(key) : set.add(key); btn.setAttribute('aria-pressed', String(set.has(key))); after?.(); };
  const update = () => { go.disabled = followed.size < 3 || !langs.size; go.textContent = followed.size < 3 ? `Pick ${3 - followed.size} more` : 'Show my feed'; };
  const langChip = (key, label) => { const b = h('button', { class: 'chip', 'aria-pressed': 'true', text: label }); b.onclick = toggle(langs, key, b, update); return b; };
  const topicChip = (t) => { const b = h('button', { class: 'chip', 'aria-pressed': 'false', text: `${t.label} · ${t.hi}` }); b.onclick = toggle(followed, t.id, b, update); return b; };
  go.onclick = async () => {
    go.disabled = true;
    try {
      const r = await api('/api/users', { method: 'POST', body: { langs: [...langs], followed: [...followed] } });
      userId = r.id;
      localStorage.setItem('nd.user', userId);
      route();
    } catch { go.disabled = false; toast("Couldn't create your feed. Is Newsdesk running?"); }
  };
  update();
  view.replaceChildren(h('section', { class: 'panel' },
    h('h1', { text: 'Your news, your way' }),
    h('p', { text: 'Pick a few topics to start. The feed learns from what you read and how long you spend on it.' }),
    h('h2', { text: 'Languages' }), h('div', { class: 'chips' }, langChip('en', 'English'), langChip('hi', 'हिन्दी')),
    h('h2', { text: 'Topics — pick at least 3' }), h('div', { class: 'chips' }, topics.map(topicChip)),
    go,
    (await getAuthConfig()).googleClientId
      ? h('div', { class: 'btn-row', style: 'justify-content:center' }, h('button', { class: 'btn', text: 'Already have an account? Sign in with Google', onclick: startSignIn }))
      : null,
  ));
}

// ───────── "your interests" page ─────────
async function showMe() {
  flush();
  feed = null;
  const me = await api(`/api/users/${userId}`);
  const cfg = await getAuthConfig();
  const max = Math.max(1, ...me.profile.topTopics.map((t) => Math.abs(t.score)));
  const rows = (list, label) => list.length
    ? list.map((t) => h('div', { class: 'row-item' },
        h('div', { class: 'grow' }, h('div', { text: label(t) }), h('div', { class: 'bar-meter', style: `width:${Math.max(4, (Math.max(t.score, 0) / max) * 100)}%` })),
        h('span', { class: 'score', text: String(t.score) })))
    : [h('p', { class: 'note', text: 'Nothing yet — read a few stories.' })];
  const hidden = [...me.profile.hiddenTopics, ...me.profile.hiddenSources];
  // Segmented control; an option given an icon shows only the icon (label → tooltip + aria-label).
  const seg = (current, options, onPick, groupLabel) => h('div', { class: 'segmented', role: 'group', 'aria-label': groupLabel },
    options.map(([v, label, icon]) => h('button', { 'aria-pressed': String(current === v), 'aria-label': label, title: label, class: icon ? 'icon-seg' : null, onclick: () => onPick(v) }, icon ? svg(icon, 18) : label)));

  view.replaceChildren(h('section', { class: 'panel' },
    h('div', { class: 'panel-head' },
      h('button', { class: 'icon-btn', 'aria-label': 'Back to feed', title: 'Back to feed', onclick: () => { location.hash = ''; } }, svg(ICON.back, 22)),
      h('h1', { text: 'Your interests' })),
    h('p', { text: `Learned from ${me.profile.events} interactions. Recent reading counts most; older interests fade over about a week.` }),
    h('h2', { text: 'Topics' }), ...rows(me.profile.topTopics, (t) => t.label),
    h('h2', { text: 'Sources you read' }), ...rows(me.profile.topSources, (t) => t.key),
    hidden.length ? h('div', {},
      h('h2', { text: 'Hidden' }), h('p', { class: 'note', text: hidden.join(', ') }),
      h('div', { class: 'btn-row' }, h('button', { class: 'btn', text: 'Unhide all', onclick: async () => { await api(`/api/users/${userId}`, { method: 'PATCH', body: { unhide: true } }); toast('Everything is visible again'); showMe(); } }))) : null,

    h('h2', { text: 'Notifications' }),
    h('p', { class: 'note', text: `Up to 4 a day (${me.notify.slots.join(', ')}), only for a fresh story we're confident you'll like. Ignored ones make us pickier.` }),
    h('div', { class: 'btn-row' },
      seg(me.notify.enabled ? 'on' : 'off', [['on', 'Notifications on', ICON.bell], ['off', 'Notifications off', ICON.bellOff]], async (v) => { await api(`/api/users/${userId}`, { method: 'PATCH', body: { notify: v === 'on' } }); showMe(); }, 'Notifications'),
      me.notify.enabled && pushSupported() && Notification.permission !== 'granted' && !IN_APP
        ? h('button', { class: 'btn', text: 'Also notify me in this browser', onclick: async () => { if (await enablePush()) { toast('Browser notifications on'); showMe(); } } })
        : null),

    h('h2', { text: 'Appearance' }),
    seg(theme(), [['system', 'Match system', ICON.monitor], ['light', 'Light', ICON.sun], ['dark', 'Dark', ICON.moon]], (v) => { localStorage.setItem('nd.theme', v); applyTheme(v); showMe(); }, 'Theme'),

    me.account || cfg.googleClientId ? h('h2', { text: 'Account' }) : null,
    me.account
      ? h('div', { class: 'row-item' }, h('span', { class: 'grow', text: `${me.account.name || ''} · ${me.account.email}` }), h('button', { class: 'btn', text: 'Sign out', onclick: signOut }))
      : cfg.googleClientId
        ? h('button', { class: 'btn', text: 'Sign in with Google to keep your feed on every device', onclick: startSignIn })
        : null,

    h('div', { class: 'btn-row', style: 'margin-top:28px' },
      h('button', { class: 'btn danger', text: 'Reset my history', onclick: async () => { await api(`/api/users/${userId}/reset`, { method: 'POST' }); toast('History cleared'); showMe(); } })),
  ));
}

// ───────── routing ─────────
function route() {
  menuRoot.replaceChildren();
  closeStory(false);
  if (!userId) return showOnboarding().catch(() => view.replaceChildren(stateView(ICON.alert, "Couldn't reach Newsdesk", 'Check that it is running, then try again.', [h('button', { class: 'btn', text: 'Try again', onclick: route })])));
  if (location.hash === '#me') return showMe().catch((e) => { if (e.status === 404) { forget(); route(); } else toast("Couldn't load your interests"); });
  showFeed();
}
addEventListener('hashchange', route);
document.getElementById('me-btn').onclick = () => { location.hash = location.hash === '#me' ? '' : '#me'; };
document.getElementById('home').onclick = () => { if (location.hash) location.hash = ''; else scrollTo({ top: 0, behavior: 'smooth' }); };
refreshBtn.onclick = () => refreshFeed();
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
});
refreshPush();
route();
