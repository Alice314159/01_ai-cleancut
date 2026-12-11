import { uiLabel, uiText, useLocale } from "../lib/i18n"
import { useEffect, useMemo, useRef, useState } from 'react'
import { buildPreview } from '../lib/editPreview'
import { api } from '../lib/api'
import { tc } from '../lib/format'
import type { EditDecision } from '../types/api'

export function EditPreview({ sessionId, sourceId, durationMs, decisions, contextCandidate, audioUrls, label, compact = false }: {
  sessionId: string; sourceId: string; durationMs: number; decisions: EditDecision[]
  contextCandidate?: { startMs: number; endMs: number; versionId: string; durationMs: number }
  audioUrls?: Record<string, string>
  label?: string
  compact?: boolean
}) {
  useLocale()
  const [playing, setPlaying] = useState(false)
  const [index, setIndex] = useState(0)
  const [previewMs, setPreviewMs] = useState(0)
  const [error, setError] = useState('')
  const audio = useRef<HTMLAudioElement>(null)
  const advancing = useRef(false)
  const plan = useMemo(() => {
    try {
      if (contextCandidate) {
        const candidate = contextCandidate
        const pieces = []
        if (candidate.startMs > 0) pieces.push({ versionId: sourceId, startMs: Math.max(0, candidate.startMs - 2000), endMs: candidate.startMs, originalStartMs: Math.max(0, candidate.startMs - 2000) })
        pieces.push({ versionId: candidate.versionId, startMs: 0, endMs: candidate.durationMs, originalStartMs: candidate.startMs })
        if (candidate.endMs < durationMs) pieces.push({ versionId: sourceId, startMs: candidate.endMs, endMs: Math.min(durationMs, candidate.endMs + 2000), originalStartMs: candidate.endMs })
        return { pieces, error: '' }
      }
      return { pieces: buildPreview(sourceId, durationMs, decisions), error: '' }
    }
    catch (e) { return { pieces: [], error: e instanceof Error ? e.message : '预览不可用' } }
  }, [sourceId, durationMs, decisions, contextCandidate?.startMs, contextCandidate?.endMs, contextCandidate?.versionId, contextCandidate?.durationMs])
  const piece = plan.pieces[index]
  const previewDurationMs = plan.pieces.reduce((sum, item) => sum + Math.max(0,item.endMs-item.startMs),0)
  useEffect(() => { setPlaying(false); setIndex(0); setPreviewMs(0); setError(''); audio.current?.pause() }, [plan])
  const beginPiece = () => {
    if (!playing || !piece || !audio.current) return
    advancing.current = false
    audio.current.currentTime = piece.startMs / 1000
    void audio.current.play().catch(() => { setPlaying(false); setError('播放未能开始，请重试。') })
  }
  useEffect(() => {
    if (playing && audio.current) {
      if (audio.current.readyState) beginPiece()
      else audio.current.load()
    }
    if (!playing) audio.current?.pause()
  }, [playing, index, piece])
  useEffect(() => {
    if (!playing || !piece) return
    let frame = 0
    const tick = () => {
      if (audio.current && audio.current.currentTime * 1000 >= piece.endMs - 5 && !advancing.current) {
        advancing.current = true
        if (index + 1 < plan.pieces.length) setIndex(index + 1)
        else { audio.current.pause(); setPlaying(false); setIndex(0) }
      }
      frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [playing, piece, index, plan])
  return <div className={`edit-preview${compact?' edit-preview--compact':''}`}>
    <button className={compact?'btn btn--link':'btn'} disabled={!!plan.error} onClick={() => {
      if (!playing) document.querySelectorAll('audio').forEach((other) => other.pause())
      setError(''); setPlaying(!playing)
    }}>{playing ? uiText(compact?"停止预览":"停止剪辑预览") : label ?? uiText(compact?"开始试听预览":"即时试听剪辑效果")}</button>
    {compact && <div className="edit-preview__progress" role="status" aria-live="polite"><span>{playing?uiText("正在试听剪辑预览"):uiText("试听已就绪")}{playing?` · ${tc(Math.floor(previewMs/1000)*1000).slice(0,5)} / ${tc(Math.ceil(previewDurationMs/1000)*1000).slice(0,5)}`:''}</span>{playing && <progress max={Math.max(1,previewDurationMs)} value={Math.min(previewMs,previewDurationMs)} aria-label={uiText("剪辑预览进度")}/>}</div>}
    <span className="card__hint">{contextCandidate ? uiText("原上文 → 新片段 → 原下文。") : uiText("只播放已确认的剪辑。")}{uiText("预览切换可能有间隙，最终拼接以成片为准。")}</span>
    {(plan.error || error) && <p role="alert">{uiLabel(plan.error || error)}</p>}
    <audio ref={audio} preload="none" src={piece ? audioUrls?.[piece.versionId] ?? api.audioUrl(sessionId, piece.versionId) : undefined}
      onLoadedMetadata={beginPiece} onError={() => { setPlaying(false); setError('预览音频加载失败，请检查源文件。') }}
      onTimeUpdate={event=>{if(!piece)return;const completed=plan.pieces.slice(0,index).reduce((sum,item)=>sum+Math.max(0,item.endMs-item.startMs),0);setPreviewMs(Math.max(0,completed+event.currentTarget.currentTime*1000-piece.startMs))}}
      onPlay={(event) => document.querySelectorAll('audio').forEach((other) => { if (other !== event.currentTarget) other.pause() })}
      onPause={(event) => { if (!advancing.current && !event.currentTarget.ended) {setPlaying(false);setIndex(0);setPreviewMs(0)} }}
      onEnded={() => { if (index + 1 < plan.pieces.length) { advancing.current = true; setIndex(index + 1) } else { setPlaying(false); setIndex(0); setPreviewMs(0) } }} />
  </div>
}
