# Newsdesk

A personalised news feed you run yourself. It reads **200 worldwide English and Hindi RSS feeds**,
groups the same story across outlets *and* languages, and ranks a Discover-style feed for each
user from what they read, **how long they read it**, and what they hide. No tracking service, no
paid API: the language model runs on your CPU.

- **Days layout** — Today, Yesterday, then dates; each day ranked for you. Pages of 50 load by
  themselves as you scroll (no "Load more" button).
- **Learns from reading time**, not just clicks — a quick bounce back counts *against* a story.
- **Multilingual** — Hindi and English coverage of the same event match each other.
- **One card per story** — "+12 sources" instead of the same headline twelve times.
- **Explains itself** — every card says why it is there ("Because you read about Cricket").
- **Your interests page** — see what it learned, unhide things, or reset.
- **Desktop popup** — a phone-sized window above your panel, with a GNOME panel icon.
- **Google sign-in** (optional) to keep your feed across devices.

## Install

### Debian / Ubuntu (.deb, nothing to build)

Download the latest `newsdesk_*_amd64.deb` from
[Releases](https://github.com/heyopenbunny/newsdesk/releases), then:

```sh
sudo apt install ./newsdesk_*_amd64.deb   # pulls in PostgreSQL + pgvector
newsdesk start                             # first start: creates ~/.local/share/newsdesk,
                                           # downloads the ~120 MB embedding model, fetches feeds
newsdesk open                              # http://127.0.0.1:4600
```

Open **Newsdesk** from the app menu for the desktop popup. On GNOME, log out and back in once and
run `gnome-extensions enable newsdesk-tray@local` for the panel icon (left-click opens the popup,
right-click shows its menu). The package bundles its own Node.js runtime.

### From source

Requirements: Node.js ≥ 20, PostgreSQL 14+ with [pgvector](https://github.com/pgvector/pgvector)
(Debian/Ubuntu: `apt install postgresql-16 postgresql-16-pgvector`).

```sh
git clone https://github.com/heyopenbunny/newsdesk.git && cd newsdesk
npm install
./start.sh          # creates a private Postgres cluster in ./data on 127.0.0.1:5544,
                    # starts the ingest worker and the web app on http://127.0.0.1:4600
./stop.sh
```

Desktop popup + GNOME extension from source: `desktop/install.sh`.

## How it works

```
feeds/feeds.json ──▶ ingest (every 10 min) ──▶ articles ──▶ embed + topics + story clusters
                                                                        │
browser / popup ──events──▶ profile (interest vectors, topic/source scores) ──▶ ranker ──▶ feed
```

1. **Feeds** — `feeds/candidates.mjs` (curated) and `feeds/discovered-hi.mjs` (from publishers'
   RSS index pages). `npm run feeds:validate` fetches every candidate, rescues dead URLs via
   homepage autodiscovery, and keeps the best 200 (≤ 6 per publisher, distinct sections first,
   60 Hindi). `feeds/report.md` lists each candidate's status.
2. **Ingest** (`src/ingest.mjs`) — conditional GETs, tracking parameters stripped, language
   detected per article from its script.
3. **Process** — [multilingual-e5-small](https://huggingface.co/intfloat/multilingual-e5-small)
   embeddings (384-d, CPU); topic = nearest of 22 bilingual topic prototypes; story cluster = any
   article from the last 3 days with cosine ≥ 0.92.
4. **Profile** (`src/profile.mjs`) — every event has a signed weight (click +0.5; read 30–120 s +1;
   read > 2 min +1.5; back within 8 s −1.2; like +2; not interested −2; hide −3). Interests fade
   with a 7-day half-life; a separate 30-minute "session" vector follows what you're into now.
5. **Rank** (`src/rank.mjs`) — per day: similarity to your nearest interest (one centroid per top
   topic, so two different interests both get served), session similarity, topic and source
   affinity, followed topics, popularity, freshness; minus already-seen and near-copies of what
   you just read. No topic over 40 % of a day, no publisher twice in 3 cards, 1 slot in 8 for
   something new.
6. **Learned ranker** (`scripts/train-ranker.mjs`) — every impression stores the features it was
   ranked with; once a day a logistic regression learns which of them predict a genuine read
   (with position as a training-only feature to cancel position bias). It replaces the
   hand-tuned weights only if it wins on the newest 20 % of impressions with ≥ 200 reads.

## Configuration

| Setting | Where | Default |
|---|---|---|
| Data directory (DB, model cache, logs, config) | `NEWSDESK_DATA` | `./data` (source), `~/.local/share/newsdesk` (.deb) |
| Web port / Postgres port | `PORT` / `PGPORT` | `4600` / `5544` |
| Google sign-in client ID | `$NEWSDESK_DATA/config.json` → `{"googleClientId": "…"}` or `GOOGLE_CLIENT_ID` | off |

**Google sign-in:** create an OAuth client ID (type *Web application*) in Google Cloud Console with
authorised JavaScript origin `http://localhost:4600`, put it in `config.json`, restart. Sign-in
finishes in your real browser through a one-time link, so it also works from the desktop popup.

## Security notes

- The bundled Postgres cluster uses `trust` auth and listens on **127.0.0.1 only**. The web app
  also binds to 127.0.0.1. Don't expose either to a network without adding authentication.
- Anonymous users are identified by a random ID in the browser; signed-in accounts require a
  session token on every request.

## Content

Newsdesk shows headlines, short summaries and thumbnails from publishers' public RSS feeds and
links to the original article. All article content belongs to its publishers. Respect each
publisher's terms if you deploy this publicly.

## Contributing

Contributions are welcome — see [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE)
