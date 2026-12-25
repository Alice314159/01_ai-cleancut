import { uiText } from '../lib/i18n'
import { jobPercent } from '../lib/mediaJob'
import type { MediaJob } from '../types/api'

/** 生成成片、导出 MP4 时的进度条和取消按钮。 */
export function MediaJobProgress({ label, job, cancelling, onCancel }: {
  label: string
  job: MediaJob | null
  cancelling: boolean
  onCancel: () => void
}) {
  const percent = jobPercent(job)
  return (
    <div className="review-render-progress media-job-progress" role="status" aria-live="polite">
      <div className="media-job-progress__row">
        <span>{uiText(label)}{job ? ` · ${percent}%` : ''}</span>
        <button type="button" className="btn btn--ghost media-job-progress__cancel" disabled={!job || cancelling} onClick={onCancel}>
          {cancelling ? uiText("正在取消…") : uiText("取消")}
        </button>
      </div>
      <progress aria-label={uiText(label)} max={100} value={job ? percent : undefined} />
    </div>
  )
}
