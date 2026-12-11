import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { api } from '../lib/api'
import { CompactAudioPlayer } from './CompactAudioPlayer'
import { SentenceDownload, sentenceFileName } from './SentenceDownload'
import { uiText, useLocale } from '../lib/i18n'
import type { VoiceJob } from '../types/api'
import { VoiceTaskProgress } from './VoiceTaskProgress'

const useClientLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect

type ResultJob = Omit<VoiceJob, 'options'> & { options: { text: string; candidate_name?:string; candidate_final?:boolean; regenerated_index?:number; segments?:{index:number}[] } }

export function VoiceJobResults<T extends ResultJob>({ jobs, modelName, children }: {
  jobs: T[]; modelName: (job: T) => string; children: (job: T) => ReactNode
}) {
  useLocale()
  const [selectedId,setSelectedId]=useState<string|null>(null)
  const host=useRef<HTMLDivElement>(null)
  const anchor=useRef<{index:string;top:number}|null>(null)
  const active = jobs.filter(job => job.status === 'QUEUED' || job.status === 'GENERATING')
  const completed = jobs.filter(job => job.status === 'COMPLETED' && job.resultVersionId)
  const failed = jobs.filter(job => job.status === 'FAILED' || job.status === 'CANCELLED' || (job.status === 'COMPLETED' && !job.resultVersionId))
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
    {active.length > 0 && <section aria-label={uiText('当前生成任务')}><h3>{uiText('当前生成任务')}</h3>
      {active.map(job => <div key={job.id}><p className="card__hint">{modelName(job)}</p><VoiceTaskProgress job={job}/><TaskActions key={job.status} job={job}/><ReadySentences job={job}/></div>)}
    </section>}
    <h3>{uiText('可试听候选（{0}）', [completed.length])}</h3>
    {!completed.length && <p className="card__hint">{uiText('暂无已完成的候选。生成成功后，可在这里试听。')}</p>}
    {!!completed.length&&<div className="candidate-tabs" role="tablist" aria-label={uiText('候选版本')} onKeyDown={event=>{
      if(!['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return
      event.preventDefault()
      const current=completed.findIndex(job=>job.id===selected?.id)
      const index=event.key==='Home'?0:event.key==='End'?completed.length-1:(current+(event.key==='ArrowRight'?1:-1)+completed.length)%completed.length
      select(completed[index].id)
      event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')[index]?.focus({preventScroll:true})
    }}>{completed.map((job,index)=><button type="button" role="tab" id={`candidate-tab-${job.id}`} aria-controls={`candidate-panel-${job.id}`} aria-selected={selected?.id===job.id} tabIndex={selected?.id===job.id?0:-1} key={job.id} onClick={()=>select(job.id)}>
      {job.options.candidate_name||uiText('候选 {0}',[completed.length-index])}{job.options.regenerated_index!=null&&<small> · {uiText('改第 {0} 句',[(job.options.segments?.findIndex(line=>line.index===job.options.regenerated_index)??-1)+1||job.options.regenerated_index+1])}</small>}{job.options.candidate_final&&<> · {uiText('最终版')}</>}
    </button>)}</div>}
    {selected&&<section className="voice-candidate" role="tabpanel" id={`candidate-panel-${selected.id}`} aria-labelledby={`candidate-tab-${selected.id}`} key={selected.id}>
      <p className="card__hint">{modelName(selected)}</p><CandidateActions job={selected}/>{children(selected)}
    </section>}
    {failed.length > 0 && <details className="voice-failed-history" open={active.length === 0 && failed.some(job => job.canResume) || undefined}><summary>{uiText('未完成任务（{0}）', [failed.length])}</summary>
      {failed.map((job, index) => <section key={job.id} className="voice-candidate">
        <strong>{uiText('记录 {0}', [failed.length - index])} · {modelName(job)}</strong>
        <TaskActions key={job.status} job={job}/><CandidateActions job={job}/><ReadySentences job={job}/><p>{uiText(job.errorMessage || '本次生成未产生可试听音频。')}</p>
        <details className="voice-candidate-script"><summary>{uiText('查看本次生成文稿（{0} 字符）', [job.options.text.length])}</summary><p>{job.options.text}</p></details>
      </section>)}
    </details>}
  </div>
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
  return <section className="ready-sentences" aria-label={uiText('已完成句子')}>
    <h4>{uiText('已完成句子')} <span>{ready.length}{job.totalSegments?` / ${job.totalSegments}`:''}</span></h4>
    <ol>{ready.map(line=><li key={line.index} className={line===latest?'is-latest':undefined}>
      <b>{uiText('第 {0} 句',[line.ordinal+1])}{line.role&&<> · {line.role}</>}</b>
      <p title={line.text}>{line.text}</p>
      <CompactAudioPlayer src={api.voiceSentenceUrl(job.sessionId,job.id,line.index)} durationMs={line.durationMs} label={uiText('试听第 {0} 句',[line.ordinal+1])}/>
      <SentenceDownload ordinal={line.ordinal} href={api.voiceSentenceDownloadUrl(job.sessionId,job.id,line.index,sentenceFileName(line.ordinal,line.role))}/>
    </li>)}</ol>
  </section>
}

function CandidateActions({job}:{job:ResultJob}) {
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
