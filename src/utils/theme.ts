export type ColorSchemePreference = 'system' | 'light' | 'dark';

const STORAGE_KEY = 'color-scheme';
const LIGHT_THEME_COLOR = '#FFFFFF';
const DARK_THEME_COLOR = '#141416';

export function getStoredColorScheme(): ColorSchemePreference {
  try {
    const val = localStorage.getItem(STORAGE_KEY);
    if (val === 'light' || val === 'dark') return val;
  } catch {
    // Ignore storage denial
  }
  return 'system';
}

export function getSystemDarkMatch(): boolean {
  return window.matchMedia('(prefers-color-scheme: dark)').matches;
}

export function resolveEffectiveTheme(
  pref: ColorSchemePreference,
  systemDark: boolean,
): 'light' | 'dark' {
  if (pref === 'light') return 'light';
  if (pref === 'dark') return 'dark';
  return systemDark ? 'dark' : 'light';
}

export function syncThemeColorMeta(pref: ColorSchemePreference): void {
  const metas = document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]');
  for (const meta of metas) {
    if (pref === 'light') {
      meta.content = LIGHT_THEME_COLOR;
    } else if (pref === 'dark') {
      meta.content = DARK_THEME_COLOR;
    } else {
      const media = meta.getAttribute('media') || '';
      meta.content = media.includes('dark') ? DARK_THEME_COLOR : LIGHT_THEME_COLOR;
    }
  }
}

export function applyColorSchemePreference(pref: ColorSchemePreference): void {
  const meta = document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]');
  if (meta) {
    meta.content = pref === 'system' ? 'light dark' : pref;
  }
  syncThemeColorMeta(pref);
  try {
    if (pref === 'system') {
      localStorage.removeItem(STORAGE_KEY);
    } else {
      localStorage.setItem(STORAGE_KEY, pref);
    }
  } catch {
    // Ignore storage denial
  }
}
