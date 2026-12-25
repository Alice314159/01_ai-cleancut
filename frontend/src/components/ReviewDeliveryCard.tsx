import type { MutableRefObject, SyntheticEvent } from 'react'
import { uiText } from '../lib/i18n'
import { api } from '../lib/api'
import { tc } from '../lib/format'
import type { MediaJob, RenderOutput } from '../types/api'
import { MediaJobProgress } from './MediaJobProgress'
import { ReviewAudioPlayer } from './ReviewAudioPlayer'
import { RenderTranscriptPanel } from './RenderTranscriptPanel'

/** 复核页里的“最终成片”卡片：试听、片段来源和导出。状态都由 ReviewPage 持有。 */
export function ReviewDeliveryCard({ rendered, sessionId, busy, canRender, rendering, fresh, isVideo, downloadMessage, videoJob = null, videoNotice = '', cancellingVideo = false, masterAudioRef, onRender, onExportMaster, onExportVideo = () => {}, onCancelVideo = () => {}, onPlay, announceDownload }: {
  rendered: RenderOutput
  sessionId: string
  busy: boolean
  /** 素材已就绪且没有剪辑选择冲突，可以重新生成。 */
  canRender: boolean
  rendering: boolean
  /** 刚生成完，卡片短暂高亮。 */
  fresh: boolean
  isVideo: boolean
  downloadMessage: string
  /** 正在导出的 MP4 任务；没有导出时为 null。 */
  videoJob?: MediaJob | null
  /** 导出被取消等提示。 */
  videoNotice?: string
  cancellingVideo?: boolean
  masterAudioRef: MutableRefObject<HTMLAudioElement | null>
  onRender: () => void
  onExportMaster: () => void
  onExportVideo?: () => void
  onCancelVideo?: () => void
  onPlay: (event: SyntheticEvent<HTMLAudioElement>) => void
  announceDownload: (message: string) => void
}) {
  return (
    <section className={`review-delivery-card${rendered.stale?' is-stale':''}${fresh?' is-fresh':''}`} aria-labelledby="review-delivery-title">
          <header className="review-delivery-card__heading"><div><h3 id="review-delivery-title">{uiText("最终成片")}</h3><p role="status">{rendered.stale?uiText("剪辑已变化 · 以下是上一次成片"):uiText("最新成片已就绪")}</p></div>{rendered.stale?<button type="button" className="review-delivery-card__badge is-stale" disabled={busy||!canRender} title={uiText("点击重新生成成片")} onClick={onRender}>{rendering?uiText("生成中"):uiText("需重新生成")}</button>:<span className="review-delivery-card__badge">{uiText("可下载")}</span>}</header>
          <div className="review-delivery-card__facts"><span><b>{(rendered.version.durationMs / 1000).toFixed(3)}{uiText(" 秒")}</b>{uiText("成片时长")}</span><span><b>{Math.abs(rendered.removedDurationMs) < 0.5 ? uiText("完整音频") : <>{rendered.removedDurationMs >= 0 ? uiText("缩短") : uiText("增加")} {Math.abs(rendered.removedDurationMs / 1000).toFixed(3)}{uiText("秒")}</>}</b>{uiText("剪辑结果")}</span>{rendered.version.engine.endsWith('_fade')&&<span><b>{uiText("平滑剪辑")}</b>{uiText("处理方式")}</span>}</div>
          {rendered.hasReplacements && <p className="card__hint">{uiText("此成片包含重录，生成后会自动转写成片，完成后可直接下载匹配的字幕。")}</p>}
          <div className="review-audio-player review-audio-player--rendered"><div className="review-audio-player__label"><strong>{uiText("剪辑成片")}</strong><span>{(rendered.version.durationMs / 1000).toFixed(3)}{uiText(" 秒")}{rendered.version.engine.endsWith('_fade')?` · ${uiText("平滑剪辑")}`:''}</span></div><ReviewAudioPlayer ref={masterAudioRef} onPlay={onPlay} src={api.audioUrl(sessionId, rendered.version.id)} ariaLabel={uiText("剪辑成片试听")} key={rendered.version.id}/></div>
          {rendered.timeline && <details className="review-delivery-timeline"><summary>{uiText("成片片段来源与时间")}</summary>
            <table className="table"><thead><tr><th>{uiText("成片时间")}</th><th>{uiText("对应原录音")}</th><th>{uiText("内容来源")}</th></tr></thead><tbody>{rendered.timeline.map((piece,index)=><tr key={index}><td>{tc(Math.round(piece.output_start_frame*1000/piece.sample_rate))} – {tc(Math.round(piece.output_end_frame*1000/piece.sample_rate))}</td><td>{tc(Math.round(piece.source_start_frame*1000/piece.sample_rate))} – {tc(Math.round(piece.source_end_frame*1000/piece.sample_rate))}</td><td>{piece.kind==='replacement'?uiText("替换片段"):uiText("原录音")}</td></tr>)}</tbody></table>
          </details>}
          <section className={`review-export-actions${rendered.stale?' is-stale':''}`} aria-label={uiText("导出成片")}>
            <header><div><h4>{uiText("成片导出")}</h4><p>{rendered.stale?uiText("以下文件为上一次成片"):uiText("下载剪辑音频，或导出配套字幕")}</p></div><span>{rendered.stale?uiText("过期版本"):uiText("最新版本")}</span></header>
            {rendered.stale&&<p className="review-export-actions__warning">{uiText("当前剪辑有改动，请重新生成后再导出最新成片。")}</p>}
            <div className="review-export-actions__buttons">
              <a className={`btn review-download-primary${rendered.stale?' is-stale':''}`} href={api.downloadUrl(sessionId, rendered.version.id)} onClick={()=>announceDownload(rendered.stale?"已开始下载上一次成片 WAV":"已开始下载成片 WAV")}><span aria-hidden="true">↓</span>{rendered.stale ? uiText("下载上一次成片 WAV") : uiText("下载成片 WAV")}</a>
              {!rendered.hasReplacements && isVideo && <button type="button" className={`btn review-download-secondary${rendered.stale?' is-stale':''}`} disabled={!!videoJob || rendering} onClick={onExportVideo}><span aria-hidden="true">↓</span>{videoJob ? uiText("正在导出 MP4…") : uiText("同步裁剪并导出 MP4")}</button>}
              {!rendered.hasReplacements && <button className={`btn review-download-secondary${rendered.stale?' is-stale':''}`} disabled={busy} onClick={onExportMaster}><span aria-hidden="true">▤</span>{rendered.stale ? uiText("导出上一次成片 SRT") : uiText("导出成片 SRT")}</button>}
            </div>
            {videoJob && <MediaJobProgress label="正在同步裁剪并导出 MP4" job={videoJob} cancelling={cancellingVideo} onCancel={onCancelVideo} />}
            {!videoJob && videoNotice && <p className="review-download-feedback" role="status" aria-live="polite">{uiText(videoNotice)}</p>}
            {downloadMessage&&<p className="review-download-feedback" role="status" aria-live="polite">✓ {uiText(downloadMessage)}</p>}
          </section>
          {rendered.hasReplacements && <RenderTranscriptPanel key={rendered.version.id} sessionId={sessionId} versionId={rendered.version.id} audioRef={masterAudioRef} stale={rendered.stale} />}
        </section>
  )
}
