// Sharded WordNet + CMUdict lookup for Cloudflare Workers Static Assets.
// Fetches only the single ~40 KB 2-letter shard needed for the requested word.

const POS_NAME = { n: 'noun', v: 'verb', a: 'adjective', r: 'adverb' };
const POS_ORDER = ['n', 'v', 'a', 'r'];

const RULES = {
  n: [['s', ''], ['ses', 's'], ['xes', 'x'], ['zes', 'z'], ['ches', 'ch'], ['shes', 'sh'], ['men', 'man'], ['ies', 'y']],
  v: [['s', ''], ['ies', 'y'], ['es', 'e'], ['es', ''], ['ed', 'e'], ['ed', ''], ['ing', 'e'], ['ing', '']],
  a: [['er', ''], ['est', ''], ['er', 'e'], ['est', 'e']],
  r: [],
};

const IRREGULAR = {
  children: 'child', feet: 'foot', geese: 'goose', mice: 'mouse', teeth: 'tooth', lice: 'louse', oxen: 'ox', people: 'person',
  was: 'be', were: 'be', been: 'be', am: 'be', is: 'be', are: 'be', had: 'have', has: 'have', did: 'do', done: 'do', does: 'do',
  went: 'go', gone: 'go', saw: 'see', seen: 'see', took: 'take', taken: 'take', came: 'come', ran: 'run', ate: 'eat', eaten: 'eat',
  made: 'make', said: 'say', got: 'get', gave: 'give', given: 'give', knew: 'know', known: 'know', thought: 'think', bought: 'buy',
  brought: 'bring', wrote: 'write', written: 'write', better: 'good', best: 'good', worse: 'bad', worst: 'bad',
};

let customDefsCache = null;

async function fetchJsonAsset(assets, assetPath) {
  try {
    const res = await assets.fetch(new Request(`https://assets.local${assetPath}`));
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

async function getCustomDefs(assets) {
  if (customDefsCache) return customDefsCache;
  const raw = await fetchJsonAsset(assets, '/data/definitions.json');
  const out = {};
  if (raw && typeof raw === 'object') {
    for (const [k, v] of Object.entries(raw)) out[k.toLowerCase()] = String(v);
  }
  customDefsCache = out;
  return out;
}

function shardKey(word) {
  if (!word) return '_';
  return word.length >= 2 ? word.slice(0, 2) : word;
}

function sensesFor(shard, word, ids) {
  return ids
    .map((id) => {
      const s = shard.synsets?.[id];
      if (!s) return null;
      const [def, examples, lemmas] = s;
      return {
        definition: def,
        examples,
        synonyms: lemmas.filter((l) => l.toLowerCase() !== word).slice(0, 8),
      };
    })
    .filter(Boolean);
}

function entriesFromShard(shard, word) {
  const list = shard?.index?.[word];
  if (!list) return [];
  return list
    .map(([pos, ids]) => ({
      pos,
      partOfSpeech: POS_NAME[pos],
      senses: sensesFor(shard, word, ids.slice(0, 12)),
      senseCount: ids.length,
    }))
    .sort((a, b) => POS_ORDER.indexOf(a.pos) - POS_ORDER.indexOf(b.pos));
}

function candidateBases(w) {
  const out = [];
  const add = (base, pos) => {
    if (base && base !== w && !out.some((o) => o.base === base && o.pos === pos)) {
      out.push({ base, pos });
    }
  };
  if (IRREGULAR[w]) {
    for (const pos of POS_ORDER) add(IRREGULAR[w], pos);
  }
  for (const pos of POS_ORDER) {
    for (const [suf, rep] of RULES[pos]) {
      if (w.length > suf.length + 1 && w.endsWith(suf)) {
        add(w.slice(0, -suf.length) + rep, pos);
      }
    }
  }
  const m = w.match(/^(.*?)([bdgklmnprt])\2(ing|ed|er|est)$/);
  if (m) {
    for (const pos of POS_ORDER) add(m[1] + m[2], pos);
  }
  return out;
}

export async function cloudLookupWord(assets, raw, validityInfo) {
  const wordUpper = String(raw ?? '').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 30);
  if (!wordUpper) return { error: 'Enter a word to look up.' };
  const word = wordUpper.toLowerCase();

  const shards = new Map();
  const loadShard = async (key) => {
    if (shards.has(key)) return shards.get(key);
    const data = await fetchJsonAsset(assets, `/data/lookup/shards/${key}.json`);
    shards.set(key, data);
    return data;
  };

  const mainShard = await loadShard(shardKey(word));
  const res = {
    word: wordUpper,
    entries: [],
    pronunciation: mainShard?.pron?.[word] || null,
    inflectionOf: null,
    source: null,
  };

  res.entries = entriesFromShard(mainShard, word);
  if (res.entries.length) {
    res.source = 'wordnet';
  } else {
    const candidates = candidateBases(word);
    const matched = [];
    for (const c of candidates) {
      const sh = await loadShard(shardKey(c.base));
      if (sh?.index?.[c.base]?.some(([p]) => p === c.pos)) {
        matched.push({ ...c, shard: sh });
      }
    }
    if (matched.length) {
      const base = matched[0].base;
      const baseShard = matched[0].shard;
      const poses = new Set(matched.filter((b) => b.base === base).map((b) => b.pos));
      res.entries = entriesFromShard(baseShard, base).filter((e) => poses.has(e.pos));
      res.inflectionOf = base.toUpperCase();
      res.source = 'wordnet';
    }
  }

  if (!res.entries.length) {
    const custom = await getCustomDefs(assets);
    if (custom[word]) {
      res.entries = [
        { pos: 'x', partOfSpeech: null, senses: [{ definition: custom[word], examples: [], synonyms: [] }], senseCount: 1 },
      ];
      res.source = 'custom';
    }
  }

  const { valid, lexDef, suggestions } = validityInfo;
  if (lexDef && (!res.entries.length || res.source === 'custom')) {
    res.entries = [
      { pos: 'x', partOfSpeech: null, senses: [{ definition: lexDef, examples: [], synonyms: [] }], senseCount: 1 },
    ];
    res.source = 'dictionary';
    res.inflectionOf = null;
  }

  const defined = res.entries.length > 0;
  const out = {
    word: wordUpper,
    valid: !!valid,
    status: valid ? (defined ? 'valid-defined' : 'valid-undefined') : 'invalid',
    entries: res.entries,
    pronunciation: res.pronunciation,
    inflectionOf: res.inflectionOf,
    source: res.source,
  };
  // The lexicon's own short definition (e.g. Collins) is the one that explains why a word is playable.
  if (lexDef && res.source === 'wordnet') out.lexDef = lexDef;
  if (!valid) out.suggestions = suggestions || [];
  return out;
}
