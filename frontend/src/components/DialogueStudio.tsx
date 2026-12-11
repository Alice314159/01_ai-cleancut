import { ScriptCleanup } from './ScriptCleanup'
import { uiLabel, uiText, useLocale } from "../lib/i18n"
import { UnifiedSentenceReview } from './VoiceCandidateReview'
import { VoiceJobResults } from './VoiceJobResults'
import { voiceEntryStep } from '../lib/workflow'
import { VoiceDraftBoundary, useVoiceDraftSaving, type LoadedVoiceDraft } from '../lib/voiceDraft'
import { VoiceLibrary } from './VoiceLibrary'
import { DocumentImport } from './DocumentImport'
import { useEffect, useMemo, useRef, useState } from 'react'
import { api } from '../lib/api'
import type { DialogueJob, DialoguePlan, RoleVoice, VoiceJob, VoiceModel } from '../types/api'

const EXAMPLE = '旁白：第一次走进教室，我有点紧张。\n老师：今天，请大家介绍身边的同学。\n我：[停顿:500ms]等等，不是介绍自己吗？'
const defaultRole = (): RoleVoice => ({ model: 'index-tts-2.5', reference_text: '', language: 'zh', style: '', speed: 1, emotion_strength: .6 })
function sanitizeRole(raw: unknown): RoleVoice {
  const value = raw && typeof raw === 'object' ? raw as Partial<RoleVoice> : {}
  const model = ['index-tts-2.5', 'cosyvoice-3', 'qwen3-tts-base'].includes(value.model ?? '') ? value.model! : 'index-tts-2.5'
  const style = model !== 'qwen3-tts-base' && typeof value.style === 'string' ? value.style.slice(0, 200) : ''
  return { model, voice_profile_id: typeof value.voice_profile_id === 'string' ? value.voice_profile_id : null, reference_text: typeof value.reference_text === 'string' ? value.reference_text.slice(0, 2000) : '', style,
    language: model === 'cosyvoice-3' ? 'auto' : value.language === 'en' ? 'en' : 'zh',
    speed: model !== 'qwen3-tts-base' && typeof value.speed === 'number' && value.speed >= .5 && value.speed <= 2 ? value.speed : 1,
    emotion_strength: model === 'index-tts-2.5' && style && typeof value.emotion_strength === 'number' && value.emotion_strength >= 0 && value.emotion_strength <= 1 ? value.emotion_strength : .6 }
}
function loadDraft(key: string): { text: string; pause: number; roles: Record<string, RoleVoice> } {
  try {
    const draft = JSON.parse(localStorage.getItem(key) ?? '{}')
    return { text: typeof draft.text === 'string' ? draft.text.slice(0, 8000) : EXAMPLE,
      pause: Number.isInteger(draft.pause) && draft.pause >= 0 && draft.pause <= 5000 ? draft.pause : 500,
      roles: draft.roles && typeof draft.roles === 'object' && !Array.isArray(draft.roles) ? Object.fromEntries(Object.entries(draft.roles).slice(0, 8).map(([name, raw]) => [name, sanitizeRole(raw)])) : {} }
  } catch { return { text: EXAMPLE, pause: 500, roles: {} } }
}

function DialogueForm({sessionId,onEditCandidate,savedDraft,showResults=false}:{sessionId:string;onEditCandidate:(job:VoiceJob)=>Promise<void>;savedDraft:LoadedVoiceDraft;showResults?:boolean}) {
  useLocale()
  const key = `cleancut.dialogueDraft:${sessionId}`
  const [draft] = useState(() => savedDraft.state ? {...loadDraft(key),...savedDraft.state} : loadDraft(key))
  const [text, setText] = useState(draft.text)
  const [pause, setPause] = useState(draft.pause)
  const [roles, setRoles] = useState(draft.roles)
  const [files, setFiles] = useState<Record<string, File>>(savedDraft.files)
  const [plan, setPlan] = useState<DialoguePlan | null>(null)
  const [models, setModels] = useState<VoiceModel[]>([])
  const [jobs, setJobs] = useState<DialogueJob[]>([])
  const [confirmed, setConfirmed] = useState(!!savedDraft.state?.confirmed)
  const [dialogueStep, setDialogueStep] = useState(showResults || savedDraft.state?.dialogueStep === 2 ? 2 : savedDraft.state?.dialogueStep === 1 ? 1 : 0)
  const initialJobsLoaded = useRef(false)
  const userNavigated = useRef(false)
  const operationInFlight = useRef(false)
  const navigateStep = (step: number) => { userNavigated.current = true; setDialogueStep(step) }
  const [busy, setBusy] = useState(false)
  const [capturingReference, setCapturingReference] = useState(false)
  const persistentState=useMemo(()=>({text,pause,roles,confirmed,dialogueStep}),[text,pause,roles,confirmed,dialogueStep])
  const persistence=useVoiceDraftSaving(sessionId,'dialogue',savedDraft.revision,persistentState,files)

  const [error, setError] = useState('')
  const [planError, setPlanError] = useState('')
  const [draftSaved, setDraftSaved] = useState(true)
  const running = jobs.some((job) => ['QUEUED', 'GENERATING'].includes(job.status))
  useEffect(() => {
    try { localStorage.setItem(key, JSON.stringify({ text, pause, roles })); setDraftSaved(true) }
    catch { setDraftSaved(false) }
  }, [key, text, pause, roles])
  useEffect(() => {
    setConfirmed(false); setPlan(null)
    let cancelled = false
    const timer = window.setTimeout(() => {
      if (!text.trim()) { setPlanError('请输入文稿'); return }
      void api.planDialogue(text, pause).then((next) => {
        if (cancelled) return
        setPlan(next); setPlanError('')
        setRoles((old) => Object.fromEntries(next.roles.map((name) => [name, { ...defaultRole(), ...old[name] }])))
        setFiles((old) => Object.fromEntries(next.roles.filter((name) => old[name] instanceof File).map((name) => [name, old[name]])))
      }).catch((e) => { if (!cancelled) setPlanError(e instanceof Error ? e.message : '角色解析失败') })
    }, 400)
    return () => { cancelled = true; window.clearTimeout(timer) }
  }, [text, pause])
  useEffect(() => {
    let cancelled = false
    let timer: number | undefined
    const poll = async () => {
      try {
        const [catalog, list] = await Promise.all([api.voiceModels(), api.dialogueJobs(sessionId)])
        if (!cancelled) {
          setModels(catalog); setJobs(list)
          if (!initialJobsLoaded.current) {
            initialJobsLoaded.current = true
            if (!userNavigated.current) { const entry=voiceEntryStep({savedStep:savedDraft.state?.dialogueStep,resultStep:2,hasJobs:!!list.length,hasActiveJobs:list.some(job => ['QUEUED','GENERATING'].includes(job.status)),showResults}); setDialogueStep(entry===2?2:savedDraft.state?.dialogueStep===1?1:0) }
          }
        }
      } catch (e) { if (!cancelled) setError(e instanceof Error ? e.message : '多人配音状态加载失败') }
      if (!cancelled) timer = window.setTimeout(poll, 1500)
    }
    void poll()
    return () => { cancelled = true; window.clearTimeout(timer) }
  }, [sessionId])
  const patchRole = (name: string, patch: Partial<RoleVoice>) => {
    setConfirmed(false)
    setRoles((old) => ({ ...old, [name]: { ...defaultRole(), ...old[name], ...patch } }))
  }
  const voiceProfileOwners = useMemo(() => {
    const owners = new Map<string, string>()
    for (const name of plan?.roles ?? []) {
      let id = roles[name]?.voice_profile_id
      if(!id){try{id=localStorage.getItem(`cleancut.lastVoiceProfileId:dialogue:${name}`)}catch{/* Saved voice preferences are optional. */}}
      if (id && !owners.has(id)) owners.set(id, name)
    }
    return owners
  }, [plan, roles])
  const perform = async (operation: () => Promise<void>) => {
    if (operationInFlight.current) return
    operationInFlight.current = true
    setBusy(true); setError('')
    try { await operation() } catch (e) { setError(e instanceof Error ? e.message : '操作失败，请重试') }
    finally { operationInFlight.current = false; setBusy(false) }
  }
  const valid = !!plan && plan.roles.every((name) => {
    const role = roles[name], model = models.find((item) => item.id === role?.model)
    const profileIsUnique=!role?.voice_profile_id||voiceProfileOwners.get(role.voice_profile_id)===name
    return model?.configured && profileIsUnique && files[name] instanceof File && (!model.referenceText || role.reference_text.trim())
  })
  const assignedRoleCount = plan?.roles.filter((name) => {
    const role = roles[name], model = models.find((item) => item.id === role?.model)
    const profileIsUnique=!role?.voice_profile_id||voiceProfileOwners.get(role.voice_profile_id)===name
    return !!model?.configured && profileIsUnique && files[name] instanceof File && (!model.referenceText || !!role.reference_text.trim())
  }).length ?? 0
  const start = () => perform(async () => {
    if (!plan || !confirmed || !valid || running || capturingReference) return
    const job = await api.generateDialogue(sessionId, text, pause, Object.fromEntries(plan.roles.map((name) => [name, roles[name]])), plan.roles, files)
    setJobs((old) => [job, ...old.filter((item) => item.id !== job.id)]); setDialogueStep(2)
  })
  const editJob = (job: DialogueJob) => onEditCandidate({ ...job, options: {
    model: 'multi-role', text: job.options.text, reference_text: '', language: 'auto', style: '', speed: 1, emotion_strength: .6, long_form: true,
  } })
  return <section className="card dialogue-studio">
    <div className="voice-draft-status" hidden={!(dialogueStep !== 2) && !persistence.status.startsWith('保存失败')}><span role="status">{uiText(persistence.status)}{!draftSaved && uiText('；浏览器备份不可用。')}</span>{persistence.status.startsWith('保存失败') && <button type="button" className="btn btn--link" disabled={busy || capturingReference} onClick={() => void persistence.save()}>{uiText('重试保存')}</button>}</div>
    <nav className="voice-step-nav voice-step-nav--compact" aria-label={uiText('多人配音流程')}>
      <button type="button" aria-current={dialogueStep === 0 ? 'step' : undefined} disabled={capturingReference || busy} onClick={() => navigateStep(0)}><b>1</b>{uiText('台词与角色')}</button>
      <button type="button" aria-current={dialogueStep === 1 ? 'step' : undefined} disabled={capturingReference || busy} onClick={() => navigateStep(1)}><b>2</b>{uiText('为角色选声音')}<span className="voice-step-count">{uiText('{0}/{1} 已就绪',[assignedRoleCount,plan?.roles.length??0])}</span></button>
      <button type="button" aria-current={dialogueStep === 2 ? 'step' : undefined} disabled={capturingReference || busy} onClick={() => navigateStep(2)}><b>3</b>{uiText('试听与交付')}<span className="voice-step-count">{uiText('{0} 个候选',[jobs.filter(job=>job.status==='COMPLETED'&&job.resultVersionId).length])}</span></button>
    </nav>
    <div className="voice-form voice-form--guided voice-preparation"><section className="voice-step-panel" hidden={dialogueStep!==0}>
      <h3>{uiText('1 · 输入对话稿并核对角色分配')}</h3><p className="card__hint">{uiText("每行使用“角色名：台词”或“【角色名】台词”。未标注的行延续上一角色，开头默认旁白；请核对后确认。")}</p><label>{uiText("多人文稿")}<textarea aria-label={uiText("多人文稿")} value={text} maxLength={8000} disabled={busy || running} onChange={(e) => { setConfirmed(false); setText(e.target.value) }} /></label>
      <DocumentImport disabled={busy || running} maxLength={8000} hasText={!!text} onText={value => {setText(value);setConfirmed(false)}} />
      <ScriptCleanup text={text} onChange={setText} disabled={busy || running}/>
      <label>{uiText("台词行间添加静音（毫秒）")}<input type="number" min="0" max="5000" step="100" value={pause} disabled={busy || running} onChange={(e) => { setConfirmed(false); setPause(Number(e.target.value)) }} /></label>
      <p className="card__hint">{uiText("支持 [停顿:600ms]。最多 8 个角色、8000 字符。所有角色合成为 24kHz 单声道 WAV；同一参考录音可能产生相似音色。")}</p>
      {planError && <p role="alert">{uiLabel(planError)}</p>}
      {plan?.warnings.map((warning) => <p role="status" key={warning}>{uiText(warning)}</p>)}
      {plan && <div className="voice-plan-summary"><strong>{uiText('识别到 {0} 个角色',[plan.roles.length])}</strong><span>{uiText('{0} 段台词',[plan.parts.filter(part=>!!part.text).length])}</span><details><summary>{uiText("预览角色与台词分配")}</summary><ol>{plan.parts.map((part, index) => <li key={index}>{part.text ? <><strong>{part.role}：</strong>{part.text}</> : uiText("添加静音 {0} 毫秒", [part.pause_ms])}</li>)}</ol></details></div>}
      </section><section className="voice-step-panel" hidden={dialogueStep!==1}><h3>{uiText("2 · 为每个角色选择声音")}</h3><p className="card__hint">{uiText("优先使用已保存的声音；需要新声音时再展开录制和设置。")}</p>
      <div className="dialogue-roles">{plan?.roles.map((name) => {
        const role = roles[name] ?? defaultRole(), model = models.find((item) => item.id === role.model)
        const lineCount = plan.parts.filter(part => part.role === name && !!part.text).length
        const roleProfileId=role.voice_profile_id??null
        const roleProfileOwner=roleProfileId?voiceProfileOwners.get(roleProfileId):undefined
        const assignedToOther=!!roleProfileId&&roleProfileOwner!==name
        const blockedProfileIds=plan.roles.filter(other=>other!==name).map(other=>roles[other]?.voice_profile_id).filter((id):id is string=>!!id)
        const roleReady = !!model?.configured && !assignedToOther && files[name] instanceof File && (!model.referenceText || !!role.reference_text.trim())
        return <fieldset className="dialogue-role" key={name} disabled={busy || running}>
          <legend><span>{name}</span><small>{uiText('{0} 句',[lineCount])}</small></legend>
          <div className="dialogue-role__status" data-ready={roleReady}>{roleReady?uiText('声音已就绪'):assignedToOther?uiText('此声音已分配给 {0}',[roleProfileOwner]):!model?.configured&&role.voice_profile_id?uiText('引擎未配置'):uiText('待选择声音')}</div>
          <VoiceLibrary compact profileId={assignedToOther?null:roleProfileId} disabledProfileIds={blockedProfileIds} preferenceKey={`cleancut.lastVoiceProfileId:dialogue:${name}`} onBusyChange={setCapturingReference} disabled={busy || running || capturingReference} reference={files[name]} settings={role} onSelect={(file, settings, profileId) => {setConfirmed(false);setFiles(old=>({...old,[name]:file}));patchRole(name,{...settings,voice_profile_id:profileId ?? null})}} />
          {files[name] && <p className="voice-selected">✓ {files[name].name}{uiText("· 已分配")}</p>}
          <details className="dialogue-role__settings"><summary>{uiText('声音参数')}<span>{role.language==='auto'?uiText('随文本识别'):uiText(role.language==='zh'?'中文':'英文')} · {uiText('语速')}{role.speed.toFixed(2)}{uiText('倍')}</span></summary><div className="dialogue-role__settings-grid">
            <label>{uiText("语言")}<select value={role.language} onChange={(e) => patchRole(name, { language: e.target.value as RoleVoice['language'] })}>{role.model === 'cosyvoice-3' ? <option value="auto">{uiText("随文本识别")}</option> : <><option value="zh">{uiText("中文")}</option><option value="en">{uiText("英文")}</option></>}</select></label>
            {model?.style && <label>{uiText("角色语气")}<input maxLength={200} value={role.style} placeholder={uiText('可选')} onChange={(e) => patchRole(name, { style: e.target.value, emotion_strength: e.target.value.trim() ? role.emotion_strength : .6 })} /></label>}
            {model?.speed && <label className="dialogue-role__speed">{uiText("语速")}{role.speed.toFixed(2)}{uiText("倍")}<input type="range" min="0.5" max="2" step="0.05" value={role.speed} onChange={(e) => patchRole(name, { speed: Number(e.target.value) })} /></label>}
            {role.model === 'index-tts-2.5' && role.style.trim() && <label className="dialogue-role__speed">{uiText("情绪强度")}<input type="range" min="0" max="1" step="0.1" value={role.emotion_strength} onChange={(e) => patchRole(name, { emotion_strength: Number(e.target.value) })} /></label>}
          </div></details>
        </fieldset>
      })}</div>
      <label><span><input type="checkbox" checked={confirmed} disabled={!plan || busy || running} onChange={(e) => setConfirmed(e.target.checked)} />{uiText("我已核对角色、台词分配和声音配置")}</span></label>
    </section></div>
    {error && <p role="alert">{uiLabel(error)}</p>}
    <div className="voice-action-bar">
      {dialogueStep===0&&<><p role="status" className={plan&&!planError?'is-ready':'is-blocked'}>{uiText(!text.trim() ? '请先填写文稿。' : planError || (!plan ? '正在检查文稿…' : '已识别角色与台词，下一步为每个角色选择声音。'))}</p><div className="workflow-actions"><button className="btn btn--primary" disabled={busy||running||capturingReference||!plan||!!planError} onClick={()=>navigateStep(1)}>{uiText('下一步：分配角色声音')}</button></div></>}
      {dialogueStep===1&&!running&&(!valid||!confirmed)&&<p role="status" className={valid?'is-ready':'is-blocked'}>{!valid?uiText('还有 {0} 个角色未完成声音配置。',[Math.max(0,(plan?.roles.length??0)-assignedRoleCount)]):uiText('声音已分配，请核对角色、台词和声音配置。')}</p>}
      <div className="workflow-actions">
        {dialogueStep === 2 && <button className="btn" disabled={busy || capturingReference} onClick={() => navigateStep(1)}>{uiText('返回角色声音设置')}</button>}
        {dialogueStep === 1&&<button className="btn" disabled={busy||running||capturingReference} onClick={()=>navigateStep(0)}>{uiText('返回台词与角色')}</button>}
        {dialogueStep === 1 && <button className="btn btn--primary" disabled={busy || running || capturingReference || !valid || !confirmed} onClick={() => void start()}>{busy ? uiText('提交中…') : running ? uiText('正在生成…') : jobs.some(job=>job.status==='COMPLETED')?uiText('整段再生成一版'):uiText('生成多人配音 · {0} 角色',[plan?.roles.length??0])}</button>}
        {running && dialogueStep !== 2 && <button className="btn btn--link" onClick={() => navigateStep(2)}>{uiText('查看进度')}</button>}
      </div>
    </div>
    <section className="voice-step-panel" hidden={dialogueStep!==2}>
    <VoiceJobResults jobs={jobs} modelName={() => uiText('多人角色配音')}>{job => <>
      <p className="voice-results-intro" role="note">{uiText("先试听完整对话，再逐句核对；满意后导入剪辑，或下载完整音频、角色字幕和分轨。字幕按台词片段边界生成，不是逐词识别。")}</p>
      {job.resultVersionId && <>
        <audio controls preload="none" aria-label={uiText("多人配音试听")} src={api.audioUrl(sessionId, job.resultVersionId)} onPlay={(e) => document.querySelectorAll('audio').forEach((audio) => { if (audio !== e.currentTarget) audio.pause() })} />
        <div className="retake-dialog__actions">
          <a className="btn" href={api.downloadUrl(sessionId, job.resultVersionId)}>{uiText("下载完整 WAV")}</a>
          <a className="btn" href={api.dialogueExportUrl(sessionId, job.id, 'srt')}>{uiText("下载角色字幕")}</a>
          <a className="btn" href={api.dialogueExportUrl(sessionId, job.id, 'zip')}>{uiText("导出角色音轨 ZIP")}</a>
          <button className="btn" disabled={busy || running} onClick={() => void perform(() => editJob(job))}>{uiText("导入到剪辑")}</button>
        </div>
        <UnifiedSentenceReview job={job} lines={job.options.segments??[]} models={models} disabled={busy||running}
          onRegenerate={async(index,text,style,speed)=>{
            const updated=await api.regenerateDialogue(sessionId,job.id,index,text,style??'',speed??1)
            setJobs(old=>[updated,...old.filter(item=>item.id!==updated.id)])
          }}/>

      </>}
    </>}</VoiceJobResults>
    </section>
  </section>
}


export function DialogueStudio(props:{sessionId:string;onEditCandidate:(job:VoiceJob)=>Promise<void>;showResults?:boolean}) {
  useLocale()
  return <VoiceDraftBoundary key={props.sessionId} sessionId={props.sessionId} scope="dialogue">{savedDraft=><DialogueForm {...props} savedDraft={savedDraft}/>}</VoiceDraftBoundary>
}
