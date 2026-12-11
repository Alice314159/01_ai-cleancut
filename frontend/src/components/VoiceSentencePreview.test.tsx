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

it('downloads a finished candidate sentence from its saved version with a readable name',()=>{
  setLocale('en', false)
  const html = renderToStaticMarkup(<VoiceSentencePreview sessionId="session1" ordinal={1}
    line={{index:4,text:'Hello.',audioVersionId:'sentence-4',startMs:0,endMs:900}}/>)
  expect(html).toContain('/sessions/session1/versions/sentence-4/audio?download=true&amp;name=Sentence-2')
  expect(html).toContain('aria-label="Download sentence 2"')
  expect(renderToStaticMarkup(<VoiceSentencePreview sessionId="s" ordinal={0} missingAudio
    line={{index:0,text:'x',audioVersionId:'v',startMs:0,endMs:1}}/>)).not.toContain('sentence-download')
})
