import type { Dispatch, SetStateAction, SyntheticEvent } from 'react'
import { uiLabel, uiText } from '../lib/i18n'
import { api } from '../lib/api'
import { ACTION_LABEL, tc } from '../lib/format'
import type { AudioVersion, EditDecision, TranscriptToken } from '../types/api'
import { Chip } from './Bits'

type Range = { startMs: number; endMs: number }

export type ContextPreview = { decisionId: string; startMs: number; endMs: number; currentMs: number; status: 'playing' | 'paused' | 'done'; mode: 'context' | 'splice' }

/** 复核页“确认要删除的片段”列表里的一行。状态都由 ReviewPage 持有，这里只负责显示和转发操作。 */
export type DecisionRowProps = {
  d: EditDecision
  decisions: EditDecision[]
  transcript: TranscriptToken[]
  expandedDecisions: Set<string>
  hoveredDecisionId: string | null
  previewDecisionId: string | null
  decisionNumbers: Map<string, number>
  busy: boolean
  ready: boolean
  asrRunning: boolean
  source: AudioVersion | null
  sessionId: string
  contextPreview: ContextPreview | null
  set: (id: string, accepted: boolean | null) => unknown
  toggleDecisionDetail: (id: string) => void
  focusDecisionPosition: (decision: EditDecision) => void
  setHoveredDecisionId: Dispatch<SetStateAction<string | null>>
  setFilter: (filter: 'all' | 'review' | 'done') => void
  setExpandedDecisions: Dispatch<SetStateAction<Set<string>>>
  pauseOtherReviewAudio: (event: SyntheticEvent<HTMLMediaElement>) => void
  setPreviewDecisionId: Dispatch<SetStateAction<string | null>>
  sentenceRangeForDecision: (d: EditDecision) => Range
  previewRange: (startMs: number, endMs: number, decisionId?: string | null, skipRange?: Range | null) => void
  openRetake: (startMs: number, endMs: number, text?: string, mode?: 'record' | 'generate') => void
}

export function DecisionRow({ d, decisions, transcript, expandedDecisions, hoveredDecisionId, previewDecisionId, decisionNumbers, busy, ready, asrRunning, source, sessionId, contextPreview, set, toggleDecisionDetail, focusDecisionPosition, setHoveredDecisionId, setFilter, setExpandedDecisions, pauseOtherReviewAudio, setPreviewDecisionId, sentenceRangeForDecision, previewRange, openRetake }: DecisionRowProps) {
    const expanded = expandedDecisions.has(d.id)
    const linked = hoveredDecisionId === d.id || previewDecisionId === d.id
    const processed = d.accepted !== null && !d.hardProtected && d.action !== 'KEEP_PROTECTED'
    const issueLabel=d.action==='DELETE_REPETITION'?'疑似重复词句':d.action==='DELETE_STUTTER'?'疑似口吃':d.action==='DELETE_FILLER'?'语气词':d.action==='DELETE_SELECTION'?'手动删减':d.action==='REPLACE_AUDIO'?'重录替换':ACTION_LABEL[d.action]
    const affectedTokens=transcript.filter(token=>token.jobId&&token.endMs!=null&&token.startMs<d.endMs&&token.endMs>d.startMs)
    const beforeTokens=transcript.filter(token=>token.jobId&&token.endMs!=null&&token.endMs<=d.startMs).slice(-16)
    const afterTokens=transcript.filter(token=>token.jobId&&token.startMs>=d.endMs).slice(0,16)
    const beforeFull=beforeTokens.map(token=>token.text).join('')
    const afterFull=afterTokens.map(token=>token.text).join('')
    const beforeText=`${beforeFull.length>48?'…':''}${beforeFull.slice(-48)}`
    const afterText=`${afterFull.slice(0,48)}${afterFull.length>48?'…':''}`
    const removedText=affectedTokens.map(token=>token.text).join('')||d.text
    const snippetText=d.action==='DELETE_SELECTION'?removedText:d.text
    const sameRangeCount=decisions.filter(item=>item.action===d.action&&item.startMs===d.startMs&&item.endMs===d.endMs).length
    return (
      <div className={`decision${processed ? ' decision--processed' : ''}${expanded ? ' decision--expanded' : ''}${linked ? ' decision--linked' : ''}`} key={d.id} id={`decision-${d.id}`}
        onKeyDown={(event) => {
          if (busy || d.hardProtected) return
          const key = event.key.toLowerCase()
          if (key !== 'a' && key !== 'r') return
          event.preventDefault()
          const accepted=key==='a'
          if(d.accepted===accepted)return
          const next = event.currentTarget.nextElementSibling as HTMLElement | null
          set(d.id, accepted)
          window.requestAnimationFrame(() => next?.querySelector<HTMLElement>('.decision__row')?.focus())
        }}
      >
        <button
          type="button"
          className="decision__row"
          aria-expanded={expanded}
          onClick={() => { focusDecisionPosition(d); toggleDecisionDetail(d.id) }}
          onMouseEnter={() => setHoveredDecisionId(d.id)}
          onMouseLeave={() => setHoveredDecisionId((id) => (id === d.id ? null : id))}
          /* 用键盘（Tab / A / R）逐条处理时，同样高亮转写中的对应原文 */
          onFocus={() => setHoveredDecisionId(d.id)}
          onBlur={() => setHoveredDecisionId((id) => (id === d.id ? null : id))}
        >
          <span className="decision__tc">
            <span className="decision__number" aria-label={uiText("片段 {0}", [decisionNumbers.get(d.id)])}>#{String(decisionNumbers.get(d.id)).padStart(2, '0')}</span>
            {tc(d.startMs)}<span className="decision__dur">+{((d.endMs - d.startMs) / 1000).toFixed(1)}s</span>
          </span>
          <span className="decision__snippet">
            <Chip tone={d.action === 'KEEP_PROTECTED' ? 'protect' : !processed&&d.source==='transcript_rule'?'provisional':undefined}>{uiLabel(issueLabel)}</Chip>
            {sameRangeCount>1&&<Chip tone="provisional">{uiText("相同时间范围 ×{0}",[sameRangeCount])}</Chip>}
            {processed ? <span className="decision__processed"><span aria-hidden="true">✓</span>{uiText("已处理 ·")}{d.accepted ? d.action === 'REPLACE_AUDIO' ? uiText("应用替换") : uiText("删除") : uiText("保留")}</span> : !d.hardProtected && d.action !== 'KEEP_PROTECTED' ? <Chip tone="provisional">{uiText("待确认")}</Chip> : <Chip tone="protect">{uiText("已保护")}</Chip>}
            <span className="decision__snippet-text" title={snippetText}>{snippetText}</span>
          </span>
          <span className="decision__chevron" aria-hidden="true">{expanded ? '▾' : '▸'}</span>
        </button>

        <div className="decision__quickacts">
          {!processed && !d.hardProtected && d.action !== 'KEEP_PROTECTED' && <>
            <button type="button" className="btn decision__quick-choice decision__quick-choice--apply" disabled={busy} onClick={()=>set(d.id,true)}>{uiText(d.action==='REPLACE_AUDIO'?'使用新录音':'使用修改后的')}</button>
            <button type="button" className="btn decision__quick-choice" disabled={busy} onClick={()=>set(d.id,false)}>{uiText(d.action==='REPLACE_AUDIO'?'保留原录音':'保留修改前')}</button>
          </>}
          {processed && <button type="button" className="btn decision__reopen" disabled={busy} aria-label={uiText("撤销片段 {0} 的决定", [decisionNumbers.get(d.id)])} title={uiText("撤销此决定，重新选择删除或保留")} onClick={() => {
            set(d.id, null)
            setFilter('all')
            setExpandedDecisions(new Set([d.id]))
          }}>↶ {uiText("撤销决定")}</button>}
        </div>

        {expanded && (
          <div className="decision__detail">
            <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
              {d.hardProtected && <Chip tone="protect">{uiText("需先解除保护")}</Chip>}
              <span className="mono" style={{ fontSize: 'var(--step--1)', color: 'var(--text-faint)' }}>
                {d.source === 'transcript_rule' ? uiText("文字规则建议") : d.confidence.toFixed(2)}
              </span>
            </div>
            {contextPreview?.decisionId===d.id&&<div className={`decision__preview-status is-${contextPreview.status}`} role="status" aria-live="polite"><div className="decision__preview-status-line"><span className="decision__preview-dot"/>{contextPreview.mode==='splice'?(contextPreview.status==='playing'?uiText("正在试听删后衔接"):contextPreview.status==='done'?uiText("删后衔接试听完成"):uiText("删后衔接试听已暂停")):contextPreview.status==='playing'?uiText("正在试听上下文"):contextPreview.status==='done'?uiText("上下文试听完成"):uiText("上下文试听已暂停")} <span>{tc(contextPreview.currentMs)} / {tc(contextPreview.endMs)}</span></div><progress max="1" value={Math.min(1,Math.max(0,(contextPreview.currentMs-contextPreview.startMs)/Math.max(1,contextPreview.endMs-contextPreview.startMs)))}/></div>}
            <div className="decision__context-comparison" aria-label={uiText("删除前后语境") }>
              <span><small>{uiText("前文")}</small><span>{beforeText||'…'}</span></span><b aria-hidden="true">→</b><span className="is-cut"><small>{uiText("拟删")}</small><s>{removedText}</s></span><b aria-hidden="true">→</b><span><small>{uiText("后文")}</small><span>{afterText||'…'}</span></span>
            </div>
            <details className="decision__reason"><summary>{uiText("识别说明")}</summary><p className="decision__why">{uiText(d.reason)}</p></details>
            {d.replacementVersionId && <>
              <p className="card__hint">{uiText("新录音")}{((d.replacementDurationMs ?? 0) / 1000).toFixed(3)}{uiText("秒 ·")}{d.accepted ? uiText("已应用，可撤销恢复原片段") : uiText("未应用")}</p>
              <audio aria-label={uiText("已保存的重录试听")} controls preload="none" src={api.audioUrl(sessionId, d.replacementVersionId)}
                onPlay={(event) => { pauseOtherReviewAudio(event); setPreviewDecisionId(d.id) }}
                onPause={() => setPreviewDecisionId((id) => (id === d.id ? null : id))}
                style={{ width: '100%', minWidth: 0 }} />
              <button className="btn" disabled={busy} onClick={() => set(d.id, !d.accepted)}>{d.accepted ? uiText("撤销重录") : uiText("使用此重录")}</button>
            </>}
            <div className="decision__acts">
              <button className="btn btn--primary decision__preview-button" disabled={!source} onClick={() => {
                const range = sentenceRangeForDecision(d)
                previewRange(range.startMs, range.endMs, d.id)
              }}>▶ {uiText(contextPreview?.decisionId===d.id&&contextPreview.status==='playing'?"重新试听上下文":"试听上下文")}</button>
              {d.action.startsWith('DELETE_')&&<button className="btn" disabled={!source} onClick={()=>{const range=sentenceRangeForDecision(d);previewRange(range.startMs,range.endMs,d.id,{startMs:d.startMs,endMs:d.endMs})}}>⇥ {uiText("试听删后衔接")}</button>}
              {!d.hardProtected && d.action !== 'KEEP_PROTECTED' && <button className="btn" disabled={busy || !ready || asrRunning} onClick={() => openRetake(d.startMs, d.endMs, d.text)}>{uiText("重录这段")}</button>}
            </div>
          </div>
        )}
      </div>
    )
}
