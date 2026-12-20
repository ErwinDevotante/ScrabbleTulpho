// Multi-lexicon manager.
//   data/dictionaries/<id>.txt        one word per line (optionally "WORD<tab/space>definition", Zyzzyva-style)
//   data/dictionaries/<id>.defs.json  optional { WORD: "definition" } extracted at import time
//   data/dictionaries/<id>.meta.json  { name, count }
//   data/custom-words.txt             house words ("WORD" or "WORD<tab>definition"), merged on top of any lexicon
//   data/dictionary.txt               legacy single-file install, used only if data/dictionaries/ has no lexicon
// Lexicons are scanned cheaply at start-up and only built (Set + DAWG) when first used.
import fs from 'node:fs';
import path from 'node:path';
import { Dictionary } from './dictionaryTrie.js';

export const MIN_WORDS = 1000;
const WORD_RE = /^[A-Za-z]{2,15}$/;

/** Parse a plain word list or a Zyzzyva/Collins export. Sanitises (A–Z, 2–15, deduplicated, uppercase). */
export function parseWordList(text) {
  const words = new Set();
  const defs = {};
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const m = line.match(/^(\S+)(?:\s+(.+))?$/);
    if (!m || !WORD_RE.test(m[1])) continue;
    const w = m[1].toUpperCase();
    words.add(w);
    const def = m[2]?.trim();
    if (def && !defs[w]) defs[w] = def.slice(0, 400);
  }
  return { words: [...words].sort(), defs };
}

export const slug = (name) => String(name || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);

export class DictionaryManager {
  constructor({ dir, legacyFile, houseFile }) {
    this.dir = dir; this.legacyFile = legacyFile; this.houseFile = houseFile;
    this.cache = new Map(); // `${id}|${house?1:0}` -> Dictionary
    this.index = new Map();
    this.house = new Map(); // WORD -> definition ('' if none)
    this.scan();
    this.loadHouse();
  }

  scan() {
    this.index.clear();
    try {
      for (const f of fs.existsSync(this.dir) ? fs.readdirSync(this.dir) : []) {
        const m = f.match(/^([a-z0-9-]+)\.txt$/);
        if (!m) continue;
        const id = m[1], file = path.join(this.dir, f);
        let meta = {};
        try { meta = JSON.parse(fs.readFileSync(path.join(this.dir, `${id}.meta.json`), 'utf8')); } catch { /* no meta */ }
        const count = Number.isInteger(meta.count) ? meta.count : parseWordList(fs.readFileSync(file, 'utf8')).words.length;
        this.index.set(id, { id, name: meta.name || id.toUpperCase(), count, file, defsFile: path.join(this.dir, `${id}.defs.json`) });
      }
    } catch (e) { console.warn('  ! Could not scan dictionaries:', e.message); }
    if (!this.index.size && this.legacyFile && fs.existsSync(this.legacyFile)) {
      const count = parseWordList(fs.readFileSync(this.legacyFile, 'utf8')).words.length;
      this.index.set('legacy', { id: 'legacy', name: 'Word list', count, file: this.legacyFile, defsFile: null });
    }
  }

  /** Default lexicon: newest Collins (csw*) if installed, otherwise ENABLE1, otherwise the first one. */
  get defaultId() {
    const ids = [...this.index.keys()];
    const csw = ids.filter((i) => i.startsWith('csw')).sort().pop();
    return csw || (this.index.has('enable1') ? 'enable1' : ids[0] || null);
  }

  list() {
    return [...this.index.values()].map(({ id, name, count }) => ({ id, name, count })).sort((a, b) => (a.id === this.defaultId ? -1 : b.id === this.defaultId ? 1 : a.name.localeCompare(b.name)));
  }

  has(id) { return this.index.has(id); }
  resolveId(id) { return this.index.has(id) ? id : this.defaultId; }

  /** Dictionary (Set + DAWG) for a lexicon, optionally with house words merged on top. */
  get(id, includeHouse = true) {
    const rid = this.resolveId(id);
    if (!rid) return new Dictionary();
    const key = `${rid}|${includeHouse ? 1 : 0}`;
    let d = this.cache.get(key);
    if (d) return d;
    const info = this.index.get(rid);
    const { words, defs } = parseWordList(fs.readFileSync(info.file, 'utf8'));
    let defsFile = {};
    try { if (info.defsFile && fs.existsSync(info.defsFile)) defsFile = JSON.parse(fs.readFileSync(info.defsFile, 'utf8')); } catch { /* ignore bad defs */ }
    const all = words;
    const definitions = { ...defs, ...defsFile };
    if (includeHouse) for (const [w, def] of this.house) { all.push(w); if (def) definitions[w] = def; }
    d = new Dictionary();
    d.build(all);
    for (const [k, v] of Object.entries(definitions)) d.definitions[k.toUpperCase()] = String(v);
    d.lexiconId = rid; d.houseWords = includeHouse;
    if (this.cache.size >= 4) this.cache.delete(this.cache.keys().next().value);
    this.cache.set(key, d);
    return d;
  }

  // ── import ──
  importText({ name, text, minWords = MIN_WORDS }) {
    const label = String(name || '').trim().slice(0, 40);
    const id = slug(label);
    if (!id) return { error: 'Give the dictionary a name (letters and numbers).' };
    if (id === 'legacy') return { error: 'That name is reserved.' };
    const { words, defs } = parseWordList(text);
    if (words.length < minWords) return { error: `Only ${words.length} valid words found (need at least ${minWords}). Use one word per line, or WORD<tab>definition.` };
    fs.mkdirSync(this.dir, { recursive: true });
    const base = path.join(this.dir, id);
    fs.writeFileSync(`${base}.txt`, words.join('\n') + '\n');
    if (Object.keys(defs).length) fs.writeFileSync(`${base}.defs.json`, JSON.stringify(defs));
    else if (fs.existsSync(`${base}.defs.json`)) fs.rmSync(`${base}.defs.json`);
    fs.writeFileSync(`${base}.meta.json`, JSON.stringify({ name: label, count: words.length }));
    for (const k of [...this.cache.keys()]) if (k.startsWith(`${id}|`)) this.cache.delete(k);
    this.scan();
    return { ok: true, id, name: label, count: words.length, definitions: Object.keys(defs).length };
  }

  // ── house words ──
  loadHouse() {
    this.house.clear();
    try {
      if (!fs.existsSync(this.houseFile)) return;
      const { words, defs } = parseWordList(fs.readFileSync(this.houseFile, 'utf8'));
      for (const w of words) this.house.set(w, defs[w] || '');
    } catch (e) { console.warn('  ! Could not read custom-words.txt:', e.message); }
  }

  listHouse() { return [...this.house].map(([word, definition]) => ({ word, definition })).sort((a, b) => a.word.localeCompare(b.word)); }

  saveHouse() {
    fs.mkdirSync(path.dirname(this.houseFile), { recursive: true });
    const lines = this.listHouse().map(({ word, definition }) => (definition ? `${word}\t${definition.replace(/[\r\n\t]+/g, ' ')}` : word));
    fs.writeFileSync(this.houseFile, lines.join('\n') + (lines.length ? '\n' : ''));
    for (const k of [...this.cache.keys()]) if (k.endsWith('|1')) this.cache.delete(k); // hot reload on next get()
  }

  addHouse(rawWord, definition = '') {
    const w = String(rawWord || '').trim().toUpperCase();
    if (!WORD_RE.test(w)) return { error: 'House words must be 2–15 letters (A–Z).' };
    this.house.set(w, String(definition || '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, 400));
    this.saveHouse();
    return { ok: true, word: w };
  }

  removeHouse(rawWord) {
    const w = String(rawWord || '').trim().toUpperCase();
    if (!this.house.delete(w)) return { error: 'That word is not in the house dictionary.' };
    this.saveHouse();
    return { ok: true, word: w };
  }
}
