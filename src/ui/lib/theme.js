// Theme: light, dark or matrix, remembered in this browser.

export const THEMES = ['light', 'dark', 'matrix'];
const KEY = 'drxdesk.theme';

export function readTheme() {
  try {
    const t = localStorage.getItem(KEY);
    return THEMES.includes(t) ? t : 'dark';
  } catch {
    return 'dark';
  }
}

export function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  try {
    localStorage.setItem(KEY, theme);
  } catch {
    // storage blocked: the theme lasts for this page only
  }
}
