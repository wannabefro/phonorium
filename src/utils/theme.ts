export type ThemeMode = 'light' | 'dark';

const STORAGE_KEY = 'phonorium-theme';

export function getInitialTheme(): ThemeMode {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved === 'light' || saved === 'dark') return saved;
  } catch {
    // ignore storage errors
  }
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

export function applyTheme(theme: ThemeMode): void {
  document.documentElement.dataset.theme = theme;
  try {
    localStorage.setItem(STORAGE_KEY, theme);
  } catch {
    // ignore storage errors
  }
  window.dispatchEvent(new CustomEvent('phonorium:theme', { detail: theme }));
}

export function toggleTheme(): ThemeMode {
  const current = (document.documentElement.dataset.theme as ThemeMode | undefined) ?? getInitialTheme();
  const next: ThemeMode = current === 'dark' ? 'light' : 'dark';
  applyTheme(next);
  return next;
}

export function initTheme(): ThemeMode {
  const theme = getInitialTheme();
  document.documentElement.dataset.theme = theme;
  return theme;
}
