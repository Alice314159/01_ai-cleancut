import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { VoiceLibrary } from './VoiceLibrary'
import type { RoleVoice } from '../types/api'

const settings: RoleVoice = { model: 'index-tts-2.5', reference_text: '', language: 'auto', style: '', speed: 1, emotion_strength: 0.6 }

describe('voice library management', () => {
  it('offers deleting the selected saved voice', () => {
    const html = renderToStaticMarkup(<VoiceLibrary settings={settings} onSelect={() => {}} profileId="voice_1" />)
    expect(html).toContain('删除声音')
  })

  it('has nothing to delete when no voice is selected', () => {
    const html = renderToStaticMarkup(<VoiceLibrary settings={settings} onSelect={() => {}} profileId={null} preferenceKey="unused" />)
    expect(html).not.toContain('删除声音')
  })
})
