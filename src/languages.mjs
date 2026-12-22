// Supported languages: id (ISO 639-1), English name, native name, and the Unicode range of its
// script (used to sanity-check an article's language against its feed's). Latin-script
// languages can't be told apart by script, so for those the feed's declared language is used.
export const LANGUAGES = [
  { id: 'en', name: 'English', native: 'English', script: 'latin' },
  { id: 'hi', name: 'Hindi', native: 'हिन्दी', script: 'devanagari' },
  { id: 'bn', name: 'Bengali', native: 'বাংলা', script: 'bengali' },
  { id: 'ta', name: 'Tamil', native: 'தமிழ்', script: 'tamil' },
  { id: 'te', name: 'Telugu', native: 'తెలుగు', script: 'telugu' },
  { id: 'mr', name: 'Marathi', native: 'मराठी', script: 'devanagari' },
  { id: 'gu', name: 'Gujarati', native: 'ગુજરાતી', script: 'gujarati' },
  { id: 'pa', name: 'Punjabi', native: 'ਪੰਜਾਬੀ', script: 'gurmukhi' },
  { id: 'ml', name: 'Malayalam', native: 'മലയാളം', script: 'malayalam' },
  { id: 'kn', name: 'Kannada', native: 'ಕನ್ನಡ', script: 'kannada' },
  { id: 'ur', name: 'Urdu', native: 'اردو', script: 'arabic' },
  { id: 'es', name: 'Spanish', native: 'Español', script: 'latin' },
  { id: 'fr', name: 'French', native: 'Français', script: 'latin' },
  { id: 'de', name: 'German', native: 'Deutsch', script: 'latin' },
  { id: 'pt', name: 'Portuguese', native: 'Português', script: 'latin' },
  { id: 'ar', name: 'Arabic', native: 'العربية', script: 'arabic' },
];
export const LANG_IDS = LANGUAGES.map((l) => l.id);

const SCRIPT_RE = {
  latin: /[A-Za-zÀ-ÿ]/g, devanagari: /[\u0900-\u097F]/g, bengali: /[\u0980-\u09FF]/g, gurmukhi: /[\u0A00-\u0A7F]/g,
  gujarati: /[\u0A80-\u0AFF]/g, tamil: /[\u0B80-\u0BFF]/g, telugu: /[\u0C00-\u0C7F]/g, kannada: /[\u0C80-\u0CFF]/g,
  malayalam: /[\u0D00-\u0D7F]/g, arabic: /[\u0600-\u06FF]/g,
};

const counts = (text) => Object.fromEntries(Object.entries(SCRIPT_RE).map(([k, re]) => [k, (String(text).match(re) || []).length]));

// The dominant script of a piece of text.
export function scriptOf(text) {
  const c = counts(text);
  const [best, n] = Object.entries(c).sort((a, b) => b[1] - a[1])[0];
  return n ? best : null;
}

// An article's language: its feed's language when a fair share of its letters are in that
// language's script — Hindi headlines are often full of English names. Otherwise the most likely
// language for the script it is actually written in (several feeds mix English and Hindi).
export function articleLang(text, feedLang) {
  const c = counts(text);
  const total = Object.values(c).reduce((a, b) => a + b, 0);
  const feed = LANGUAGES.find((l) => l.id === feedLang);
  // Non-Latin feeds keep their language at ≥ 20% (English names are common in Indian headlines);
  // Latin-script feeds only while Latin is the main script.
  const share = feed ? c[feed.script] / (total || 1) : 0;
  if (!total || (feed && (feed.script === 'latin' ? share >= 0.5 : share >= 0.2))) return feedLang;
  const script = scriptOf(text);
  if (script === 'latin') return 'en';
  if (script === 'devanagari') return 'hi';
  if (script === 'arabic') return feedLang === 'ur' ? 'ur' : 'ar';
  return LANGUAGES.find((l) => l.script === script)?.id || feedLang;
}
