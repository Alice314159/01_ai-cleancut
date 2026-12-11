import { afterEach, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { LiveTranscript } from './LiveTranscript'
import { setLocale } from '../lib/i18n'
import type { TranscriptionJob } from '../types/api'

afterEach(() => setLocale('zh', false))

const job = (patch: Partial<TranscriptionJob>): TranscriptionJob => ({
  id: 'asr1', sourceVersionId: 'v1', model: 'base', requestedLanguage: 'auto', detectedLanguage: null,
  status: 'TRANSCRIBING', progress: 0.5, errorMessage: null, ...patch,
})

it('shows recognized lines as they arrive and highlights the newest one and the current stage', () => {
  const html = renderToStaticMarkup(<LiveTranscript job={job({ preview: [
    { text: '第一句。', startMs: 0, endMs: 1500 },
    { text: '第二句。', startMs: 65000, endMs: 67000 },
  ] })}/>)
  expect(html).toContain('第一句。')
  expect(html).toMatch(/class="live-transcript__line is-latest"><time>1:05<\/time><span>第二句。/)
  expect(html).toMatch(/class="is-done"[^>]*>.*排队/)
  expect(html).toMatch(/class="is-current" aria-current="step">.*识别语音/)
})

it('explains the current stage before any text is recognized, in English too', () => {
  setLocale('en', false)
  const html = renderToStaticMarkup(<LiveTranscript job={job({ status: 'LOADING_MODEL', progress: 0, preview: null })}/>)
  expect(html).toMatch(/class="is-current" aria-current="step">.*Load model/)
  expect(html).toContain('Loading the transcription model')
  expect(html).not.toMatch(/[一-鿿]/)
})
