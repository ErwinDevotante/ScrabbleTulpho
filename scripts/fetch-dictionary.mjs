// Install a lexicon into data/dictionaries/.
//   npm run fetch-dictionary                                   → downloads ENABLE1 (public domain)
//   npm run fetch-dictionary -- <url-or-path> --name "CSW24"   → plain list (WORD per line) or Zyzzyva export (WORD<tab>definition)
// Words are sanitised (A–Z, 2–15 letters, deduplicated); definitions, if present, go to <id>.defs.json.
// Collins Scrabble Words is licensed by HarperCollins: obtain your own copy (e.g. from your Zyzzyva install) and point this at it.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DictionaryManager } from '../server/dictionaryManager.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const ni = args.indexOf('--name');
const name = ni >= 0 ? args.splice(ni, 2)[1] : null;
const src = args[0] || 'https://raw.githubusercontent.com/dolph/dictionary/master/enable1.txt';
const label = name || (args[0] ? path.basename(src).replace(/\.[^.]+$/, '') : 'ENABLE1');

const text = /^https?:\/\//.test(src) ? await (await fetch(src)).text() : fs.readFileSync(src, 'utf8');
const mgr = new DictionaryManager({ dir: path.join(ROOT, 'data', 'dictionaries'), houseFile: path.join(ROOT, 'data', 'custom-words.txt') });
const r = mgr.importText({ name: label, text });
if (r.error) { console.error(r.error); process.exit(1); }
console.log(`Installed "${r.name}" (${r.count.toLocaleString()} words${r.definitions ? `, ${r.definitions.toLocaleString()} definitions` : ''}) → data/dictionaries/${r.id}.txt. Restart the server (or import from the lobby, no restart needed).`);
