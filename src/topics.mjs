// Topic labels by nearest prototype: each topic is described in English and Hindi, embedded once,
// and an article takes the topics its embedding is closest to. Publisher categories are too
// inconsistent ("top", "latest", city names) to rank on.
import { embed } from './embed.mjs';
import { dot, normalize } from './vec.mjs';

export const TOPICS = [
  { id: 'india-politics', examples: ["PM Modi addresses rally ahead of state assembly polls", "Opposition walks out of Lok Sabha over bill", "प्रधानमंत्री मोदी ने विपक्ष पर साधा निशाना", "कांग्रेस ने भाजपा सरकार पर लगाए आरोप"], label: 'Indian politics', hi: 'भारतीय राजनीति', text: 'Indian politics, government, parliament, BJP, Congress, elections, ministers | भारत की राजनीति, सरकार, संसद, चुनाव, मंत्री' },
  { id: 'world', examples: ["Le gouvernement fait face à une motion de censure", "El parlamento aprueba la reforma", "Die Regierung kündigt neue Sanktionen an", "الحكومة تواجه تصويتا على الثقة", "Governo anuncia novas medidas", "Ceasefire talks resume as fighting continues in Gaza", "EU leaders meet over Ukraine aid package", "रूस-यूक्रेन युद्ध में नया मोड़", "इजरायल और ईरान के बीच तनाव बढ़ा"], label: 'World', hi: 'दुनिया', text: 'international news, diplomacy, war, foreign governments, United Nations | अंतरराष्ट्रीय खबरें, विदेश, युद्ध, कूटनीति' },
  { id: 'us-politics', examples: ["Trump signs executive order on immigration", "Senate Republicans block Democratic spending bill", "ट्रंप ने नए टैरिफ का ऐलान किया"], label: 'US politics', hi: 'अमेरिकी राजनीति', text: 'United States politics, White House, Congress, Senate, US president | अमेरिका की राजनीति, व्हाइट हाउस' },
  { id: 'business', examples: ["Reliance reports 12% rise in quarterly profit", "Startup raises $50 million in Series B funding", "टाटा मोटर्स का मुनाफा बढ़ा", "कंपनी ने कर्मचारियों की छंटनी की"], label: 'Business', hi: 'व्यापार', text: 'companies, corporate earnings, industry, deals, startups funding, economy | कंपनियां, व्यापार, अर्थव्यवस्था, उद्योग' },
  { id: 'markets', examples: ["Sensex falls 500 points as banks drag", "Gold prices hit record high", "शेयर बाजार में भारी गिरावट, निफ्टी लुढ़का", "आज सोने-चांदी के दाम"], label: 'Markets & money', hi: 'बाज़ार और पैसा', text: 'stock market, Sensex, Nifty, shares, mutual funds, gold price, personal finance, banking | शेयर बाजार, सेंसेक्स, निफ्टी, सोना, निवेश, बैंक' },
  { id: 'tech', examples: ["Apple unveils new iPhone with better camera", "Samsung Galaxy launch date and price leaked", "नया स्मार्टफोन भारत में लॉन्च, जानें कीमत", "व्हाट्सएप में आया नया फीचर"], label: 'Technology', hi: 'टेक्नोलॉजी', text: 'technology, smartphones, software, apps, gadgets, Apple, Google, internet | टेक्नोलॉजी, स्मार्टफोन, ऐप, गैजेट' },
  { id: 'ai', examples: ["OpenAI releases new GPT model", "Nvidia AI chips demand surges", "Anthropic Claude update for developers", "एआई से नौकरियों पर असर"], label: 'AI', hi: 'एआई', text: 'artificial intelligence, AI models, ChatGPT, machine learning, chips, OpenAI, Anthropic | आर्टिफिशियल इंटेलिजेंस, एआई' },
  { id: 'science', examples: ["NASA probe captures images of distant planet", "ISRO launches satellite successfully", "Scientists discover new species in deep ocean", "इसरो ने लॉन्च किया नया उपग्रह", "Archaeologists unearth ancient mosaic in Greece", "Ancient tomb discovered in Egypt", "पुरातत्वविदों को मिली प्राचीन मूर्ति"], label: 'Science & space', hi: 'विज्ञान और अंतरिक्ष', text: 'science research, space, NASA, ISRO, physics, biology, discovery, archaeology, history, ancient discoveries | विज्ञान, अंतरिक्ष, इसरो, शोध' },
  { id: 'health', examples: ["New study links sleep to heart health", "Dengue cases rise in city hospitals", "सर्दियों में इम्युनिटी बढ़ाने के उपाय", "डॉक्टरों ने दी चेतावनी, बढ़ रहे मरीज"], label: 'Health', hi: 'स्वास्थ्य', text: 'health, medicine, disease, hospitals, fitness, diet, virus | स्वास्थ्य, बीमारी, दवा, फिटनेस' },
  { id: 'environment', examples: ["Delhi air quality turns severe", "Cyclone expected to hit coast", "Climate summit agrees on emissions target", "कोहरे और ठंड का अलर्ट, मौसम विभाग"], label: 'Climate & environment', hi: 'पर्यावरण', text: 'climate change, environment, pollution, weather, floods, wildlife | पर्यावरण, प्रदूषण, मौसम, बाढ़' },
  { id: 'cricket', examples: ["India beat Australia by 6 wickets", "Kohli hits century in second Test", "IPL auction: team buys star bowler", "टीम इंडिया ने जीता वनडे मैच", "विराट कोहली ने जड़ा शानदार शतक", "रोहित शर्मा की तूफानी पारी, चौके-छक्कों की बरसात", "टी20 मैच में गेंदबाज ने लिए 4 विकेट", "आईपीएल नीलामी में करोड़ों की बोली"], label: 'Cricket', hi: 'क्रिकेट', text: 'cricket, IPL, Test match, ODI, T20, BCCI, Virat Kohli | क्रिकेट, आईपीएल, टेस्ट मैच, टीम इंडिया' },
  { id: 'football', examples: ["Liverpool beat Arsenal in Premier League clash", "Messi scores in Inter Miami win", "Champions League draw announced", "फुटबॉल: मैनचेस्टर सिटी की जीत", "रियल मैड्रिड ने बार्सिलोना को हराया", "मेसी ने किया शानदार गोल", "Striker rejects Manchester United transfer move", "Arteta praises Arsenal midfielder after derby win", "Neymar scores as Santos win league match"], label: 'Football', hi: 'फुटबॉल', text: 'football, soccer, Premier League, Champions League, FIFA, transfer | फुटबॉल, फीफा' },
  { id: 'sports', examples: ["Djokovic wins Australian Open", "Olympic champion breaks world record", "हॉकी टीम ने जीता खिताब", "भारतीय हॉकी टीम की शानदार जीत", "कुश्ती में पहलवान ने जीता पदक", "बैडमिंटन: सिंधु सेमीफाइनल में पहुंचीं", "Alcaraz reaches Wimbledon final", "McIlroy wins the Masters", "Neeraj Chopra wins javelin gold", "Sindhu reaches badminton semifinal"], label: 'Other sports', hi: 'खेल', text: 'sports, tennis, golf, Olympics, athletics, hockey, badminton, boxing, wrestling | खेल, टेनिस, ओलंपिक, हॉकी' },
  { id: 'us-sports', examples: ["Chiefs beat Bills in NFL playoff thriller", "Patrick Mahomes throws three touchdowns", "LeBron James leads Lakers past Celtics", "College football bowl: Washington beats Arizona State", "NFL coach fired after losing season", "Yankees sign star pitcher"], label: 'NFL, NBA & US sports', hi: 'अमेरिकी खेल', text: 'American football, NFL, NBA basketball, MLB baseball, NHL hockey, college football, quarterbacks, Super Bowl | अमेरिकी फुटबॉल, बास्केटबॉल' },
  { id: 'motorsport', examples: ["Verstappen wins Abu Dhabi Grand Prix", "Ferrari names new Formula 1 team boss", "Hamilton signs new F1 contract", "MotoGP: Bagnaia crashes out of the lead", "फॉर्मूला 1: वेरस्टैपेन ने जीती रेस"], label: 'F1 & motorsport', hi: 'मोटरस्पोर्ट', text: 'Formula 1, F1, Grand Prix, MotoGP, racing drivers, motorsport teams | फॉर्मूला वन, कार रेसिंग' },
  { id: 'bollywood', examples: ["Shah Rukh Khan film crosses 500 crore at box office", "Alia Bhatt announces new movie", "Bigg Boss contestant evicted", "सलमान खान की फिल्म का ट्रेलर रिलीज", "बिग बॉस के घर में हंगामा", "Rajinikanth's new film crosses 300 crore", "Allu Arjun film trailer breaks records"], label: 'Bollywood', hi: 'बॉलीवुड', text: 'Bollywood, Hindi films, actors, box office, Indian cinema, OTT web series, Tamil and Telugu cinema | बॉलीवुड, फिल्म, अभिनेता, बॉक्स ऑफिस' },
  { id: 'entertainment', examples: ["Taylor Swift announces world tour", "Netflix renews hit series for new season", "Oscars nominations announced", "K-pop star announces divorce", "Tributes pour in for Hollywood legend", "Avengers sequel review: Marvel film disappoints", "Superhero movie tops weekend box office", "Pop star defends ex over documentary backlash"], label: 'Hollywood & TV', hi: 'मनोरंजन', text: 'Hollywood, movies, TV shows, streaming, celebrities, music, awards, celebrities, Marvel, film reviews | मनोरंजन, टीवी, संगीत, सेलिब्रिटी' },
  { id: 'gaming', examples: ["GTA 6 release date confirmed", "PlayStation 5 price cut announced", "Nintendo Switch game review", "Xbox Live outage stops players signing in", "Steam winter sale: best PC game deals"], label: 'Gaming', hi: 'गेमिंग', text: 'video games, PlayStation, Xbox, Nintendo, PC gaming, esports | वीडियो गेम, गेमिंग' },
  { id: 'auto', examples: ["Maruti launches new SUV in India", "Tesla recalls cars over software issue", "नई इलेक्ट्रिक कार लॉन्च, जानें रेंज", "बाइक की कीमत और फीचर्स"], label: 'Cars & bikes', hi: 'ऑटो', text: 'cars, bikes, electric vehicles, launches, automobile industry, Tesla | कार, बाइक, इलेक्ट्रिक वाहन, ऑटो' },
  { id: 'crime', examples: ["Le tribunal condamne l'ancien ministre", "Bundesgerichtshof urteilt über Haftung", "المحكمة تصدر حكما", "Police arrest three in murder case", "Supreme Court grants bail to accused", "पुलिस ने आरोपी को गिरफ्तार किया", "कोर्ट ने सुनाई सजा"], label: 'Crime & law', hi: 'अपराध और कानून', text: 'crime, police, court, Supreme Court verdict, murder, arrest | अपराध, पुलिस, अदालत, सुप्रीम कोर्ट, गिरफ्तार' },
  { id: 'states', examples: ["Lucknow: new flyover opens to traffic", "Bihar government announces scheme for farmers", "उत्तर प्रदेश में नई योजना शुरू", "जयपुर में सड़क हादसा"], label: 'Indian states & cities', hi: 'राज्य और शहर', text: 'Uttar Pradesh, Bihar, Rajasthan, Delhi, Mumbai, local city news, state government | उत्तर प्रदेश, बिहार, राजस्थान, दिल्ली, शहर की खबरें' },
  { id: 'education', examples: ["CBSE board exam date sheet released", "UPSC result declared, check toppers", "सरकारी नौकरी: भर्ती के लिए आवेदन शुरू", "परीक्षा का रिजल्ट जारी"], label: 'Education & jobs', hi: 'शिक्षा और नौकरी', text: 'education, exams, results, students, government jobs, recruitment, careers | शिक्षा, परीक्षा, रिजल्ट, सरकारी नौकरी, भर्ती' },
  { id: 'religion', examples: ["Today's horoscope for all zodiac signs", "Festival puja muhurat and rituals", "आज का राशिफल", "मंदिर में श्रद्धालुओं की भीड़"], label: 'Religion & astrology', hi: 'धर्म और ज्योतिष', text: 'religion, festivals, temples, astrology, horoscope, puja | धर्म, त्योहार, मंदिर, ज्योतिष, राशिफल' },
  { id: 'lifestyle', examples: ["10 best places to travel this winter", "Easy recipes for a quick breakfast", "सर्दियों में स्टाइलिश दिखने के टिप्स", "घूमने की बेहतरीन जगहें"], label: 'Lifestyle', hi: 'लाइफस्टाइल', text: 'lifestyle, food, travel, fashion, relationships, home | लाइफस्टाइल, खाना, यात्रा, फैशन' },
];
export const TOPIC_IDS = TOPICS.map((t) => t.id);

let protos;
export async function loadTopicPrototypes() {
  if (!protos) {
    // Prototype = normalised mean of the description + example headlines (en + hi), embedded the
    // same way as articles.
    protos = [];
    for (const t of TOPICS) {
      const vecs = await embed([t.text, ...(t.examples || [])], 'passage');
      const mean = vecs[0].map((_, d) => vecs.reduce((s, v) => s + v[d], 0) / vecs.length);
      protos.push({ id: t.id, vec: normalize(mean) });
    }
  }
  return protos;
}

// Best topic always; a second one if it is nearly as close. e5 similarities sit in a narrow band
// (~0.75–0.9), so the margin is small and relative.
// Languages of India: "Indian politics" / "Indian states & cities" only make sense for these (and
// English/Hindi). For other languages those labels mean "politics somewhere else" → World.
const INDIAN_LANGS = new Set(['en', 'hi', 'bn', 'ta', 'te', 'mr', 'gu', 'pa', 'ml', 'kn', 'ur']);
const INDIA_ONLY = new Set(['india-politics', 'states']);

// Cricket's prototype sits close to "Indian news in general" (the model ties meaning to language
// and place), so on its own it pulls in murders, trains and temple thefts. A story is Cricket only
// if its text says so: a cricket word, or a well-known player or team.
// Second signal for stories from feeds without sections: cricket vocabulary (stable), plus a short
// list of well-known players and teams as a last backup (these do go stale; it's only a backup).
const CRICKET_WORDS = new RegExp([
  String.raw`cricket|wicket|\bT20|\bODI|\bWODI|\bTests?\b|\bIPL\b|\bWPL\b|\bBBL\b|\bPSL\b|innings|century|hundreds|half-century|bowl(?:er|ing|s|ed)\b|batt(?:er|ing|ed)\b|batsman|\bruns\b|\bBCCI\b|\bICC\b|Ashes|Ranji|all-rounder|spinner|pacer|opener`,
  String.raw`Kohli|Rohit Sharma|Bumrah|Shubman|\bGill\b|Rishabh Pant|Jadeja|Hardik|Suryakumar|Sooryavanshi|Suryavanshi|Abhishek Sharma|Mandhana|Harmanpreet|Shafali|Jemimah|\bDhoni\b|Tendulkar|Gambhir|Ben Stokes|Joe Root|Cummins|Starc|Babar Azam|Rizwan|Shaheen|\bKKR\b|\bCSK\b|\bRCB\b|\bSRH\b|Mumbai Indians`,
  String.raw`क्रिकेट|विकेट|शतक|अर्धशतक|टी20|टी-20|वनडे|टेस्ट|आईपीएल|पारी|गेंदबाज|बल्लेबाज|बीसीसीआई|आईसीसी|कोहली|रोहित|बुमराह|शुभमन|गिल|पंत|जडेजा|हार्दिक|सूर्यकुमार|सूर्यवंशी|अभिषेक शर्मा|मंधाना|हरमनप्रीत|शेफाली|धोनी|तेंदुलकर|गंभीर`,
].join('|'), 'i');
const NEEDS_WORDS = { cricket: CRICKET_WORDS };

// The publisher's own filing: a section folder in the article's address (/sports/cricket/…,
// /sport/football/…) or an exact category tag. Steadier than names, which change every season.
// A word inside the story's slug doesn't count ("cricketer-…-shares-stage-with-pm" is politics).
const SECTION = {
  cricket: /^(cricket|cricket-news|क्रिकेट)$/i,
  football: /^(football|soccer|premier-league|फुटबॉल)$/i,
  'us-sports': /^(nfl|nba|mlb|nhl|college-football|ncaaf|ncaab)$/i,
  motorsport: /^(f1|formula-?1|formula-one|motorsport|motogp)$/i,
};
function sectionTopic(url, tags = []) {
  let parts = [];
  try { parts = decodeURIComponent(new URL(url).pathname).split('/').filter(Boolean).slice(0, -1); } catch {}
  for (const [id, re] of Object.entries(SECTION)) {
    if (parts.some((p) => re.test(p)) || tags.some((t) => re.test(String(t).trim()))) return id;
  }
  return null;
}

// hints: { url, tags } of the article, when known.
export async function topicsFor(vec, lang = 'en', text = null, hints = null) {
  const ps = await loadTopicPrototypes();
  let scored = ps.map((p) => ({ id: p.id, s: dot(vec, p.vec) })).sort((a, b) => b.s - a.s);
  const filed = hints ? sectionTopic(hints.url, hints.tags || []) : null;
  // The section decides when the model finds it plausible at all (among its 6 nearest topics).
  if (filed && scored.slice(0, 6).some((x) => x.id === filed)) {
    scored = [scored.find((x) => x.id === filed), ...scored.filter((x) => x.id !== filed)];
    return [filed];
  }
  if (text != null) scored = scored.filter((x) => !NEEDS_WORDS[x.id] || NEEDS_WORDS[x.id].test(text));
  const out = [scored[0].id];
  if (scored[1].s >= scored[0].s - 0.012) out.push(scored[1].id);
  if (INDIAN_LANGS.has(lang)) return out;
  return [...new Set(out.map((t) => (INDIA_ONLY.has(t) ? 'world' : t)))];
}
