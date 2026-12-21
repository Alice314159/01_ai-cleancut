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

describe('voice profile editor', () => {
  it('shows the saved name and default settings for editing', async () => {
    const { VoiceProfileEditor } = await import('./VoiceProfileEditor')
    const html = renderToStaticMarkup(<VoiceProfileEditor voice={{ id: 'voice_1', name: '我的声音', options: { ...settings, reference_text: '你好', style: '自然', speed: 1.2 } }} onSaved={() => {}} />)
    expect(html).toContain('value="我的声音"')
    expect(html).toContain('你好')
    expect(html).toContain('value="自然"')
    expect(html).toContain('1.20')
    expect(html).toContain('保存修改')
  })
})
