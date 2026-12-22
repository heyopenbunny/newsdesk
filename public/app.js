// Newsdesk client: onboarding, Days feed with automatic paging, interaction tracking.
// All feed text is set with textContent (titles come from third-party RSS).

const PAGE_SIZE = 50;
const PREFETCH_FROM_END = 3;        // load the next page when the 3rd-last card comes into view
const view = document.getElementById('view');
const menuRoot = document.getElementById('menu-root');

// ───────── tiny DOM helper ─────────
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
const svg = (d) => {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('width', '20'); s.setAttribute('height', '20'); s.setAttribute('aria-hidden', 'true');
  s.innerHTML = d; // static icon markup only
  return s;
};
const ICON = {
  heart: '<path d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/>',
  heartOn: '<path d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z" fill="currentColor"/>',
  more: '<circle cx="5" cy="12" r="1.8" fill="currentColor"/><circle cx="12" cy="12" r="1.8" fill="currentColor"/><circle cx="19" cy="12" r="1.8" fill="currentColor"/>',
};
const safeUrl = (u) => (/^https?:\/\//i.test(u || '') ? u : null);
function ago(iso) {
  const m = Math.round((Date.now() - new Date(iso)) / 60000);
  if (m < 60) return `${Math.max(m, 1)}m`;
  if (m < 1440) return `${Math.round(m / 60)}h`;
  return `${Math.round(m / 1440)}d`;
}
function toast(msg) {
  const t = h('div', { class: 'toast', role: 'status', text: msg });
  document.body.append(t);
  setTimeout(() => t.remove(), 2200);
}

// ───────── API ─────────
const api = async (path, opts = {}) => {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers['x-nd-token'] = token;
  const res = await fetch(path, { headers, ...opts, body: opts.body ? JSON.stringify(opts.body) : undefined });
  if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status });
  return res.json();
};
let userId = localStorage.getItem('nd.user');
let token = localStorage.getItem('nd.token');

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

// Card visibility time → impression events (sent once per card, when it leaves the screen).
const visibleSince = new Map();
const served = new Map();   // card id -> { f: ranking features, pos } echoed back for training
const impressed = new Set();
const impressionObserver = new IntersectionObserver((entries) => {
  for (const e of entries) {
    const id = e.target.dataset.id;
    if (e.isIntersecting) visibleSince.set(id, performance.now());
    else if (visibleSince.has(id)) {
      const secs = (performance.now() - visibleSince.get(id)) / 1000;
      visibleSince.delete(id);
      if (secs >= 0.5 && !impressed.has(id)) { impressed.add(id); track('impression', id, secs, served.get(id)); }
    }
  }
}, { threshold: 0.5 });

// Reading time: from opening a story until the user is back on this tab.
let reading = null;
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && reading) {
    track('dwell', reading.id, (Date.now() - reading.at) / 1000);
    reading = null;
    flush();
  }
  if (document.visibilityState === 'hidden') {
    for (const [id, t] of visibleSince) {   // cards still on screen count as seen
      const secs = (performance.now() - t) / 1000;
      if (secs >= 0.5 && !impressed.has(id)) { impressed.add(id); track('impression', id, secs, served.get(id)); }
    }
    visibleSince.clear();
    flush(true);
  }
});
addEventListener('pagehide', () => flush(true));
// Inside the Discover Desk popup the app measures reading time itself (time the reader window was
// focused) and hands it over when the story closes; use that instead of "time away from the tab".
// The popup opened a story from a desktop notification: track it like a card click.
addEventListener('nd:open', (e) => {
  const id = String(e.detail?.articleId || '');
  if (!/^\d+$/.test(id)) return;
  reading = { id, at: Date.now() };
});
addEventListener('nd:dwell', (e) => {
  if (!reading) return;
  track('dwell', reading.id, Number(e.detail) || 0);
  reading = null;
  flush();
});

// ───────── overflow menu ─────────
function openMenu(item, cardEl) {
  const close = () => { menuRoot.replaceChildren(); };
  const act = (fn) => () => { fn(); close(); flush(); };
  const removeCard = () => cardEl.remove();
  menuRoot.replaceChildren(
    h('div', { class: 'sheet-backdrop', onclick: close }),
    h('div', { class: 'sheet', role: 'menu', 'aria-label': 'Story options' },
      h('button', { role: 'menuitem', onclick: act(() => { track('dislike', item.id); removeCard(); toast('Fewer stories like this'); }), text: 'Not interested in this story' }),
      h('button', { role: 'menuitem', onclick: act(() => { track('hide_topic', item.id, null, { topic: item.topics[0] }); removeCard(); toast(`${item.topicLabel} hidden`); }), text: `Don't show ${item.topicLabel}` }),
      h('button', { role: 'menuitem', onclick: act(() => { track('hide_source', item.id, null, { publisher: item.publisher }); removeCard(); toast(`${item.publisher} hidden`); }), text: `Hide stories from ${item.publisher}` }),
      h('button', { role: 'menuitem', onclick: act(() => { track('save', item.id); toast('Saved'); }), text: 'Save' }),
      h('button', { role: 'menuitem', onclick: act(async () => {
        track('share', item.id);
        try { if (navigator.share) await navigator.share({ title: item.title, url: item.url }); else { await navigator.clipboard.writeText(item.url); toast('Link copied'); } } catch {}
      }), text: 'Share' }),
    ),
  );
  menuRoot.querySelector('.sheet button').focus();
}

// ───────── feed ─────────
let feed = null;
function card(item) {
  const url = safeUrl(item.url);
  const img = safeUrl(item.image);
  const open = () => {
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
  const el = h('article', { class: 'card' + (img ? '' : ' compact'), 'data-id': item.id },
    h('a', { class: 'card-link', href: url, target: '_blank', rel: 'noopener noreferrer', onclick: open },
      img ? h('img', { class: 'card-img', src: img, alt: '', loading: 'lazy', referrerpolicy: 'no-referrer', onerror: (e) => e.target.remove() }) : null,
      h('div', { class: 'card-body' },
        h('div', { class: 'meta' }, h('span', { class: 'pub', text: item.publisher }), h('span', { text: '·' }), h('span', { text: ago(item.publishedAt) }),
          item.outlets > 1 ? h('span', { text: `· +${item.outlets - 1} sources` }) : null),
        h('h2', { class: 'card-title', lang: item.lang, text: item.title }),
        item.summary ? h('p', { class: 'card-summary', lang: item.lang, text: item.summary }) : null,
      ),
    ),
    h('div', { class: 'card-foot' },
      h('span', { class: 'reason', text: item.reason }),
      h('div', { class: 'actions' }, likeBtn,
        h('button', { class: 'icon-btn', 'aria-label': 'More options', onclick: (e) => openMenu(item, e.currentTarget.closest('.card')) }, svg(ICON.more))),
    ),
  );
  served.set(item.id, { f: item.f, pos: feed?.list.querySelectorAll('.card').length ?? 0 });
  impressionObserver.observe(el);
  return el;
}

// Fires when the 3rd-from-last loaded card scrolls into view: no button, no click.
const prefetchObserver = new IntersectionObserver((entries) => {
  if (entries.some((e) => e.isIntersecting)) loadMore();
}, { rootMargin: '0px 0px 200px 0px' });

async function loadMore() {
  if (!feed || feed.loading || feed.done) return;
  feed.loading = true;
  feed.loader.hidden = false;
  try {
    const tz = -new Date().getTimezoneOffset();
    const r = await api(`/api/feed?user=${userId}&session=${feed.session}&offset=${feed.offset}&limit=${PAGE_SIZE}&tz=${tz}`);
    for (const item of r.items) {
      if (item.day !== feed.lastDay) {
        feed.lastDay = item.day;
        feed.list.append(h('h2', { class: 'day', text: item.dayLabel }));
      }
      feed.list.append(card(item));
    }
    feed.offset = r.nextOffset;
    feed.done = r.done;
    prefetchObserver.disconnect();
    const cards = feed.list.querySelectorAll('.card');
    const trigger = cards[Math.max(0, cards.length - PREFETCH_FROM_END)];
    if (!feed.done && trigger) {
      prefetchObserver.observe(trigger);
      // Backstop: a fast fling can jump past the 3rd-last card without it ever being on screen.
      prefetchObserver.observe(feed.sentinel);
    }
    if (feed.done) feed.list.append(h('p', { class: 'end', text: cards.length ? "You're all caught up" : 'No stories yet — the first fetch may still be running.' }));
  } catch (e) {
    if (e.status === 404) { forget(); return route(); }
    toast('Could not load stories');
  } finally {
    feed.loading = false;
    feed.loader.hidden = true;
  }
}

function showFeed() {
  const list = h('div', { class: 'feed' });
  const loader = h('div', { class: 'loader', 'aria-label': 'Loading' }, h('div', { class: 'spinner' }));
  const sentinel = h('div', { style: 'height:1px', 'aria-hidden': 'true' });
  view.replaceChildren(list, loader, sentinel);
  feed = { list, loader, sentinel, offset: 0, done: false, loading: false, lastDay: null, session: crypto.randomUUID() };
  scrollTo(0, 0);
  loadMore();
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
    toast('Finish signing in in your browser…');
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
  if (!userId || !pushSupported() || Notification.permission !== 'granted' || navigator.userAgent.includes('Electron')) return;
  try { await enablePush(); } catch {}
}

// ───────── onboarding ─────────
async function showOnboarding() {
  const topics = await api('/api/topics');
  const langs = new Set(['en', 'hi']);
  const followed = new Set();
  const go = h('button', { class: 'primary', disabled: true, text: 'Show my feed' });
  const toggle = (set, key, btn, after) => () => { set.has(key) ? set.delete(key) : set.add(key); btn.setAttribute('aria-pressed', String(set.has(key))); after?.(); };
  const refresh = () => { go.disabled = followed.size < 3 || !langs.size; };
  const langChip = (key, label) => { const b = h('button', { class: 'chip', 'aria-pressed': 'true', text: label }); b.onclick = toggle(langs, key, b, refresh); return b; };
  const topicChip = (t) => { const b = h('button', { class: 'chip', 'aria-pressed': 'false', text: `${t.label} · ${t.hi}` }); b.onclick = toggle(followed, t.id, b, refresh); return b; };
  go.onclick = async () => {
    go.disabled = true;
    const r = await api('/api/users', { method: 'POST', body: { langs: [...langs], followed: [...followed] } });
    userId = r.id;
    localStorage.setItem('nd.user', userId);
    route();
  };
  feed = null;
  view.replaceChildren(h('section', { class: 'panel' },
    h('h1', { text: 'Your news, your way' }),
    h('p', { text: 'Pick a few topics to start. The feed learns from what you read and how long you spend on it.' }),
    h('h2', { text: 'Languages' }), h('div', { class: 'chips' }, langChip('en', 'English'), langChip('hi', 'हिन्दी')),
    h('h2', { text: 'Topics (pick at least 3)' }), h('div', { class: 'chips' }, topics.map(topicChip)),
    go,
    (await getAuthConfig()).googleClientId
      ? h('div', { class: 'btn-row', style: 'justify-content:center' }, h('button', { class: 'secondary', text: 'Already have an account? Sign in with Google', onclick: startSignIn }))
      : null,
  ));
}

// ───────── "your interests" page ─────────
async function showMe() {
  flush();
  const me = await api(`/api/users/${userId}`);
  feed = null;
  const max = Math.max(1, ...me.profile.topTopics.map((t) => Math.abs(t.score)));
  const rows = (list, label) => list.length
    ? list.map((t) => h('div', { class: 'row' }, h('div', { style: 'flex:1' }, h('div', { text: label(t) }), h('div', { class: 'bar-meter', style: `width:${Math.max(4, (Math.max(t.score, 0) / max) * 100)}%` })), h('span', { text: String(t.score) })))
    : [h('p', { text: 'Nothing yet — read a few stories.' })];
  const cfg = await getAuthConfig();
  const account = me.account
    ? h('div', { class: 'row' }, h('span', { text: `Signed in as ${me.account.name || me.account.email} · ${me.account.email}` }), h('button', { class: 'secondary', text: 'Sign out', onclick: signOut }))
    : cfg.googleClientId
      ? h('div', { class: 'btn-row' }, h('button', { class: 'secondary', text: 'Sign in with Google to keep your feed on every device', onclick: startSignIn }))
      : h('p', { text: 'Google sign-in is not set up on this server yet.' });
  // Inside the desktop popup (Electron) notifications are shown natively by the app.
  const inPopup = navigator.userAgent.includes('Electron');
  const notifyRow = h('div', {},
    h('h2', { text: 'Notifications' }),
    h('p', { text: `Up to 4 a day (${me.notify.slots.join(', ')}), only for a fresh story we're confident you'll like. Ignored ones make us pickier.` }),
    h('div', { class: 'btn-row' },
      h('button', { class: 'secondary', text: me.notify.enabled ? 'Turn notifications off' : 'Turn notifications on', onclick: async () => {
        await api(`/api/users/${userId}`, { method: 'PATCH', body: { notify: !me.notify.enabled } }); showMe();
      } }),
      me.notify.enabled && pushSupported() && Notification.permission !== 'granted' && !inPopup
        ? h('button', { class: 'secondary', text: 'Also notify me in this browser', onclick: async () => { if (await enablePush()) { toast('Browser notifications on'); showMe(); } } })
        : null,
    ),
  );
  view.replaceChildren(h('section', { class: 'panel' },
    account,
    notifyRow,
    h('h1', { text: 'Your interests', style: 'margin-top:16px' }),
    h('p', { text: `Learned from ${me.profile.events} interactions. Recent reading counts most; older interests fade over about a week.` }),
    h('h2', { text: 'Topics' }), ...rows(me.profile.topTopics, (t) => t.label),
    h('h2', { text: 'Sources you read' }), ...rows(me.profile.topSources, (t) => t.key),
    (me.profile.hiddenTopics.length || me.profile.hiddenSources.length)
      ? h('div', {}, h('h2', { text: 'Hidden' }), h('p', { text: [...me.profile.hiddenTopics, ...me.profile.hiddenSources].join(', ') })) : null,
    h('div', { class: 'btn-row' },
      h('button', { class: 'secondary', text: 'Back to feed', onclick: () => { location.hash = ''; } }),
      (me.profile.hiddenTopics.length || me.profile.hiddenSources.length)
        ? h('button', { class: 'secondary', text: 'Unhide all', onclick: async () => { await api(`/api/users/${userId}`, { method: 'PATCH', body: { unhide: true } }); showMe(); } }) : null,
      h('button', { class: 'secondary danger', text: 'Reset my history', onclick: async () => { await api(`/api/users/${userId}/reset`, { method: 'POST' }); toast('History cleared'); showMe(); } }),
    ),
  ));
}

// ───────── routing ─────────
function route() {
  menuRoot.replaceChildren();
  if (!userId) return showOnboarding();
  if (location.hash === '#me') return showMe().catch((e) => { if (e.status === 404) { forget(); route(); } });
  showFeed();
}
addEventListener('hashchange', route);
refreshPush();
document.getElementById('me-btn').onclick = () => { location.hash = location.hash === '#me' ? '' : '#me'; };
document.getElementById('home').onclick = () => { if (location.hash) location.hash = ''; else showFeed(); };
addEventListener('keydown', (e) => { if (e.key === 'Escape') menuRoot.replaceChildren(); });
route();
