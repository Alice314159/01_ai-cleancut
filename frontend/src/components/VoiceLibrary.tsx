import { uiLabel, uiText, useLocale } from "../lib/i18n"
import { ReferenceQualityPanel } from './VoiceCandidateReview'
import { createVoiceName } from '../lib/voiceName'
import { useEffect, useRef, useState } from 'react'
import { api, API_BASE } from '../lib/api'
import type { RoleVoice, VoiceModel, ReferenceQuality } from '../types/api'
import { ReferenceRecorder } from './ReferenceRecorder'
import { DocumentImport } from './DocumentImport'

type SavedVoice = { id: string; name: string; options: RoleVoice; quality?: ReferenceQuality }
const NEW_VOICE = '__new_voice__'

export function voiceCreateBlockers({hasReference,confirmed,unusable,needsName,hasName,needsText,hasText}:{hasReference:boolean;confirmed:boolean;unusable:boolean;needsName:boolean;hasName:boolean;needsText:boolean;hasText:boolean}) {
  const blockers:string[]=[]
  if(!hasReference)blockers.push('录制或上传参考录音')
  else if(unusable)blockers.push('参考录音质量不可用，请换一段更清晰的录音')
  if(needsName&&!hasName)blockers.push('填写声音名称')
  if(needsText&&!hasText)blockers.push('填写参考录音对应文字')
  if(hasReference&&!confirmed)blockers.push('勾选“我已试听参考片段…”确认框')
  return blockers
}
const LAST_VOICE_KEY = 'cleancut.lastVoiceProfileId'
function readLastVoice(key:string) { try { return localStorage.getItem(key) ?? '' } catch { return '' } }
function rememberVoice(id:string,key:string) { try { localStorage.setItem(key,id) } catch { /* the current selection still works for this session */ } }

export function VoiceLibrary({ reference, settings, onSelect, disabled = false, onBusyChange, profileId, preferenceKey=LAST_VOICE_KEY, compact = false, disabledProfileIds = [] }: {
  reference?: File | null; settings: RoleVoice; onSelect: (file: File, settings: RoleVoice, profileId?: string) => void; disabled?: boolean; profileId?: string | null; preferenceKey?:string; onBusyChange?: (busy:boolean)=>void; compact?: boolean; disabledProfileIds?: string[]
}) {
  useLocale()
  const [voices, setVoices] = useState<SavedVoice[]>([])
  const [loaded, setLoaded] = useState(false)
  const [selected, setSelected] = useState(() => {
    const initial=profileId ?? (reference ? '' : readLastVoice(preferenceKey))
    return initial&&disabledProfileIds.includes(initial)&&initial!==profileId?'':initial
  })
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [creating, setCreating] = useState(false)
  const [saveToLibrary, setSaveToLibrary] = useState(true)
  const [name, setName] = useState('')
  const proposedName=useRef('')
  const [draft, setDraft] = useState<RoleVoice>(settings)
  const [newReference, setNewReference] = useState<File | null>(null)
  const [quality, setQuality] = useState<ReferenceQuality | null>(null)
  const [referenceConfirmed, setReferenceConfirmed] = useState(false)
  useEffect(() => { setReferenceConfirmed(false) }, [newReference, draft.reference_text])
  const [capturing, setCapturing] = useState(false)
  const [createError, setCreateError] = useState('')
  const [models, setModels] = useState<VoiceModel[]>([])
  const popup = useRef<HTMLDialogElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const loadingVoice = useRef<string|null>(null)
  const autoLoadVoice = useRef('')
  const disabledProfileKey=disabledProfileIds.join('|')
  useEffect(()=>{onBusyChange?.(busy || capturing || creating)},[busy,capturing,creating,onBusyChange])
  useEffect(()=>()=>{onBusyChange?.(false)},[onBusyChange])
  const refresh = async () => {
    const response = await fetch(`${API_BASE}/api/voice-library`)
    if (!response.ok) throw Error('声音库加载失败')
    setVoices(await response.json()); setLoaded(true)
  }
  useEffect(() => { void refresh().catch(error => setMessage(error.message)) }, [])
  useEffect(()=>{if(profileId){setSelected(profileId);rememberVoice(profileId,preferenceKey)}},[profileId,preferenceKey])
  useEffect(()=>{if(selected&&disabledProfileIds.includes(selected)&&selected!==profileId){setSelected('');autoLoadVoice.current=''}},[selected,disabledProfileKey,profileId])
  useEffect(()=>{if(!reference)return;const match=voices.find(voice=>reference.name===voice.name+'.wav');if(match)setSelected(match.id)},[voices,reference])
  useEffect(() => {
    if (!creating) return
    const dialog = popup.current
    dialog?.showModal()
    void api.voiceModels().then(catalog => {
      setModels(catalog)
      setDraft(current => {
        if(catalog.find(item=>item.id===current.model)?.configured)return current
        const available=catalog.find(item=>item.configured)
        return available ? {...current,model:available.id,language:available.id==='cosyvoice-3'?'auto':'zh',style:'',speed:1,emotion_strength:.6} : current
      })
    }).catch(() => setCreateError('引擎列表加载失败，可稍后重试。'))
    return () => { dialog?.close(); trigger.current?.focus() }
  }, [creating])
  const prepareReference = async (file: File) => {
    setBusy(true); setCreateError(''); setNewReference(null); setQuality(null); setReferenceConfirmed(false)
    try {
      const form=new FormData();form.append('file',file)
      const response=await fetch(`${API_BASE}/api/voice-library/prepare`,{method:'POST',body:form})
      const result=await response.json()
      if(!response.ok)throw Error(typeof result.detail==='string'?result.detail:'自动准备失败')
      const bytes=Uint8Array.from(atob(result.audioBase64),(value)=>value.charCodeAt(0))
      setNewReference(new File([bytes],'自动选段.wav',{type:'audio/wav'}))
      setQuality(result.quality ?? null)
      setDraft(old=>({...old,reference_text:result.text || ''}))
      setCreateError(`已选取 ${result.startSeconds.toFixed(1)}–${result.endSeconds.toFixed(1)} 秒，约 ${result.durationSeconds.toFixed(1)} 秒。${result.warnings.join(' ')}`)
      setName(current=>current.trim()?current:file.name.replace(/\.[^.]+$/,''))
    } catch(error) {setCreateError(error instanceof Error?error.message:'自动准备失败')}
    finally {setBusy(false)}
  }
  const [referencePreview,setReferencePreview]=useState('')
  useEffect(()=>{if(!newReference){setReferencePreview('');return}const url=URL.createObjectURL(newReference);setReferencePreview(url);return()=>URL.revokeObjectURL(url)},[newReference])
  const openCreate = () => {
    proposedName.current=createVoiceName(voices.map(voice=>voice.name))
    setSaveToLibrary(true);setName(proposedName.current); setDraft({ ...settings }); setNewReference(null); setQuality(null); setReferenceConfirmed(false); setCreateError(''); setCreating(true)
    if(reference)void prepareReference(reference)
  }
  const openRecordForUse = () => {
    setSaveToLibrary(false);setName('');setDraft({...settings});setNewReference(null);setQuality(null);setReferenceConfirmed(false);setCreateError('');setCreating(true)
  }
  const checked = async (response: Response) => {
    const data = await response.json()
    if (!response.ok) throw Error(typeof data.detail === 'string' ? data.detail : '操作失败')
    return data
  }
  const useVoice = async (voice: SavedVoice) => {
    if(loadingVoice.current===voice.id)return
    loadingVoice.current=voice.id
    setBusy(true); setMessage('')
    try {
      const response = await fetch(`${API_BASE}/api/voice-library/${voice.id}/audio`)
      if (!response.ok) throw Error('参考声音文件不可用')
      onSelect(new File([await response.blob()], voice.name + '.wav', { type: 'audio/wav' }), voice.options, voice.id)
      rememberVoice(voice.id,preferenceKey)
      setName(voice.name); setMessage(`已加载「${voice.name}」，可以继续编辑文稿。`)
    } catch (error) { setSelected(profileId ?? '');setMessage(error instanceof Error ? error.message : '声音加载失败') }
    finally { loadingVoice.current=null;setBusy(false) }
  }
  useEffect(()=>{
    if(!loaded||!selected||reference||disabledProfileIds.includes(selected)||autoLoadVoice.current===selected)return
    const voice=voices.find(item=>item.id===selected)
    if(!voice)return
    autoLoadVoice.current=selected
    void useVoice(voice)
  },[loaded,selected,voices,reference,disabledProfileKey])
  const saveNew = async () => {
    if (!newReference || !referenceConfirmed || quality?.level === 'unusable' || !name.trim() || capturing || busy) return
    setBusy(true); setCreateError('')
    try {
      const form = new FormData()
      form.append('name', name.trim());form.append('auto_name',String(name.trim()===proposedName.current)); form.append('options', JSON.stringify(draft)); form.append('file', newReference)
      const saved: SavedVoice = await checked(await fetch(`${API_BASE}/api/voice-library`, { method: 'POST', body: form }))
      // Keep the saved entry usable even if the following list refresh is temporarily unavailable.
      setVoices(old => [saved, ...old.filter(voice => voice.id !== saved.id)])
      setLoaded(true); setSelected(saved.id)
      rememberVoice(saved.id,preferenceKey)
      onSelect(new File([newReference], saved.name + '.wav', {type:newReference.type}), saved.options, saved.id)
      setCreating(false); setMessage(`「${saved.name}」已保存并选中，下次可从声音库直接调用。`)
    } catch (error) { setCreateError(error instanceof Error ? error.message : '声音保存失败') }
    finally { setBusy(false) }
  }
  const model = models.find(item => item.id === draft.model)
  const blockers = voiceCreateBlockers({hasReference:!!newReference,confirmed:referenceConfirmed,unusable:quality?.level==='unusable',needsName:saveToLibrary,hasName:!!name.trim(),needsText:!!model?.referenceText,hasText:!!draft.reference_text.trim()})
  const useRecordingOnce = () => {
    if(!newReference||!referenceConfirmed||quality?.level==='unusable'||busy||capturing|| (!!model?.referenceText&&!draft.reference_text.trim()))return
    onSelect(newReference,draft)
    rememberVoice('',preferenceKey)
    setSelected('')
    setCreating(false)
    setMessage('已选用这段录音，仅用于当前配音，不会保存到声音库。')
  }
  return <section className={`voice-library${compact?' voice-library--compact':''}`} aria-label={uiText("已保存声音")}>
    <div className="voice-library-heading"><strong>{uiText(compact?"声音":"选择声音来源")}</strong><div className="voice-library-heading__actions"><button type="button" className="btn btn--link" disabled={disabled || busy} title={uiText("直接录音")} onClick={openRecordForUse}>{uiText(compact?"录音":"直接录音")}</button><button ref={trigger} type="button" className="btn" disabled={disabled || busy} title={uiText("新建声音")} onClick={openCreate}>{uiText(compact?"＋ 新建":"＋ 新建声音")}</button></div></div>
    {loaded && voices.length === 0 && <p className="voice-library-empty">{uiText("还没有保存的声音。可直接录音临时使用，或新建声音以便重复调用。")}</p>}
    <div className="voice-library-actions">
      <select aria-label={uiText("选择已保存声音")} value={selected} disabled={disabled || busy} onChange={event => {
        if (event.target.value === NEW_VOICE) { openCreate(); return }
        setSelected(event.target.value)
        const voice=voices.find(item=>item.id===event.target.value)
        if(voice)void useVoice(voice)
      }}>
        <option value="" disabled={!!selected}>{uiText(compact?"选择声音库中的声音…":"使用已有声音（无需重新上传录音）")}</option>
        {voices.map(voice => {const unavailable=disabledProfileIds.includes(voice.id)&&voice.id!==profileId;return <option key={voice.id} value={voice.id} disabled={unavailable}>{voice.name}{unavailable?uiText('（已分配给其他角色）'):''}</option>})}
        {!compact&&<option value={NEW_VOICE}>{uiText("＋ 新建声音…")}</option>}
      </select>

    </div>
    {selected && <details className="voice-library-save"><summary>{uiText("管理所选声音")}</summary><div className="voice-library-actions"><input aria-label={uiText("重命名声音")} maxLength={100} value={name} onChange={event => setName(event.target.value)} disabled={disabled || busy}/><button type="button" className="btn" disabled={disabled || busy || !name.trim()} onClick={async () => {
      setBusy(true)
      try { await checked(await fetch(`${API_BASE}/api/voice-library/${selected}`, {method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:name.trim()})})); await refresh(); setMessage('声音已重命名。') }
      catch (error) { setMessage(error instanceof Error ? error.message : '重命名失败') }
      finally { setBusy(false) }
    }}>{uiText("重命名")}</button></div><audio aria-label={uiText("声音库参考录音试听")} controls preload="none" src={`${API_BASE}/api/voice-library/${selected}/audio`}/></details>}
    {selected && <><ReferenceQualityPanel quality={voices.find(voice => voice.id === selected)?.quality}/><button type="button" className="btn" disabled={disabled || busy} onClick={async () => {
      setBusy(true); setMessage('')
      try {
        const report: ReferenceQuality = await checked(await fetch(`${API_BASE}/api/voice-library/${selected}/check`, { method: 'POST' }))
        setVoices(old => old.map(voice => voice.id === selected ? { ...voice, quality: report } : voice))
      } catch (error) { setMessage(error instanceof Error ? error.message : '声音检查失败') }
      finally { setBusy(false) }
    }}>{uiText("检查所选参考声音")}</button></>}
    {message && <p role="status">{uiLabel(message)}</p>}
    {creating && <dialog ref={popup} className="voice-create-dialog" aria-label={uiText(saveToLibrary?"新建声音":"直接录音")} onCancel={event => { event.preventDefault(); if (!busy && !capturing) setCreating(false) }}>
      <div className="voice-create-heading"><div><h2>{uiText(saveToLibrary?"新建声音":"直接录音")}</h2><p>{uiText(saveToLibrary?"命名保存后，可在单人配音和多人角色中重复使用。":"录制或上传一段参考声音，处理后仅用于当前配音，不会保存到声音库。")}</p></div><button type="button" className="btn btn--link" disabled={busy || capturing} onClick={() => setCreating(false)} aria-label={uiText("关闭新建声音")}>{uiText("关闭")}</button></div>
      {saveToLibrary&&<p className="card__hint">{uiText("命名规则：我的声音-日期-当日序号，例如“我的声音-20261116-01”。")}</p>}
      <form className="voice-create-form" onSubmit={event => { event.preventDefault(); void saveNew() }}>
        {saveToLibrary&&<label>{uiText("声音名称（自动生成，可修改）")}<input autoFocus required maxLength={100} placeholder={uiText("如：我的声音 · 自然口播")} value={name} disabled={busy} onChange={event => setName(event.target.value)}/></label>}
        <label>{uiText("声音引擎")}<select value={draft.model} disabled={busy || capturing} onChange={event => setDraft(old => ({...old,model:event.target.value,language:event.target.value==='cosyvoice-3'?'auto':'zh',style:'',speed:1,emotion_strength:.6}))}>{models.length ? models.map(item => <option key={item.id} value={item.id}>{item.name} · {item.configured?uiText("已配置"):uiText("未配置，仍可保存声音")}</option>) : <option value={draft.model}>{draft.model}</option>}</select></label>
        <fieldset disabled={busy}><legend>{uiText("参考录音 · 3～30 秒")}</legend><ReferenceRecorder disabled={busy} onBusyChange={setCapturing} onUse={file => void prepareReference(file)}/><label>{uiText("上传已有音频（自动选段与识别）")}<input type="file" accept="audio/*" disabled={capturing} onChange={event => {const file=event.target.files?.[0];event.target.value='';if(file)void prepareReference(file)}}/></label>{newReference && <p className="voice-selected">{uiText("✓ 已准备参考片段：")}{newReference.name}</p>}{referencePreview && <audio aria-label={uiText("自动选取参考片段试听")} controls src={referencePreview}/>}</fieldset>
        <ReferenceQualityPanel quality={quality}/>
        <label>{uiText("参考录音对应文字")}{model?.referenceText ? uiText("（必填）") : uiText("（可选）")}<textarea rows={4} required={!!model?.referenceText} maxLength={2000} value={draft.reference_text} disabled={busy} placeholder={uiText("只填写这段录音里实际说出的内容")} onChange={event => setDraft(old => ({...old,reference_text:event.target.value}))}/></label>
        <DocumentImport disabled={busy} maxLength={2000} hasText={!!draft.reference_text} onText={text => setDraft(old => ({...old,reference_text:text}))}/>
        <label className="voice-confirm"><input type="checkbox" checked={referenceConfirmed} disabled={busy || !newReference} onChange={event => setReferenceConfirmed(event.target.checked)}/><span>{uiText("我已试听参考片段，确认是清晰的单人讲话，并核对了参考文字")}</span></label>
        <details className="voice-engine-settings"><summary>{uiText("默认朗读参数（可选）")}</summary><div className="voice-engine-settings__row"><label>{uiText("语言")}<select disabled={busy} value={draft.language} onChange={event => setDraft(old => ({...old,language:event.target.value as RoleVoice['language']}))}>{draft.model === 'cosyvoice-3' ? <option value="auto">{uiText("跟随文稿")}</option> : <><option value="zh">{uiText("中文")}</option><option value="en">{uiText("英文")}</option></>}</select></label>{model?.style && <label>{uiText("默认语气")}<input maxLength={200} disabled={busy} value={draft.style} onChange={event => setDraft(old => ({...old,style:event.target.value}))}/></label>}{model?.speed && <label>{uiText("默认语速")}{draft.speed.toFixed(2)}{uiText("倍")}<input type="range" min="0.5" max="2" step="0.05" disabled={busy} value={draft.speed} onChange={event => setDraft(old => ({...old,speed:Number(event.target.value)}))}/></label>}</div></details>
        <p className="card__hint">{uiText(saveToLibrary?"保存的是参考录音和声音配置；引擎未配置也可先保存，生成时需可用引擎。":"此录音仅用于当前配音；确认录音清晰后可直接使用。")}</p>
        {createError && <p role="alert">{uiLabel(createError)}</p>}
        {!busy && !capturing && blockers.length>0 && <div className="voice-create-blockers" role="status"><strong>{uiText(saveToLibrary?"保存前还需：":"使用前还需：")}</strong><ul>{blockers.map(item=><li key={item}>{uiText(item)}</li>)}</ul></div>}
        <div className="voice-flow-footer"><button type="button" className="btn" disabled={busy || capturing} onClick={() => setCreating(false)}>{uiText("取消")}</button>{saveToLibrary?<button type="submit" className="btn btn--primary" disabled={busy || capturing || blockers.length>0}>{busy?uiText("正在处理，请稍候…"):uiText("保存并使用")}</button>:<button type="button" className="btn btn--primary" disabled={busy || capturing || blockers.length>0} onClick={useRecordingOnce}>{uiText("本次使用录音")}</button>}</div>
      </form>
    </dialog>}
  </section>
}
