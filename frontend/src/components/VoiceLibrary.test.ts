import { describe, expect, it } from 'vitest'
import { voiceCreateBlockers } from './VoiceLibrary'

const ready = { hasReference: true, confirmed: true, unusable: false, score: 92, needsName: true, hasName: true, needsText: true, hasText: true }
const texts = (input: Parameters<typeof voiceCreateBlockers>[0]) => voiceCreateBlockers(input).map(item => item.text)

describe('voiceCreateBlockers', () => {
  it('is empty when everything needed is filled in', () => {
    expect(voiceCreateBlockers(ready)).toEqual([])
  })
  it('lists each missing item with the field to jump to', () => {
    expect(voiceCreateBlockers({ ...ready, confirmed: false, hasName: false, hasText: false })).toEqual([
      { text: '填写声音名称', target: 'voice-create-name' },
      { text: '填写参考录音对应文字', target: 'voice-create-text' },
      { text: '勾选“我已试听参考片段…”确认框', target: 'voice-create-confirm' },
    ])
  })
  it('asks for a reference first and explains a low score', () => {
    expect(texts({ ...ready, hasReference: false, confirmed: false })).toEqual(['录制或上传参考录音'])
    expect(voiceCreateBlockers({ ...ready, unusable: true, score: 43, confirmed: false })).toEqual([
      { text: '参考声音评分 43 分，需达到 70 分：按评分提示换一段更安静的录音', target: 'voice-create-quality' },
    ])
    expect(texts({ ...ready, unusable: true, score: null })).toEqual(['参考录音质量不可用，请换一段更清晰的录音'])
  })
  it('skips the name for one-off recordings and optional text', () => {
    expect(voiceCreateBlockers({ ...ready, needsName: false, hasName: false, needsText: false, hasText: false })).toEqual([])
  })
})
