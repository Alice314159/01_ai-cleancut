import { ScriptCleanup } from './ScriptCleanup'
import { uiLabel, uiText, useLocale } from "../lib/i18n"
import { ReferenceQualityPanel, VoiceCandidateReview } from './VoiceCandidateReview'
import { CandidateActions as VoiceCandidateActions, VoiceJobResults } from './VoiceJobResults'
import { voiceEntryStep } from '../lib/workflow'
import { VoiceDraftBoundary, useVoiceDraftSaving, type LoadedVoiceDraft } from '../lib/voiceDraft'
import { VoiceLibrary } from './VoiceLibrary'
import { DocumentImport } from './DocumentImport'
import { useEffect, useMemo, useRef, useState, type SyntheticEvent } from 'react'
import { languageFor } from './LanguageOptions'
import { EditPreview } from './EditPreview'
import { api } from '../lib/api'
import { tc } from '../lib/format'
import type { VoiceJob, VoiceModel } from '../types/api'
import type { RetakeTarget } from './RetakeDialog'
import { pollDelay } from '../lib/pollDelay'

/** The engine the user picked last; a saved voice keeps its reference but does not switch the engine. */
const LAST_MODEL_KEY = 'cleancut.voiceModel'
type VoiceDraft = { text?: string; referenceText?: string; modelId?: string; style?: string; speed?: number; strength?: number; paragraphPause?: number; segmentTarget?:35|65|95; language?: 'auto'|'zh'|'en'; voiceStep?: number; voiceProfileId?: string | null }
type PlannedPart = { text:string } | { pause_ms:number }
type PlannedScript = Awaited<ReturnType<typeof api.planVoiceScript>>

function joinPlannedText(left:string,right:string) {
  return left.trimEnd() + (/[p{L}p{N}]$/u.test(left) && /^[\p{L}\p{N}]/u.test(right) ? ' ' : '') + right.trimStart()
}

function PlannedSegment({parts,index,onChange,maxUnits}:{parts:PlannedPart[];index:number;onChange:(parts:PlannedPart[])=>void;maxUnits:number}) {
  const [splitAt,setSplitAt]=useState(0)
  const part=parts[index]
  if(!part)return null
  if('pause_ms'in part)return <li>{uiText('静音 {0} 毫秒',[part.pause_ms])}</li>
  const spokenIndex=parts.slice(0,index).filter(item=>'text'in item).length+1
  const trackCursor=(event:SyntheticEvent<HTMLTextAreaElement>)=>setSplitAt(event.currentTarget.selectionStart)
  const merge=(direction:-1|1)=>{
    const neighbor=index+direction
    if(neighbor<0||neighbor>=parts.length||!('text'in parts[neighbor]))return
    const next=[...parts]
    if(direction<0){next[index-1]={text:joinPlannedText((parts[index-1] as {text:string}).text,part.text)};next.splice(index,1)}
    else {next[index]={text:joinPlannedText(part.text,(parts[index+1] as {text:string}).text)};next.splice(index+1,1)}
    onChange(next)
  }
  const canMerge=(direction:-1|1)=>{
    const neighbor=index+direction
    if(neighbor<0||neighbor>=parts.length||!('text'in parts[neighbor]))return false
    const merged=direction<0?joinPlannedText((parts[neighbor] as {text:string}).text,part.text):joinPlannedText(part.text,(parts[neighbor] as {text:string}).text)
    const units=merged.match(/[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]|[A-Za-z]+(?:[’'][A-Za-z]+)*|\d+(?:[.,]\d+)*/g)?.length??0
    return merged.length<=240&&units<=maxUnits
  }
  const split=()=>{
    const left=part.text.slice(0,splitAt).trim(),right=part.text.slice(splitAt).trim()
    if(!left||!right)return
    const next=[...parts];next.splice(index,1,{text:left},{text:right});onChange(next)
  }
  return <li className="voice-plan-segment"><span>{part.text}</span><details><summary>{uiText('拆分或合并')}</summary>
    <textarea rows={2} readOnly aria-label={uiText('第 {0} 段拆分位置',[spokenIndex])} value={part.text} onClick={trackCursor} onKeyUp={trackCursor} onSelect={trackCursor}/>
    <small>{uiText('点击或用方向键移动光标，再按光标位置拆分。')}</small>
    <div className="workflow-actions">
      <button type="button" className="btn" disabled={!part.text.slice(0,splitAt).trim()||!part.text.slice(splitAt).trim()} onClick={split}>{uiText('按光标拆分')}</button>
      <button type="button" className="btn" disabled={!canMerge(-1)} onClick={()=>merge(-1)}>{uiText('与上一段合并')}</button>
      <button type="button" className="btn" disabled={!canMerge(1)} onClick={()=>merge(1)}>{uiText('与下一段合并')}</button>
    </div>
  </details></li>
}

function readDraft(key: string): VoiceDraft {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? '{}')
    if (!value || typeof value !== 'object') return {}
    return {
      text: typeof value.text === 'string' ? value.text.slice(0, 8000) : undefined,
      referenceText: typeof value.referenceText === 'string' ? value.referenceText.slice(0, 2000) : undefined,
      modelId: typeof value.modelId === 'string' ? value.modelId : undefined,
      style: typeof value.style === 'string' ? value.style.slice(0, 200) : undefined,
      speed: typeof value.speed === 'number' && value.speed >= .5 && value.speed <= 2 ? value.speed : undefined,
      strength: typeof value.strength === 'number' && value.strength >= 0 && value.strength <= 1 ? value.strength : undefined,
      paragraphPause: Number.isInteger(value.paragraphPause) && value.paragraphPause >= 0 && value.paragraphPause <= 5000 ? value.paragraphPause : undefined,
      segmentTarget: [35,65,95].includes(value.segmentTarget) ? value.segmentTarget : undefined,
    }
  } catch { return {} }
}

function playCandidateSentence(candidateId:string,index:number) {
  const panel=document.getElementById(`candidate-panel-${candidateId}`)
  const sentence=panel?.querySelector<HTMLElement>(`[data-review-index="${index}"]`)
  if(!sentence)return
  sentence.scrollIntoView({behavior:'smooth',block:'center'})
  sentence.focus({preventScroll:true})
  sentence.querySelector<HTMLButtonElement>('[data-player-toggle]')?.click()
}

function VoiceGenerationForm({ sessionId, target, onClose, onSaved, onEditCandidate, savedDraft, showResults = false }: {
  showResults?: boolean; savedDraft: LoadedVoiceDraft; sessionId: string; target?: RetakeTarget; onClose: () => void; onSaved: () => Promise<void>; onEditCandidate?: (job: VoiceJob) => Promise<void>
}) {
  useLocale()
  const draftKey = `cleancut.voiceDraft:${sessionId}:${target ? `${target.startMs}-${target.endMs}` : 'script'}`
  const [draft] = useState<VoiceDraft>(() => savedDraft.state ? {...readDraft(draftKey),...savedDraft.state} : readDraft(draftKey))
  const [draftSaved, setDraftSaved] = useState(true)
  const dialog = useRef<HTMLDialogElement>(null)
  const alive = useRef(true)
  const engineChosen = useRef(false)
  const [models, setModels] = useState<VoiceModel[]>([])
  const [modelId, setModelId] = useState(() => { try { return localStorage.getItem(LAST_MODEL_KEY) ?? draft.modelId ?? 'index-tts-2.5' } catch { return draft.modelId ?? 'index-tts-2.5' } })
  const modelRef = useRef(modelId)
  modelRef.current = modelId
  const [jobs, setJobs] = useState<VoiceJob[]>([])
  const [text, setText] = useState(draft.text ?? target?.text ?? '')
  const [paragraphPause, setParagraphPause] = useState(draft.paragraphPause ?? 600)
  const [segmentTarget, setSegmentTarget] = useState<35|65|95>(draft.segmentTarget ?? 65)
  const [plan, setPlan] = useState<PlannedScript | null>(null)
  const [planError, setPlanError] = useState('')
  const [unmergedText, setUnmergedText] = useState<string | null>(null)
  useEffect(() => {
    let cancelled = false
    setPlan(null); setPlanError('')
    const timer = window.setTimeout(() => {
      if (!text.trim()) { setPlan(null); setPlanError(''); return }
      void api.planVoiceScript(text, paragraphPause, modelId, segmentTarget).then((value) => { if (!cancelled) { setPlan(value); setPlanError('') } })
        .catch((e) => { if (!cancelled) { setPlan(null); setPlanError(e instanceof Error ? e.message : '分段预览失败') } })
    }, 400)
    return () => { cancelled = true; window.clearTimeout(timer) }
  }, [text, paragraphPause, modelId, segmentTarget])
  const [referenceText, setReferenceText] = useState(draft.referenceText ?? '')
  const [voiceProfileId, setVoiceProfileId] = useState<string | null>(draft.voiceProfileId ?? null)
  const [reference, setReference] = useState<File | null>(savedDraft.files.reference ?? null)
  const [language, setLanguage] = useState<'auto' | 'zh' | 'en'>(draft.language ?? 'auto')
  const [style, setStyle] = useState(draft.style ?? '')
  const [speed, setSpeed] = useState(draft.speed ?? 1)
  const [strength, setStrength] = useState(draft.strength ?? .6)
  const [voiceStep, setVoiceStep] = useState(showResults || draft.voiceStep === 3 ? 3 : draft.voiceStep === 1 ? 1 : 0)
  const advanced = useRef<HTMLDetailsElement>(null)
  const scriptInput = useRef<HTMLTextAreaElement>(null)
  const scriptCursor = useRef<number|null>(null)
  /** Insert a pause marker at the script cursor (or at the end) and keep the cursor after it. */
  const insertPause = (value: string) => {
    const marker = `[停顿:${value}]`
    const input = scriptInput.current
    const at = Math.min(scriptCursor.current ?? text.length, text.length)
    const next = (text.slice(0, at) + marker + text.slice(at)).slice(0, target ? 500 : 8000)
    setText(next); scriptCursor.current = at + marker.length
    window.requestAnimationFrame(() => { input?.focus(); input?.setSelectionRange(at + marker.length, at + marker.length) })
  }
  const initialJobsLoaded = useRef(false)
  const userNavigated = useRef(false)
  const navigateStep = (step: number) => { userNavigated.current = true; setVoiceStep(step) }
  const [busy, setBusy] = useState(false)
  const [capturingReference, setCapturingReference] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const persistentState = useMemo(()=>({text,referenceText,modelId,style,speed,strength,paragraphPause,segmentTarget,language,voiceStep,voiceProfileId}),[text,referenceText,modelId,style,speed,strength,paragraphPause,segmentTarget,language,voiceStep,voiceProfileId])
  const persistentFiles = useMemo<Record<string,File>>(()=>reference?{reference}:{} as Record<string,File>,[reference])
  const persistence = useVoiceDraftSaving(sessionId,target?`single-${target.startMs}-${target.endMs}`:'single',savedDraft.revision,persistentState,persistentFiles)

  useEffect(() => { setLanguage((current) => languageFor(modelId, current)) }, [modelId])
  useEffect(() => {
    try {
      localStorage.setItem(draftKey, JSON.stringify({ text, referenceText, modelId, style, speed, strength, paragraphPause, segmentTarget }))
      setDraftSaved(true)
    } catch { setDraftSaved(false) }
  }, [draftKey, text, referenceText, modelId, style, speed, strength, paragraphPause, segmentTarget])
  const model = models.find((item) => item.id === modelId)
  const running = jobs.some((job) => job.status === 'QUEUED' || job.status === 'GENERATING')
  const voiceSelectionBlocker = !reference ? '请先选择声音。' : !model?.configured ? '声音引擎尚未就绪，请检查引擎设置。' : model.referenceText && !referenceText.trim() ? '请补充参考声音对应的文字。' : ''
  const generationBlocker = !reference ? '请先选择声音。' : !text.trim() ? '请先填写文稿。' : !model?.configured ? '声音引擎尚未就绪，请检查引擎设置。' : model.referenceText && !referenceText.trim() ? '请补充参考声音对应的文字。' : planError || (!plan ? '正在检查文稿…' : '')
  const changePlanParts=(parts:PlannedPart[])=>setPlan(current=>current?{...current,parts,totalSegments:parts.filter(part=>'text'in part).length,pauseMs:parts.reduce((sum,part)=>sum+('pause_ms'in part?part.pause_ms:0),0)}:current)
  useEffect(() => {
    alive.current = true
    dialog.current?.showModal()
    let timer: number | undefined
    let inFlight = false
    const load = async () => {
      if (inFlight) return
      inFlight = true
      try {
        const [catalog, candidates] = await Promise.all([api.voiceModels(), api.voiceJobs(sessionId)])
        if (alive.current) {
          setModels(catalog); setJobs(candidates)
          if (!initialJobsLoaded.current) {
            initialJobsLoaded.current = true
            if (!target && !userNavigated.current) { const entry=voiceEntryStep({savedStep:draft.voiceStep,resultStep:3,hasJobs:!!candidates.length,hasActiveJobs:candidates.some(job => ['QUEUED','GENERATING'].includes(job.status)),showResults}); setVoiceStep(entry===3?3:draft.voiceStep===1?1:0) }
          }
          const available = catalog.find(item => item.configured)
          if (!engineChosen.current && available) {
            engineChosen.current = true
            if (!catalog.find(item => item.id === modelRef.current)?.configured) {
              setModelId(available.id);setLanguage((current) => languageFor(available.id, current));setStyle('');setSpeed(1);setStrength(.6)
            }
          }
          setModelId((current) => catalog.some((item) => item.id === current) ? current : catalog[0]?.id ?? current)
        }
      } catch (e) { if (alive.current) setError(e instanceof Error ? e.message : '模型列表加载失败') }
      finally { inFlight = false; if (alive.current) timer = window.setTimeout(load, pollDelay(1500)) }
    }
    void load()
    return () => { alive.current = false; window.clearTimeout(timer) }
  }, [sessionId])
  const switchModel = (id: string) => {
    engineChosen.current = true
    setModelId(id); setStyle(''); setSpeed(1); setStrength(.6)
    setNotice('已切换模型，语气和语速已重置。')
    try { localStorage.setItem(LAST_MODEL_KEY, id) } catch { /* selection still applies */ }
  }
  const generate = async () => {
    if (!reference || !model?.configured || busy || running || capturingReference || generationBlocker) return
    setBusy(true); setError(''); setNotice('')
    try {
      const job = await api.generateVoice(sessionId, reference, { model: modelId, text, reference_text: referenceText, voice_profile_id:voiceProfileId,
        language, style, speed, long_form: !target, paragraph_pause_ms: paragraphPause, segment_target: segmentTarget,
        ...(target?{}:{segment_plan:plan?.parts}), emotion_strength: style.trim() ? strength : .6 })
      if (alive.current) { setJobs((old) => [job, ...old.filter((item) => item.id !== job.id)]); setVoiceStep(3) }
    } catch (e) { if (alive.current) setError(e instanceof Error ? e.message : '生成请求失败') }
    finally { if (alive.current) setBusy(false) }
  }
  const apply = async (job: VoiceJob) => {
    if (busy || !target) return
    setBusy(true); setError('')
    try {
      await api.applyVoice(sessionId, job.id, target.startMs, target.endMs, target.sourceId, target.decisions)
    } catch (e) { if (alive.current) { setError(e instanceof Error ? e.message : '应用失败'); setBusy(false) }; return }
    try { await onSaved() } finally { onClose() }
  }
  const editCandidate = async (job: VoiceJob) => {
    if (busy || !onEditCandidate) return
    setBusy(true); setError('')
    try { await onEditCandidate(job) }
    catch (e) { if (alive.current) setError(e instanceof Error ? e.message : '导入剪辑失败') }
    finally { if (alive.current) setBusy(false) }
  }
  const closeTargetDialog = async () => {
    if (busy || capturingReference) return
    const ok = await persistence.save()
    if (ok) onClose()
  }
  const content = <>
    {target && <header className="voice-dialog__heading"><div><h2 id="voice-title">{uiText("用我的声音生成")}</h2><p>{uiText("替换范围：")}{tc(target.startMs)} – {tc(target.endMs)}{uiText("。先试听候选，再决定是否应用。")}</p></div><button type="button" className="iconbtn voice-dialog__close" aria-label={uiText('关闭')} title={uiText('关闭')} disabled={busy || capturingReference} onClick={()=>void closeTargetDialog()}>×</button></header>}
    <div className="voice-draft-status" hidden={!(voiceStep !== 3) && !persistence.status.startsWith('保存失败')}><span role="status">{uiText(persistence.status)}{!draftSaved && uiText('；浏览器备份不可用，请确认本机项目保存成功。')}</span>{persistence.status.startsWith('保存失败') && <button type="button" className="btn btn--link" disabled={busy || capturingReference} onClick={() => void persistence.save()}>{uiText('重试保存')}</button>}</div>
    <nav className="voice-step-nav voice-step-nav--compact" aria-label={uiText('配音流程')}>
      <button type="button" aria-current={voiceStep === 0 ? 'step' : undefined} disabled={capturingReference || busy} onClick={() => navigateStep(0)}><b>1</b>{uiText('选择声音')}</button>
      <button type="button" aria-current={voiceStep === 1 ? 'step' : undefined} disabled={capturingReference || busy} onClick={() => navigateStep(1)}><b>2</b>{uiText('文稿与分段')}</button>
      <button type="button" aria-current={voiceStep === 3 ? 'step' : undefined} disabled={capturingReference || busy} onClick={() => navigateStep(3)}><b>3</b>{uiText('试听与交付')}{jobs.length > 0 && <span className="voice-step-count">{jobs.some(job=>job.status==='QUEUED'||job.status==='GENERATING')?uiText('生成中 {0} · 候选 {1}',[jobs.filter(job=>job.status==='QUEUED'||job.status==='GENERATING').length,jobs.filter(job=>job.status==='COMPLETED'&&job.resultVersionId).length]):jobs.some(job=>job.status==='FAILED'||job.status==='CANCELLED')?uiText('失败 {0} · 候选 {1}',[jobs.filter(job=>job.status==='FAILED'||job.status==='CANCELLED').length,jobs.filter(job=>job.status==='COMPLETED'&&job.resultVersionId).length]):uiText('{0} 个候选',[jobs.filter(job=>job.status==='COMPLETED'&&job.resultVersionId).length])}</span>}</button>
      {voiceStep === 3 && <button type="button" className="voice-step-return btn--link" disabled={busy || capturingReference} onClick={() => navigateStep(1)}>{uiText('返回文稿，调整分段')}</button>}
    </nav>
    <div className="voice-form voice-form--guided voice-preparation">
      <section className="voice-step-panel" hidden={voiceStep !== 0}>
        <h3>{uiText("1 · 选择声音")}</h3>
      <VoiceLibrary profileId={voiceProfileId} onBusyChange={setCapturingReference} disabled={busy || running || capturingReference} reference={reference} settings={{model:modelId, reference_text:referenceText, language, style, speed, emotion_strength:strength}} onSelect={(file, settings, profileId) => {setVoiceProfileId(profileId ?? null);setReference(file);setReferenceText(settings.reference_text);setLanguage(languageFor(modelId, settings.language));setStyle(settings.style);setSpeed(settings.speed);setStrength(settings.emotion_strength)}} />
      <details className="voice-engine-settings"><summary>{uiText("声音引擎 ·")}{model?.name ?? modelId}{model?.configured ? uiText(" · 已配置") : uiText(" · 尚未就绪")}</summary>      <label>{uiText("声音模型")}<select aria-label={uiText("声音模型")} value={modelId} disabled={busy || running} onChange={(event) => switchModel(event.target.value)}>
        {models.map((item) => <option key={item.id} value={item.id}>{item.name} · {item.configured ? uiText("已配置，生成时验证") : uiText("未配置")}</option>)}
      </select></label>
      {model && <p className="card__hint">{uiLabel(model.note)}{model.configurationIssues?.length ? uiText(" 缺少：{0}。", [model.configurationIssues.map(issue => uiText(issue)).join('; ')]) : ''}{!model.configured && uiText(" 此模型暂不可生成，请按后端配置说明准备运行环境。")}</p>}

      </details>
      {reference && <p className="voice-selected">{uiText("✓ 已选声音：")}{reference.name}</p>}
      {!reference && <p className="card__hint">{uiText("从下拉框选择已有声音会自动应用；没有合适的声音时点击“新建声音”。")}</p>}
      </section>
      <section className="voice-step-panel" hidden={voiceStep !== 1}><h3>{uiText("2 · 准备文稿与分段")}</h3>
      <label>{uiText("需要说出的文字（最多")}{target ? 500 : 8000}{uiText("字符）")}<textarea ref={scriptInput} onSelect={event => { scriptCursor.current = event.currentTarget.selectionStart }} aria-label={uiText("需要说出的文字")} value={text} disabled={busy || running} maxLength={target ? 500 : 8000} onChange={(event) => setText(event.target.value)} /></label>
      <DocumentImport disabled={busy || running} maxLength={target ? 500 : 8000} hasText={!!text} onText={setText} />
      <ScriptCleanup text={text} onChange={setText} disabled={busy || running}/>
      {!target && modelId === 'qwen3-tts-base' && <label className="segment-target-control">{uiText('Qwen3-TTS 单段长度')}
        <select value={segmentTarget} disabled={busy || running} onChange={event => setSegmentTarget(Number(event.target.value) as 35|65|95)}>
          <option value={35}>{uiText('偏短 · 目标 35')}</option><option value={65}>{uiText('适中 · 目标 65')}</option><option value={95}>{uiText('偏长 · 目标 95')}</option>
        </select><small>{uiText('按中文字符和英文词数估算；长句优先按停顿切分，单段最多 120 个有效字词。')}</small>
      </label>}
      {planError && <div className="action-alert action-alert--error" role="alert"><strong>{uiText("⚠ 文稿暂时无法进入下一步")}</strong><p>{uiLabel(planError)}</p><div className="workflow-actions">{planError.includes('段') && <button className="btn" type="button" onClick={() => {setUnmergedText(text);setText(text.replace(/\s*\n\s*/g,' '))}}>{uiText("合并换行，保留全部文字")}</button>}{planError.includes('静音') && <button type="button" className="btn" onClick={() => setParagraphPause(0)}>{uiText("关闭自动段落停顿")}</button>}<button type="button" className="btn btn--link" onClick={() => { if (advanced.current) { advanced.current.open = true; advanced.current.scrollIntoView({block:'center',behavior:'smooth'}) } }}>{uiText("查看停顿设置")}</button></div><small>{uiText("修改后会自动重新检查，通过后即可继续。")}</small></div>}
      {unmergedText !== null && <div className="action-alert action-alert--info" role="status">{uiText("已合并换行，正文未删减。")}<button className="btn btn--link" type="button" onClick={() => {setText(unmergedText);setUnmergedText(null)}}>{uiText("恢复原始排版")}</button></div>}
      {plan && <div className="voice-plan-summary"><strong>{uiText('预计 {0} 段',[plan.totalSegments])}</strong>{modelId==='qwen3-tts-base'&&!target&&<span>{uiText('目标每段 {0} · 硬上限 120',[segmentTarget])}</span>}<span>{uiText('添加静音')}{(plan.pauseMs / 1000).toFixed(1)}{uiText('秒')}</span><details><summary>{uiText('预览并调整分段')}</summary><ol>{plan.parts.map((_, index) => <PlannedSegment key={`${index}-${'text'in plan.parts[index]?plan.parts[index].text:plan.parts[index].pause_ms}`} parts={plan.parts} index={index} maxUnits={modelId==='qwen3-tts-base'?120:Number.MAX_SAFE_INTEGER} onChange={changePlanParts}/>)}</ol></details></div>}
      <p className="voice-character-count">{text.length} / {target ? 500 : 8000}{uiText("字符")}</p>
      </section>
      <details ref={advanced} className="voice-advanced" hidden={voiceStep !== 1}>
        <summary>{uiText("更多设置")}<span className="voice-advanced__summary">{uiText("段落静音 {0}ms",[paragraphPause])} · {uiText(language==='auto'?'自动识别中英文':language==='zh'?'中文':'英文')}{model?.speed && <> · {uiText("语速 {0} 倍",[speed.toFixed(2)])}</>}{style.trim() && <> · {uiText("语气已设置")}</>}</span></summary>
        <div className="voice-advanced__body">
          <p className="voice-advanced__intro">{uiText("默认参数适用于大多数口播，可按需微调停顿、语言与语速。")}</p>
          <div className="voice-advanced__row">
            <span className="voice-advanced__label">{uiText("段落静音")}</span>
            <div className="voice-advanced__controls">
              <label className="voice-advanced__number"><input aria-label={uiText("段落静音")} type="number" min="0" max="5000" step="100" value={paragraphPause} disabled={busy || running} onChange={(event) => setParagraphPause(Number(event.target.value))} /><span>ms</span></label>
              <div className="segmented" role="group" aria-label={uiText("段落静音预设")}>{[300,600,1000].map(value => <button key={value} type="button" aria-pressed={paragraphPause===value} disabled={busy || running} onClick={() => setParagraphPause(value)}>{value}ms</button>)}</div>
            </div>
          </div>
          <div className="voice-advanced__row">
            <span className="voice-advanced__label">{uiText("插入停顿")}</span>
            <div className="voice-advanced__controls">
              {['0.5s','1s','2s'].map(value => <button key={value} type="button" className="btn btn--small" disabled={busy || running} title={uiText("在文稿光标处插入停顿标记")} onClick={() => insertPause(value)}>+ {value}</button>)}
              <small className="voice-advanced__hint" title={uiText("换行划分段落。可插入 [停顿:600ms] 或 [pause:0.6s]，标记不会被朗读；精确添加静音，模型自身停顿另计。")}>{uiText("换行分段；停顿标记不会被朗读")} ⓘ</small>
            </div>
          </div>
          <div className="voice-advanced__row">
            <span className="voice-advanced__label">{uiText("配音语言")}</span>
            <div className="voice-advanced__controls">{modelId === 'cosyvoice-3'
              ? <span className="voice-advanced__fixed">{uiText("自动识别中英文")}<small>{uiText("（此引擎固定）")}</small></span>
              : <div className="segmented" role="radiogroup" aria-label={uiText("配音语言")}>{(['auto','zh','en'] as const).map(value => <button key={value} type="button" role="radio" aria-checked={language===value} aria-pressed={language===value} disabled={busy || running} onClick={() => setLanguage(value)}>{uiText(value==='auto'?'自动识别':value==='zh'?'中文':'英文')}</button>)}</div>}</div>
          </div>
          {model?.speed && <div className="voice-advanced__row">
            <span className="voice-advanced__label">{uiText("语速")}</span>
            <div className="voice-advanced__controls"><input aria-label={uiText("配音语速")} type="range" min="0.5" max="2" step="0.05" value={speed} disabled={busy || running} onChange={(event) => setSpeed(Number(event.target.value))} /><output>{speed.toFixed(2)}{uiText("倍")}</output>{speed !== 1 && <button type="button" className="btn btn--link" disabled={busy || running} onClick={() => setSpeed(1)}>{uiText("恢复默认")}</button>}</div>
          </div>}
          {model?.style && <div className="voice-advanced__row">
            <span className="voice-advanced__label">{uiText("语气描述")}</span>
            <div className="voice-advanced__controls"><input className="voice-advanced__style" aria-label={uiText("语气描述")} placeholder={uiText("可选，如：平静回忆，语气自然")} value={style} disabled={busy || running} maxLength={200} onChange={(event) => setStyle(event.target.value)} /></div>
          </div>}
          {modelId === 'index-tts-2.5' && style && <div className="voice-advanced__row">
            <span className="voice-advanced__label">{uiText("情绪强度")}</span>
            <div className="voice-advanced__controls"><input aria-label={uiText("情绪强度")} type="range" min="0" max="1" step="0.1" value={strength} disabled={busy || running} onChange={(event) => setStrength(Number(event.target.value))} /><output>{strength.toFixed(1)}</output></div>
          </div>}
        </div>
      </details>
    </div>
    {error && <div className="action-alert action-alert--error" role="alert"><strong>{uiText("操作未完成")}</strong><p>{uiLabel(error)}</p><small>{uiText("请按提示修正后重试。")}</small></div>}{notice && <div className="action-alert action-alert--info" role="status">{uiLabel(notice)}</div>}
    {voiceStep !== 3 && <div className="voice-action-bar">
      {voiceStep===0&&<><p role="status" className={voiceSelectionBlocker?'is-blocked':'is-ready'}>{uiText(voiceSelectionBlocker||'声音已就绪，下一步准备文稿与分段。')}</p><div className="workflow-actions"><button className="btn btn--primary" disabled={busy||running||capturingReference||!!voiceSelectionBlocker} onClick={()=>navigateStep(1)}>{uiText('下一步：准备文稿')}</button></div></>}
      {voiceStep===1&&generationBlocker&&!running&&<p role="status" className="is-blocked">{uiText(generationBlocker)}</p>}
      {(voiceStep===1||target||running)&&<div className="workflow-actions">
        {voiceStep===1&&<button className="btn" disabled={busy||running||capturingReference} onClick={()=>navigateStep(0)}>{uiText('返回选择声音')}</button>}
        {voiceStep === 1 && <button className="btn btn--primary" disabled={busy || running || capturingReference || !!generationBlocker} onClick={() => void generate()}>{busy ? uiText('提交中…') : running ? uiText('正在生成…') : jobs.some(job => job.status === 'COMPLETED') ? uiText('整段再生成一版') : uiText('生成配音 · {0} 段',[plan?.totalSegments??0])}</button>}
        {target && <button className="btn" disabled={busy} onClick={() => void persistence.save().then(ok => {if(ok)onClose()})}>{uiText('关闭')}</button>}
        {running && voiceStep !== 3 && <button className="btn btn--link" onClick={() => navigateStep(3)}>{uiText('查看进度')}</button>}
      </div>}
    </div>}
    <section className="voice-step-panel" hidden={voiceStep !== 3}>
    <p className="voice-results-intro" role="note">{uiText(target?'先试听完整候选及与原音的衔接；满意后应用到当前选区，不满意可调整分段或重生成。':'先试听完整候选，再逐句核对；差异只用于定位试听，不要求全部处理，也不影响导入剪辑或下载 WAV。')}</p>
    <VoiceJobResults jobs={jobs} modelName={job => models.find(item => item.id === job.model)?.name ?? job.model} hideCandidateActions>{job => <>
      {job.resultVersionId && <>
        <div className="voice-candidate-player"><audio aria-label={uiText("AI 配音候选试听")} controls preload="metadata" src={api.audioUrl(sessionId, job.resultVersionId)} onPlay={(event) => document.querySelectorAll('audio').forEach((other) => { if (other !== event.currentTarget) other.pause() })} />
          {target && job.resultDurationMs && <EditPreview sessionId={sessionId} sourceId={target.sourceId} durationMs={target.totalMs} decisions={target.decisions}
            contextCandidate={{ startMs: target.startMs, endMs: target.endMs, versionId: job.resultVersionId, durationMs: job.resultDurationMs }} label={uiText("试听配音与上下文")} compact />}
        </div>
        {job.options.regenerated_index!=null&&job.options.segments?.some(line=>line.index===job.options.regenerated_index)&&<div className="voice-candidate-next-step" role="status"><div><strong>{uiText('本候选修改了第 {0} 句',[(job.options.segments.findIndex(line=>line.index===job.options.regenerated_index))+1])}</strong><span>{uiText('建议先试听修改句；满意后可导入或下载。')}</span></div><button type="button" className="btn btn--primary" onClick={()=>playCandidateSentence(job.id,job.options.regenerated_index!)}>{uiText('先试听第 {0} 句',[(job.options.segments.findIndex(line=>line.index===job.options.regenerated_index))+1])}</button></div>}
        {!target && <div className="retake-dialog__actions">
          {onEditCandidate && <button className="btn btn--primary" disabled={busy || running} onClick={() => void editCandidate(job)}>{uiText("导入到剪辑")}</button>}
          <a className="btn" href={api.downloadUrl(sessionId, job.resultVersionId)}>{uiText("下载候选 WAV")}</a>
        </div>}
        <div className="voice-candidate__details-row"><VoiceCandidateActions job={job}/><details className="voice-candidate-script"><summary>{uiText("查看本次生成文稿（")}{job.options.text.length}{uiText("字符）")}</summary><p>{job.options.text}</p></details>{job.referenceCheck&&<details className="voice-reference-details"><summary>{uiText('参考声音检查')}</summary><ReferenceQualityPanel quality={job.referenceCheck}/></details>}</div>
        <VoiceCandidateReview job={job} parent={jobs.find(item => item.id === job.options.parent_job_id)} disabled={busy || running} showReferenceDetails={false} onNewJob={updated => setJobs(old => [updated, ...old.filter(item => item.id !== updated.id)])}/>
        {target && <div className="voice-dialog__footer">
          {onEditCandidate && <button className="btn btn--link" disabled={busy || running} onClick={() => void editCandidate(job)}>{uiText("导入到剪辑")}</button>}
          <a className="btn" href={api.downloadUrl(sessionId, job.resultVersionId)}><span aria-hidden="true">↓</span> {uiText("下载候选 WAV")}</a>
          {!job.options.long_form && <button className="btn btn--primary" disabled={busy || running} onClick={() => void apply(job)}>{uiText("应用到当前选区")}</button>}
        </div>}

      </>}
    </>}</VoiceJobResults>
    </section>
  </>
  return target ? <dialog ref={dialog} className="retake-dialog voice-dialog" aria-labelledby="voice-title"
    onCancel={(event) => { event.preventDefault(); void closeTargetDialog() }}>{content}</dialog> : <section className="voice-studio">{content}</section>
}


export function VoiceGenerationDialog(props: Omit<Parameters<typeof VoiceGenerationForm>[0], 'savedDraft'>) {
  useLocale()
  const scope=props.target?`single-${props.target.startMs}-${props.target.endMs}`:'single'
  return <VoiceDraftBoundary key={`${props.sessionId}:${scope}`} sessionId={props.sessionId} scope={scope}>{savedDraft=><VoiceGenerationForm {...props} savedDraft={savedDraft}/>}</VoiceDraftBoundary>
}
