// Advanced settings: which feeds a user has on, feeds they add, and the place they give each outlet.
import { q } from './db.mjs';
import { parseFeed } from './feed-parse.mjs';
import { safeFetchText, checkUrl, FetchRefused } from './safe-fetch.mjs';
import { LANG_IDS, LANGUAGES, scriptOf } from './languages.mjs';

export const MAX_ADDED_FEEDS = 50;
const MAX_ADDED_TOTAL = 300;              // all users together (anonymous users are free to create)
export const TRUST_HISTORY_DAYS = 30;     // measured trust starts counting after this much history
export const TRUST_LEVELS = ['off', 'light', 'strong'];
// Outlet steps. Hide lives in user_profiles.hidden_sources; the others in user_publishers.
export const POSITIONS = { less: -1, normal: 0, more: 1, top: 2 };
const POSITION_NAME = { '-1': 'less', 1: 'more', 2: 'top' };

// Feed ids whose stories this user doesn't see: built-in feeds they switched off, and added feeds
// they haven't switched on.
export async function offFeedIds(userId) {
  const { rows } = await q(`
    SELECT f.id FROM feeds f LEFT JOIN user_feeds uf ON uf.feed_id = f.id AND uf.user_id = $1
    WHERE (NOT f.custom AND uf.enabled = false) OR (f.custom AND coalesce(uf.enabled, false) = false)`, [userId]);
  return rows.map((r) => r.id);
}

// Stories a day over the last week, per feed (from what's stored).
export async function listFeeds(userId) {
  const { rows } = await q(`
    WITH week AS (SELECT feed_id, count(*)::int AS n FROM articles WHERE published_at > now() - interval '7 days' GROUP BY 1)
    SELECT f.id, f.publisher, coalesce(f.title, '') AS title, coalesce(f.category, '') AS category, f.lang, f.custom,
           -- an added feed's address can hold a private token: only its adder sees it (and its errors)
           CASE WHEN NOT f.custom OR f.added_by = $1 THEN f.url END AS url,
           coalesce(f.custom AND f.added_by = $1, false) AS mine,
           coalesce(f.custom AND (f.added_by = $1 OR f.added_by IS NULL), false) AS "canRemove",
           f.error_count AS "errorCount", CASE WHEN NOT f.custom OR f.added_by = $1 THEN f.last_error END AS "lastError", f.last_ok_at AS "lastOkAt",
           f.added_at AS "addedAt", round(coalesce(w.n, 0) / 7.0, 1)::float AS "perDay",
           CASE WHEN f.custom THEN coalesce(uf.enabled, false) ELSE coalesce(uf.enabled, true) END AS on
    FROM feeds f LEFT JOIN week w ON w.feed_id = f.id LEFT JOIN user_feeds uf ON uf.feed_id = f.id AND uf.user_id = $1
    WHERE f.active ORDER BY f.custom DESC, f.publisher, f.category, f.id`, [userId]);
  return rows;
}

export async function setFeedOn(userId, feedId, on) {
  const { rows: [f] } = await q(`SELECT id, custom FROM feeds WHERE id = $1 AND active`, [feedId]);
  if (!f) return false;
  // Store only what differs from the feed's default (on for built-in, off for added).
  if (on === !f.custom) await q(`DELETE FROM user_feeds WHERE user_id = $1 AND feed_id = $2`, [userId, feedId]);
  else await q(`INSERT INTO user_feeds (user_id, feed_id, enabled) VALUES ($1, $2, $3)
                ON CONFLICT (user_id, feed_id) DO UPDATE SET enabled = $3`, [userId, feedId, on]);
  return true;
}

// The feed's language: its own <language> tag when it's one Newsdesk supports, otherwise the script
// most headlines are written in (Latin → English; the person can change it before adding).
function guessLang(xml, titles) {
  const tag = /<language>\s*([a-z]{2})/i.exec(xml.slice(0, 5000))?.[1] || /xml:lang=["']([a-z]{2})/i.exec(xml.slice(0, 3000))?.[1];
  if (tag && LANG_IDS.includes(tag.toLowerCase())) return tag.toLowerCase();
  const script = scriptOf(titles.join(' '));
  if (!script || script === 'latin') return 'en';
  if (script === 'devanagari') return 'hi';
  if (script === 'arabic') return 'ur';
  return LANGUAGES.find((l) => l.script === script)?.id || 'en';
}

// A feed's title as an outlet name: "Articles on Smashing Magazine — For Web Designers" → "Smashing
// Magazine", "BBC News - World" → "BBC News". The person can change it before adding.
export function outletName(title, host) {
  let t = String(title || '').replace(/\s+/g, ' ').trim();
  t = t.split(/\s+[—–|]\s+|\s+-\s+|:\s+/)[0].trim();
  t = t.replace(/^(articles|posts|stories|news|latest( news)?|the latest)( on| from| at)?\s+/i, '').trim();
  if (t.length < 2) t = String(host || '').replace(/^(www|feeds?|rss)\./, '').split('.')[0];
  return t.slice(0, 60);
}

// A home page instead of a feed: its <link rel="alternate" type="application/rss+xml">.
export function feedLinksIn(html, base) {
  const out = [];
  for (const m of html.slice(0, 300000).matchAll(/<link\b[^>]{0,2000}>/gi)) {
    const tag = m[0];
    if (!/rel=["']?alternate/i.test(tag) || !/type=["']?application\/(rss|atom)\+xml/i.test(tag)) continue;
    const href = /href=(?:"([^"]+)"|'([^']+)'|([^\s"'>]+))/i.exec(tag)?.slice(1).find(Boolean);   // quoted or not
    if (href) { try { out.push(new URL(href.replace(/&amp;/g, '&'), base).href); } catch {} }
  }
  return [...new Set(out)];
}

// A fetch error in plain words.
function plainError(msg) {
  if (/couldn.t find|ENOTFOUND|EAI_AGAIN/i.test(msg)) return "Couldn't find that site. Check the spelling.";
  if (/HTTP 404|HTTP 410/.test(msg)) return "There's nothing at that address. Try the site's home page instead.";
  if (/HTTP 40[13]|HTTP 429/.test(msg)) return 'That site refuses automatic readers like Newsdesk. Try its feed address instead of its home page.';
  if (/within|timeout|abort/i.test(msg)) return "The site didn't answer within 15 seconds. Try again later.";
  if (/5 MB/.test(msg)) return 'That page or feed is too large (over 5 MB).';
  if (/certificate|SSL|TLS/i.test(msg)) return "The site's security certificate isn't valid.";
  return "Couldn't open that address. Try the site's home page.";
}

// Check an address the user typed: fetch it (safely), find the feed if it's a web page, and describe
// it. Throws FetchRefused with a sentence for the person.
export async function previewFeed(input) {
  let raw = String(input || '').trim();
  if (!raw) throw new FetchRefused('Paste a feed or website address.');
  if (raw.length > 2000) throw new FetchRefused('That address is too long.');
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) && !/^[a-z]+:[^0-9]/i.test(raw)) raw = 'https://' + raw;   // example.com, localhost:8080
  checkUrl(raw);
  let res;
  try { res = await safeFetchText(raw); }
  catch (e) { if (e instanceof FetchRefused) throw e; throw new FetchRefused(plainError(e.message)); }
  let parsed = null;
  try { parsed = parseFeed(res.text); } catch {}
  if (!parsed) {
    const links = feedLinksIn(res.text, res.url);
    if (!links.length) throw new FetchRefused('This page has no RSS or Atom feed. Look for an "RSS" link on the site, often at the bottom of its pages.');
    try { res = await safeFetchText(links[0]); parsed = parseFeed(res.text); }
    catch (e) { if (e instanceof FetchRefused) throw e; throw new FetchRefused(`The site lists a feed, but it couldn't be read. ${plainError(e.message)}`); }
  }
  if (!parsed.items.length) throw new FetchRefused('That feed has no stories right now.');
  const items = parsed.items;
  const now = Date.now();
  const dated = items.map((i) => i.publishedAt?.getTime()).filter((t) => t && t <= now + 864e5);
  const span = dated.length > 1 ? Math.max(1, (Math.max(...dated) - Math.min(...dated)) / 864e5) : 1;
  const week = dated.filter((t) => t > now - 7 * 864e5);
  const perDay = Math.round((week.length ? week.length / Math.min(7, span) : 0) * 10) / 10;
  const title = (parsed.title || new URL(res.url).hostname.replace(/^www\./, '')).replace(/\s+/g, ' ').trim().slice(0, 120);
  const name = outletName(title, new URL(res.url).hostname);
  const { rows: [existing] } = await q(`SELECT id, custom, active, publisher FROM feeds WHERE url = $1`, [res.url]);
  // The same stories under another address (Hacker News is in the list as news.ycombinator.com/rss):
  // stories are kept once per link, so a copy of a feed adds nothing.
  const links = items.slice(0, 20).map((i) => i.link);
  const { rows: dup } = await q(`SELECT publisher, count(*)::int AS n FROM articles WHERE url = ANY($1) GROUP BY 1 ORDER BY 2 DESC LIMIT 1`, [links]);
  const sameAs = dup[0] && dup[0].n >= Math.max(3, links.length * 0.6) ? dup[0].publisher : null;
  return {
    url: res.url, title, name, lang: guessLang(res.text, items.slice(0, 20).map((i) => i.title)),
    perDay, count: items.length, withPhotos: items.filter((i) => i.image).length,
    newestAt: dated.length ? new Date(Math.max(...dated)) : null,
    latest: items.slice(0, 3).map((i) => i.title.slice(0, 160)),
    existing: existing?.active ? { id: existing.id, publisher: existing.publisher, custom: existing.custom } : null,
    sameAs,
  };
}

export async function addFeed(userId, { url, lang, title }) {
  const p = await previewFeed(url);                        // checked again here, never trusted from the client
  if (p.existing) { await setFeedOn(userId, p.existing.id, true); return { id: p.existing.id, existed: true, publisher: p.existing.publisher }; }
  // A copy of a feed already collected adds nothing, and its stories would carry a second name.
  if (p.sameAs) throw new FetchRefused(`Newsdesk already collects these stories from ${p.sameAs}. Switch ${p.sameAs} on in Feeds instead.`);
  const { rows: [{ n, total }] } = await q(`SELECT count(*) FILTER (WHERE added_by = $1)::int n, count(*)::int total FROM feeds WHERE custom`, [userId]);
  if (n >= MAX_ADDED_FEEDS) throw new FetchRefused(`You can add up to ${MAX_ADDED_FEEDS} feeds. Remove one first.`);
  if (total >= MAX_ADDED_TOTAL) throw new FetchRefused('This Newsdesk has as many added feeds as it allows. Remove some first.');
  const name = String(title || '').replace(/[\u0000-\u001f]/g, '').replace(/\s+/g, ' ').trim().slice(0, 60) || p.name;
  // Everything about a source is keyed by its name (Hide, steps, the daily record), so an added feed
  // can't take the name of a source already collected: "BBC News" would merge into the real one.
  const { rows: [clash] } = await q(`SELECT publisher FROM feeds WHERE lower(publisher) = lower($1) AND active LIMIT 1`, [name]);
  if (clash) throw new FetchRefused(`“${clash.publisher}” is already a source in Newsdesk. Give this feed another name.`);
  const language = LANG_IDS.includes(lang) ? lang : p.lang;
  const { rows: [f] } = await q(`
    INSERT INTO feeds (url, publisher, title, lang, category, active, custom, added_by, added_at)
    VALUES ($1, $2, $3, $4, 'added', true, true, $5, now())
    -- (a conflict here is an inactive feed; only an added one is reused, a retired built-in one isn't)
    ON CONFLICT (url) DO UPDATE SET active = true, added_by = $5, added_at = now(), publisher = $2, lang = $4 WHERE feeds.custom
    RETURNING id, custom`, [p.url, name, p.title, language, userId]);
  if (!f) throw new FetchRefused('This feed was retired from Newsdesk\u2019s list and can\u2019t be added.');
  await setFeedOn(userId, f.id, true);
  return { id: f.id, existed: false, publisher: name };
}

// Only the person who added a feed can remove it (anyone, once that person is gone). Stories only
// it carried go with it, unless saved; stories another feed also carries move to that feed.
export async function removeFeed(userId, feedId) {
  const { rows: [f] } = await q(`SELECT id FROM feeds WHERE id = $1 AND custom AND (added_by = $2 OR added_by IS NULL)`, [feedId, userId]);
  if (!f) return false;
  await q(`DELETE FROM articles a WHERE EXISTS (SELECT 1 FROM article_feeds af WHERE af.article_id = a.id AND af.feed_id = $1)
           AND NOT EXISTS (SELECT 1 FROM article_feeds af WHERE af.article_id = a.id AND af.feed_id <> $1)
           AND NOT EXISTS (SELECT 1 FROM events e WHERE e.article_id = a.id AND e.type = 'save')`, [feedId]);
  await q(`UPDATE articles a SET feed_id = o.feed_id, publisher = o.publisher, category = o.category
           FROM (SELECT DISTINCT ON (af.article_id) af.article_id, g.id AS feed_id, g.publisher, g.category
                 FROM article_feeds af JOIN feeds g ON g.id = af.feed_id
                 WHERE af.feed_id <> $1 AND af.article_id IN (SELECT article_id FROM article_feeds WHERE feed_id = $1)
                 ORDER BY af.article_id, g.custom, g.id) o
           WHERE a.feed_id = $1 AND o.article_id = a.id`, [feedId]);
  await q(`DELETE FROM feeds WHERE id = $1`, [feedId]);
  return true;
}

// Every outlet with stories stored, its languages and story count, and this user's step for it.
export async function listPublishers(userId) {
  const { rows } = await q(`
    WITH s AS (
      SELECT a.publisher, array_agg(DISTINCT a.lang) AS langs, count(*)::int AS stories FROM articles a
      WHERE a.published_at > now() - interval '14 days' GROUP BY 1)
    SELECT s.publisher, s.langs, s.stories, up.position,
           coalesce(s.publisher = ANY(p.hidden_sources), false) AS hidden
    FROM s LEFT JOIN user_publishers up ON up.user_id = $1 AND up.publisher = s.publisher
    LEFT JOIN user_profiles p ON p.user_id = $1
    ORDER BY s.stories DESC`, [userId]);
  return rows.map((r) => ({ publisher: r.publisher, langs: r.langs, stories: r.stories,
    position: r.hidden ? 'hide' : POSITION_NAME[r.position] || 'normal' }));
}

export async function setPublisherPosition(userId, publisher, position) {
  if (position === 'hide') {
    await q(`INSERT INTO user_profiles (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING`, [userId]);
    await q(`UPDATE user_profiles SET hidden_sources = array_append(array_remove(hidden_sources, $2), $2) WHERE user_id = $1`, [userId, publisher]);
    await q(`DELETE FROM user_publishers WHERE user_id = $1 AND publisher = $2`, [userId, publisher]);
    return;
  }
  await q(`UPDATE user_profiles SET hidden_sources = array_remove(hidden_sources, $2) WHERE user_id = $1`, [userId, publisher]);
  const n = POSITIONS[position];
  if (!n) await q(`DELETE FROM user_publishers WHERE user_id = $1 AND publisher = $2`, [userId, publisher]);
  else await q(`INSERT INTO user_publishers (user_id, publisher, position) VALUES ($1, $2, $3)
                ON CONFLICT (user_id, publisher) DO UPDATE SET position = $3`, [userId, publisher, n]);
}

// publisher → -1 | 1 | 2 for the feed ranking.
export async function publisherPositions(userId) {
  const { rows } = await q(`SELECT publisher, position FROM user_publishers WHERE user_id = $1`, [userId]);
  return new Map(rows.map((r) => [r.publisher, r.position]));
}

export async function advancedSummary(userId) {
  const [{ rows: [d] }, { rows: [p] }, { rows: [f] }, { rows: [u] }] = await Promise.all([
    q(`SELECT count(DISTINCT day)::int AS days FROM publisher_daily`),
    q(`SELECT (SELECT count(DISTINCT publisher)::int FROM articles WHERE published_at > now() - interval '14 days') AS total,
              (SELECT count(*)::int FROM user_publishers WHERE user_id = $1)
              + coalesce((SELECT cardinality(hidden_sources) FROM user_profiles WHERE user_id = $1), 0) AS set`, [userId]),
    q(`SELECT count(*)::int AS total,
              count(*) FILTER (WHERE NOT f.custom AND uf.enabled = false)::int + count(*) FILTER (WHERE f.custom AND coalesce(uf.enabled, false) = false)::int AS off,
              count(*) FILTER (WHERE f.custom AND f.added_by = $1)::int AS mine
       FROM feeds f LEFT JOIN user_feeds uf ON uf.feed_id = f.id AND uf.user_id = $1 WHERE f.active`, [userId]),
    q(`SELECT trust, web_news FROM users WHERE id = $1`, [userId]),
  ]);
  return { trust: TRUST_LEVELS.includes(u?.trust) ? u.trust : null, webNews: u?.web_news !== false, historyDays: d.days, needDays: TRUST_HISTORY_DAYS,
    publishers: p, feeds: f, maxAdded: MAX_ADDED_FEEDS };
}
