// Calm mode: a "distressing" score per story, so the feed can leave out violent crime, disasters,
// war casualties and abuse on request — without hiding ordinary court, policy or political news,
// which the Crime & law topic also holds. Score = closeness to a distressing prototype minus
// closeness to a "serious but not distressing" one (both described in English and Hindi).
import { embed } from './embed.mjs';
import { dot, normalize } from './vec.mjs';

const DISTRESSING = {
  text: 'violent death, murder, killing, rape, sexual assault, child abuse, suicide, deadly accident, bodies found, massacre, terror attack, bombing, war casualties, people killed, disaster death toll | हत्या, बलात्कार, मौत, हादसे में मौत, आत्महत्या, शव मिला, आतंकी हमला',
  examples: [
    'Man stabs wife to death in front of children', 'Bus plunges into gorge, 23 killed', 'Airstrike kills 40 including children',
    'Girl raped and murdered, body found in field', 'Earthquake death toll rises to 1,200', 'Gunman opens fire at school, several dead',
    'Teenager dies by suicide after exam result', 'Suicide bomber kills 15 at market',
    'युवक की चाकू मारकर हत्या, शव नाले में मिला', 'सड़क हादसे में पांच लोगों की मौत', 'नाबालिग से दुष्कर्म के बाद हत्या',
  ],
};
const SERIOUS = {
  text: 'court ruling, bail hearing, obituary of a famous person, policy decision, government announcement, election, investigation, arrest in fraud case, diplomacy, peace talks, economy, budget | अदालत का फैसला, जमानत, सरकार की योजना, चुनाव, जांच, बजट',
  examples: [
    'Supreme Court grants bail to former minister', 'High Court quashes order on land acquisition', 'Police arrest three in loan fraud case',
    'Ceasefire talks resume in Doha', 'Parliament passes data protection bill', 'Government announces new scheme for farmers',
    'हाईकोर्ट ने याचिका पर सुनवाई टाली', 'सरकार ने नई योजना की घोषणा की', 'धोखाधड़ी के मामले में दो गिरफ्तार',
    // Obituaries of a long life aren't what calm mode is for.
    'Legendary actor dies at 96, tributes pour in', 'Veteran singer passes away after long illness', 'दिग्गज अभिनेता का 85 वर्ष की उम्र में निधन',
  ],
};
// Measured on real stories (scripts/calm-check.mjs): above 0.02 it's almost all deaths, attacks and
// accidents. Hindi scores run softer (a knife murder at 0.012), so explicit violence words also
// count unless the model clearly disagrees. Plain "dies"/"निधन" isn't one: obituaries stay.
export const CALM_THRESHOLD = 0.02;
// Hindi words need edges too: "रेप" is inside "रेपो" (repo rate), "दी जान" inside "दी जानकारी" ("gave
// information"). Indic letters and vowel signs aren't \w, so the edges are written out.
const HINDI_VIOLENT = ['हत्या', 'मार डाला', 'मारकर', 'गोदकर', 'दुष्कर्म', 'बलात्कार', 'रेप', 'आत्महत्या', 'सुसाइड', 'दी जान', 'जान दे दी',
  'शव', 'लाश', 'दर्दनाक मौत', 'हादसे में मौत', 'मौत हो गई', 'गोली मार', 'जिंदा जला'];
const VIOLENT = new RegExp([
  String.raw`\b(deadly|fatal(?:ly)?|killed|kills|killing|murder(?:ed|s)?|stabbed|shot dead|gunned down|raped?|sexual(?:ly)? assault(?:ed)?|suicide|massacre|beheaded|lynched|bodies (?:found|recovered)|death toll|burnt alive|charred)\b`,
  `(?<![\\p{L}\\p{M}])(?:${HINDI_VIOLENT.join('|')})(?![\\p{L}\\p{M}])`,
].join('|'), 'iu');

let protos;
async function prototypes() {
  if (!protos) {
    const make = async (d) => {
      const vecs = await embed([d.text, ...d.examples], 'passage');
      return normalize(vecs[0].map((_, i) => vecs.reduce((s, v) => s + v[i], 0) / vecs.length));
    };
    protos = { bad: await make(DISTRESSING), ok: await make(SERIOUS) };
  }
  return protos;
}

// Stored per story; the feed leaves out stories at or above CALM_THRESHOLD when calm mode is on.
export async function distressScore(vec, text = '') {
  const p = await prototypes();
  const s = dot(vec, p.bad) - dot(vec, p.ok);
  return VIOLENT.test(text) && s > -0.01 ? Math.max(s, CALM_THRESHOLD + 0.01) : s;
}
