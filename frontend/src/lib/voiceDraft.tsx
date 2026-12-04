import { uiLabel, uiText, useLocale } from "./i18n"
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { API_BASE } from './api'
import { DraftConflictError, DraftSaver } from './draftSaver'
export type LoadedVoiceDraft = {state: Record<string, any> | null;files:Record<string,File>;revision:number}
export function VoiceDraftBoundary({sessionId,scope,children}:{sessionId:string;scope:string;children:(draft:LoadedVoiceDraft)=>ReactNode}) {
  useLocale()
  const [draft,setDraft]=useState<LoadedVoiceDraft|null>(null),[error,setError]=useState(''),[retry,setRetry]=useState(0)
  useEffect(()=>{let alive=true;setError('');void (async()=>{
    const response=await fetch(`${API_BASE}/api/sessions/${sessionId}/drafts/${scope}`)
    if(!response.ok)throw Error('配音草稿读取失败，请重试，避免覆盖已有操作。')
    const data=await response.json(),files:Record<string,File>={}
    await Promise.all(Object.entries(data.files as Record<string,{name:string;type:string}>).map(async([key,meta])=>{const audio=await fetch(`${API_BASE}/api/sessions/${sessionId}/drafts/${scope}/files/${encodeURIComponent(key)}`);if(!audio.ok)throw Error('参考录音恢复失败，已有草稿未修改');files[key]=new File([await audio.blob()],meta.name,{type:meta.type})}))
    if(alive)setDraft({state:data.state,files,revision:data.revision})
  })().catch(error=>{if(alive)setError(error.message)});return()=>{alive=false}},[sessionId,scope,retry])
  return draft?<>{children(draft)}</>:error?<div className="action-alert action-alert--error" role="alert">{uiLabel(error)}<button className="btn" onClick={()=>setRetry(retry+1)}>{uiText("重试读取")}</button></div>:<p role="status">{uiText("正在恢复文稿、声音与上次操作…")}</p>
}
export function useVoiceDraftSaving(sessionId:string,scope:string,initialRevision:number,state:Record<string,unknown>,files:Record<string,File>) {
  const alive = useRef(true)
  const [, redraw] = useState(0)
  // File identity also detects a replacement with identical name, size and timestamp.
  const identities = useRef(new WeakMap<File, number>())
  const nextIdentity = useRef(0)
  const signature = JSON.stringify(state) + JSON.stringify(Object.entries(files).sort(([a], [b]) => a.localeCompare(b)).map(([key, file]) => {
    if (!identities.current.has(file)) identities.current.set(file, ++nextIdentity.current)
    return [key, identities.current.get(file)]
  }))
  const snapshot = {signature, value: {state, files}}
  const saverRef = useRef<DraftSaver<typeof snapshot.value> | null>(null)
  if (!saverRef.current) {
    saverRef.current = new DraftSaver(initialRevision, snapshot, async (value, revision) => {
      const form = new FormData()
      form.append('state', JSON.stringify(value.state))
      form.append('revision', String(revision))
      form.append('keys', JSON.stringify(Object.keys(value.files)))
      Object.values(value.files).forEach(file => form.append('files', file))
      const response = await fetch(`${API_BASE}/api/sessions/${sessionId}/drafts/${scope}`, {method: 'PUT', body: form})
      const result = await response.json()
      if (!response.ok) {
        const message = result.detail || '草稿保存失败'
        throw response.status === 409 ? new DraftConflictError(message) : new Error(message)
      }
      return result.revision
    }, () => { if (alive.current) redraw(value => value + 1) })
  }
  const saver = saverRef.current
  saver.update(snapshot)
  useEffect(() => {
    const timer = setTimeout(() => void saver.save(), 700)
    return () => clearTimeout(timer)
  }, [saver, signature])
  useEffect(() => {
    alive.current = true
    return () => { alive.current = false; void saver.save() }
  }, [saver])
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      if (saver.unsaved) { event.preventDefault(); event.returnValue = '' }
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [saver])
  return {status: saver.status, save: () => saver.save()}
}
