<p align="center">
  <img src="assets/logo.svg" width="112" height="112" alt="Newsdesk logo">
</p>

<h1 align="center">Newsdesk</h1>

<p align="center">
  <b>A personal news feed that learns from what you read — and how long you read it.</b><br>
  270 trusted sources in 16 languages · one card per story · self-hosted · no tracking, no paid APIs
</p>

<p align="center">
  <a href="https://github.com/newsdesk-oss/newsdesk/releases"><img alt="Release" src="https://img.shields.io/github/v/release/newsdesk-oss/newsdesk?include_prereleases&label=release&color=4338CA"></a>
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-2563EB"></a>
  <img alt="Platform" src="https://img.shields.io/badge/platform-Linux%20%C2%B7%20web-0F172A">
  <img alt="Node.js" src="https://img.shields.io/badge/node-%E2%89%A520-339933?logo=nodedotjs&logoColor=white">
  <img alt="PostgreSQL + pgvector" src="https://img.shields.io/badge/PostgreSQL-pgvector-336791?logo=postgresql&logoColor=white">
  <a href="CONTRIBUTING.md"><img alt="PRs welcome" src="https://img.shields.io/badge/PRs-welcome-F97316"></a>
</p>

<p align="center">
  <a href="#install">Install</a> ·
  <a href="#features">Features</a> ·
  <a href="#how-it-works">How it works</a> ·
  <a href="#configuration">Configuration</a> ·
  <a href="#contributing">Contributing</a>
</p>

<table>
  <tr>
    <td align="center" width="33%"><img src="assets/screenshots/onboarding.png" alt="First run: languages and topics"><br><sub><b>First run</b> — 16 languages, topics optional</sub></td>
    <td align="center" width="33%"><img src="assets/screenshots/feed.png" alt="The Days feed"><br><sub><b>Your feed</b> — headline first, source · time · +N sources</sub></td>
    <td align="center" width="33%"><img src="assets/screenshots/feed-dark.png" alt="The feed in dark theme"><br><sub><b>Dark theme</b> — or match your system</sub></td>
  </tr>
  <tr>
    <td align="center"><img src="assets/screenshots/search-suggest.png" alt="Search suggestions while typing"><br><sub><b>Search</b> — suggestions from today's headlines</sub></td>
    <td align="center"><img src="assets/screenshots/search.png" alt="Search results for a followed search"><br><sub><b>Follow a search</b> — matches rise in your feed</sub></td>
    <td align="center"><img src="assets/screenshots/related.png" alt="More like this under a story"><br><sub><b>More like this</b> — after you read a story</sub></td>
  </tr>
  <tr>
    <td align="center"><img src="assets/screenshots/reader.png" alt="Story reader with instant preview"><br><sub><b>Reader</b> — instant preview, then the full story</sub></td>
    <td align="center"><img src="assets/screenshots/share.png" alt="Share sheet"><br><sub><b>Share</b> — copy link, WhatsApp, Telegram, X, email</sub></td>
    <td align="center"><img src="assets/screenshots/interests.png" alt="Followed searches, notifications per day, calm mode"><br><sub><b>Settings</b> — searches, notifications a day, calm mode</sub></td>
  </tr>
</table>
<p align="center"><sub>Publisher photos are replaced by colour blocks in these screenshots.</sub></p>

---

## Why Newsdesk?

Most news apps rank by clicks, so they reward headlines that make you tap and regret it. Newsdesk
ranks by **reading**: a story you open and leave after five seconds counts *against* similar
stories, and one you read for two minutes counts strongly for them. It runs on your own machine,
keeps your history in your own database, and explains every card it shows you.

It was built for readers who follow news in **more than one language**: English, Hindi, Bengali, Tamil,
Telugu, Marathi, Gujarati, Punjabi, Malayalam, Kannada, Urdu, Spanish, French, German, Portuguese
and Arabic. Search finds a name in any script (Sooryavanshi ↔ सूर्यवंशी), and the same story told
by several outlets is one card.

## Features

**Reading**
- **Days layout** — Today, Yesterday, then dates, each day ranked for you. Pages of 50 load by
  themselves as you scroll; there is no "Load more" button.
- **One card per story** — "+12 sources" instead of the same headline twelve times; the same
  event told differently is kept apart in the feed, so it doesn't repeat itself.
- **Breaking** — a story 7+ outlets publish within an hour (or 10+ within two) gets a red BREAKING line for six hours.
- **Only sharp photos** — stories without a photo, or with a blurry thumbnail, are left out; the big
  lead card only uses photos at least 640px wide.
- **Fast, clean reading** in the desktop popup — stories open instantly with a preview, ads and
  trackers are blocked, and sites that refuse to be embedded open as a normal page.
- **Every card can say why** — its ⋯ menu starts with "Because you read about Cricket",
  "You follow AI", "Matches your search “Delhi air”", "Top story · 9 sources"…
- **Quick feedback** — like, save, share, *not interested*, hide a topic, hide a publisher.
- **Search** any language, the last two weeks, with Google News results underneath (switchable): suggestions from the headlines as you type,
  spelling fixes, names across scripts, topic names ("AI") — and **follow a search**
  ("Sooryavanshi", "Delhi air") so matching stories rise in your feed.
- **More like this** — after you read a story, up to three related ones (not the same story
  reworded) appear under it; also in the card's ⋯ menu.
- **Calm mode** — leaves out violent crime, deadly accidents, disasters and war casualties; court
  and policy news stays.
- **Clickbait sinks** — popularity counts reading, not clicking: stories people abandon in seconds
  drop for everyone.
- **Interest suggestions** — at most once a week: "You've read 6 Cricket stories this week. Follow
  Cricket?"

**Learning**
- **Reading time, not clicks** — the strongest signal is how long you actually read.
- **Several interests at once** — cricket *and* AI both get served; one doesn't drown the other.
- **Right now vs. in general** — a 30-minute session profile follows what you're into today,
  while long-term interests fade over about a week.
- **Doesn't repeat itself** — stories you've read, and rewordings of them, are pushed down.
- **Learns its own ranking** — a model retrained daily on what people genuinely read takes over
  from the hand-tuned weights only when it measurably beats them.
- **Your interests page** — see what it learned, change languages, unhide things, or reset everything.

**Advanced settings** (*Your interests → Advanced settings*)
- **Sources** — five steps for any outlet: *Hide*, *Less*, *Normal*, *More*, *Top*. On a real
  feed, *More* took an outlet from 0–2 stories in the top 50 to 3–5, *Top* to about 13 (one
  outlet per three cards still applies), *Less* to none. Your choice always beats the learned ranking.
- **Feeds** — switch any of the 270 feeds off; its stories leave your feed, search and
  notifications, unless another feed you have on also carries them (an outlet's Top and India
  feeds share many stories). A feed nobody on the computer has on isn't fetched.
- **Add an RSS feed** — paste a feed or a site's address; Newsdesk finds the feed, shows its name,
  language, how much it publishes and its latest headlines before you add it. A copy of a feed
  already in the list, or a name an existing source uses, is refused. It's on for you and listed
  (off, without its address) for others on the computer. Only public addresses: this computer,
  its networks and the local network are refused — checked after DNS and on every redirect, for
  the feed, its story pages and photos — so a self-hosted RSS-Bridge won't work yet. Feeds over
  5 MB or slower than 15 s are skipped; up to 100 stories per fetch, 50 feeds per person.
- **Source trust** (*Off · Light · Strong*, coming in a later update) — Newsdesk now keeps a
  daily record per outlet: how often it is among the first to report a story that 3+ outlets in
  its language cover, how many of its stories are near-verbatim copies of another outlet's
  earlier one, and how many headlines are sensational. Articles are still deleted after 14 days;
  the record keeps 400 days. Once there are 30 days, trust will lift outlets that are often first
  and mostly original, by at most 10% on *Light*. It measures behaviour, not politics: there is no
  left/right score.

**Notifications — only when it's sure**
- **Up to 5 a day** by default — choose 1–10 under *Your interests*; the times spread between 08:00
  and 21:00 your time — and only for a fresh story that
  clears *your* personal bar. Quiet days stay quiet.
- **Breaking news alerts** — a story 10+ outlets publish within an hour may notify you between
  the usual times (within your daily number, never 22:00–07:00); it has its own off switch.
- Ignored notifications make it pickier; five ignored in a row pause it for two days. Calm mode
  applies here too.
- Delivered by the desktop app and by Web Push in the browser.

**Everywhere you are**
- **Web app** — phone-first, works on desktop; light, dark or system theme.
- **Refreshes only when it should** — when you press ↻; by itself once the feed was last
  refreshed 10+ hours ago (when you open the popup, or after you've been still for a minute); and
  after a start or a sleep, once the catch-up fetch is in ("Getting today's news…"). The ↻ button
  is a small logo tile that drains as the feed ages: full after a refresh, empty after 8 hours.
  Nothing else reloads the feed: coming back from another page puts you where you were, and
  topics or searches you follow show up from the next refresh. ⋮ opens Your interests, Saved stories and Advanced settings. Drag the desktop popup by its
  header.
- **Share** any story: copy link, WhatsApp, Telegram, X or email.
- **Desktop popup** — a phone-sized window that opens above your panel, with stories in a
  built-in reader: instant preview, ads and trackers blocked (except on sites that wall off ad
  blockers, which are allowed and remembered), and a normal-page fallback for sites that refuse
  to be embedded.
- **GNOME panel icon** — left-click opens the popup, right-click shows the menu.
- **Google sign-in** (optional) to keep your feed across devices.

## Install

### Debian / Ubuntu — `.deb` (nothing to build)

Download the latest `newsdesk_*_amd64.deb` from
[**Releases**](https://github.com/newsdesk-oss/newsdesk/releases), then:

```sh
sudo apt install ./newsdesk_*_amd64.deb   # also installs PostgreSQL + pgvector
newsdesk start                             # first start creates ~/.local/share/newsdesk,
                                           # downloads the ~120 MB language model, fetches feeds
newsdesk open                              # opens http://127.0.0.1:4600
```

The package bundles its own Node.js and Electron runtimes; apt installs everything else
(PostgreSQL with pgvector and a few desktop libraries) — no database setup, Newsdesk creates its
own private one on first start. Or just open **Newsdesk** from the app menu: the popup starts the
server if it isn't running.

Good to know:

- **Install with `apt`** (or by opening the file in the Software app), not `dpkg -i` — `dpkg` does
  not fetch dependencies. If you already used it, run `sudo apt -f install`.
- **Needs Ubuntu 24.04** (pgvector is in its standard *universe* repository). Older releases such
  as 22.04 need the [PostgreSQL apt repository](https://wiki.postgresql.org/wiki/Apt) first.
- **First start needs internet and about five minutes**: it downloads the ~120 MB language model
  and fetches all feeds; the feed fills in as it goes.
- Installing PostgreSQL also starts Ubuntu's default system-wide database service, which Newsdesk
  doesn't use. You can turn it off with `sudo systemctl disable --now postgresql`.

| Command | What it does |
|---|---|
| `newsdesk start` / `stop` | Start or stop the database, ingest worker and web app |
| `newsdesk status` | Article, story and feed counts |
| `newsdesk open` | Open the feed in your browser |
| `newsdesk train` | Retrain the ranking model now (it also runs daily) |

### From source

Requirements: **Node.js ≥ 20** and **PostgreSQL 14+ with [pgvector](https://github.com/pgvector/pgvector)**
(Debian/Ubuntu: `sudo apt install postgresql-16 postgresql-16-pgvector`).

```sh
git clone https://github.com/newsdesk-oss/newsdesk.git
cd newsdesk
npm install
./start.sh      # private Postgres in ./data (127.0.0.1:5544), ingest worker, web app on :4600
./stop.sh
```

### Desktop popup and GNOME panel icon

Installed by the `.deb`, or from source with `desktop/install.sh`.

- Open **Newsdesk** from your app menu, or run `discover-desk`. Running it again toggles the popup.
- **GNOME:** the panel icon (left-click opens the popup, right-click for the menu) is switched on
  automatically the first time you open Newsdesk — log out and back in once to load it. Until then
  the app shows a fallback tray icon whose menu starts with *Open Newsdesk*.
- **Starts at login** (switch it off with *Start at login* in the panel menu).
- **Updates install by themselves** (from 0.2.6): every 6 hours the popup checks the GitHub
  releases. When there is a newer one, and the popup is hidden, a small root helper downloads it,
  checks the maintainers' signature on the release's `SHA256SUMS` (an offline Ed25519 key, so a
  GitHub release alone can't push anything) and the `.deb` against it, installs it, and Newsdesk
  restarts once the popup is hidden and says so. Prereleases are skipped. No password: the
  package's polkit rule (`/usr/share/polkit-1/actions/io.github.newsdesk_oss.newsdesk.update.policy`)
  allows only that helper, which takes no input, and only in an active local session (not SSH).
  The panel-menu switch appears after you log in again once.
  Switch it off with *Install updates automatically* in the panel menu; then a newer `.deb` is
  downloaded and one notification offers to install it (your password). *Check for updates* does
  it on demand.
- Other desktops get a standard tray icon.

## How it works

```mermaid
flowchart LR
    F[270 RSS feeds] -->|every 10 min| I[Ingest]
    I --> P["Process<br/>embed · topics · story groups"]
    P --> DB[(PostgreSQL<br/>+ pgvector)]
    U[Web app · desktop popup] -->|reads · reading time · likes · hides| E[Events]
    E --> PR["Profile<br/>interests · topics · sources"]
    DB --> R[Ranker]
    PR --> R
    R -->|Days feed| U
    E -->|daily| T[Learned ranker]
    T --> R
    PR --> N[Notifier]
    DB --> N
    N -->|≤ 5 a day, your choice| U
```

1. **Feeds.** `feeds/candidates.mjs` (English/Hindi), `feeds/candidates-intl.mjs` (BBC World Service,
   DW, France 24 and leading national papers in 14 more languages) and `feeds/discovered-hi.mjs`.
   `npm run feeds:validate` fetches every candidate, rescues dead URLs through homepage
   autodiscovery, and keeps the best: 140 English, 60 Hindi, up to 8 for each other language, at
   most 6 per publisher, different sections first. `feeds/report.md` lists every candidate's status.
2. **Ingest** (`src/ingest.mjs`). Conditional GETs every 10 minutes, tracking parameters
   stripped, language detected per article from its script.
3. **Process.** Each article is embedded with
   [multilingual-e5-small](https://huggingface.co/intfloat/multilingual-e5-small) on the CPU.
   Topics come from the nearest of 24 bilingual topic descriptions, with the publisher's own
   section deciding sports (`/cricket/`, `/nfl/`, `/f1/`). Articles from the last three days that
   are nearly identical (cosine ≥ 0.92) form one story. Feeds without photos get the article
   page's share picture; each story also gets a calm-mode score.
4. **Profile** (`src/profile.mjs`). Every interaction moves the user's interests:

   | Signal | Weight |
   |---|---|
   | Open a story | +0.5 (provisional) |
   | Back within 8 seconds | −1.2 |
   | Read 30 s – 2 min | +1.0 |
   | Read over 2 min | +1.5 |
   | Like · share · save | +2 · +2 · +1.5 |
   | Not interested | −2 |
   | Hide topic / publisher | −3, and hidden |

5. **Rank** (`src/rank.mjs`). Within each day: closeness to the user's nearest interest, the
   30-minute session, topic and publisher affinity, followed topics, popularity and freshness;
   minus already-seen stories and near-copies of recent reads. No topic takes more than 40 % of
   a day, no publisher appears twice in three cards, and one slot in eight is something new.
6. **Learned ranker** (`scripts/train-ranker.mjs`). Each shown card records the score breakdown
   it was ranked with. Once a day a logistic regression learns which parts predict a genuine
   read, with card position as a training-only feature to cancel position bias. It replaces the
   hand-tuned weights only if it wins on the newest 20 % of data with at least 200 reads.
7. **Notifications** (`src/notify.mjs`). A slot sends only if a story under six hours old is
   closer to one of your interests than three in four of the stories you genuinely read
   (measured leave-one-out), on a topic you strongly like, from a publisher you don't dislike,
   and not something you've read or scrolled past. It needs 10 genuine reads (8 s+) before the
   first. How many a day is yours to choose (1–10, default 5).

## Configuration

| Setting | How | Default |
|---|---|---|
| Data directory (database, model cache, logs, keys) | `NEWSDESK_DATA` | `./data` from source, `~/.local/share/newsdesk` from the `.deb` |
| Web port | `PORT` | `4600` |
| Postgres port | `PGPORT` | `5544` |
| Google sign-in | `googleClientId` in `$NEWSDESK_DATA/config.json`, or `GOOGLE_CLIENT_ID` | off |
| Extra host names the server answers to (behind a reverse proxy) | `NEWSDESK_HOSTS`, comma-separated `host:port` | only `127.0.0.1`, `localhost`, `[::1]` on `PORT` |
| Adding RSS feeds (turn off on a public install: it fetches addresses visitors type) | `NEWSDESK_ADD_FEEDS=off` | on |

**Google sign-in.** In Google Cloud Console create an OAuth client ID of type *Web application*
with the authorised JavaScript origin `http://localhost:4600`. Put the ID in `config.json` and
restart. Sign-in always finishes in your real browser through a one-time link, so it also works
from the desktop popup. Reading done before signing in is kept.

## Project layout

```
src/            server, ingest worker, ranking, profiles, notifications, sign-in
public/         web app (plain HTML/CSS/JS, no build step) and service worker
feeds/          feed candidates, the validated list, validation report
scripts/        feed validation, ranker training, simulators, database setup
desktop/        Electron popup and GNOME Shell extension
packaging/      .deb build script
assets/         logo, social preview, screenshots
```

## Development

| Task | Command |
|---|---|
| One fetch + embed pass | `npm run ingest:once` |
| Re-validate and re-pick the feeds | `npm run feeds:validate` |
| Re-label topics after editing `src/topics.mjs` | `node scripts/relabel-topics.mjs` |
| Simulate a reader and watch the feed adapt | `node scripts/simulate.mjs` |
| Generate test data and train the ranker | `node scripts/simulate-many.mjs && npm run train` |
| Build the `.deb` | `packaging/build-deb.sh` |
| Why no notification yet? (dry run, sends nothing) | `npm run notify-check` |
| Same commands as the `.deb` from a checkout | `ln -s "$PWD/bin/newsdesk" ~/.local/bin/` then `newsdesk start / stop / status / notify-check` |
| Run a second copy side by side | `PORT=4700 PGPORT=5545 NEWSDESK_DATA=/tmp/nd ./start.sh` |

Simulators create real users in your database; delete them afterwards.

## Roadmap

Ideas, not promises. Each is a good first contribution:

- More languages (the language model already supports about 100)
- OPML import (adding feeds one by one is in *Advanced settings*)
- AppImage, Flatpak and rpm packages
- An installable mobile web app (PWA) with offline reading
- A topic timeline that follows one story over several days (an attempt to group the same event
  across outlets and languages reached only ~80% accuracy and was left out)

## Privacy and security

- Everything runs on your machine. There is no analytics and no third-party API; the language
  model runs locally. Newsdesk fetches the feeds and, for feeds without photos, the article page's
  share picture — nothing about you is sent. Feeds you add are fetched through a guard that never
  connects to this computer or your local network.
- **Search also shows Google News results** (on by default; *Advanced settings → Search* turns it
  off). To get them, your search words are sent to Google's public news-search feed, which Google
  provides for personal feed readers; Google also sees which of those results you open. Nothing
  else is sent, and Newsdesk's own results never leave your machine.
- Your reading history lives in your own database. *Your interests → Reset my history* deletes it.
- The bundled Postgres uses trust authentication and, like the web app, listens on
  **127.0.0.1 only**. Don't expose either to a network without adding authentication first.
- Signed-in accounts need a session token on every request; anonymous users are a random ID in
  the browser.

## Content

Newsdesk shows headlines, short summaries and thumbnails from publishers' public RSS feeds and
links to the original article. All article content belongs to its publishers. If you deploy
Newsdesk publicly, respect each publisher's terms.

## Contributing

Contributions of every size are welcome: feeds, topics, ranking ideas, UI, packaging, docs.
See [CONTRIBUTING.md](CONTRIBUTING.md) to get started, and use
[Discussions](https://github.com/newsdesk-oss/newsdesk/discussions) for questions and ideas.

## Acknowledgements

[pgvector](https://github.com/pgvector/pgvector) ·
[multilingual-e5](https://huggingface.co/intfloat/multilingual-e5-small) ·
[Transformers.js](https://github.com/huggingface/transformers.js) ·
[ONNX Runtime](https://onnxruntime.ai) ·
[Fastify](https://fastify.dev) ·
[Electron](https://www.electronjs.org) ·
[fast-xml-parser](https://github.com/NaturalIntelligence/fast-xml-parser)

## License

[MIT](LICENSE) © Newsdesk contributors
