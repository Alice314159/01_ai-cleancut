import { uiLabel, uiText, useLocale } from "../lib/i18n"
import { dur } from '../lib/format'

export type TranscriptionState = { status: string; progress: number; errorMessage?: string | null }
export function TranscriptionProgress({ job, durationMs = 0, compact = false }: { job: TranscriptionState; durationMs?: number; compact?: boolean }) {
  useLocale()
  const fraction = Number.isFinite(job.progress) ? Math.max(0, Math.min(.99, job.progress)) : 0
  const percent = job.status === 'COMPLETED' ? 100 : Math.floor(fraction * 100)
  const determinate = job.status === 'TRANSCRIBING' || job.status === 'COMPLETED'
  const active = ['QUEUED', 'LOADING_MODEL', 'TRANSCRIBING'].includes(job.status)
  const label = job.status === 'QUEUED' ? '转写排队中' : job.status === 'LOADING_MODEL' ? '加载转写模型…' : job.status === 'TRANSCRIBING' ? `转写 ${percent}%` : job.status === 'COMPLETED' ? '转写完成' : '转写失败'
  return <div className={`transcription-progress${compact ? ' transcription-progress--compact' : ''}`}>
    <span>{uiLabel(label)}</span>
    {active && <progress aria-label={uiText("语音转写进度")} max={100} value={determinate ? percent : undefined} />}
    {!compact && <p className="card__hint">{job.status === 'FAILED' ? uiText(job.errorMessage || '转写未完成，请重试。') : job.status === 'LOADING_MODEL' ? uiText("首次使用可能需要下载模型，此阶段暂无精确百分比。") : job.status === 'QUEUED' ? uiText("等待本机处理资源，可以继续编辑其他文件。") : job.status === 'TRANSCRIBING' ? uiText("{0}进度按音频位置估算，识别出新片段后更新。", [durationMs ? uiText('已处理约 {0} / {1}。', [dur(durationMs * fraction), dur(durationMs)]) : '']) : uiText("文字已就绪，可以开始选择和剪辑。")}</p>}
    {compact && job.status === 'FAILED' && <span className="sr-only">{uiLabel(job.errorMessage)}</span>}
  </div>
}
