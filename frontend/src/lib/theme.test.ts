import { afterEach, describe, expect, it, vi } from 'vitest'
import css from '../styles/tokens.css?raw'
import { applyTheme, parseTheme, readTheme, resolveTheme, saveTheme, THEME_KEY } from './theme'

afterEach(() => vi.unstubAllGlobals())

describe('appearance preferences', () => {
  it('defaults to a light theme, including invalid stored values', () => {
    expect(parseTheme(null)).toBe('light')
    expect(parseTheme('obsolete-theme')).toBe('light')
    expect(resolveTheme('light', true)).toBe('light')
    expect(resolveTheme('system', true)).toBe('dark')
    expect(resolveTheme('system', false)).toBe('light')
  })

  it('remembers a selected skin and applies system changes without overwriting the preference', () => {
    const values = new Map<string, string>()
    let dark = false
    const dataset: Record<string, string> = {}
    vi.stubGlobal('document', { documentElement: { dataset } })
    vi.stubGlobal('window', { localStorage: { getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value) }, matchMedia: () => ({ matches: dark }) })
    saveTheme('paper')
    expect(readTheme()).toBe('paper')
    expect(dataset.theme).toBe('paper')
    saveTheme('system'); dark = true; applyTheme(readTheme())
    expect(dataset.theme).toBe('dark')
    expect(values.get(THEME_KEY)).toBe('system')
    dark = false; applyTheme(readTheme())
    expect(dataset.theme).toBe('light')
  })

  it('still switches when browser storage is unavailable', () => {
    const dataset: Record<string, string> = {}
    vi.stubGlobal('document', { documentElement: { dataset } })
    vi.stubGlobal('window', { get localStorage() { throw Error('blocked') } })
    expect(readTheme()).toBe('light')
    expect(() => saveTheme('mint')).not.toThrow()
    expect(dataset.theme).toBe('mint')
  })
})

function luminance(hex: string) {
  const channels = [1, 3, 5].map(index => parseInt(hex.slice(index, index + 2), 16) / 255)
    .map(value => value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4)
  return channels[0] * .2126 + channels[1] * .7152 + channels[2] * .0722
}
function contrast(a: string, b: string) {
  const [low, high] = [luminance(a), luminance(b)].sort((x, y) => x - y)
  return (high + .05) / (low + .05)
}

describe('theme readability', () => {
  const blocks = [...css.matchAll(/:root(?:\[data-theme='(\w+)'\])?\s*\{([^}]+)\}/g)]
  const parse = (block: string) => Object.fromEntries([...block.matchAll(/--([\w-]+):\s*(#[a-f0-9]{6})/g)].map(match => [match[1], match[2]]))
  const defaults = parse(blocks[0][2])
  it.each(['light', 'paper', 'mint', 'sand', 'sage', 'dark'])('%s keeps body text and primary buttons readable', theme => {
    const overrides = blocks.find(block => block[1] === theme)
    const palette = { ...defaults, ...parse(overrides?.[2] ?? '') }
    for (const background of ['ink', 'surface', 'surface-2', 'primary-dim']) {
      for (const foreground of ['text', 'text-dim', 'text-faint']) {
        expect(contrast(palette[foreground], palette[background]), `${theme}: ${foreground}/${background}`).toBeGreaterThanOrEqual(4.5)
      }
    }
    expect(contrast(palette['primary-ink'], palette.primary)).toBeGreaterThanOrEqual(4.5)
    expect(contrast(palette['primary-ink'], palette['primary-hover'])).toBeGreaterThanOrEqual(4.5)
  })
})
