import { ScriptCleanup } from './ScriptCleanup'
import { uiLabel, uiText, useLocale } from "../lib/i18n"
import { VoiceCandidateReview } from './VoiceCandidateReview'
import { VoiceJobResults } from './VoiceJobResults'
import { voiceEntryStep } from '../lib/workflow'
import { VoiceDraftBoundary, useVoiceDraftSaving, type LoadedVoiceDraft } from '../lib/voiceDraft'
import { VoiceLibrary } from './VoiceLibrary'
import { DocumentImport } from './DocumentImport'
import { useEffect, useMemo, useRef, useState } from 'react'
import { EditPreview } from './EditPreview'
import { api } from '../lib/api'
import { tc } from '../lib/format'
import type { VoiceJob, VoiceModel } from '../types/api'
import type { RetakeTarget } from './RetakeDialog'

type VoiceDraft = { text?: string; referenceText?: string; modelId?: string; style?: string; speed?: number; strength?: number; paragraphPause?: number; language?: 'auto'|'zh'|'en'; voiceStep?: number; voiceProfileId?: string | null }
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
    }
  } catch { return {} }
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
  const [modelId, setModelId] = useState(() => { try { return draft.modelId ?? localStorage.getItem('cleancut.voiceModel') ?? 'index-tts-2.5' } catch { return 'index-tts-2.5' } })
  const [jobs, setJobs] = useState<VoiceJob[]>([])
  const [text, setText] = useState(draft.text ?? target?.text ?? '')
  const [paragraphPause, setParagraphPause] = useState(draft.paragraphPause ?? 600)
  const [plan, setPlan] = useState<Awaited<ReturnType<typeof api.planVoiceScript>> | null>(null)
  const [planError, setPlanError] = useState('')
  const [unmergedText, setUnmergedText] = useState<string | null>(null)
  useEffect(() => {
    let cancelled = false
    setPlan(null); setPlanError('')
    const timer = window.setTimeout(() => {
      if (!text.trim()) { setPlan(null); setPlanError(''); return }
      void api.planVoiceScript(text, paragraphPause).then((value) => { if (!cancelled) { setPlan(value); setPlanError('') } })
        .catch((e) => { if (!cancelled) { setPlan(null); setPlanError(e instanceof Error ? e.message : '分段预览失败') } })
    }, 400)
    return () => { cancelled = true; window.clearTimeout(timer) }
  }, [text, paragraphPause])
  const [referenceText, setReferenceText] = useState(draft.referenceText ?? '')
  const [voiceProfileId, setVoiceProfileId] = useState<string | null>(draft.voiceProfileId ?? null)
  const [reference, setReference] = useState<File | null>(savedDraft.files.reference ?? null)
  const [language, setLanguage] = useState<'auto' | 'zh' | 'en'>(draft.language ?? 'zh')
  const [style, setStyle] = useState(draft.style ?? '')
  const [speed, setSpeed] = useState(draft.speed ?? 1)
  const [strength, setStrength] = useState(draft.strength ?? .6)
  const [voiceStep, setVoiceStep] = useState(showResults || draft.voiceStep === 3 ? 3 : 0)
  const advanced = useRef<HTMLDetailsElement>(null)
  const initialJobsLoaded = useRef(false)
  const userNavigated = useRef(false)
  const navigateStep = (step: number) => { userNavigated.current = true; setVoiceStep(step) }
  const [busy, setBusy] = useState(false)
  const [capturingReference, setCapturingReference] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const persistentState = useMemo(()=>({text,referenceText,modelId,style,speed,strength,paragraphPause,language,voiceStep,voiceProfileId}),[text,referenceText,modelId,style,speed,strength,paragraphPause,language,voiceStep,voiceProfileId])
  const persistentFiles = useMemo<Record<string,File>>(()=>reference?{reference}:{} as Record<string,File>,[reference])
  const persistence = useVoiceDraftSaving(sessionId,target?`single-${target.startMs}-${target.endMs}`:'single',savedDraft.revision,persistentState,persistentFiles)

  useEffect(() => { setLanguage((current) => modelId === 'cosyvoice-3' ? 'auto' : current === 'auto' ? 'zh' : current) }, [modelId])
  useEffect(() => {
    try {
      localStorage.setItem(draftKey, JSON.stringify({ text, referenceText, modelId, style, speed, strength, paragraphPause }))
      setDraftSaved(true)
    } catch { setDraftSaved(false) }
  }, [draftKey, text, referenceText, modelId, style, speed, strength, paragraphPause])
  const model = models.find((item) => item.id === modelId)
  const running = jobs.some((job) => job.status === 'QUEUED' || job.status === 'GENERATING')
  const generationBlocker = !reference ? '请先选择声音。' : !text.trim() ? '请先填写文稿。' : !model?.configured ? '声音引擎尚未就绪，请检查引擎设置。' : model.referenceText && !referenceText.trim() ? '请补充参考声音对应的文字。' : planError || (!plan ? '正在检查文稿…' : '')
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
            if (!target && !userNavigated.current) setVoiceStep(voiceEntryStep({savedStep:draft.voiceStep,resultStep:3,hasJobs:!!candidates.length,hasActiveJobs:candidates.some(job => ['QUEUED','GENERATING'].includes(job.status)),showResults}))
          }
          const available = catalog.find(item => item.configured)
          if (!engineChosen.current && available) {
            engineChosen.current = true
            if (!catalog.find(item => item.id === (draft.modelId ?? 'index-tts-2.5'))?.configured) {
              setModelId(available.id);setLanguage(available.id === 'cosyvoice-3' ? 'auto' : 'zh');setStyle('');setSpeed(1);setStrength(.6)
            }
          }
          setModelId((current) => catalog.some((item) => item.id === current) ? current : catalog[0]?.id ?? current)
        }
      } catch (e) { if (alive.current) setError(e instanceof Error ? e.message : '模型列表加载失败') }
      finally { inFlight = false; if (alive.current) timer = window.setTimeout(load, 1500) }
    }
    void load()
    return () => { alive.current = false; window.clearTimeout(timer) }
  }, [sessionId])
  const switchModel = (id: string) => {
    engineChosen.current = true
    setModelId(id); setStyle(''); setSpeed(1); setStrength(.6)
    setNotice('已切换模型，语气和语速已重置。')
    try { localStorage.setItem('cleancut.voiceModel', id) } catch { /* selection still applies */ }
  }
  const generate = async () => {
    if (!reference || !model?.configured || busy || running || capturingReference || generationBlocker) return
    setBusy(true); setError(''); setNotice('')
    try {
      const job = await api.generateVoice(sessionId, reference, { model: modelId, text, reference_text: referenceText, voice_profile_id:voiceProfileId,
        language, style, speed, long_form: !target, paragraph_pause_ms: paragraphPause, emotion_strength: style.trim() ? strength : .6 })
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
  const content = <>
    {target && <><h2 id="voice-title">{uiText("用我的声音生成")}</h2><p>{uiText("替换范围：")}{tc(target.startMs)} – {tc(target.endMs)}{uiText("。先试听候选，再决定是否应用。")}</p></>}
    <div className="voice-draft-status" hidden={!(voiceStep !== 3) && !persistence.status.startsWith('保存失败')}><span role="status">{uiText(persistence.status)}{!draftSaved && uiText('；浏览器备份不可用，请确认本机项目保存成功。')}</span>{persistence.status.startsWith('保存失败') && <button type="button" className="btn btn--link" disabled={busy || capturingReference} onClick={() => void persistence.save()}>{uiText('重试保存')}</button>}</div>
    <nav className="voice-step-nav voice-step-nav--compact" aria-label={uiText('配音流程')}>
      <button type="button" aria-current={voiceStep !== 3 ? 'step' : undefined} disabled={capturingReference || busy} onClick={() => navigateStep(0)}><b>1</b>{uiText('准备配音')}</button>
      <button type="button" aria-current={voiceStep === 3 ? 'step' : undefined} disabled={capturingReference || busy} onClick={() => navigateStep(3)}><b>2</b>{uiText('试听结果')}{jobs.length > 0 && <span>{jobs.filter(job => job.status === 'COMPLETED').length}</span>}</button>
    </nav>
    <div className="voice-form voice-form--guided voice-preparation">
      <section className="voice-step-panel" hidden={voiceStep === 3}>
        <h3>{uiText("选择声音")}</h3>
      <VoiceLibrary profileId={voiceProfileId} onBusyChange={setCapturingReference} disabled={busy || running || capturingReference} reference={reference} settings={{model:modelId, reference_text:referenceText, language, style, speed, emotion_strength:strength}} onSelect={(file, settings, profileId) => {setVoiceProfileId(profileId ?? null);switchModel(settings.model);setReference(file);setReferenceText(settings.reference_text);setLanguage(settings.language);setStyle(settings.style);setSpeed(settings.speed);setStrength(settings.emotion_strength)}} />
      <details className="voice-engine-settings"><summary>{uiText("声音引擎 ·")}{model?.name ?? modelId}{model?.configured ? uiText(" · 已配置") : uiText(" · 尚未就绪")}</summary>      <label>{uiText("声音模型")}<select aria-label={uiText("声音模型")} value={modelId} disabled={busy || running} onChange={(event) => switchModel(event.target.value)}>
        {models.map((item) => <option key={item.id} value={item.id}>{item.name} · {item.configured ? uiText("已配置，生成时验证") : uiText("未配置")}</option>)}
      </select></label>
      {model && <p className="card__hint">{uiLabel(model.note)}{model.configurationIssues?.length ? uiText(" 缺少：{0}。", [model.configurationIssues.map(issue => uiText(issue)).join('; ')]) : ''}{!model.configured && uiText(" 此模型暂不可生成，请按后端配置说明准备运行环境。")}</p>}

      </details>
      {reference && <p className="voice-selected">{uiText("✓ 已选声音：")}{reference.name}</p>}
      {!reference && <p className="card__hint">{uiText("从下拉框选择已有声音会自动应用；没有合适的声音时点击“新建声音”。")}</p>}
      </section>
      <section className="voice-step-panel" hidden={voiceStep === 3}><h3>{uiText("输入需要朗读的文稿")}</h3>
      <label>{uiText("需要说出的文字（最多")}{target ? 500 : 8000}{uiText("字符）")}<textarea aria-label={uiText("需要说出的文字")} value={text} disabled={busy || running} maxLength={target ? 500 : 8000} onChange={(event) => setText(event.target.value)} /></label>
      <DocumentImport disabled={busy || running} maxLength={target ? 500 : 8000} hasText={!!text} onText={setText} />
      <ScriptCleanup text={text} onChange={setText} disabled={busy || running}/>
      {planError && <div className="action-alert action-alert--error" role="alert"><strong>{uiText("⚠ 文稿暂时无法进入下一步")}</strong><p>{uiLabel(planError)}</p><div className="workflow-actions">{planError.includes('段') && <button className="btn" type="button" onClick={() => {setUnmergedText(text);setText(text.replace(/\s*\n\s*/g,' '))}}>{uiText("合并换行，保留全部文字")}</button>}{planError.includes('静音') && <button type="button" className="btn" onClick={() => setParagraphPause(0)}>{uiText("关闭自动段落停顿")}</button>}<button type="button" className="btn btn--link" onClick={() => { if (advanced.current) { advanced.current.open = true; advanced.current.scrollIntoView({block:'center',behavior:'smooth'}) } }}>{uiText("查看停顿设置")}</button></div><small>{uiText("修改后会自动重新检查，通过后即可继续。")}</small></div>}
      {unmergedText !== null && <div className="action-alert action-alert--info" role="status">{uiText("已合并换行，正文未删减。")}<button className="btn btn--link" type="button" onClick={() => {setText(unmergedText);setUnmergedText(null)}}>{uiText("恢复原始排版")}</button></div>}
      {plan && <details><summary>{uiText("分段预览：")}{plan.totalSegments}{uiText("段 · 添加静音")}{(plan.pauseMs / 1000).toFixed(1)}{uiText("秒")}</summary><ol>{plan.parts.map((part, index) => <li key={index}>{part.text ?? uiText("静音 {0} 毫秒", [part.pause_ms])}</li>)}</ol></details>}
      <p className="voice-character-count">{text.length} / {target ? 500 : 8000}{uiText("字符")}</p>
      </section>
      <details ref={advanced} className="voice-advanced" hidden={voiceStep === 3}><summary>{uiText("更多设置：语气、语速与停顿")}</summary><section className="voice-step-panel"><p className="card__hint">{uiText("先使用默认设置即可。语气与语速的可调范围取决于声音引擎。")}</p>
      <label>{uiText("段落间添加静音（毫秒）")}<input aria-label={uiText("段落静音")} type="number" min="0" max="5000" step="100" value={paragraphPause} disabled={busy || running} onChange={(event) => setParagraphPause(Number(event.target.value))} /></label>
      <p className="card__hint">{uiText("换行划分段落。可插入 [停顿:600ms] 或 [pause:0.6s]，标记不会被朗读；精确添加静音，模型自身停顿另计。")}</p>
      <label>{uiText("配音语言")}<select value={language} disabled={busy || running} onChange={(event) => setLanguage(event.target.value as 'auto' | 'zh' | 'en')}>{modelId === 'cosyvoice-3' ? <option value="auto">{uiText("随文本识别")}</option> : <><option value="zh">{uiText("中文")}</option><option value="en">{uiText("英文")}</option></>}</select></label>
      {model?.style && <label>{uiText("语气描述")}<input aria-label={uiText("语气描述")} placeholder={uiText("如：平静回忆，语气自然")} value={style} disabled={busy || running} maxLength={200} onChange={(event) => setStyle(event.target.value)} /></label>}
      {model?.speed && <label>{uiText("语速")}{speed.toFixed(2)}{uiText("倍")}<input aria-label={uiText("配音语速")} type="range" min="0.5" max="2" step="0.05" value={speed} disabled={busy || running} onChange={(event) => setSpeed(Number(event.target.value))} /></label>}
      {modelId === 'index-tts-2.5' && style && <label>{uiText("情绪强度")}{strength.toFixed(1)}<input aria-label={uiText("情绪强度")} type="range" min="0" max="1" step="0.1" value={strength} disabled={busy || running} onChange={(event) => setStrength(Number(event.target.value))} /></label>}
      </section></details>
    </div>
    {error && <div className="action-alert action-alert--error" role="alert"><strong>{uiText("操作未完成")}</strong><p>{uiLabel(error)}</p><small>{uiText("请按提示修正后重试。")}</small></div>}{notice && <div className="action-alert action-alert--info" role="status">{uiLabel(notice)}</div>}
    <div className="voice-action-bar">
      {voiceStep !== 3 && generationBlocker && !running && <p role="status">{uiText(generationBlocker)}</p>}
      <div className="workflow-actions">
        {voiceStep === 3 && <button className="btn" disabled={busy || capturingReference} onClick={() => navigateStep(0)}>{uiText('返回准备，调整整段')}</button>}
        {voiceStep !== 3 && <button className="btn btn--primary" disabled={busy || running || capturingReference || !!generationBlocker} onClick={() => void generate()}>{busy ? uiText('提交中…') : running ? uiText('正在生成…') : jobs.some(job => job.status === 'COMPLETED') ? uiText('整段再生成一版') : uiText('生成配音')}</button>}
        {target && <button className="btn" disabled={busy} onClick={() => void persistence.save().then(ok => {if(ok)onClose()})}>{uiText('关闭')}</button>}
        {running && voiceStep !== 3 && <button className="btn btn--link" onClick={() => navigateStep(3)}>{uiText('查看进度')}</button>}
      </div>
    </div>
    <section className="voice-step-panel" hidden={voiceStep !== 3}>
    <VoiceJobResults jobs={jobs} modelName={job => models.find(item => item.id === job.model)?.name ?? job.model}>{job => <>
      <details className="voice-candidate-script"><summary>{uiText("查看本次生成文稿（")}{job.options.text.length}{uiText("字符）")}</summary><p>{job.options.text}</p></details>
      {job.resultVersionId && <>
        <audio aria-label={uiText("AI 配音候选试听")} controls preload="none" src={api.audioUrl(sessionId, job.resultVersionId)} onPlay={(event) => document.querySelectorAll('audio').forEach((other) => { if (other !== event.currentTarget) other.pause() })} />
        <div className="retake-dialog__actions">
          {target && !job.options.long_form && <button className="btn" disabled={busy || running} onClick={() => void apply(job)}>{uiText("应用到当前选区")}</button>}
          {onEditCandidate && <button className="btn" disabled={busy || running} onClick={() => void editCandidate(job)}>{uiText("导入到剪辑")}</button>}
          <a className="btn" href={api.downloadUrl(sessionId, job.resultVersionId)}>{uiText("下载候选 WAV")}</a>
        </div>
        <VoiceCandidateReview job={job} parent={jobs.find(item => item.id === job.options.parent_job_id)} disabled={busy || running} onNewJob={updated => setJobs(old => [updated, ...old.filter(item => item.id !== updated.id)])}/>
        {target && job.resultDurationMs && <EditPreview sessionId={sessionId} sourceId={target.sourceId} durationMs={target.totalMs} decisions={target.decisions}
          contextCandidate={{ startMs: target.startMs, endMs: target.endMs, versionId: job.resultVersionId, durationMs: job.resultDurationMs }} label={uiText("试听配音与上下文")} />}

      </>}
    </>}</VoiceJobResults>
    </section>
  </>
  return target ? <dialog ref={dialog} className="retake-dialog voice-dialog" aria-labelledby="voice-title"
    onCancel={(event) => { event.preventDefault(); if (!busy) onClose() }}>{content}</dialog> : <section className="card voice-studio">{content}</section>
}


export function VoiceGenerationDialog(props: Omit<Parameters<typeof VoiceGenerationForm>[0], 'savedDraft'>) {
  useLocale()
  const scope=props.target?`single-${props.target.startMs}-${props.target.endMs}`:'single'
  return <VoiceDraftBoundary key={`${props.sessionId}:${scope}`} sessionId={props.sessionId} scope={scope}>{savedDraft=><VoiceGenerationForm {...props} savedDraft={savedDraft}/>}</VoiceDraftBoundary>
}
