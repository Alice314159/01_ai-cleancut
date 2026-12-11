import { uiLabel, uiText, useLocale } from "../lib/i18n"
import { useEffect, useState } from 'react'
import { applyTheme, parseTheme, readTheme, saveTheme, THEMES, THEME_KEY } from '../lib/theme'
import { LOCALE_KEY, parseLocale, setLocale } from '../lib/i18n'

export function ThemeSwitcher() {
  const locale = useLocale()
  const [theme, setTheme] = useState(readTheme)
  useEffect(() => {
    applyTheme(theme)
    const media = typeof window.matchMedia === 'function' ? window.matchMedia('(prefers-color-scheme: dark)') : null
    const followSystem = () => { if (theme === 'system') applyTheme(theme) }
    const sync = (event: StorageEvent) => {
      if (event.key === THEME_KEY || event.key === null) setTheme(parseTheme(event.newValue))
      if (event.key === LOCALE_KEY || event.key === null) setLocale(parseLocale(event.newValue), false)
    }
    media?.addEventListener('change', followSystem)
    window.addEventListener('storage', sync)
    return () => { media?.removeEventListener('change', followSystem); window.removeEventListener('storage', sync) }
  }, [theme])
  return <div className="settings-preferences"><label className="theme-switcher language-switcher">
    <span>{uiText('界面语言')}</span>
    <select aria-label={uiText('界面语言')} value={locale} onChange={event => setLocale(parseLocale(event.target.value))}>
      <option value="zh">简体中文</option><option value="en">English</option>
    </select>
  </label><label className="theme-switcher">
    <span className="theme-switcher__swatch" aria-hidden="true"/>
    <span>{uiText("外观")}</span>
    <select aria-label={uiText("界面皮肤")} value={theme} onChange={event => {
      const next = parseTheme(event.target.value)
      saveTheme(next); setTheme(next)
    }}>{THEMES.map(item => <option key={item.id} value={item.id}>{uiLabel(item.label)}</option>)}</select>
  </label></div>
}
