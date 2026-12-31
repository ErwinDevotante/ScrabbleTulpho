// Shared theme helper (host controls + phone settings), remembered per device.
const KEY = 'scrabble.look';
export const THEMES = [['baize', 'Baize'], ['wood', 'Walnut'], ['midnight', 'Midnight'], ['contrast', 'High contrast']];
export function getTheme() {
  try { const t = localStorage.getItem(KEY); return THEMES.some(([id]) => id === t) ? t : 'baize'; } catch { return 'baize'; }
}
export function applyTheme(t) {
  document.documentElement.dataset.theme = t;
  document.querySelector('meta[name=theme-color]')?.setAttribute('content', getComputedStyle(document.documentElement).getPropertyValue('--panel').trim());
  try { localStorage.setItem(KEY, t); } catch { /* private mode */ }
}
