import { afterEach, describe, expect, it, vi } from 'vitest'
import { HIDDEN_POLL_MS, pollDelay } from './pollDelay'

afterEach(() => vi.unstubAllGlobals())

describe('progress polling', () => {
  it('keeps the normal interval while the window is visible', () => {
    vi.stubGlobal('document', { hidden: false })
    expect(pollDelay(800)).toBe(800)
  })
  it('slows down while the window is hidden', () => {
    vi.stubGlobal('document', { hidden: true })
    expect(pollDelay(800)).toBe(HIDDEN_POLL_MS)
  })
})
