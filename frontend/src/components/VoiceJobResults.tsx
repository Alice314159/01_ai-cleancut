import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { api } from '../lib/api'
import { CompactAudioPlayer } from './CompactAudioPlayer'
import { SentenceDownload, sentenceFileName } from './SentenceDownload'
import { uiText, useLocale } from '../lib/i18n'
import type { VoiceJob } from '../types/api'
import { VoiceTaskProgress } from './VoiceTaskProgress'

const useClientLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect

export type ResultJob = Omit<VoiceJob, 'options'> & { options: { text: string; long_form?:boolean; parts?:({text:string}|{pause_ms:number})[]; candidate_name?:string; candidate_final?:boolean; regenerated_index?:number; segments?:{index:number}[]; audio_quality?:{status:string;checkedSegments:number;warnings:{index:number;warnings:string[];peak?:number;rms?:number;clippingRatio?:number;dcOffset?:number}[]} } }

function effectiveUnits(text:string) {
  return text.match(/[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]|[A-Za-z]+(?:[’'][A-Za-z]+)*|\d+(?:[.,]\d+)*/g)?.length ?? 0
}

export function VoiceJobResults<T extends ResultJob>({ jobs, modelName, children, hideCandidateActions = false }: {
  jobs: T[]; modelName: (job: T) => string; children: (job: T) => ReactNode; hideCandidateActions?: boolean
}) {
  useLocale()
  const [selectedId,setSelectedId]=useState<string|null>(null)
  const host=useRef<HTMLDivElement>(null)
  const anchor=useRef<{index:string;top:number}|null>(null)
  const active = jobs.filter(job => job.status === 'QUEUED' || job.status === 'GENERATING')
  const completed = jobs.filter(job => job.status === 'COMPLETED' && job.resultVersionId)
  const failed = jobs.filter(job => job.status === 'FAILED' || job.status === 'CANCELLED' || (job.status === 'COMPLETED' && !job.resultVersionId))
  const latestFailure=failed[0]
  const newest=useRef<string|undefined>(undefined)
  const selected=completed.find(job=>job.id===selectedId)??completed[0]
  const select=(id:string)=>{
    const cards=Array.from(host.current?.querySelectorAll<HTMLElement>('[role="tabpanel"] [data-review-index]')??[])
    const visible=cards.find(card=>card.getBoundingClientRect().bottom>100)
    anchor.current=visible?{index:visible.dataset.reviewIndex!,top:visible.getBoundingClientRect().top}:null
    host.current?.querySelectorAll<HTMLMediaElement>('audio,video').forEach(media=>media.pause())
    setSelectedId(id)
  }
  useEffect(()=>{
    const id=completed[0]?.id
    if(newest.current&&id&&newest.current!==id)select(id)
    newest.current=id
  },[completed[0]?.id])
  useClientLayoutEffect(()=>{
    if(!anchor.current)return
    const saved=anchor.current
    const card=host.current?.querySelector<HTMLElement>(`[role="tabpanel"] [data-review-index="${saved.index}"]`)
    if(card)window.scrollBy(0,card.getBoundingClientRect().top-saved.top)
    anchor.current=null
  },[selected?.id])
  return <div className="voice-job-results" ref={host}>
    {active.length > 0 && <section className="voice-active-tasks" aria-label={uiText('当前生成任务')}><h3>{uiText('当前生成任务')}</h3>
      {active.map(job => <div key={job.id} className="voice-active-task"><div className="voice-active-task__main"><p className="card__hint">{modelName(job)}</p><VoiceTaskProgress job={job}/></div><TaskActions key={job.status} job={job}/><ReadySentences job={job}/></div>)}
    </section>}
    {latestFailure&&<FailureRecovery job={latestFailure}/>}
    <h3>{uiText('可试听候选（{0}）', [completed.length])}</h3>
    {!completed.length && <p className="card__hint">{uiText('暂无已完成的候选。生成成功后，可在这里试听。')}</p>}
    {completed.length>1&&<div className="candidate-tabs" role="tablist" aria-label={uiText('候选版本')} onKeyDown={event=>{
      if(!['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return
      event.preventDefault()
      const current=completed.findIndex(job=>job.id===selected?.id)
      const index=event.key==='Home'?0:event.key==='End'?completed.length-1:(current+(event.key==='ArrowRight'?1:-1)+completed.length)%completed.length
      select(completed[index].id)
      event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')[index]?.focus({preventScroll:true})
    }}>{completed.map((job,index)=><button type="button" role="tab" id={`candidate-tab-${job.id}`} aria-controls={`candidate-panel-${job.id}`} aria-selected={selected?.id===job.id} tabIndex={selected?.id===job.id?0:-1} key={job.id} onClick={()=>select(job.id)}>
      <CandidateLabel job={job} number={completed.length-index}/>
    </button>)}</div>}
    {selected&&<section className="voice-candidate" role="tabpanel" id={`candidate-panel-${selected.id}`} aria-labelledby={completed.length>1?`candidate-tab-${selected.id}`:undefined} aria-label={completed.length===1?uiText('候选 {0}',[1]):undefined} key={selected.id}>
      <div className="voice-candidate__heading">{completed.length===1&&<strong className="voice-candidate__name"><CandidateLabel job={selected} number={1}/></strong>}<p>{modelName(selected)}</p><AudioQualityNotice job={selected}/></div>
      {!hideCandidateActions&&<CandidateActions job={selected} />}{children(selected)}
    </section>}
    {failed.length > 0 && <details className="voice-failed-history"><summary>{uiText('未完成任务（{0}）', [failed.length])}</summary>
      {failed.map((job, index) => <section key={job.id} className="voice-candidate">
        <div className="voice-failed-summary"><strong>{uiText('记录 {0}', [failed.length - index])} · {modelName(job)}</strong><span>{uiText('文稿 {0} 字 · 已完成 {1}/{2} 段',[job.options.text.length,job.completedSegments,job.totalSegments])}</span></div>
        <p className="voice-failed-error" role="status">{uiText(job.errorMessage || '本次生成未产生可试听音频。')}</p>
        <VoiceDiagnostics job={job}/>
        {job.id!==latestFailure?.id&&<><TaskActions key={job.status} job={job}/><RetryMissingSegments job={job}/></>}
        <CandidateActions job={job}/><ReadySentences job={job}/>
        <details className="voice-candidate-script"><summary>{uiText('查看本次生成文稿（{0} 字符）', [job.options.text.length])}</summary><p>{job.options.text}</p></details>
      </section>)}
    </details>}
  </div>
}

/** Name (or number), the sentence this version changed, and the final mark — shared by tabs and a lone candidate. */
function CandidateLabel({job,number}:{job:ResultJob;number:number}) {
  const changed=job.options.regenerated_index
  return <>{job.options.candidate_name||uiText('候选 {0}',[number])}
    {changed!=null&&<small> · {uiText('改第 {0} 句',[(job.options.segments?.findIndex(line=>line.index===changed)??-1)+1||changed+1])}</small>}
    {job.options.candidate_final&&<> · {uiText('最终版')}</>}</>
}

function FailureRecovery({job}:{job:ResultJob}) {
  useLocale()
  return <section className="voice-recovery-card" aria-label={uiText('未完成任务恢复操作')}>
    <div><strong>{uiText('上次生成未完成')}</strong><span>{uiText('已完成 {0}/{1} 段',[job.completedSegments,job.totalSegments])}</span></div>
    <p>{uiText(job.errorMessage||'可继续已完成的任务。')}</p>
    <TaskActions job={job}/><RetryMissingSegments job={job}/>
  </section>
}

function VoiceDiagnostics({job}:{job:ResultJob}) {
  const [report,setReport]=useState<{failure:Record<string,unknown>;runnerLog:string}|null>(null)
  const [error,setError]=useState('')
  return <details className="voice-diagnostics" onToggle={event=>{
    if(!event.currentTarget.open||report)return
    void api.voiceDiagnostics(job.sessionId,job.id).then(setReport).catch(e=>setError(e instanceof Error?e.message:'读取运行日志失败'))
  }}><summary>{uiText('查看生成诊断日志')}</summary>
    {error&&<p role="alert">{uiText(error)}</p>}
    {report&&<><p>{uiText('失败阶段：{0} · 已完成 {1}/{2} 段 · 已运行 {3} 秒',[String(report.failure.stage??'未知'),String(report.failure.completed??0),String(report.failure.total??0),String(report.failure.elapsed_seconds??'—')])}</p>
      <pre>{report.runnerLog||uiText('没有可用的模型运行日志')}</pre></>}
  </details>
}

function AudioQualityNotice({job}:{job:ResultJob}) {
  const quality=job.options.audio_quality
  if(!quality)return null
  if(!quality.warnings.length)return <span className="voice-quality-note" title={uiText('已检查 {0} 段音频：文件与采样完整性通过；文字准确性请查看逐段核对。',[quality.checkedSegments])}>✓ {uiText('已检查 {0} 段音频',[quality.checkedSegments])} · {uiText('文件与采样完整')}</span>
  return <details className="voice-quality-note voice-quality-note--warning"><summary>{uiText('音频质量提醒：{0} 段需试听检查',[quality.warnings.length])}</summary>
    <ul>{quality.warnings.map(item=><li key={item.index}>{uiText('第 {0} 段',[item.index+1])} · {item.warnings.map(code=>uiText(code==='possible_clipping'?'可能削波':'直流偏移')).join('、')} · {uiText('峰值 {0}，RMS {1}',[item.peak??'—',item.rms??'—'])}</li>)}</ul>
  </details>
}

function RetryMissingSegments({job}:{job:ResultJob}) {
  useLocale()
  const ready=new Set(job.readySegments?.map(line=>line.index)??[])
  const missing=(job.options.parts??[]).flatMap((part,index)=>'text'in part&&!ready.has(index)?[{index,text:part.text}]:[])
  if(job.model!=='qwen3-tts-base'||!job.options.long_form||!missing.length||!job.canResume)return null
  return <details className="voice-retry-segments"><summary>{uiText('缩短并重试未完成片段（{0}）',[missing.length])}</summary>
    {missing.map(({index,text})=><RetrySegment key={index} job={job} index={index} initialText={text}/>)}
  </details>
}

function RetrySegment({job,index,initialText}:{job:ResultJob;index:number;initialText:string}) {
  const [text,setText]=useState(initialText)
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  return <details className="voice-retry-segment">
    <summary>{uiText('第 {0} 段 · {1} 个有效字词',[index+1,effectiveUnits(initialText)])}</summary>
    <label>{uiText('缩短本段文字后重试')}<textarea rows={3} maxLength={240} value={text} onChange={event=>setText(event.target.value)}/></label>
    <button className="btn btn--primary" disabled={busy||!text.trim()} onClick={async()=>{
      setBusy(true);setError('')
      try{await api.retryVoiceSegment(job.sessionId,job.id,index,text)}
      catch(e){setError(e instanceof Error?e.message:'重试失败，请稍后再试')}
      finally{setBusy(false)}
    }}>{uiText(busy?'正在排队…':'只重试此段')}</button>
    {error&&<p role="alert">{uiText(error)}</p>}
  </details>
}

function TaskActions({job}:{job:ResultJob}) {
  const lock = useRef(false)
  const [busy,setBusy] = useState(false)
  const [error,setError] = useState('')
  const [requested,setRequested] = useState(false)
  const active = job.status === 'QUEUED' || job.status === 'GENERATING'
  const act = async (action:'stop'|'resume') => {
    if(lock.current)return
    lock.current=true;setBusy(true);setError('')
    try { await api.controlVoiceJob(job.sessionId,job.id,action);setRequested(true) }
    catch(e){setError(e instanceof Error?e.message:'操作失败，请重试')}
    finally{lock.current=false;setBusy(false)}
  }
  return <div className="workflow-actions">
    {active ? <button className="btn" disabled={busy||requested||job.stopRequested} onClick={()=>void act('stop')}>{uiText(requested||job.stopRequested?'正在停止…':'停止生成')}</button> : job.canResume && <button className="btn" disabled={busy||requested} onClick={()=>void act('resume')}>{uiText(requested?'正在恢复…':'继续剩余部分')}</button>}
    {error&&<p role="alert">{uiText(error)}</p>}
  </div>
}
function ReadySentences({job}:{job:ResultJob}) {
  const ready=job.readySegments??[]
  if(!ready.length)return null
  const latest=ready[ready.length-1]
  // One compact row per sentence and no inner scroll box, so every finished sentence is visible at a glance.
  return <section className="ready-sentences voice-ready-segments" aria-label={uiText('已完成句子')}>
    <h4>{uiText('已完成句子')} <span>{ready.length}{job.totalSegments?` / ${job.totalSegments}`:''}</span></h4>
    <ol>{ready.map(line=><li key={line.index} className={line===latest?'is-latest':undefined}>
      <b>{uiText('第 {0} 句',[line.ordinal+1])}{line.role&&<> · {line.role}</>}</b>
      <p title={line.text}>{line.text}</p>
      <CompactAudioPlayer src={api.voiceSentenceUrl(job.sessionId,job.id,line.index)} durationMs={line.durationMs} label={uiText('试听第 {0} 句',[line.ordinal+1])}/>
      <SentenceDownload ordinal={line.ordinal} href={api.voiceSentenceDownloadUrl(job.sessionId,job.id,line.index,sentenceFileName(line.ordinal,line.role))}/>
    </li>)}</ol>
  </section>
}

export function CandidateActions({job}:{job:ResultJob}) {
  const [editing,setEditing]=useState(false)
  const [name,setName]=useState(job.options.candidate_name??'')
  const [confirmDelete,setConfirmDelete]=useState(false)
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const lock=useRef(false)
  const act=async(operation:()=>Promise<unknown>)=>{
    if(lock.current)return
    lock.current=true;setBusy(true);setError('')
    try{await operation();setEditing(false);setConfirmDelete(false)}
    catch(e){setError(e instanceof Error?e.message:'操作失败，请重试')}
    finally{lock.current=false;setBusy(false)}
  }
  const completed=job.status==='COMPLETED'&&!!job.resultVersionId
  return <details className="candidate-actions"><summary>{uiText('候选管理')}</summary>
    <div className="workflow-actions">
      {completed&&<><button className="btn btn--link" disabled={busy} onClick={()=>{setName(job.options.candidate_name??'');setEditing(!editing)}}>{uiText('命名候选')}</button>
      <button className="btn btn--link" disabled={busy} onClick={()=>void act(()=>api.updateVoiceCandidate(job.sessionId,job.id,{final:!job.options.candidate_final}))}>{uiText(job.options.candidate_final?'取消最终版标记':'设为最终版')}</button></>}
      <button className="btn btn--link" disabled={busy} onClick={()=>setConfirmDelete(true)}>{uiText('删除此记录')}</button>
    </div>
    {job.options.regenerated_index!=null&&<p className="card__hint">{uiText('本次修改：第 {0} 句', [(job.options.segments?.findIndex(line=>line.index===job.options.regenerated_index)??-1)+1 || job.options.regenerated_index+1])}</p>}
    {editing&&<form onSubmit={e=>{e.preventDefault();void act(()=>api.updateVoiceCandidate(job.sessionId,job.id,{name}))}}><label>{uiText('候选名称')}<input maxLength={80} value={name} onChange={e=>setName(e.target.value)}/></label><button className="btn" disabled={busy}>{uiText('保存')}</button></form>}
    {confirmDelete&&<div role="alert"><p>{uiText('删除此记录及其音频？此操作不可撤销。')}</p><button className="btn" disabled={busy} onClick={()=>void act(()=>api.deleteVoiceCandidate(job.sessionId,job.id))}>{uiText('确认删除')}</button><button className="btn" disabled={busy} onClick={()=>setConfirmDelete(false)}>{uiText('取消')}</button></div>}
    {error&&<p role="alert">{uiText(error)}</p>}
  </details>
}
