# Contributing to Newsdesk

Thanks for helping! Issues and pull requests of every size are welcome.

## Getting started

```sh
git clone https://github.com/heyopenbunny/newsdesk.git && cd newsdesk
npm install
./start.sh                      # Postgres in ./data, ingest worker, web app on :4600
node src/ingest.mjs --once      # one fetch + embed pass, handy while developing
```

Run a second copy beside an existing one with `PORT=4700 PGPORT=5545 NEWSDESK_DATA=/tmp/nd ./start.sh`.

## Good first contributions

- **Feeds** — add or fix feeds in `feeds/candidates.mjs` (any language the embedding model
  supports), then run `npm run feeds:validate` and include the `feeds/feeds.json` diff.
- **Topics** — improve the bilingual prototypes and example headlines in `src/topics.mjs`; re-label
  existing articles with `node scripts/relabel-topics.mjs`.
- **Ranking** — `src/rank.mjs`. Check a change with `node scripts/simulate.mjs` (one persona) or
  `scripts/simulate-many.mjs` + `scripts/train-ranker.mjs`, and include before/after numbers.
  Delete the simulated users afterwards (`DELETE FROM users` on a dev database).
- **UI** — `public/` is plain HTML/CSS/JS, no build step. Keep it phone-first and test at 375px
  and desktop widths. Feed text must be set with `textContent`, never `innerHTML`.
- **Packaging** — `packaging/build-deb.sh`; other formats (AppImage, rpm, Flatpak) welcome.

## Pull requests

- One topic per PR, with a short description of *why*.
- Keep dependencies few; explain any new one.
- Never commit anything from `data/` (database, model cache, logs, `config.json`), `.env`
  files, tokens or personal URLs. `.gitignore` covers the usual paths — check `git status`
  before you commit.
- By contributing you agree your work is released under the [MIT License](LICENSE).

## Reporting bugs

Open an issue with what you did, what you expected, what happened, and your OS / Node /
PostgreSQL versions. For a security problem, please open a minimal issue asking for a contact
rather than posting details publicly.
