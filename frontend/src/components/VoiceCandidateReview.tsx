import { matchesReviewFilter, reviewCategory, type ReviewFilter } from '../lib/reviewFilters'
import { uiLabel, uiText, useLocale } from "../lib/i18n"
import { useEffect, useRef, useState } from 'react'
import { api } from '../lib/api'
import type { ReferenceQuality, VoiceJob, VoiceVerification, VoiceSegment, VoiceModel } from '../types/api'
import { VoiceSentencePreview } from './VoiceSentencePreview'

export function ReferenceQualityPanel({ quality }: { quality?: ReferenceQuality | null }) {
  useLocale()
  if (!quality) return null
  const passScore = quality.passScore ?? 70
  const facts = <>{quality.durationSeconds}{uiText("秒 · 声音活跃约")}{quality.activeSeconds}{uiText("秒 · 音量")}{quality.rmsDbfs}{uiText("dBFS · 削波")}{(quality.clippingRatio * 100).toFixed(1)}%{typeof quality.noiseFloorDb === 'number' && <>{uiText(" · 底噪")}{quality.noiseFloorDb}{uiText(" dB")}</>}</>
  if (typeof quality.score !== 'number') return <section className="voice-check" aria-label={uiText("参考声音检查")}>
    <strong>{uiText("参考声音：")}{quality.level === 'pass' ? uiText("基础检查通过") : quality.level === 'warning' ? uiText("建议试听确认") : uiText("需要重新录制")}</strong>
    <p>{facts}</p>
    {quality.messages.map(message => <p key={message}>{uiLabel(message)}</p>)}
    <p className="card__hint">{uiLabel(quality.limitations)}</p>
  </section>
  const hints = quality.scoreItems?.filter(item => item.hint) ?? []
  const breakdown = <ScoreBreakdown items={quality.scoreItems ?? []}/>
  const verdict = quality.level === 'unusable' ? uiText("低于 {0} 分，需要重新录制", [passScore]) : quality.level === 'pass' ? uiText("录音条件良好，可以使用") : uiText("可以使用，按提示改进效果更好")
  return <section className={`voice-check voice-score voice-score--${quality.level}`} aria-label={uiText("参考声音评分")}>
    <div className="voice-score__head">
      <span className="voice-score__value" aria-label={uiText("评分 {0} 分", [quality.score])}>{quality.score}<small>/100</small></span>
      <div><strong>{verdict}<span className="voice-score__info" title={uiText(quality.limitations)} aria-label={uiText(quality.limitations)}>ⓘ</span></strong><small>{uiText("需达到 {0} 分才能使用", [passScore])} · {facts}</small></div>
    </div>
    {!!quality.scoreItems?.length && (hints.length > 0 || quality.level === 'unusable' ? breakdown : <details className="voice-score__details"><summary>{uiText("查看评分明细")}</summary>{breakdown}</details>)}
    {hints.length > 0 ? <ul className="voice-score__hints">{hints.map(item => <li key={item.key}>{uiText(item.hint ?? '')}</li>)}</ul>
      : quality.messages.length > 0 && <ul className="voice-score__hints">{quality.messages.map(message => <li key={message}>{uiLabel(message)}</li>)}</ul>}
  </section>
}
function ScoreBreakdown({ items }: { items: NonNullable<ReferenceQuality['scoreItems']> }) {
  return <ul className="voice-score__items">{items.map(item => <li key={item.key} className={item.hint ? 'is-low' : undefined}>
      <span>{uiText(item.label)}</span><span className="voice-score__bar"><span style={{ width: `${Math.round(item.score / item.max * 100)}%` }}/></span><b>{Math.round(item.score)}/{item.max}</b>
    </li>)}</ul>
}

type CheckLine = NonNullable<VoiceVerification['segments']>[number]
type ReviewLine = VoiceSegment & {role?:string;model?:string;style?:string;speed?:number}
const issueLabels:Record<string,string>={possible_omission:'疑似漏字',possible_extra:'疑似多读',possible_repeat:'疑似重复',possible_misread:'文字不一致'}

function HighlightedText({text,line}:{text:string;line?:CheckLine}) {
  const needles=line?.issues.map(issue=>issue.expected).filter(Boolean)??[]
  if(!needles.length)return <>{text}</>
  const ranges=Array.from({length:text.length},(_,index)=>needles.some(word=>text.startsWith(word,index))?{start:index,end:index+Math.max(...needles.filter(word=>text.startsWith(word,index)).map(word=>word.length))}:null).filter(range=>range!==null)
  const output=[];let cursor=0
  for(const range of ranges){if(range.start<cursor)continue;output.push(text.slice(cursor,range.start),<mark key={range.start}>{text.slice(range.start,range.end)}</mark>);cursor=range.end}
  output.push(text.slice(cursor));return <>{output}</>
}

export function UnifiedSentenceReview({job,lines,disabled=false,models=[],onRegenerate,onEditLine}: {
  job:Pick<VoiceJob,'id'|'sessionId'|'verification'> & {options?:{ignored_review_indexes?:number[];regenerated_index?:number}};lines:ReviewLine[];disabled?:boolean;models?:VoiceModel[];
  onRegenerate?:(index:number,text:string,style?:string,speed?:number)=>Promise<void>;onEditLine?:(index:number)=>void
}) {
  useLocale()
  const [filter,setFilter]=useState<ReviewFilter>(job.options?.regenerated_index!=null?'all':job.verification?.segments?.length?'problems':'all')
  const [expanded,setExpanded]=useState<number|null>(null)
  const [ignoredOverride,setIgnoredOverride]=useState<number[]|null>(null)
  const [ignoring,setIgnoring]=useState(false)
  const ignored=ignoredOverride??job.options?.ignored_review_indexes??[]
  useEffect(()=>{if(ignoredOverride&&JSON.stringify(ignoredOverride)===JSON.stringify(job.options?.ignored_review_indexes??[]))setIgnoredOverride(null)},[ignoredOverride,job.options?.ignored_review_indexes])
  const [submittedLine,setSubmittedLine]=useState<number|null>(null)
  const [submitted,setSubmitted]=useState<VoiceVerification|null>(null)
  const [checkingRequest,setCheckingRequest]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState('')
  const lock=useRef(false)
  const [editing,setEditing]=useState<number|null>(null)
  const [edits,setEdits]=useState<Record<number,{text:string;style?:string;speed?:number}>>({})
  useEffect(()=>{if(submitted?.runId===job.verification?.runId)setSubmitted(null)},[submitted,job.verification?.runId])
  const report=submitted??job.verification
  const checks=new Map(report?.segments?.map(line=>[line.index,line]))
  const problem=(line:ReviewLine)=>{const check=checks.get(line.index);return matchesReviewFilter('problems',check,ignored.includes(line.index))}
  const failedCount=report?.segments?.filter(line=>line.errorCode).length??0
  const visible=lines.filter(line=>matchesReviewFilter(filter,checks.get(line.index),ignored.includes(line.index)))
  const checking=checkingRequest||report?.status==='QUEUED'||report?.status==='RUNNING'
  const issueCount=report?.issueCount??report?.segments?.reduce((sum,line)=>sum+line.issueCount,0)??0
  const checkedCount=report?.segments?.length??report?.total??0
  const reviewStatus=checking?uiText('核对进度 {0}/{1}',[report?.completed??0,report?.total??lines.length])
    :report?.resultsFromPreviousCheck?uiText('显示上次核对结果')
    :report?.status==='COMPLETED'?issueCount?uiText('已核对 {0} 句 · {1} 处差异',[checkedCount,issueCount]):uiText('核对通过 · {0} 句',[checkedCount])
    :report?.status==='PARTIAL'?uiText('核对未全部完成')
    :report?.status==='FAILED'?uiText('核对失败')
    :report?.status==='UNAVAILABLE'?uiText('自动核对暂不可用')
    :uiText('尚未自动核对')
  const regenerate=async(line:ReviewLine,edited:boolean)=>{
    if(!onRegenerate||disabled||lock.current)return
    lock.current=true;setBusy(true);setError('')
    const value=edited?edits[line.index]:line
    try{await onRegenerate(line.index,value.text,value.style,value.speed);setEditing(null);setSubmittedLine(line.index)}
    catch(e){setError(e instanceof Error?e.message:'重新生成失败')}
    finally{lock.current=false;setBusy(false)}
  }
  return <section className="unified-review" aria-label={uiText('逐句试听与核对')} onKeyDown={event=>{
    if(event.altKey||event.ctrlKey||event.metaKey||event.shiftKey)return
    const target=event.target as HTMLElement
    if(target.closest('input,textarea,select,[contenteditable="true"]'))return
    const card=target.closest<HTMLElement>('[data-review-index]')
    if(!card)return
    if(event.key===' '&&!target.closest('button,a,summary')){event.preventDefault();card.querySelector<HTMLButtonElement>('[data-player-toggle]')?.click()}
    if(event.key==='ArrowDown'||event.key==='ArrowUp'){
      const cards=Array.from(event.currentTarget.querySelectorAll<HTMLElement>('[data-review-index]'))
      const next=cards[cards.indexOf(card)+(event.key==='ArrowDown'?1:-1)]
      if(next){event.preventDefault();next.focus({preventScroll:true});next.scrollIntoView({block:'nearest'})}
    }
  }}>
    <div className="review-toolbar">
      <strong>{uiText('逐句试听与核对')}</strong>
      <span className={`unified-review-status${checking?' is-running':''}${failedCount?' has-failures':''}`} role="status">{reviewStatus}{failedCount?uiText(' · {0} 句未完成核对',[failedCount]):''}</span>
      {lines.length>1&&<select className="review-filter" aria-label={uiText('筛选核对句子')} value={filter} onChange={e=>setFilter(e.target.value as ReviewFilter)}>
        {(['problems','priority','wording','unchecked','ignored','all'] as ReviewFilter[]).map(key=><option value={key} key={key}>{uiText(({problems:'有差异',priority:'漏字／多读／重复',wording:'文字差异',unchecked:'未核对／核对失败',ignored:'已忽略',all:'全部句子'})[key])} ({lines.filter(line=>matchesReviewFilter(key,checks.get(line.index),ignored.includes(line.index))).length})</option>)}
      </select>}
      <details className="review-help"><summary aria-label={uiText('试听快捷键与核对说明')} title={uiText('试听快捷键与核对说明')}>ⓘ</summary><div className="review-help__content">{report?.message&&<p>{uiLabel(report.message)}</p>}{report?.resultsFromPreviousCheck&&<p>{uiText('以下是上次核对结果，不代表本次核对已完成。')}</p>}<p>{uiText('聚焦句子后，空格播放或暂停，上下键切换句子。')}</p><p>{uiText('漏字、多读和重复优先试听；文字差异不等于读音错误。')}</p><p>{uiText('忽略仅隐藏待处理提示，不删除音频或改变转写结果。')}</p><p>{uiLabel(report?.disclaimer??'自动核对用于定位疑似文字差异，不能代替试听。')}</p></div></details>
      <button type="button" className="iconbtn review-recheck-button" aria-label={uiText(checking?'核对中…':report?'重新核对':'开始核对')} title={uiText(checking?'核对中…':report?'重新核对':'开始核对')} disabled={checking} onClick={async()=>{
        setCheckingRequest(true);setError('')
        try{const updated=await api.verifyVoice(job.sessionId,job.id);setSubmitted(updated.verification??null)}catch(e){setError(e instanceof Error?e.message:'核对提交失败')}finally{setCheckingRequest(false)}
      }}>↻</button>
    </div>
    {report?.status==='COMPLETED'&&issueCount>0&&<p className="voice-review-guidance" role="note">{uiText('差异仅用于定位试听，不要求全部处理；不会阻止导入剪辑或下载 WAV。')}</p>}
    {error&&<p role="alert">{uiLabel(error)}</p>}
    {!visible.length&&<p>{uiText('当前筛选下没有句子。')}<button type="button" className="btn btn--link" onClick={()=>setFilter('all')}>{uiText('查看全部句子')}</button></p>}
    {submittedLine!==null&&<p role="status">{uiText('第 {0} 句已提交重生成；完成后自动合并为新的整段候选，其余句子复用。',[lines.findIndex(line=>line.index===submittedLine)+1])}</p>}
    {visible.map(line=>{
      const ordinal=lines.findIndex(item=>item.index===line.index),check=checks.get(line.index),value=edits[line.index]??line,model=models.find(item=>item.id===line.model)
      return <VoiceSentencePreview key={line.index} sessionId={job.sessionId} line={line} ordinal={ordinal} role={line.role} problem={problem(line)} candidateChange={job.options?.regenerated_index===line.index} expanded={expanded===line.index||editing===line.index} missingAudio={check?.errorCode==='AUDIO_MISSING'}
        textContent={<HighlightedText text={line.text} line={!ignored.includes(line.index)&&(expanded===line.index||reviewCategory(check)==='priority')?check:undefined}/>}
        status={<button type="button" className="sentence-status" data-priority={ignored.includes(line.index)?'ignored':reviewCategory(check)} aria-expanded={expanded===line.index} onClick={()=>setExpanded(expanded===line.index?null:line.index)}>{uiText(ignored.includes(line.index)?'已忽略':!check?'未核对':check.errorCode?'未完成核对':check.matches?'核对通过':'{0} 处差异',[check?.issueCount??0])}</button>}
        actions={onRegenerate&&<div className="sentence-actions"><button type="button" className="btn" disabled={disabled||busy} onClick={()=>void regenerate(line,false)}>{uiText('重生成此句')}</button>
          <button type="button" className="btn btn--link" disabled={disabled||busy} aria-expanded={editing===line.index} onClick={()=>{setEdits(old=>({...old,[line.index]:old[line.index]??{text:line.text,style:line.style,speed:line.speed}}));setEditing(editing===line.index?null:line.index)}}>{uiText('编辑')}</button></div>}>
        {expanded===line.index&&<div className="sentence-difference">
          {check?.errorMessage?<p>{uiLabel(check.errorMessage)}</p>:check?<p>{uiText('转写：')}{check.recognized||uiText('（未识别到文字）')}</p>:<p>{uiText('尚无核对结果，请先开始核对。')}</p>}
          {check?.issues.map((issue,index)=><p key={index}>{uiLabel(issueLabels[issue.kind]??'疑似差异')}：{issue.expected||uiText('（无）')} → {issue.recognized||uiText('（无）')}</p>)}
          {job.options&&<button type="button" className="btn btn--link" disabled={ignoring} onClick={async()=>{
            if(ignoring)return
            setIgnoring(true);setError('')
            const next=ignored.includes(line.index)?ignored.filter(index=>index!==line.index):[...ignored,line.index].sort((a,b)=>a-b)
            try{await api.updateVoiceCandidate(job.sessionId,job.id,{ignored_index:line.index,ignored:!ignored.includes(line.index)});setIgnoredOverride(next)}catch(e){setError(e instanceof Error?e.message:'忽略标记保存失败')}finally{setIgnoring(false)}
          }}>{uiText(ignored.includes(line.index)?'恢复核对提示':'忽略此句提示')}</button>}
        </div>}
        {onEditLine&&<button type="button" className="btn" onClick={()=>onEditLine(line.index)}>{uiText('修改这句')}</button>}
        {editing===line.index&&<fieldset className="dialogue-line" disabled={disabled||busy}><p className="sentence-context">{uiText('上文：')}{lines[ordinal-1]?.text??uiText('文稿开头')}<br/>{uiText('下文：')}{lines[ordinal+1]?.text??uiText('文稿结尾')}</p><p className="card__hint">{uiText('仅替换此句，完成后自动合并为新的整段候选。')}</p><label>{uiText('本句文字')}<textarea autoFocus rows={2} maxLength={240} value={value.text} onChange={e=>setEdits(old=>({...old,[line.index]:{...value,text:e.target.value}}))}/></label>
          {model?.style&&<label>{uiText('本句语气')}<input maxLength={200} value={value.style??''} onChange={e=>setEdits(old=>({...old,[line.index]:{...value,style:e.target.value}}))}/></label>}
          {model?.speed&&<label>{uiText('本句语速')}<input type="number" min={.5} max={2} step={.05} value={value.speed??1} onChange={e=>setEdits(old=>({...old,[line.index]:{...value,speed:Number(e.target.value)}}))}/></label>}
          <button type="button" className="btn btn--primary" disabled={!value.text.trim()} onClick={()=>void regenerate(line,true)}>{uiText('保存并重生成')}</button><button type="button" className="btn btn--link" onClick={()=>setEditing(null)}>{uiText('取消')}</button>
        </fieldset>}
      </VoiceSentencePreview>
    })}
  </section>
}

export function VoiceVerificationPanel({job,onEditLine}:{job:Pick<VoiceJob,'id'|'sessionId'|'verification'>;onEditLine?:(index:number)=>void}) {
  return <UnifiedSentenceReview job={job} lines={job.verification?.segments?.map(line=>({...line,text:line.expected}))??[]} onEditLine={onEditLine}/>
}
export function VoiceCandidateReview({job,disabled,onNewJob,showReferenceDetails=true}:{job:VoiceJob;parent?:VoiceJob;disabled:boolean;onNewJob:(job:VoiceJob)=>void;showReferenceDetails?:boolean}) {
  useLocale()
  return <div className="voice-candidate-review">
    {showReferenceDetails&&job.referenceCheck&&<details className="voice-reference-details"><summary>{uiText('参考声音检查')}</summary><ReferenceQualityPanel quality={job.referenceCheck}/></details>}
    {!job.options.segments?.length&&<p className="card__hint">{uiText('旧候选未保存逐句音频；重新完整生成一次后即可使用单句重生成。')}</p>}
    <UnifiedSentenceReview job={job} lines={job.options.segments??[]} disabled={disabled} onRegenerate={job.options.segments?.length?async(index,text)=>{onNewJob(await api.regenerateVoice(job.sessionId,job.id,index,text))}:undefined}/>
  </div>
}
