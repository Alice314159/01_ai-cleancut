import { Component, type ErrorInfo, type ReactNode } from 'react'
import { uiText } from '../lib/i18n'

type Props = {
  children: ReactNode
  /** Changing this (for example the page and material) clears a shown error. */
  resetKey?: string
  /** Whole-app boundary: offers reloading the page instead of returning to the page. */
  fullPage?: boolean
}
type State = { error: Error | null }

/**
 * Keeps one broken page from blanking the whole app. The rest of the shell, including the
 * recording controls, stays usable; recordings already on the server are not affected.
 */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null }

  static getDerivedStateFromError(error: Error): State {
    return { error }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('CleanCut page error', error, info.componentStack)
  }

  componentDidUpdate(previous: Props) {
    if (this.state.error && previous.resetKey !== this.props.resetKey) this.setState({ error: null })
  }

  render() {
    const { error } = this.state
    if (!error) return this.props.children
    return (
      <div className="action-alert action-alert--error" role="alert">
        <strong>{uiText('这个页面出错了，已保存的录音和剪辑不受影响。')}</strong>
        <p>{error.message}</p>
        <div className="workflow-actions">
          {!this.props.fullPage && <button type="button" className="btn btn--primary" onClick={() => this.setState({ error: null })}>{uiText('重试')}</button>}
          <button type="button" className="btn" onClick={() => window.location.reload()}>{uiText('重新载入页面')}</button>
        </div>
      </div>
    )
  }
}
