/** Hidden windows (minimized desktop app, background tab) check job progress less often. */
export const HIDDEN_POLL_MS = 5000

export function pollDelay(visibleMs: number): number {
  return typeof document !== 'undefined' && document.hidden ? Math.max(visibleMs, HIDDEN_POLL_MS) : visibleMs
}
