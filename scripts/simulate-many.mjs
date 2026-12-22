// Generate realistic-ish training data against the running server: several personas, noisy
// reading behaviour, position bias. Impressions carry the served features + position exactly
// like the web client. For testing the learned ranker; delete the users afterwards.
//   node scripts/simulate-many.mjs [users] [rounds]
const B = process.env.BASE || 'http://127.0.0.1:4600';
const USERS = Number(process.argv[2] || 12), ROUNDS = Number(process.argv[3] || 6);
const PERSONAS = [
  { loves: ['cricket', 'sports'], avoids: ['india-politics', 'crime'] },
  { loves: ['ai', 'tech'], avoids: ['bollywood', 'religion'] },
  { loves: ['markets', 'business'], avoids: ['cricket', 'entertainment'] },
  { loves: ['bollywood', 'entertainment'], avoids: ['markets', 'world'] },
  { loves: ['world', 'us-politics'], avoids: ['religion', 'auto'] },
  { loves: ['science', 'health', 'environment'], avoids: ['crime', 'bollywood'] },
];
const post = (p, body) => fetch(B + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.json());
const get = (p) => fetch(B + p).then((r) => r.json());
const ids = [];
let reads = 0, shown = 0;
for (let u = 0; u < USERS; u++) {
  const persona = PERSONAS[u % PERSONAS.length];
  const { id } = await post('/api/users', { langs: ['en', 'hi'], followed: Math.random() < 0.5 ? persona.loves.slice(0, 1) : [] });
  ids.push(id);
  for (let round = 0; round < ROUNDS; round++) {
    const { items } = await get(`/api/feed?user=${id}&session=sim-${round}&offset=0&limit=40&tz=330`);
    const events = [];
    items.forEach((i, pos) => {
      const attention = Math.exp(-pos / 15);                     // position bias: lower cards get less attention
      if (Math.random() > 0.35 + 0.65 * attention) return;       // scrolled past without really seeing it
      shown++;
      const love = i.topics.some((t) => persona.loves.includes(t));
      const avoid = i.topics.some((t) => persona.avoids.includes(t));
      const p = (love ? 0.55 : avoid ? 0.03 : 0.08) * (0.5 + attention) + (i.outlets > 3 ? 0.05 : 0);
      events.push({ type: 'impression', articleId: i.id, value: love ? 2 + Math.random() * 3 : 0.6 + Math.random(), meta: { f: i.f, pos } });
      if (Math.random() < p) {
        const readS = love ? 30 + Math.random() * 150 : Math.random() < 0.5 ? 3 + Math.random() * 5 : 15 + Math.random() * 60;
        events.push({ type: 'click', articleId: i.id }, { type: 'dwell', articleId: i.id, value: readS });
        if (readS >= 8) reads++;
        if (love && Math.random() < 0.1) events.push({ type: 'like', articleId: i.id });
      }
    });
    await post('/api/events', { user: id, events });
  }
}
console.log(JSON.stringify({ users: ids.length, impressions: shown, reads }));
console.log('USER_IDS ' + ids.join(','));
