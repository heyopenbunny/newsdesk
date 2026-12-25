-- Newsdesk schema. Idempotent: run on every start (src/db.mjs migrate()).
CREATE EXTENSION IF NOT EXISTS vector;

-- Feeds come from feeds/feeds.json; fetch state lives here.
CREATE TABLE IF NOT EXISTS feeds (
  id              serial PRIMARY KEY,
  url             text UNIQUE NOT NULL,
  publisher       text NOT NULL,
  lang            text NOT NULL,
  country         text,
  category        text,
  active          boolean NOT NULL DEFAULT true,
  etag            text,
  last_modified   text,
  last_fetched_at timestamptz,
  last_ok_at      timestamptz,
  error_count     int NOT NULL DEFAULT 0,
  last_error      text
);

-- One row per story URL. Embedding = multilingual-e5-small (384-d) of title + summary, so
-- Hindi and English coverage of the same event land near each other.
CREATE TABLE IF NOT EXISTS articles (
  id           bigserial PRIMARY KEY,
  feed_id      int REFERENCES feeds(id) ON DELETE SET NULL,
  url          text UNIQUE NOT NULL,
  title        text NOT NULL,
  summary      text,
  image        text,
  author       text,
  tags         text[] NOT NULL DEFAULT '{}',
  lang         text NOT NULL,
  publisher    text NOT NULL,
  category     text,
  topics       text[] NOT NULL DEFAULT '{}',
  published_at timestamptz NOT NULL,
  fetched_at   timestamptz NOT NULL DEFAULT now(),
  embedding    vector(384),
  cluster_id   bigint,                 -- same story across outlets/languages
  popularity   real NOT NULL DEFAULT 0 -- outlets covering the cluster + engagement, see ingest/profile
);
CREATE INDEX IF NOT EXISTS articles_published_idx ON articles (published_at DESC);
CREATE INDEX IF NOT EXISTS articles_cluster_idx ON articles (cluster_id);
CREATE INDEX IF NOT EXISTS articles_pending_embed_idx ON articles (id) WHERE embedding IS NULL;
CREATE INDEX IF NOT EXISTS articles_embedding_hnsw ON articles USING hnsw (embedding vector_cosine_ops);

-- Anonymous users for now (id kept in the browser); Google sign-in can attach later.
CREATE TABLE IF NOT EXISTS users (
  id          uuid PRIMARY KEY,
  created_at  timestamptz NOT NULL DEFAULT now(),
  langs       text[] NOT NULL DEFAULT '{en,hi}',
  followed    text[] NOT NULL DEFAULT '{}'   -- onboarding topics
);

-- Raw interaction log: the training data for a learned ranker later.
CREATE TABLE IF NOT EXISTS events (
  id          bigserial PRIMARY KEY,
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  article_id  bigint REFERENCES articles(id) ON DELETE SET NULL,
  type        text NOT NULL,   -- impression | click | dwell | like | dislike | save | share | hide_source | hide_topic
  value       real,            -- dwell seconds, card-visible seconds, ...
  meta        jsonb,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS events_user_idx ON events (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS events_article_idx ON events (article_id, type);

-- Live profile, updated on every event batch.
--   long_*    : interests, half-life 7 days
--   session_* : what they are into right now, half-life 30 minutes
-- Vectors are stored as decayed weighted sums (not normalised) with their weight, so a new event
-- is an O(1) update.
CREATE TABLE IF NOT EXISTS user_profiles (
  user_id          uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  long_sum         vector(384),
  long_weight      real NOT NULL DEFAULT 0,
  long_at          timestamptz,
  session_sum      vector(384),
  session_weight   real NOT NULL DEFAULT 0,
  session_at       timestamptz,
  topic_affinity   jsonb NOT NULL DEFAULT '{}',   -- topic -> score (decayed)
  source_affinity  jsonb NOT NULL DEFAULT '{}',   -- publisher -> score (decayed)
  hidden_topics    text[] NOT NULL DEFAULT '{}',
  hidden_sources   text[] NOT NULL DEFAULT '{}',
  event_count      int NOT NULL DEFAULT 0,
  updated_at       timestamptz NOT NULL DEFAULT now()
);

-- ───────── Google sign-in ─────────
ALTER TABLE users ADD COLUMN IF NOT EXISTS google_sub text UNIQUE;
ALTER TABLE users ADD COLUMN IF NOT EXISTS email text;
ALTER TABLE users ADD COLUMN IF NOT EXISTS name text;
ALTER TABLE users ADD COLUMN IF NOT EXISTS picture text;

-- Session tokens for signed-in users (only the SHA-256 is stored).
CREATE TABLE IF NOT EXISTS sessions (
  token_hash  text PRIMARY KEY,
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at  timestamptz NOT NULL DEFAULT now(),
  last_used   timestamptz NOT NULL DEFAULT now()
);

-- One-time sign-in links: the app (or popup) creates one, the browser completes it at /login,
-- the app polls it to collect its session. Single use, 10-minute life.
CREATE TABLE IF NOT EXISTS auth_links (
  code        text PRIMARY KEY,
  anon_id     uuid,
  user_id     uuid,
  token       text,
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- ───────── Notifications ─────────
ALTER TABLE users ADD COLUMN IF NOT EXISTS tz int NOT NULL DEFAULT 330;          -- minutes east of UTC, from the client
ALTER TABLE users ADD COLUMN IF NOT EXISTS notify_enabled boolean NOT NULL DEFAULT true;

CREATE TABLE IF NOT EXISTS notifications (
  id                   bigserial PRIMARY KEY,
  user_id              uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  article_id           bigint REFERENCES articles(id) ON DELETE SET NULL,
  extra_ids            bigint[] NOT NULL DEFAULT '{}',   -- other stories that also passed
  slot                 text NOT NULL,                     -- local date + slot, e.g. 2026-12-22@12:30
  title                text NOT NULL,
  body                 text NOT NULL,
  url                  text NOT NULL,
  confidence           real NOT NULL,
  ack                  text NOT NULL,                     -- secret for "opened" callbacks (no user token needed)
  created_at           timestamptz NOT NULL DEFAULT now(),
  delivered_desktop_at timestamptz,
  delivered_push_at    timestamptz,
  opened_at            timestamptz,
  UNIQUE (user_id, slot)
);
CREATE INDEX IF NOT EXISTS notifications_user_idx ON notifications (user_id, created_at DESC);

-- Browser push subscriptions (Web Push / VAPID).
CREATE TABLE IF NOT EXISTS push_subscriptions (
  endpoint    text PRIMARY KEY,
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  keys        jsonb NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  last_ok_at  timestamptz
);

-- ───────── Photo quality ─────────
-- Pixel size read from the image header at ingest (src/image-size.mjs). NULL = couldn't be read
-- (the browser checks those itself).
ALTER TABLE articles ADD COLUMN IF NOT EXISTS image_w int;
ALTER TABLE articles ADD COLUMN IF NOT EXISTS image_h int;
ALTER TABLE articles ADD COLUMN IF NOT EXISTS image_checked boolean NOT NULL DEFAULT false;
CREATE INDEX IF NOT EXISTS articles_image_unchecked_idx ON articles (id) WHERE image IS NOT NULL AND NOT image_checked;

-- Article pages checked for a share picture (feeds without photos).
ALTER TABLE articles ADD COLUMN IF NOT EXISTS page_checked boolean NOT NULL DEFAULT false;

-- Saved searches: a person, place or subject the user follows by query ("Sooryavanshi", "Delhi
-- air"). Matching stories get a boost in the feed. vec = e5 "query:" embedding of the text.
CREATE TABLE IF NOT EXISTS saved_searches (
  id         bigserial PRIMARY KEY,
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  query      text NOT NULL,
  vec        vector(384) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, query)
);

-- Calm mode: per-story "distressing" score (src/calm.mjs) and the user's switch.
ALTER TABLE articles ADD COLUMN IF NOT EXISTS distress real;
CREATE INDEX IF NOT EXISTS articles_distress_todo_idx ON articles (id) WHERE distress IS NULL AND embedding IS NOT NULL;
ALTER TABLE users ADD COLUMN IF NOT EXISTS calm boolean NOT NULL DEFAULT false;

-- Interest discovery: when the last suggestion was shown, and topics answered "not now" (topic → time).
ALTER TABLE users ADD COLUMN IF NOT EXISTS suggested_at timestamptz;
ALTER TABLE users ADD COLUMN IF NOT EXISTS suggest_declined jsonb NOT NULL DEFAULT '{}';

-- How many notifications a user wants a day (1–10); their times spread over the day. People who
-- upgrade keep the 4 they had; new users start at 5.
ALTER TABLE users ADD COLUMN IF NOT EXISTS notify_max int NOT NULL DEFAULT 4;
ALTER TABLE users ALTER COLUMN notify_max SET DEFAULT 5;
-- Breaking-news alerts can be switched off on their own.
ALTER TABLE users ADD COLUMN IF NOT EXISTS breaking_alerts boolean NOT NULL DEFAULT true;

-- ───────── Advanced settings: feeds you switch off, feeds you add, outlets you rank ─────────
-- Feeds added by a user (custom) live beside the built-in list; syncing feeds.json never touches them.
ALTER TABLE feeds ADD COLUMN IF NOT EXISTS title text;
ALTER TABLE feeds ADD COLUMN IF NOT EXISTS custom boolean NOT NULL DEFAULT false;
ALTER TABLE feeds ADD COLUMN IF NOT EXISTS added_by uuid REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE feeds ADD COLUMN IF NOT EXISTS added_at timestamptz;
-- A user's switch for one feed. Built-in feeds are on unless a row says enabled=false; added feeds
-- are off unless a row says enabled=true (the person who adds one gets that row). A feed nobody
-- has on isn't fetched.
CREATE TABLE IF NOT EXISTS user_feeds (
  user_id  uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  feed_id  int NOT NULL REFERENCES feeds(id) ON DELETE CASCADE,
  enabled  boolean NOT NULL,
  PRIMARY KEY (user_id, feed_id)
);
CREATE INDEX IF NOT EXISTS user_feeds_feed_idx ON user_feeds (feed_id);
CREATE INDEX IF NOT EXISTS articles_feed_idx ON articles (feed_id);
-- An outlet's place in a user's feed: -1 Less, 1 More, 2 Top (Normal = no row). Hide is
-- user_profiles.hidden_sources, as from a story's ⋯ menu.
CREATE TABLE IF NOT EXISTS user_publishers (
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  publisher  text NOT NULL,
  position   smallint NOT NULL CHECK (position IN (-1, 1, 2)),
  PRIMARY KEY (user_id, publisher)
);
-- Every feed a story arrived from (the same link is often in an outlet's Top and India feeds).
-- A story is hidden only when every feed that carries it is switched off; one with no feed left
-- (its added feed was removed, a saved story kept) is hidden from feed and search.
CREATE TABLE IF NOT EXISTS article_feeds (
  article_id  bigint NOT NULL REFERENCES articles(id) ON DELETE CASCADE,
  feed_id     int NOT NULL REFERENCES feeds(id) ON DELETE CASCADE,
  PRIMARY KEY (article_id, feed_id)
);
CREATE INDEX IF NOT EXISTS article_feeds_feed_idx ON article_feeds (feed_id);
-- Upgrade: stories stored before this table know only their first feed.
INSERT INTO article_feeds (article_id, feed_id)
  SELECT id, feed_id FROM articles WHERE feed_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM article_feeds LIMIT 1)
  ON CONFLICT DO NOTHING;
-- Fetched from an address someone typed (an added feed): its page and photos are only ever
-- fetched through the guard (src/safe-fetch.mjs), even after the feed is removed.
ALTER TABLE articles ADD COLUMN IF NOT EXISTS untrusted boolean NOT NULL DEFAULT false;

-- How much measured source trust counts in the feed (off / light / strong), applied in a later
-- update once there are 30 days of history. NULL = not chosen (the default then applies).
ALTER TABLE users ADD COLUMN IF NOT EXISTS trust text;
ALTER TABLE users ALTER COLUMN trust DROP NOT NULL;   -- (an early 0.2.7 build had NOT NULL DEFAULT 'light')
ALTER TABLE users ALTER COLUMN trust DROP DEFAULT;
-- Search also shows Google News results (the search words go to Google); a switch in Advanced settings.
ALTER TABLE users ADD COLUMN IF NOT EXISTS web_news boolean NOT NULL DEFAULT true;

-- ───────── Publisher record ─────────
-- One row per outlet, language and day, summed up before articles are pruned (14 days), so trust
-- can use a rolling year. A day is recorded once it is 2 days old (time for others to cover it).
--   stories      articles published that day
--   shared       stories first published that day that 3+ outlets in the language covered, with this outlet among them
--   firsts       …of which this outlet was among the first two to publish
--   copies       articles that are a near-verbatim copy (≥ 0.98) of another outlet's earlier article
--   sensational  headlines ending in ?/!, with 2+ shouted words, or teaser phrases
CREATE TABLE IF NOT EXISTS publisher_daily (
  day          date NOT NULL,
  publisher    text NOT NULL,
  lang         text NOT NULL,
  stories      int NOT NULL DEFAULT 0,
  shared       int NOT NULL DEFAULT 0,
  firsts       int NOT NULL DEFAULT 0,
  copies       int NOT NULL DEFAULT 0,
  sensational  int NOT NULL DEFAULT 0,
  def_version  smallint NOT NULL DEFAULT 1,   -- which definitions above produced the counts
  PRIMARY KEY (day, publisher, lang)
);
ALTER TABLE publisher_daily ADD COLUMN IF NOT EXISTS def_version smallint NOT NULL DEFAULT 1;
CREATE TABLE IF NOT EXISTS publisher_days (day date PRIMARY KEY, recorded_at timestamptz NOT NULL DEFAULT now());
