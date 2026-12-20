// Offline dictionary: in-memory Set for O(1) validation + a minimized DAWG
// (compressed trie: shared prefixes AND shared suffixes) for move generation.
//
// DAWG built with Daciuk's incremental algorithm over sorted input — never builds the
// full uncompressed trie, so ENABLE1 (~173k words) fits in a few MB.

import fs from 'node:fs';

class Node {
  constructor(id) { this.id = id; this.e = false; this.c = Object.create(null); }
}

export class Dictionary {
  constructor() {
    this.words = new Set();
    this.sorted = [];
    this.root = null;
    this.nodeCount = 0;
    this.definitions = {};
  }

  loadFile(path) {
    const text = fs.existsSync(path) ? fs.readFileSync(path, 'utf8') : '';
    const list = [];
    for (const raw of text.split(/\r?\n/)) {
      const w = raw.trim().toUpperCase();
      if (/^[A-Z]{1,15}$/.test(w)) list.push(w);
    }
    this.build(list);
    return this;
  }

  loadDefinitions(path) {
    try {
      if (fs.existsSync(path)) {
        const obj = JSON.parse(fs.readFileSync(path, 'utf8'));
        for (const [k, v] of Object.entries(obj)) this.definitions[k.toUpperCase()] = String(v);
      }
    } catch (e) {
      console.warn('  ! Could not parse definitions.json:', e.message);
    }
    return this;
  }

  build(list) {
    const sorted = [...new Set(list)].sort();
    this.words = new Set(sorted);
    this.sorted = sorted;
    let nextId = 0;
    const root = new Node(nextId++);
    const register = new Map();
    const unchecked = []; // [parent, letter, child]
    let prev = '';
    const signature = (n) => {
      let s = n.e ? '1' : '0';
      for (const k of Object.keys(n.c).sort()) s += k + n.c[k].id;
      return s;
    };
    const minimize = (downTo) => {
      for (let i = unchecked.length - 1; i >= downTo; i--) {
        const [parent, letter, child] = unchecked[i];
        const sig = signature(child);
        const ex = register.get(sig);
        if (ex) parent.c[letter] = ex;
        else register.set(sig, child);
        unchecked.pop();
      }
    };
    for (const word of sorted) {
      let common = 0;
      while (common < word.length && common < prev.length && word[common] === prev[common]) common++;
      minimize(common);
      let node = unchecked.length ? unchecked[unchecked.length - 1][2] : root;
      for (let i = common; i < word.length; i++) {
        const next = new Node(nextId++);
        node.c[word[i]] = next;
        unchecked.push([node, word[i], next]);
        node = next;
      }
      node.e = true;
      prev = word;
    }
    minimize(0);
    this.root = root;
    this.nodeCount = register.size + 1;
  }

  has(word) { return this.words.has(String(word).toUpperCase()); }
  get size() { return this.words.size; }

  /** Walk the DAWG; returns node or null. */
  node(prefix) {
    let n = this.root;
    for (const ch of prefix) { n = n && n.c[ch]; if (!n) return null; }
    return n;
  }

  /** Up to `limit` playable words starting with `prefix` (binary search over the sorted list). */
  suggest(prefix, limit = 8) {
    const p = String(prefix).toUpperCase();
    if (!/^[A-Z]{1,15}$/.test(p)) return [];
    let lo = 0, hi = this.sorted.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (this.sorted[mid] < p) lo = mid + 1; else hi = mid; }
    const out = [];
    for (let i = lo; i < this.sorted.length && out.length < limit && this.sorted[i].startsWith(p); i++) out.push(this.sorted[i]);
    return out;
  }

  define(word) { return this.definitions[String(word).toUpperCase()] || null; }
}
