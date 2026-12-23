// Dry run: for every user, would a notification go out if their next slot opened now — and if not,
// why? Sends and records nothing.
//   node scripts/notify-check.mjs      (or: newsdesk notify-check)
import { q, pool } from '../src/db.mjs';
import { considerUser, readiness, openSlot } from '../src/notify.mjs';

const { rows: users } = await q(`SELECT id, tz, langs, calm, notify_enabled, notify_max FROM users ORDER BY created_at`);
if (!users.length) console.log('No one has set up Newsdesk yet: open it, pick your languages, and read a few stories.');
for (const u of users) {
  const ready = await readiness(u.id);
  const r = u.notify_enabled ? await considerUser(u, { force: true, dryRun: true }) : { skip: 'notifications turned off' };
  console.log(`${u.id.slice(0, 8)}  slot now: ${openSlot(u.tz, new Date(), u.notify_max) || 'none'}  reads ${ready.reads}/${ready.needed} (${ready.readSecs}s+)  →  ` +
    (r.wouldSend ? `WOULD SEND "${r.wouldSend.title.slice(0, 70)}" (confidence ${r.wouldSend.confidence}, ${r.passing} of ${r.candidates} fresh stories passed)` : `no: ${r.skip}`));
}
await pool.end();
