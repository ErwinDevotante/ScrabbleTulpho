// Shared theme helper (host drawer + phone menu). Persisted locally; 'dark' is the legacy id for Midnight.
export const THEMES = [['wood', 'Tabletop Wood'], ['midnight', 'Midnight Modern'], ['contrast', 'High-Contrast Classic']];
export function getTheme() {
  try { const t = localStorage.getItem('scrabble.theme'); return t === 'dark' ? 'midnight' : THEMES.some(([id]) => id === t) ? t : 'wood'; } catch { return 'wood'; }
}
export function applyTheme(t) {
  document.documentElement.dataset.theme = t;
  try { localStorage.setItem('scrabble.theme', t); } catch { /* private mode */ }
}
