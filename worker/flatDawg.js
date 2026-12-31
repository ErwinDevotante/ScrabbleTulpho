// Compact flat Uint32Array DAWG reader + sorted-list dictionary for Cloudflare Workers.
// Zero-parse loading (<1 ms CPU, ~0.7 MB RAM for 168k-word ENABLE1) + house-word overlay.

export const DAWG_MAGIC = 0x44415747; // "DAWG"
export const DAWG_VERSION = 1;
export const WORD_RE = /^[A-Za-z]{2,15}$/;
export const MIN_WORDS = 1000;

export function slug(name) {
  return String(name || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
}

/** Parse a plain word list or Zyzzyva/Collins export (WORD<tab/space>definition). */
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

/**
 * Binary DAWG layout (Uint32Array):
 *   Header (4 uint32s): [DAWG_MAGIC, DAWG_VERSION, wordCount, rootOffset]
 *   Node at index `off`:
 *     u32[off]         = (isEndOfWord ? 0x80000000 : 0) | edgeCount
 *     u32[off + 1 + i] = ((letterCode & 0x1f) << 27) | (childOffset & 0x07ffffff)
 *   Edges are sorted ascending by letterCode (0='A' .. 25='Z').
 */
export class FlatDictionary {
  constructor(buffer, { definitions = {}, houseWords = null, lexiconId = null } = {}) {
    this.isFlat = true;
    this.u32 = buffer instanceof Uint32Array ? buffer : new Uint32Array(buffer);
    if (this.u32.length < 4 || this.u32[0] !== DAWG_MAGIC || this.u32[1] !== DAWG_VERSION) {
      throw new Error('Invalid flat DAWG binary');
    }
    this.baseCount = this.u32[2];
    this.rootOffset = this.u32[3];
    this.root = this.rootOffset; // truthy sentinel for botAI.js
    this.definitions = definitions || {};
    this.house = houseWords instanceof Map ? houseWords : null;
    this.lexiconId = lexiconId;
    this.houseWords = !!this.house;
  }

  get size() {
    return this.baseCount + (this.house ? this.house.size : 0);
  }

  _hasBase(w) {
    let off = this.rootOffset;
    const u32 = this.u32;
    for (let i = 0; i < w.length; i++) {
      const target = w.charCodeAt(i) - 65;
      if (target < 0 || target > 25) return false;
      const count = u32[off] & 0x7fffffff;
      // Binary search sorted edges
      let lo = 0;
      let hi = count - 1;
      let next = -1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        const entry = u32[off + 1 + mid];
        const ch = entry >>> 27;
        if (ch === target) {
          next = entry & 0x07ffffff;
          break;
        }
        if (ch < target) lo = mid + 1;
        else hi = mid - 1;
      }
      if (next < 0) return false;
      off = next;
    }
    return (u32[off] & 0x80000000) !== 0;
  }

  has(word) {
    const w = String(word).toUpperCase();
    if (this.house && this.house.has(w)) return true;
    return this._hasBase(w);
  }

  isEnd(off) {
    return (this.u32[off] & 0x80000000) !== 0;
  }

  child(off, letterCode) {
    const u32 = this.u32;
    const count = u32[off] & 0x7fffffff;
    let lo = 0;
    let hi = count - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const entry = u32[off + 1 + mid];
      const ch = entry >>> 27;
      if (ch === letterCode) return entry & 0x07ffffff;
      if (ch < letterCode) lo = mid + 1;
      else hi = mid - 1;
    }
    return -1;
  }

  suggest(prefix, limit = 8) {
    const p = String(prefix).toUpperCase();
    if (!/^[A-Z]{1,15}$/.test(p)) return [];
    const out = [];
    const seen = new Set();

    // Walk to prefix node in flat DAWG
    let off = this.rootOffset;
    let ok = true;
    for (let i = 0; i < p.length; i++) {
      const next = this.child(off, p.charCodeAt(i) - 65);
      if (next < 0) {
        ok = false;
        break;
      }
      off = next;
    }

    if (ok) {
      const u32 = this.u32;
      const dfs = (nodeOff, word) => {
        if (out.length >= limit) return;
        if ((u32[nodeOff] & 0x80000000) !== 0) {
          seen.add(word);
          out.push(word);
          if (out.length >= limit) return;
        }
        const count = u32[nodeOff] & 0x7fffffff;
        for (let i = 0; i < count && out.length < limit; i++) {
          const entry = u32[nodeOff + 1 + i];
          const ch = String.fromCharCode(65 + (entry >>> 27));
          dfs(entry & 0x07ffffff, word + ch);
        }
      };
      dfs(off, p);
    }

    if (this.house && this.house.size) {
      for (const w of this.house.keys()) {
        if (w.startsWith(p) && !seen.has(w)) {
          seen.add(w);
          out.push(w);
        }
      }
      out.sort();
      if (out.length > limit) out.length = limit;
    }
    return out;
  }

  define(word) {
    const w = String(word).toUpperCase();
    return (this.house && this.house.get(w)) || this.definitions[w] || null;
  }
}

/**
 * Build the flat DAWG straight from a sorted, de-duplicated A–Z word list (Daciuk's incremental algorithm: only minimized
 * nodes are kept, so ~280k words fit comfortably in a Durable Object). -> Uint32Array
 */
export function buildFlatDawg(words) {
  const make = () => ({ e: false, k: [], n: [], off: 0 });
  const root = make();
  const register = new Map();
  let nextId = 1;
  const path = [root]; // nodes along the previous word
  let prev = '';
  const freeze = (depth) => {
    for (let i = path.length - 1; i > depth; i--) {
      const node = path[i];
      let sig = node.e ? '1' : '0';
      for (let j = 0; j < node.k.length; j++) sig += `|${node.k[j]},${node.n[j].id}`;
      const same = register.get(sig);
      if (same) path[i - 1].n[path[i - 1].n.length - 1] = same;
      else { node.id = nextId++; register.set(sig, node); }
    }
    path.length = depth + 1;
  };
  for (const w of words) {
    let p = 0;
    while (p < w.length && p < prev.length && w[p] === prev[p]) p++;
    freeze(p);
    for (let i = p; i < w.length; i++) {
      const node = make();
      path[i].k.push(w.charCodeAt(i) - 65);
      path[i].n.push(node);
      path.push(node);
    }
    path[w.length].e = true;
    prev = w;
  }
  freeze(0);

  const nodes = [root, ...register.values()];
  let cursor = 4;
  for (const n of nodes) { n.off = cursor; cursor += 1 + n.k.length; }
  const u32 = new Uint32Array(cursor);
  u32.set([DAWG_MAGIC, DAWG_VERSION, words.length, root.off]);
  for (const n of nodes) {
    u32[n.off] = (n.e ? 0x80000000 : 0) | n.k.length;
    for (let i = 0; i < n.k.length; i++) u32[n.off + 1 + i] = (n.k[i] << 27) | n.n[i].off;
  }
  return u32;
}

/** Group definitions by the word's first two letters, so a lookup only ever loads one small shard. */
export function shardDefs(defs) {
  const out = new Map();
  for (const [w, d] of Object.entries(defs)) {
    const k = w.slice(0, 2);
    if (!out.has(k)) out.set(k, {});
    out.get(k)[w] = d;
  }
  return out;
}

/**
 * Lightweight sorted-list dictionary used as the empty fallback when no dictionary could be loaded.
 */
export class SortedDictionary {
  constructor(sortedWords, { definitions = {}, houseWords = null, lexiconId = null } = {}) {
    this.sorted = sortedWords;
    this.definitions = definitions || {};
    this.house = houseWords instanceof Map ? houseWords : null;
    this.lexiconId = lexiconId;
    this.houseWords = !!this.house;
    this.root = null; // Lazy trie built only if a bot plays against this custom dict
    this.isFlat = false;
  }

  get size() {
    return this.sorted.length + (this.house ? this.house.size : 0);
  }

  has(word) {
    const w = String(word).toUpperCase();
    if (this.house && this.house.has(w)) return true;
    const arr = this.sorted;
    let lo = 0;
    let hi = arr.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const cur = arr[mid];
      if (cur === w) return true;
      if (cur < w) lo = mid + 1;
      else hi = mid - 1;
    }
    return false;
  }

  suggest(prefix, limit = 8) {
    const p = String(prefix).toUpperCase();
    if (!/^[A-Z]{1,15}$/.test(p)) return [];
    const arr = this.sorted;
    let lo = 0;
    let hi = arr.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (arr[mid] < p) lo = mid + 1;
      else hi = mid;
    }
    const out = [];
    const seen = new Set();
    for (let i = lo; i < arr.length && out.length < limit && arr[i].startsWith(p); i++) {
      seen.add(arr[i]);
      out.push(arr[i]);
    }
    if (this.house && this.house.size) {
      for (const w of this.house.keys()) {
        if (w.startsWith(p) && !seen.has(w)) {
          seen.add(w);
          out.push(w);
        }
      }
      out.sort();
      if (out.length > limit) out.length = limit;
    }
    return out;
  }

  define(word) {
    const w = String(word).toUpperCase();
    return (this.house && this.house.get(w)) || this.definitions[w] || null;
  }
}
