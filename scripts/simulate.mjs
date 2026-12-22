// End-to-end learning check against the running server: a simulated reader who loves cricket and
// AI, and bounces off politics and crime. Each round: get the feed, "scroll" the top 30 (impressions),
// open and read the stories the persona likes, bounce off the ones it doesn't. Prints how much of
// the top 30 matches the persona each round — it should climb.
//   node scripts/simulate.mjs [rounds]
const B = process.env.BASE || 'http://127.0.0.1:4600';
const ROUNDS = Number(process.argv[2] || 5);
const LOVES = new Set(['cricket', 'ai']);
const AVOIDS = new Set(['india-politics', 'us-politics', 'crime']);

const post = (p, body) => fetch(B + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.json());
const get = (p) => fetch(B + p).then((r) => r.json());

// Cold start: follows nothing, so round 0 is pure popularity.
const { id: user } = await post('/api/users', { langs: ['en', 'hi'], followed: [] });
const share = (items, set) => items.filter((i) => i.topics.some((t) => set.has(t))).length;

for (let round = 0; round <= ROUNDS; round++) {
  const feed = await get(`/api/feed?user=${user}&session=sim-${round}&offset=0&limit=30&tz=330`);
  const top = feed.items;
  console.log(`round ${round}: top 30 → loves ${share(top, LOVES)}, avoids ${share(top, AVOIDS)} | first: ${top.slice(0, 3).map((i) => `[${i.topicLabel}] ${i.title.slice(0, 40)}`).join(' · ')}`);
  if (round === ROUNDS) break;
  const events = [];
  for (const i of top) {
    const loves = i.topics.some((t) => LOVES.has(t));
    const avoids = i.topics.some((t) => AVOIDS.has(t));
    events.push({ type: 'impression', articleId: i.id, value: loves ? 3.5 : 1.2 });
    if (loves) events.push({ type: 'click', articleId: i.id }, { type: 'dwell', articleId: i.id, value: 60 + Math.random() * 120 });
    else if (avoids && Math.random() < 0.6) events.push({ type: 'click', articleId: i.id }, { type: 'dwell', articleId: i.id, value: 3 + Math.random() * 4 });
  }
  await post('/api/events', { user, events });
}
const me = await get(`/api/users/${user}`);
console.log('learned topics:', me.profile.topTopics.map((t) => `${t.label} ${t.score}`).join(', '));
console.log('user', user);
