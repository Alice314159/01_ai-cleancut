export const THEMES = [
  { id: 'light', label: '明亮 · 清爽白' },
  { id: 'paper', label: '暖纸 · 米杏色' },
  { id: 'mint', label: '薄荷 · 浅青绿' },
  { id: 'sand', label: '护眼 · 柔和米黄' },
  { id: 'sage', label: '护眼 · 豆沙绿' },
  { id: 'dark', label: '夜间 · 深蓝灰' },
  { id: 'system', label: '跟随系统' },
] as const
export type ThemePreference = typeof THEMES[number]['id']
export const THEME_KEY = 'cleancut.theme'

export function parseTheme(value: string | null): ThemePreference {
  return THEMES.some(theme => theme.id === value) ? value as ThemePreference : 'light'
}

export function readTheme(): ThemePreference {
  try { return parseTheme(window.localStorage.getItem(THEME_KEY)) } catch { return 'light' }
}

export function resolveTheme(preference: ThemePreference, dark: boolean) {
  return preference === 'system' ? dark ? 'dark' : 'light' : preference
}

export function applyTheme(preference: ThemePreference) {
  const dark = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-color-scheme: dark)').matches
  document.documentElement.dataset.theme = resolveTheme(preference, dark)
}

export function saveTheme(preference: ThemePreference) {
  applyTheme(preference)
  try { window.localStorage.setItem(THEME_KEY, preference) } catch { /* Still switch for this visit. */ }
}
