// Pictures for Google News results. First: Newsdesk may already have the story from that site
// (NDTV, The Hindu, BBC… are in its own feeds), photo and all. Google's search feed carries no photos and its links are
// encoded Google addresses, so the story is looked for on the source's own site instead:
//   1. the site's RSS feed (declared on its home page): an item with the same headline gives the
//      story's link, often its photo too;
//   2. otherwise a link on the home page whose text is the headline;
//   3. that story page's share picture (og:image).
// Not found (older stories, sites without the story on their front page): the site's logo.
// Every request goes through the guard (src/safe-fetch.mjs); results are remembered.
import { safeFetchText } from './safe-fetch.mjs';
import { parseFeed, pagePhoto } from './feed-parse.mjs';
import { feedLinksIn } from './feeds.mjs';
import { q } from './db.mjs';

const PAGE_TTL_MS = 30 * 60e3, FEED_TTL_MS = 15 * 60e3, PHOTO_TTL_MS = 24 * 3600e3;
const pages = new Map(), feeds = new Map(), photos = new Map(), logos = new Map();
const remember = (map, key, value, max = 2000) => { map.set(key, { at: Date.now(), value }); if (map.size > max) map.delete(map.keys().next().value); return value; };
const recall = (map, key, ttl) => { const hit = map.get(key); return hit && Date.now() - hit.at < ttl ? hit : null; };

// One fetch of a site's home page, shared by the logo and the story search (a pending fetch is shared too).
function homePage(home) {
  let host;
  try { host = new URL(home).hostname; } catch { return Promise.resolve(null); }
  const hit = recall(pages, host, PAGE_TTL_MS);
  if (hit) return hit.value;
  const p = safeFetchText(`https://${host}/`, { timeoutMs: 4000, maxBytes: 2e6 }).catch(() => null);
  remember(pages, host, p, 500);
  return p;
}

// What's already known, without fetching anything (so results can be shown at once).
export function knownPicture(home, key) {
  let host = null; try { host = new URL(home).hostname; } catch {}
  return { image: recall(photos, key, PHOTO_TTL_MS)?.value ?? null, logo: host ? recall(logos, host, PHOTO_TTL_MS)?.value ?? null : null,
    done: !!recall(photos, key, PHOTO_TTL_MS) };
}

export async function siteLogo(home) {
  let host;
  try { host = new URL(home).hostname; } catch { return null; }
  const hit = recall(logos, host, PHOTO_TTL_MS);
  if (hit) return hit.value;
  const res = await homePage(home);
  if (!res) return remember(logos, host, null);
  const icons = [];
  for (const m of res.text.slice(0, 200000).matchAll(/<link\b[^>]{0,600}>/gi)) {
    const tag = m[0], rel = /rel=["']?([^"'>]+)/i.exec(tag)?.[1]?.toLowerCase() || '';
    if (!/icon/.test(rel) || /mask-icon/.test(rel)) continue;
    const href = /href=(?:"([^"]+)"|'([^']+)'|([^\s"'>]+))/i.exec(tag)?.slice(1).find(Boolean);
    if (!href) continue;
    const size = Number(/sizes=["']?(\d+)/i.exec(tag)?.[1]) || (/apple-touch/.test(rel) ? 180 : 16);
    try { icons.push({ href: new URL(href.replace(/&amp;/g, '&'), res.url).href, size: size + (/apple-touch/.test(rel) ? 1 : 0) }); } catch {}
  }
  const best = icons.filter((i) => /^https:/.test(i.href)).sort((a, b) => b.size - a.size)[0];
  return remember(logos, host, best ? best.href : `https://${host}/favicon.ico`);
}

// Same headline? Google shortens some; sites add a section prefix to others.
const norm = (t) => String(t || '').toLowerCase().replace(/&[#\w]+;/g, ' ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
function sameHeadline(a, b) {
  const x = norm(a), y = norm(b);
  if (!x || !y) return false;
  if (x === y) return true;
  if (Math.min(x.length, y.length) >= 30 && (x.includes(y) || y.includes(x))) return true;
  const wx = new Set(x.split(' ').filter((w) => w.length > 2)), wy = new Set(y.split(' ').filter((w) => w.length > 2));
  if (wx.size < 4) return false;
  let n = 0; for (const w of wx) if (wy.has(w)) n++;
  return n / wx.size >= 0.8 && n / Math.max(1, wy.size) >= 0.6;
}

async function siteFeed(url) {
  const hit = recall(feeds, url, FEED_TTL_MS);
  if (hit) return hit.value;
  const p = safeFetchText(url, { timeoutMs: 4000, maxBytes: 3e6 }).then((r) => parseFeed(r.text).items).catch(() => []);
  remember(feeds, url, p, 500);
  return p;
}

const isPhoto = (u) => typeof u === 'string' && /^https:\/\//.test(u) && !/\.(svg|ico)(\?|$)/i.test(u) && !/logo|favicon|placeholder|default/i.test(u);

export async function storyPhoto(home, title, key) {
  const hit = recall(photos, key, PHOTO_TTL_MS);
  if (hit) return hit.value;
  let photo = null;
  try {
    // 0. a story Newsdesk already collected from the same site (any subdomain)
    let domain = '';
    try { domain = new URL(home).hostname.replace(/^www\./, ''); } catch {}
    if (domain) {
      const re = `^https?://([^/]*\\.)?${domain.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/`;
      const { rows } = await q(`SELECT title, image FROM articles WHERE url ~* $1 AND image IS NOT NULL AND published_at > now() - interval '14 days'
                                ORDER BY published_at DESC LIMIT 800`, [re]);
      const mine = rows.find((r) => sameHeadline(r.title, title));
      if (mine && isPhoto(mine.image)) return remember(photos, key, mine.image);
    }
    const res = await homePage(home);
    if (res) {
      let link = null;
      // 1. the site's own feed(s)
      // (sites that don't declare a feed often still have one at /feed or /rss)
      const declared = feedLinksIn(res.text, res.url);
      const tryFeeds = declared.length ? declared.slice(0, 2) : [new URL('/feed', res.url).href, new URL('/rss', res.url).href];
      for (const f of tryFeeds) {
        const item = (await siteFeed(f)).find((it) => sameHeadline(it.title, title));
        if (item) { if (isPhoto(item.image)) photo = item.image; link = item.link; break; }
      }
      // 2. a home-page link whose text is the headline
      if (!photo && !link) {
        for (const m of res.text.slice(0, 1500000).matchAll(/<a\b([^>]{0,800})>([\s\S]{0,600}?)<\/a>/gi)) {
          const text = m[2].replace(/<[^>]{0,500}>/g, ' ');
          if (!sameHeadline(text, title)) continue;
          const href = /href=(?:"([^"]+)"|'([^']+)')/i.exec(m[1])?.slice(1).find(Boolean);
          if (href) { try { link = new URL(href.replace(/&amp;/g, '&'), res.url).href; } catch {} }
          if (link) break;
        }
      }
      // 3. the story page's share picture
      if (!photo && link && /^https?:\/\//.test(link)) {
        const page = await safeFetchText(link, { timeoutMs: 4000, maxBytes: 2e6 }).catch(() => null);
        const img = page && pagePhoto(page.text, page.url);
        if (isPhoto(img)) photo = img;
      }
    }
  } catch {}
  return remember(photos, key, photo);
}
