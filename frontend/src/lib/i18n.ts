import { useSyncExternalStore, type ReactNode } from 'react'
import english from './locales/en.json'

export type Locale = 'zh' | 'en'
export const LOCALE_KEY = 'cleancut.locale'
let locale: Locale = 'zh'
const listeners = new Set<() => void>()
const catalog: Record<string, string> = english
export const parseLocale = (value: string | null): Locale => value === 'en' ? 'en' : 'zh'
export const getLocale = () => locale

export function setLocale(next: Locale, persist = true) {
  locale = next
  if (typeof document !== 'undefined') document.documentElement.lang = next === 'zh' ? 'zh-CN' : 'en'
  if (persist) { try { localStorage.setItem(LOCALE_KEY, next) } catch { /* Session-only preference. */ } }
  listeners.forEach(listener => listener())
}

export function initializeLocale() {
  try { setLocale(parseLocale(localStorage.getItem(LOCALE_KEY)), false) } catch { setLocale('zh', false) }
}

export function useLocale() {
  return useSyncExternalStore(listener => { listeners.add(listener); return () => { listeners.delete(listener) } }, getLocale, getLocale)
}

const patterns = Object.entries(catalog).filter(([key]) => /\{\d+\}/.test(key)).map(([key, value]) => {
  const indexes: string[] = []
  const source = key.split(/(\{\d+\})/).map(piece => {
    if (/^\{\d+\}$/.test(piece)) { indexes.push(piece); return '(.*?)' }
    return piece.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  }).join('')
  return { pattern: new RegExp(`^${source}$`, 's'), indexes, value }
})

/** Translate only UI labels. Callers pass user content as unchanged interpolation values. */
export function uiText(value: string | number | null | undefined, values: unknown[] = []): string {
  if (value == null) return ''
  const original = String(value)
  let result = original
  if (locale === 'en') {
    result = catalog[original] ?? catalog[original.trim()] ?? original
    if (result === original && !values.length) {
      for (const entry of patterns) {
        const match = original.match(entry.pattern)
        if (match) {
          const substitutions = new Map(entry.indexes.map((key, index) => [key, match[index + 1]]))
          return entry.value.replace(/\{\d+\}/g, key => substitutions.get(key) ?? key)
        }
      }
    }
  }
  // One pass: a document containing "{0}" is content, not another template to expand.
  return result.replace(/\{(\d+)\}/g, (key, index: string) => Number(index) < values.length ? String(values[Number(index)] ?? '') : key)
}

export function uiLabel(value: ReactNode): ReactNode {
  return typeof value === 'string' ? uiText(value) : value
}
