// Offline word lookup (definitions, POS, examples, synonyms, pronunciation).
//
// IMPORTANT: this module is *informational only*. Scrabble validity always comes from
// Dictionary.has() (data/dictionary.txt). A missing definition never affects validation.
import fs from 'node:fs';
import zlib from 'node:zlib';

const POS_NAME = { n: 'noun', v: 'verb', a: 'adjective', r: 'adverb' };
const POS_ORDER = ['n', 'v', 'a', 'r'];

// WordNet "morphy"-style detachment rules for regular inflections.
const RULES = {
  n: [['s', ''], ['ses', 's'], ['xes', 'x'], ['zes', 'z'], ['ches', 'ch'], ['shes', 'sh'], ['men', 'man'], ['ies', 'y']],
  v: [['s', ''], ['ies', 'y'], ['es', 'e'], ['es', ''], ['ed', 'e'], ['ed', ''], ['ing', 'e'], ['ing', '']],
  a: [['er', ''], ['est', ''], ['er', 'e'], ['est', 'e']],
  r: [],
};
// Common irregulars that detachment rules cannot reach.
const IRREGULAR = {
  children: 'child', feet: 'foot', geese: 'goose', mice: 'mouse', teeth: 'tooth', lice: 'louse', oxen: 'ox', people: 'person',
  was: 'be', were: 'be', been: 'be', am: 'be', is: 'be', are: 'be', had: 'have', has: 'have', did: 'do', done: 'do', does: 'do',
  went: 'go', gone: 'go', saw: 'see', seen: 'see', took: 'take', taken: 'take', came: 'come', ran: 'run', ate: 'eat', eaten: 'eat',
  made: 'make', said: 'say', got: 'get', gave: 'give', given: 'give', knew: 'know', known: 'know', thought: 'think', bought: 'buy',
  brought: 'bring', wrote: 'write', written: 'write', better: 'good', best: 'good', worse: 'bad', worst: 'bad',
};

export class WordLookup {
  constructor() { this.ready = false; this.synsets = []; this.index = Object.create(null); this.pron = Object.create(null); this.custom = {}; }

  /** Load the compressed lookup database. Missing/corrupt data degrades to "no definitions" — never throws. */
  load(file) {
    try {
      if (!fs.existsSync(file)) { console.warn(`  ! Lookup data not found (${file}). Definitions disabled. Run: npm run build-lookup`); return this; }
      const d = JSON.parse(zlib.gunzipSync(fs.readFileSync(file)).toString('utf8'));
      this.synsets = d.synsets; this.index = d.index; this.pron = d.pron || {};
      this.ready = true;
    } catch (e) { console.warn('  ! Could not load lookup data:', e.message); }
    return this;
  }

  /** Optional hand-written { WORD: "definition" } overrides (data/definitions.json). Used only when WordNet has no entry. */
  loadCustom(file) {
    try {
      if (fs.existsSync(file)) for (const [k, v] of Object.entries(JSON.parse(fs.readFileSync(file, 'utf8')))) this.custom[k.toLowerCase()] = String(v);
    } catch (e) { console.warn('  ! Could not parse definitions.json:', e.message); }
    return this;
  }

  /** Base forms of `w` that exist in WordNet: [{ base, pos }] */
  baseForms(w) {
    const out = [];
    const add = (base, pos) => { if (base !== w && this.index[base]?.some(([p]) => p === pos) && !out.some((o) => o.base === base && o.pos === pos)) out.push({ base, pos }); };
    if (IRREGULAR[w]) for (const [p] of this.index[IRREGULAR[w]] || []) add(IRREGULAR[w], p);
    for (const pos of POS_ORDER) for (const [suf, rep] of RULES[pos]) {
      if (w.length > suf.length + 1 && w.endsWith(suf)) add(w.slice(0, -suf.length) + rep, pos);
    }
    // doubled final consonant: running→run, bigger→big
    const m = w.match(/^(.*?)([bdgklmnprt])\2(ing|ed|er|est)$/);
    if (m) for (const pos of POS_ORDER) add(m[1] + m[2], pos);
    return out;
  }

  senses(word, pos, ids) {
    return ids.map((id) => {
      const [def, examples, lemmas] = this.synsets[id];
      return { definition: def, examples, synonyms: lemmas.filter((l) => l.toLowerCase() !== word).slice(0, 8) };
    });
  }

  entriesFor(word) {
    return (this.index[word] || [])
      .map(([pos, ids]) => ({ pos, partOfSpeech: POS_NAME[pos], senses: this.senses(word, pos, ids.slice(0, 12)), senseCount: ids.length }))
      .sort((a, b) => POS_ORDER.indexOf(a.pos) - POS_ORDER.indexOf(b.pos));
  }

  /**
   * Look a word up. Returns informational data only; the caller decides validity.
   * { word, entries:[{pos, partOfSpeech, senses:[{definition, examples, synonyms}]}], pronunciation, inflectionOf, source }
   */
  lookup(raw) {
    const word = String(raw || '').toLowerCase().replace(/[^a-z]/g, '');
    const res = { word: word.toUpperCase(), entries: [], pronunciation: this.pron[word] || null, inflectionOf: null, source: null };
    if (!word) return res;
    res.entries = this.entriesFor(word);
    if (res.entries.length) res.source = 'wordnet';
    if (!res.entries.length) {
      const bases = this.baseForms(word);
      if (bases.length) {
        // Prefer the first base found; show only the POS(es) that the inflection rule matched.
        const base = bases[0].base;
        const poses = new Set(bases.filter((b) => b.base === base).map((b) => b.pos));
        res.entries = this.entriesFor(base).filter((e) => poses.has(e.pos));
        res.inflectionOf = base.toUpperCase();
        res.source = 'wordnet';
        res.pronunciation ||= null;
      }
    }
    if (!res.entries.length && this.custom[word]) {
      res.entries = [{ pos: 'x', partOfSpeech: null, senses: [{ definition: this.custom[word], examples: [], synonyms: [] }], senseCount: 1 }];
      res.source = 'custom';
    }
    return res;
  }

  has(raw) { return this.lookup(raw).entries.length > 0; }
}

/**
 * Combine Scrabble validity (authoritative, from the official word list) with offline dictionary data.
 *   status: 'valid-defined'   – playable and has a definition
 *           'valid-undefined' – playable, but the offline dictionary has no definition (still fully valid)
 *           'invalid'         – not in the Scrabble word list (a definition may still be shown as "dictionary only")
 */
export function lookupWord(dict, lookup, raw) {
  const word = String(raw ?? '').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 30);
  if (!word) return { error: 'Enter a word to look up.' };
  const valid = word.length <= 15 && dict.has(word);
  const info = lookup.lookup(word);
  // Fallback chain: WordNet → active lexicon / house definitions (e.g. CSW .defs.json) → data/definitions.json overrides.
  const lexDef = dict.definitions?.[word];
  if (lexDef && (!info.entries.length || info.source === 'custom')) {
    info.entries = [{ pos: 'x', partOfSpeech: null, senses: [{ definition: lexDef, examples: [], synonyms: [] }], senseCount: 1 }];
    info.source = 'dictionary'; info.inflectionOf = null;
  }
  const defined = info.entries.length > 0;
  const out = {
    word,
    valid,
    status: valid ? (defined ? 'valid-defined' : 'valid-undefined') : 'invalid',
    entries: info.entries,
    pronunciation: info.pronunciation,
    inflectionOf: info.inflectionOf,
    source: info.source,
  };
  if (!valid) out.suggestions = dict.suggest(word.slice(0, 3), 8);
  return out;
}
