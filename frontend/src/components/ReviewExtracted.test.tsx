import { describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { DecisionRow, type DecisionRowProps } from './DecisionRow'
import { ReviewDeliveryCard } from './ReviewDeliveryCard'
import type { AudioVersion, EditDecision, RenderOutput } from '../types/api'

const decision: EditDecision = { id: 'd1', startMs: 1000, endMs: 2500, action: 'DELETE_REPETITION', reason: '疑似说错后重读',
  text: '我们今天来讲', confidence: 1, source: 'transcript_rule', hardProtected: false, reviewRequired: true, accepted: null }

function rowProps(overrides: Partial<DecisionRowProps> = {}): DecisionRowProps {
  return { d: decision, decisions: [decision], transcript: [], expandedDecisions: new Set(), hoveredDecisionId: null,
    previewDecisionId: null, decisionNumbers: new Map([['d1', 1]]), busy: false, ready: true, asrRunning: false,
    source: null, sessionId: 's1', contextPreview: null, set: vi.fn(), toggleDecisionDetail: vi.fn(),
    focusDecisionPosition: vi.fn(), setHoveredDecisionId: vi.fn(), setFilter: vi.fn(), setExpandedDecisions: vi.fn(),
    pauseOtherReviewAudio: vi.fn(), setPreviewDecisionId: vi.fn(), sentenceRangeForDecision: () => ({ startMs: 0, endMs: 3000 }),
    previewRange: vi.fn(), openRetake: vi.fn(), ...overrides }
}

describe('extracted review pieces', () => {
  it('shows a pending decision with its number, text and choices', () => {
    const html = renderToStaticMarkup(<DecisionRow {...rowProps()} />)
    expect(html).toContain('#01')
    expect(html).toContain('我们今天来讲')
    expect(html).toContain('decision__quick-choice')
    expect(html).not.toContain('decision__detail')
  })

  it('shows the reason once the row is expanded', () => {
    const html = renderToStaticMarkup(<DecisionRow {...rowProps({ expandedDecisions: new Set(['d1']) })} />)
    expect(html).toContain('decision__detail')
    expect(html).toContain('疑似说错后重读')
  })

  it('renders the delivery card for a fresh and a stale master', () => {
    const version = { id: 'v1', durationMs: 4200, engine: 'pcm_cut_fade' } as AudioVersion
    const rendered = { version, sourceVersionId: 'src', removedDurationMs: 800, cutRanges: [], stale: false } as RenderOutput
    const props = { sessionId: 's1', busy: false, canRender: true, rendering: false, fresh: false, isVideo: false, downloadMessage: '',
      masterAudioRef: { current: null }, onRender: vi.fn(), onExportMaster: vi.fn(), onPlay: vi.fn(), announceDownload: vi.fn() }
    const fresh = renderToStaticMarkup(<ReviewDeliveryCard rendered={rendered} {...props} />)
    expect(fresh).toContain('4.200')
    expect(fresh).toContain('review-download-primary')
    const stale = renderToStaticMarkup(<ReviewDeliveryCard rendered={{ ...rendered, stale: true }} {...props} />)
    expect(stale).toContain('is-stale')
  })
})
