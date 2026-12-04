import { afterEach, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { VoiceSentencePreview } from './VoiceSentencePreview'
import { setLocale } from '../lib/i18n'

afterEach(() => setLocale('zh', false))

it('keeps role names and script unchanged in English and plays only the saved sentence URL on request', () => {
  setLocale('en', false)
  const html = renderToStaticMarkup(<VoiceSentencePreview sessionId="session1" ordinal={1} role="老师"
    line={{index:4,text:'请大家介绍自己。',audioVersionId:'sentence-4',startMs:2600,endMs:4700}}/>)
  expect(html).toContain('Sentence 2')
  expect(html).toContain('老师')
  expect(html).toContain('请大家介绍自己。')
  expect(html).toContain('2.10 sec')
  expect(html).toContain('/sessions/session1/versions/sentence-4/audio')
  expect(html).toContain('preload="none"')
  expect(html).toContain('class="compact-audio__toggle"')
  expect(html).not.toContain('controls=')
  expect(html).not.toMatch(/autoplay|autoPlay/)
})
