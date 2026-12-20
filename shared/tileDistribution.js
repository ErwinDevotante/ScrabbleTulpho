// Standard 100-tile English distribution. '?' = blank.
export const DISTRIBUTION = {
  '?': { count: 2, value: 0 },
  E: { count: 12, value: 1 }, A: { count: 9, value: 1 }, I: { count: 9, value: 1 },
  O: { count: 8, value: 1 }, N: { count: 6, value: 1 }, R: { count: 6, value: 1 },
  T: { count: 6, value: 1 }, L: { count: 4, value: 1 }, S: { count: 4, value: 1 },
  U: { count: 4, value: 1 },
  D: { count: 4, value: 2 }, G: { count: 3, value: 2 },
  B: { count: 2, value: 3 }, C: { count: 2, value: 3 }, M: { count: 2, value: 3 }, P: { count: 2, value: 3 },
  F: { count: 2, value: 4 }, H: { count: 2, value: 4 }, V: { count: 2, value: 4 }, W: { count: 2, value: 4 },
  Y: { count: 2, value: 4 },
  K: { count: 1, value: 5 },
  J: { count: 1, value: 8 }, X: { count: 1, value: 8 },
  Q: { count: 1, value: 10 }, Z: { count: 1, value: 10 },
};

export const LETTER_VALUES = Object.fromEntries(
  Object.entries(DISTRIBUTION).map(([k, v]) => [k, v.value])
);

export const TOTAL_TILES = Object.values(DISTRIBUTION).reduce((s, d) => s + d.count, 0); // 100

/** Unbiased random int in [0, n) — uses crypto when available. */
export function randomInt(n) {
  const g = globalThis.crypto;
  if (g && g.getRandomValues) {
    const buf = new Uint32Array(1);
    const limit = Math.floor(0x100000000 / n) * n;
    let x;
    do { g.getRandomValues(buf); x = buf[0]; } while (x >= limit);
    return x % n;
  }
  return Math.floor(Math.random() * n);
}

export function shuffle(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

/** Fresh shuffled bag of tile objects: { id, letter, value } (letter '?' for blanks). */
export function createBag() {
  const bag = [];
  let n = 0;
  for (const [letter, { count, value }] of Object.entries(DISTRIBUTION)) {
    for (let i = 0; i < count; i++) bag.push({ id: `t${n++}`, letter, value });
  }
  return shuffle(bag);
}

export function rackValue(rack) {
  return rack.reduce((s, t) => s + (t.value || 0), 0);
}
