// Builds data/lookup/lookup.json.gz — the offline word-lookup database — from
//   * WordNet (Princeton University, permissive license)   → definitions, parts of speech, examples, synonyms
//   * CMU Pronouncing Dictionary (Carnegie Mellon, ISC wrapper) → pronunciation (converted to approximate IPA)
//
// The output is only used for *lookup*. It is never consulted for Scrabble word validity
// (that is data/dictionary.txt alone).
//
// Usage:
//   npm install --no-save wordnet-db cmu-pronouncing-dictionary
//   npm run build-lookup
//   npm run build-lookup -- --wordnet path/to/dict --cmu path/to/cmu/index.js
//
// The generated file is committed in the project, so end users never need to run this.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const arg = (name) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : null; };
const wnDir = arg('wordnet') || path.join(ROOT, 'node_modules', 'wordnet-db', 'dict');
const cmuFile = arg('cmu') || path.join(ROOT, 'node_modules', 'cmu-pronouncing-dictionary', 'index.js');
const OUT = path.join(ROOT, 'data', 'lookup', 'lookup.json.gz');

if (!fs.existsSync(path.join(wnDir, 'data.noun'))) {
  console.error(`WordNet files not found in ${wnDir}.\nRun: npm install --no-save wordnet-db cmu-pronouncing-dictionary`);
  process.exit(1);
}

// ───────────── WordNet ─────────────
const POS = { noun: 'n', verb: 'v', adj: 'a', adv: 'r' };
const synsets = [];          // [definition, examples[], lemmas[]]
const synsetIdByKey = new Map(); // "pos:offset" -> id

function parseData(file, pos) {
  const lines = fs.readFileSync(file, 'utf8').split('\n');
  for (const line of lines) {
    if (!line || line[0] === ' ') continue; // license header
    const bar = line.indexOf(' | ');
    if (bar < 0) continue;
    const head = line.slice(0, bar).split(' ');
    const offset = head[0];
    const wCnt = parseInt(head[3], 16);
    const lemmas = [];
    for (let i = 0; i < wCnt; i++) {
      const lemma = head[4 + i * 2].replace(/\([a-z]+\)$/, '').replace(/_/g, ' ');
      lemmas.push(lemma);
    }
    const gloss = line.slice(bar + 3).trim();
    const examples = [...gloss.matchAll(/"([^"]+)"/g)].map((m) => m[1].trim());
    let def = gloss.replace(/;?\s*"[^"]+"/g, '').replace(/[;\s]+$/, '').trim();
    if (!def) def = gloss;
    synsetIdByKey.set(`${pos}:${offset}`, synsets.length);
    synsets.push([def, examples, lemmas]);
  }
}

const index = Object.create(null); // lemma -> [[pos, [synsetId...]], ...]  (sense order = WordNet frequency order)
function parseIndex(file, pos) {
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!line || line[0] === ' ') continue;
    const f = line.trim().split(" ");
    const lemma = f[0];
    if (!/^[a-z]+$/.test(lemma)) continue; // only single plain words are board-searchable
    const pCnt = parseInt(f[3], 10);
    const senseCnt = parseInt(f[2 + 2 + pCnt], 10);
    const offsets = f.slice(f.length - senseCnt).filter(Boolean);
    const ids = offsets.map((o) => synsetIdByKey.get(`${pos}:${o}`)).filter((x) => x !== undefined);
    if (ids.length) (index[lemma] ||= []).push([pos, ids]);
  }
}

for (const [file, pos] of Object.entries(POS)) parseData(path.join(wnDir, `data.${file}`), pos);
for (const [file, pos] of Object.entries(POS)) parseIndex(path.join(wnDir, `index.${file}`), pos);

// ───────────── pronunciation (ARPAbet → approximate IPA) ─────────────
const IPA = {
  AA: 'ɑ', AE: 'æ', AH: 'ʌ', AO: 'ɔ', AW: 'aʊ', AY: 'aɪ', B: 'b', CH: 'tʃ', D: 'd', DH: 'ð', EH: 'ɛ', ER: 'ɝ',
  EY: 'eɪ', F: 'f', G: 'ɡ', HH: 'h', IH: 'ɪ', IY: 'i', JH: 'dʒ', K: 'k', L: 'l', M: 'm', N: 'n', NG: 'ŋ',
  OW: 'oʊ', OY: 'ɔɪ', P: 'p', R: 'ɹ', S: 's', SH: 'ʃ', T: 't', TH: 'θ', UH: 'ʊ', UW: 'u', V: 'v', W: 'w',
  Y: 'j', Z: 'z', ZH: 'ʒ',
};
const isVowel = (s) => /\d$/.test(s);
function toIpa(arpa) {
  const ph = arpa.split(' ');
  const out = ph.map((p) => {
    const m = p.match(/^([A-Z]+)(\d)?$/);
    if (!m) return { s: '', v: false, st: 0 };
    let [, b, st] = m;
    let s = IPA[b] || '';
    if (b === 'AH' && st === '0') s = 'ə';
    if (b === 'ER' && st === '0') s = 'ɚ';
    return { s, v: st !== undefined, st: st ? +st : 0 };
  });
  // Stress marks go before the syllable onset (≤2 consonants, ≤3 when starting with /s/).
  const marks = new Map();
  out.forEach((o, i) => {
    if (!o.v || !(o.st === 1 || o.st === 2)) return;
    let j = i;
    while (j > 0 && !out[j - 1].v && i - j < 2) j--;
    if (i - j === 2 && j > 0 && !out[j - 1].v && ph[j - 1] === 'S') j--;
    if (j === 0 && i === 0) { marks.set(0, o.st === 1 ? 'ˈ' : 'ˌ'); return; }
    if (j > 0) marks.set(j, o.st === 1 ? 'ˈ' : 'ˌ');
    else marks.set(0, o.st === 1 ? 'ˈ' : 'ˌ');
  });
  let s = '';
  out.forEach((o, i) => { if (marks.has(i)) s += marks.get(i); s += o.s; });
  return s;
}

const pron = {};
let cmuCount = 0;
if (fs.existsSync(cmuFile)) {
  const { dictionary } = await import(pathToFileURL(cmuFile).href);
  const dict = fs.readFileSync(path.join(ROOT, 'data', 'dictionary.txt'), 'utf8').split(/\r?\n/);
  const wanted = new Set(dict.map((w) => w.trim().toLowerCase()).filter(Boolean));
  for (const k of Object.keys(index)) wanted.add(k);
  for (const [w, arpa] of Object.entries(dictionary)) {
    if (!/^[a-z]+$/.test(w) || !wanted.has(w)) continue; // first pronunciation only (skips "word(1)")
    pron[w] = toIpa(arpa);
    cmuCount++;
  }
} else console.warn(`CMU dictionary not found at ${cmuFile} — building without pronunciations.`);

fs.mkdirSync(path.dirname(OUT), { recursive: true });
const json = JSON.stringify({ v: 1, source: 'WordNet 3.0 + CMUdict', synsets, index, pron });
fs.writeFileSync(OUT, zlib.gzipSync(json, { level: 9 }));
console.log(`WordNet: ${synsets.length.toLocaleString()} synsets, ${Object.keys(index).length.toLocaleString()} searchable words; pronunciations: ${cmuCount.toLocaleString()}`);
console.log(`Wrote ${OUT} (${(fs.statSync(OUT).size / 1048576).toFixed(2)} MB gz, ${(json.length / 1048576).toFixed(1)} MB raw)`);
