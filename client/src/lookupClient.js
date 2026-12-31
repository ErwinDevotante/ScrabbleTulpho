// Word lookup client (/api/lookup on the game's own Worker).
const cache = new Map();
let room = '';
/** Lookups use the room's active lexicon for the 'valid?' flag and definition fallback. */
let version = '';
export function setLookupRoom(state) {
  const code = state?.roomCode || '';
  // a new dictionary or house word changes which words are valid, so cached answers must go
  const v = `${code}|${state?.dictionaryName}|${state?.houseCount}|${state?.settings?.houseWords}`;
  if (v !== version) { version = v; room = code; cache.clear(); }
}

/** @returns {Promise<{word,valid,status,entries,pronunciation,inflectionOf,source,suggestions?}>} */
export function fetchLookup(word) {
  const key = String(word || '').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 30);
  if (!key) return Promise.reject(new Error('empty'));
  if (cache.has(key)) return cache.get(key);
  const p = fetch(`/api/lookup?word=${encodeURIComponent(key)}${room ? `&room=${encodeURIComponent(room)}` : ''}`)
    .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
    .catch((e) => { cache.delete(key); throw e; });
  cache.set(key, p);
  if (cache.size > 300) cache.delete(cache.keys().next().value);
  return p;
}
