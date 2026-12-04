import { describe, expect, it } from 'vitest'
import { buildPreview } from './editPreview'
import type { EditDecision } from '../types/api'
const decision = (overrides: Partial<EditDecision>): EditDecision => ({ id: 'd', startMs: 100, endMs: 200,
  action: 'DELETE_SELECTION', accepted: true, source: 'user', hardProtected: false, reviewRequired: false,
  reason: '', text: '', confidence: 1, ...overrides })
describe('non-destructive edit preview', () => {
  it('merges overlapping cuts and ignores pending suggestions', () => {
    expect(buildPreview('source', 1000, [decision({}), decision({ startMs: 150, endMs: 300 }),
      decision({ startMs: 600, endMs: 800, accepted: null })])).toEqual([
        { versionId: 'source', startMs: 0, endMs: 100, originalStartMs: 0 },
        { versionId: 'source', startMs: 300, endMs: 1000, originalStartMs: 300 },
      ])
  })
  it('inserts replacement duration without stretching surrounding speech', () => {
    const pieces = buildPreview('source', 1000, [decision({ action: 'REPLACE_AUDIO', replacementVersionId: 'take', replacementDurationMs: 400 })])
    expect(pieces.map((p) => [p.versionId, p.startMs, p.endMs])).toEqual([['source', 0, 100], ['take', 0, 400], ['source', 200, 1000]])
  })
  it('rejects protection conflicts, overlapping replacements and deleting everything', () => {
    expect(() => buildPreview('s', 1000, [decision({}), decision({ hardProtected: true })])).toThrow('保护')
    expect(() => buildPreview('s', 1000, [decision({}), decision({ action: 'REPLACE_AUDIO', replacementVersionId: 'take', replacementDurationMs: 100 })])).toThrow('重叠')
    expect(() => buildPreview('s', 1000, [decision({ startMs: 0, endMs: 1000 })])).toThrow('保留')
  })
})
