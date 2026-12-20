import { describe, expect, it, vi } from 'vitest'
import { renderToString } from 'react-dom/server'
import { ErrorBoundary } from './ErrorBoundary'

function Broken(): never {
  throw new Error('boom')
}

describe('error boundary', () => {
  it('shows a recoverable message instead of a blank page', () => {
    // Server rendering does not run boundaries, so exercise the state transition directly.
    const state = ErrorBoundary.getDerivedStateFromError(new Error('boom'))
    const boundary = new ErrorBoundary({ children: null })
    boundary.state = state
    const html = renderToString(<>{boundary.render()}</>)
    expect(html).toContain('已保存的录音和剪辑不受影响')
    expect(html).toContain('boom')
    expect(html).toContain('重试')
  })

  it('renders children normally', () => {
    expect(renderToString(<ErrorBoundary><p>ok</p></ErrorBoundary>)).toContain('ok')
    expect(() => renderToString(<ErrorBoundary><Broken /></ErrorBoundary>)).toThrow()
    vi.restoreAllMocks()
  })
})
