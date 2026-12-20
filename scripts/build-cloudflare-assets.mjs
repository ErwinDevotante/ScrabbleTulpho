// Build-time asset compiler for Cloudflare Workers Static Assets.
// 1. Compiles data/dictionaries/*.txt into compact flat Uint32Array DAWG binaries in dist/data/dictionaries/
// 2. Shards data/lookup/lookup.json.gz into 2-letter JSON shards in dist/data/lookup/shards/
// 3. Copies data/definitions.json (and optional custom-words.txt) into dist/data/

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { Dictionary } from '../server/dictionaryTrie.js';
import { DAWG_MAGIC, DAWG_VERSION, parseWordList } from '../worker/flatDawg.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const DATA = path.join(ROOT, 'data');
const DIST_DATA = path.join(ROOT, 'dist', 'data');

function serializeFlatDawg(dict) {
  // BFS/DFS assign flat offsets to each reachable DAWG node
  const order = [];
  const offsets = new Map();
  let cursor = 4; // 4-uint32 header

  const visit = (node) => {
    if (offsets.has(node.id)) return;
    const keys = Object.keys(node.c).sort();
    offsets.set(node.id, cursor);
    order.push({ node, keys });
    cursor += 1 + keys.length;
    for (const k of keys) visit(node.c[k]);
  };
  visit(dict.root);

  const u32 = new Uint32Array(cursor);
  u32[0] = DAWG_MAGIC;
  u32[1] = DAWG_VERSION;
  u32[2] = dict.size;
  u32[3] = offsets.get(dict.root.id);

  for (const { node, keys } of order) {
    const off = offsets.get(node.id);
    u32[off] = (node.e ? 0x80000000 : 0) | keys.length;
    for (let i = 0; i < keys.length; i++) {
      const ch = keys[i].charCodeAt(0) - 65;
      const childOff = offsets.get(node.c[keys[i]].id);
      u32[off + 1 + i] = ((ch & 0x1f) << 27) | (childOff & 0x07ffffff);
    }
  }
  return Buffer.from(u32.buffer, u32.byteOffset, u32.byteLength);
}

function buildDictionaries() {
  const srcDir = path.join(DATA, 'dictionaries');
  const outDir = path.join(DIST_DATA, 'dictionaries');
  fs.mkdirSync(outDir, { recursive: true });

  const manifest = [];
  const files = fs.existsSync(srcDir) ? fs.readdirSync(srcDir).sort() : [];
  for (const f of files) {
    const m = f.match(/^([a-z0-9-]+)\.txt$/);
    if (!m) continue;
    const id = m[1];
    const t0 = Date.now();
    const { words, defs } = parseWordList(fs.readFileSync(path.join(srcDir, f), 'utf8'));
    let meta = {};
    try {
      meta = JSON.parse(fs.readFileSync(path.join(srcDir, `${id}.meta.json`), 'utf8'));
    } catch { /* no meta */ }
    let defsFile = {};
    try {
      const dp = path.join(srcDir, `${id}.defs.json`);
      if (fs.existsSync(dp)) defsFile = JSON.parse(fs.readFileSync(dp, 'utf8'));
    } catch { /* ignore */ }

    const dict = new Dictionary();
    dict.build(words);
    const bin = serializeFlatDawg(dict);
    fs.writeFileSync(path.join(outDir, `${id}.dawg.bin`), bin);

    const mergedDefs = { ...defs, ...defsFile };
    const hasDefs = Object.keys(mergedDefs).length > 0;
    if (hasDefs) {
      fs.writeFileSync(path.join(outDir, `${id}.defs.json`), JSON.stringify(mergedDefs));
    }

    const name = meta.name || id.toUpperCase();
    manifest.push({ id, name, count: words.length, hasDefs });
    console.log(`  [cf-assets] ${id}.dawg.bin: ${words.length.toLocaleString()} words, ${(bin.length / 1024).toFixed(0)} KB (${Date.now() - t0} ms)`);
  }

  fs.writeFileSync(path.join(outDir, 'manifest.json'), JSON.stringify(manifest));
}

function buildLookupShards() {
  const gzPath = path.join(DATA, 'lookup', 'lookup.json.gz');
  if (!fs.existsSync(gzPath)) {
    console.warn('  [cf-assets] lookup.json.gz not found — skipping lookup shards.');
    return;
  }
  const t0 = Date.now();
  const raw = JSON.parse(zlib.gunzipSync(fs.readFileSync(gzPath)).toString('utf8'));
  const outDir = path.join(DIST_DATA, 'lookup', 'shards');
  fs.mkdirSync(outDir, { recursive: true });

  const buckets = new Map();
  const getBucket = (key) => {
    let b = buckets.get(key);
    if (!b) {
      b = { index: {}, synsets: {}, pron: {} };
      buckets.set(key, b);
    }
    return b;
  };

  for (const [word, entries] of Object.entries(raw.index || {})) {
    const key = word.length >= 2 ? word.slice(0, 2) : word;
    if (!/^[a-z]{1,2}$/.test(key)) continue;
    const b = getBucket(key);
    b.index[word] = entries;
    for (const [, ids] of entries) {
      for (const id of ids) {
        if (!(id in b.synsets) && raw.synsets[id]) {
          b.synsets[id] = raw.synsets[id];
        }
      }
    }
  }

  for (const [word, pron] of Object.entries(raw.pron || {})) {
    const key = word.length >= 2 ? word.slice(0, 2) : word;
    if (!/^[a-z]{1,2}$/.test(key)) continue;
    const b = getBucket(key);
    b.pron[word] = pron;
  }

  let totalBytes = 0;
  for (const [key, data] of buckets) {
    const json = JSON.stringify(data);
    totalBytes += Buffer.byteLength(json);
    fs.writeFileSync(path.join(outDir, `${key}.json`), json);
  }
  console.log(`  [cf-assets] lookup shards: ${buckets.size} files, ${(totalBytes / 1024 / 1024).toFixed(2)} MB total (${Date.now() - t0} ms)`);
}

function copyExtras() {
  fs.mkdirSync(DIST_DATA, { recursive: true });
  const defsPath = path.join(DATA, 'definitions.json');
  if (fs.existsSync(defsPath)) {
    fs.copyFileSync(defsPath, path.join(DIST_DATA, 'definitions.json'));
  }
  const housePath = path.join(DATA, 'custom-words.txt');
  if (fs.existsSync(housePath)) {
    fs.copyFileSync(housePath, path.join(DIST_DATA, 'custom-words.txt'));
  }
}

buildDictionaries();
buildLookupShards();
copyExtras();
