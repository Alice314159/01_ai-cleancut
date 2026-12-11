import { describe, expect, it } from 'vitest'
import { voiceCreateBlockers } from './VoiceLibrary'

const ready = { hasReference: true, confirmed: true, unusable: false, needsName: true, hasName: true, needsText: true, hasText: true }

describe('voiceCreateBlockers', () => {
  it('is empty when everything needed is filled in', () => {
    expect(voiceCreateBlockers(ready)).toEqual([])
  })
  it('lists each missing item so the user knows what to fix', () => {
    expect(voiceCreateBlockers({ ...ready, confirmed: false, hasName: false, hasText: false })).toEqual(['填写声音名称', '填写参考录音对应文字', '勾选“我已试听参考片段…”确认框'])
  })
  it('asks for a reference first and flags unusable ones', () => {
    expect(voiceCreateBlockers({ ...ready, hasReference: false, confirmed: false })).toEqual(['录制或上传参考录音'])
    expect(voiceCreateBlockers({ ...ready, unusable: true })).toEqual(['参考录音质量不可用，请换一段更清晰的录音'])
  })
  it('skips the name for one-off recordings and optional text', () => {
    expect(voiceCreateBlockers({ ...ready, needsName: false, hasName: false, needsText: false, hasText: false })).toEqual([])
  })
})
