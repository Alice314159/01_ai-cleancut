import { useEffect, useRef } from 'react'
import { uiText, useLocale } from '../lib/i18n'
import type { TranscriptionJob } from '../types/api'

const STAGES = [
  { status: 'QUEUED', label: '排队' },
  { status: 'LOADING_MODEL', label: '加载模型' },
  { status: 'TRANSCRIBING', label: '识别语音' },
  { status: 'COMPLETED', label: '完成' },
] as const

const clock = (ms: number) => {
  const total = Math.max(0, Math.floor(ms / 1000))
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`
}

/** Read-only text recognized so far; the editable transcript replaces it when the job completes. */
export function LiveTranscript({ job }: { job: TranscriptionJob }) {
  useLocale()
  const segments = job.preview ?? []
  const current = Math.max(0, STAGES.findIndex(stage => stage.status === job.status))
  const listRef = useRef<HTMLDivElement>(null)
  const followRef = useRef(true)

  // Keep the newest line in view unless the user scrolled up to read earlier text.
  useEffect(() => {
    const list = listRef.current
    if (list && followRef.current) list.scrollTop = list.scrollHeight
  }, [segments.length])

  const waiting = job.status === 'QUEUED' ? '等待本机处理资源…'
    : job.status === 'LOADING_MODEL' ? '正在加载转写模型，首次使用可能需要下载…'
      : '正在识别第一段语音…'

  return <section className="live-transcript" aria-label={uiText('实时转写')}>
    <ol className="live-transcript__stages">
      {STAGES.map((stage, index) => <li key={stage.status}
        className={index < current ? 'is-done' : index === current ? 'is-current' : undefined}
        aria-current={index === current ? 'step' : undefined}>
        <span className="live-transcript__dot" aria-hidden="true">{index < current ? '✓' : index + 1}</span>
        {uiText(stage.label)}
      </li>)}
    </ol>
    <div className="live-transcript__body transcript" ref={listRef} aria-live="polite"
      onScroll={event => {
        const el = event.currentTarget
        followRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40
      }}>
      {segments.length === 0
        ? <p className="live-transcript__waiting">{uiText(waiting)}</p>
        : segments.map((segment, index) => {
          const latest = index === segments.length - 1
          return <p key={`${segment.startMs}-${index}`} className={latest ? 'live-transcript__line is-latest' : 'live-transcript__line'}>
            <time>{clock(segment.startMs)}</time>
            <span>{segment.text}{latest && <i className="live-transcript__caret" aria-hidden="true"/>}</span>
          </p>
        })}
    </div>
    <p className="card__hint">{uiText('实时预览，识别完成后自动换成可选词剪辑的文字。')}</p>
  </section>
}
