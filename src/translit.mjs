// Names across scripts, without a model: Devanagari (Hindi, Marathi) and Gurmukhi (Punjabi) words are
// spelled out in Latin letters by rule, then both sides are reduced to a rough sound-key, so
// "Sooryavanshi", "Suryavanshi" and "सूर्यवंशी" meet at "suryavansi". Used to let a search for a
// name also match it in the other script.

// Consonants (inherent "a" added unless a vowel sign or virama follows, or the word ends).
const CONS = {
  // Devanagari
  'क': 'k', 'ख': 'kh', 'ग': 'g', 'घ': 'gh', 'ङ': 'n', 'च': 'ch', 'छ': 'chh', 'ज': 'j', 'झ': 'jh', 'ञ': 'n',
  'ट': 't', 'ठ': 'th', 'ड': 'd', 'ढ': 'dh', 'ण': 'n', 'त': 't', 'थ': 'th', 'द': 'd', 'ध': 'dh', 'न': 'n',
  'प': 'p', 'फ': 'f', 'ब': 'b', 'भ': 'bh', 'म': 'm', 'य': 'y', 'र': 'r', 'ल': 'l', 'व': 'v', 'श': 'sh',
  'ष': 'sh', 'स': 's', 'ह': 'h', 'ळ': 'l', 'क़': 'q', 'ख़': 'kh', 'ग़': 'g', 'ज़': 'z', 'ड़': 'r', 'ढ़': 'rh', 'फ़': 'f', 'य़': 'y',
  // Gurmukhi
  'ਕ': 'k', 'ਖ': 'kh', 'ਗ': 'g', 'ਘ': 'gh', 'ਙ': 'n', 'ਚ': 'ch', 'ਛ': 'chh', 'ਜ': 'j', 'ਝ': 'jh', 'ਞ': 'n',
  'ਟ': 't', 'ਠ': 'th', 'ਡ': 'd', 'ਢ': 'dh', 'ਣ': 'n', 'ਤ': 't', 'ਥ': 'th', 'ਦ': 'd', 'ਧ': 'dh', 'ਨ': 'n',
  'ਪ': 'p', 'ਫ': 'f', 'ਬ': 'b', 'ਭ': 'bh', 'ਮ': 'm', 'ਯ': 'y', 'ਰ': 'r', 'ਲ': 'l', 'ਵ': 'v', 'ਸ਼': 'sh',
  'ਸ': 's', 'ਹ': 'h', 'ਖ਼': 'kh', 'ਗ਼': 'g', 'ਜ਼': 'z', 'ੜ': 'r', 'ਫ਼': 'f', 'ਲ਼': 'l',
};
const VOWELS = {     // independent vowels
  'अ': 'a', 'आ': 'aa', 'इ': 'i', 'ई': 'ee', 'उ': 'u', 'ऊ': 'oo', 'ऋ': 'ri', 'ए': 'e', 'ऐ': 'ai', 'ओ': 'o', 'औ': 'au',
  'ਅ': 'a', 'ਆ': 'aa', 'ਇ': 'i', 'ਈ': 'ee', 'ਉ': 'u', 'ਊ': 'oo', 'ਏ': 'e', 'ਐ': 'ai', 'ਓ': 'o', 'ਔ': 'au',
};
const SIGNS = {      // vowel signs (matras)
  'ा': 'aa', 'ि': 'i', 'ी': 'ee', 'ु': 'u', 'ू': 'oo', 'ृ': 'ri', 'े': 'e', 'ै': 'ai', 'ो': 'o', 'ौ': 'au', 'ॉ': 'o',
  'ਾ': 'aa', 'ਿ': 'i', 'ੀ': 'ee', 'ੁ': 'u', 'ੂ': 'oo', 'ੇ': 'e', 'ੈ': 'ai', 'ੋ': 'o', 'ੌ': 'au',
};
const VIRAMA = new Set(['्', '੍']);
const NASAL = new Set(['ं', 'ँ', 'ੰ', 'ਂ']);
const NUKTA = new Set(['़', '਼']);
const ADDAK = 'ੱ';   // Gurmukhi: doubles the next consonant

export const isIndic = (w) => /[\u0900-\u097F\u0A00-\u0A7F]/.test(w);

// Devanagari/Gurmukhi word → Latin letters (rough, schwa dropped at the end of the word).
export function romanize(word) {
  const ch = [...word.normalize('NFC')];
  let out = '';
  for (let i = 0; i < ch.length; i++) {
    let c = ch[i];
    if (NUKTA.has(ch[i + 1]) && CONS[c + ch[i + 1]]) { c += ch[i + 1]; i++; }
    if (CONS[c] !== undefined) {
      out += CONS[c];
      const next = ch[i + 1];
      if (SIGNS[next]) { out += SIGNS[next]; i++; }
      else if (VIRAMA.has(next)) i++;
      else if (i + 1 < ch.length && !NASAL.has(next)) out += 'a';      // inherent vowel, not at the end
      else if (NASAL.has(next) && i + 2 < ch.length) out += 'a';
    } else if (VOWELS[c]) out += VOWELS[c];
    else if (SIGNS[c]) out += SIGNS[c];
    else if (NASAL.has(c)) out += /^[pbm]/.test(CONS[ch[i + 1]] || '') ? 'm' : 'n';   // ट्रंप → tramp
    else if (c === ADDAK) { const n = CONS[ch[i + 1]]; if (n) out += n[0]; }
    else if (/[a-z0-9]/i.test(c)) out += c.toLowerCase();
  }
  return out;
}

// Rough sound-key for Latin spellings, so variants meet: Sooryavanshi / Suryavanshi → suryavansi.
export function soundKey(latin) {
  return latin.toLowerCase()
    .replace(/[^a-z]/g, '')
    .replace(/(?:aa)+/g, 'a').replace(/ee|ii/g, 'i').replace(/oo|uu/g, 'u')
    .replace(/w/g, 'v').replace(/ph/g, 'f').replace(/z/g, 'j').replace(/q/g, 'k').replace(/x/g, 'ks')
    .replace(/chh/g, 'ch')                 // (aspiration kept: Gandhi ≠ गंदी "dirty")
    .replace(/([a-z])\1+/g, '$1')                    // doubled letters (Mohammed / Mohamed)
    // (final vowel kept: Sharma ≠ शर्म "shame", Hasina ≠ हसीन "beautiful")
    .replace(/y(?=[aeiou])/g, 'i').replace(/y$/, 'i').replace(/[aeiou]{2,}/g, (v) => v[0])
    // Hindi spelling keeps short a's that English drops (आसनसोल → asanasol, Asansol): drop short a's
    // between consonants on both sides.
    .replace(/(?<=[^aeiou])a(?=[^aeiou])/g, '');
}

// Do two keys name the same thing? Short keys never cross scripts ("Mann" would meet मन, "mind");
// exact from 4 letters; one letter apart only from 6 ("Sidhu" would meet सीधा, "straight").
export function sameKey(a, b) {
  if (Math.min(a.length, b.length) < 4) return false;
  if (a === b) return true;
  if (Math.min(a.length, b.length) < 6 || Math.abs(a.length - b.length) > 1) return false;
  let i = 0, j = 0, edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { i++; j++; continue; }
    if (++edits > 1) return false;
    if (a.length > b.length) i++; else if (b.length > a.length) j++; else { i++; j++; }
  }
  return edits + (a.length - i) + (b.length - j) <= 1;
}

export const keyOf = (word) => soundKey(isIndic(word) ? romanize(word) : word);
