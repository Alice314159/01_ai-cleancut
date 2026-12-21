import { afterEach, describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { AppShell } from '../components/AppShell'
import { SettingsPage } from '../pages/SettingsPage'
import { VoiceTaskProgress, voiceTime } from '../components/VoiceTaskProgress'
import { VoiceVerificationPanel } from '../components/VoiceCandidateReview'
import { TranscriptionProgress } from '../components/TranscriptionProgress'
import { getLocale, initializeLocale, LOCALE_KEY, parseLocale, setLocale, uiText } from './i18n'
import { dur } from './format'
import { THEMES } from './theme'
import english from './locales/en.json'

afterEach(() => { setLocale('zh', false); vi.unstubAllGlobals(); vi.useRealTimers() })

describe('interface language', () => {
  it('defaults to Chinese and restores the saved preference', () => {
    const values = new Map<string, string>()
    vi.stubGlobal('localStorage', { getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value) })
    const root = { lang: '' }
    vi.stubGlobal('document', { documentElement: root })
    expect(parseLocale('unsupported')).toBe('zh')
    initializeLocale()
    expect(getLocale()).toBe('zh')
    setLocale('en')
    expect(values.get(LOCALE_KEY)).toBe('en')
    expect(root.lang).toBe('en')
    setLocale('zh', false)
    initializeLocale()
    expect(getLocale()).toBe('en')
    setLocale('zh')
    expect(root.lang).toBe('zh-CN')
  })

  it('can switch when persistent storage is blocked', () => {
    vi.stubGlobal('localStorage', { getItem() { throw Error('blocked') }, setItem() { throw Error('blocked') } })
    expect(() => initializeLocale()).not.toThrow()
    expect(getLocale()).toBe('zh')
    expect(() => setLocale('en')).not.toThrow()
    expect(uiText('工作台')).toBe('Workspace')
  })

  it('preserves user text and placeholder-like content verbatim', () => {
    setLocale('en', false)
    const script = '工作台 {1} <script>文稿</script>'
    expect(uiText('已加载「{0}」，可以继续编辑文稿。', [script])).toContain(script)
    expect(uiText('unknown {0}', [script])).toBe(`unknown ${script}`)
    expect(uiText('unmapped error')).toBe('unmapped error')
  })

  it('translates stored dynamic notices again when switching languages', () => {
    const notice = '已读取 我的文稿.txt · 345 字符，请检查后再生成。'
    setLocale('en', false)
    expect(uiText(notice)).toBe('Loaded 我的文稿.txt · 345 characters. Review before generating.')
    setLocale('zh', false)
    expect(uiText(notice)).toBe(notice)
  })

  it('keeps all translation placeholders and has English labels for every skin', () => {
    const placeholders = (value: string) => [...new Set(value.match(/\{\d+\}/g) ?? [])].sort()
    for (const [source, target] of Object.entries(english)) {
      expect(placeholders(target), source).toEqual(placeholders(source))
    }
    setLocale('en', false)
    for (const theme of THEMES) expect(uiText(theme.label)).not.toMatch(/[\u4e00-\u9fff]/)
  })

  it('renders both navigation layouts in the selected language and links to settings', () => {
    setLocale('en', false)
    const html = renderToStaticMarkup(<AppShell route="sessions" sessionId={null} onNavigate={() => {}} strip={null}>我的文稿</AppShell>)
    expect(html).toContain('Workspace')
    expect(html.match(/href="#settings"/g)).toHaveLength(2)
    expect(html).toContain('我的文稿')
    expect(html.replaceAll('我的文稿', '')).not.toMatch(/[\u4e00-\u9fff]/)
  })

  it('offers language and skin choices on the settings page in the selected language', () => {
    setLocale('en', false)
    const html = renderToStaticMarkup(<SettingsPage/>)
    expect(html).toContain('Color theme')
    expect(html).toContain('Comfort · Sage green')
    expect(html).toContain('<option value="en" selected="">English</option>')
    // The native language name remains recognizable in either locale.
    expect(html.replaceAll('简体中文', '')).not.toMatch(/[\u4e00-\u9fff]/)
  })

  it('translates active generation and time units without echoing script text into the progress card', () => {
    setLocale('en', false)
    // Freeze the clock: elapsed time adds the milliseconds spent rendering and is rounded up,
    // so a slow machine turned "10 sec" into "11 sec" and failed this test now and then.
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'))
    expect(voiceTime(75)).toBe('1 min 15 sec')
    expect(voiceTime(3720)).toBe('1 hr 2 min')
    expect(dur(65000)).toBe('1 min 05 sec')
    const html = renderToStaticMarkup(<VoiceTaskProgress job={{status:'GENERATING', progress:0, completedSegments:0,
      totalSegments:44, phase:'synthesizing', currentSegment:1, currentText:'嗨，大家好。', elapsedSeconds:10, etaSeconds:null, errorMessage:null}}/>)
    expect(html).toContain('Generating segment 1 / 44')
    expect(html).toContain('10 sec')
    expect(html).not.toMatch(/[\u4e00-\u9fff]/)
    vi.useRealTimers()
  })

  it('renders transcription progress and verification fallback in English', () => {
    setLocale('en', false)
    const html = renderToStaticMarkup(<><TranscriptionProgress job={{status:'TRANSCRIBING',progress:.5}} durationMs={60000}/>
      <VoiceVerificationPanel job={{id:'voice-1',sessionId:'session-1',verification:null}}/></>)
    expect(html).toContain('Transcribing 50%')
    expect(html).toContain('Processed about 30 sec / 1 min 00 sec.')
    expect(html).not.toMatch(/[\u4e00-\u9fff]/)
  })
})
