import { uiText, useLocale } from "../lib/i18n"
import { useEffect, useRef, useState } from 'react'
import { api } from '../lib/api'
import { DialogueStudio } from '../components/DialogueStudio'
import { VoiceGenerationDialog } from '../components/VoiceGenerationDialog'
import type { VoiceJob } from '../types/api'

export function VoiceStudioPage({ sessionId, sessionTitle, onCreate, onClose, onEditCandidate, showResults = false }: {
  showResults?: boolean; sessionId: string | null; sessionTitle?:string; onCreate: () => Promise<void>; onClose: () => void; onEditCandidate: (job: VoiceJob) => Promise<void>
}) {
  useLocale()
  const [creating, setCreating] = useState(false)
  const create = async () => {
    if (creating) return
    setCreating(true)
    try { await onCreate() } finally { setCreating(false) }
  }
  const [mode, setMode] = useState<'single' | 'dialogue' | null>(null)
  const [modeError,setModeError] = useState('')
  const [retry,setRetry] = useState(0)
  const [switching,setSwitching] = useState(false)
  const switchingRef = useRef(false)
  useEffect(()=>{
    if(!sessionId)return
    let alive=true
    setModeError('')
    void api.voiceStudioMode(sessionId).then(data=>{if(alive)setMode(data.mode)}).catch(()=>{if(alive)setModeError('配音模式读取失败，请重试。')})
    return ()=>{alive=false}
  },[sessionId,retry])
  const select = async (next:'single'|'dialogue') => {
    if(!sessionId||switchingRef.current||mode===next)return
    switchingRef.current=true;setSwitching(true);setModeError('')
    try {await api.saveVoiceStudioMode(sessionId,next);setMode(next)}
    catch {setModeError('配音模式保存失败，请重试。')}
    finally {switchingRef.current=false;setSwitching(false)}
  }
  return <>
    <header className="voice-studio-heading">
      <button type="button" className="btn voice-studio-back" onClick={onClose}>{uiText('← 返回素材库')}</button>
      <div className="voice-studio-heading__title"><div className="eyebrow">{uiText("文稿 → 声音")}</div><h1>{sessionTitle||uiText("配音")}</h1></div>
      {sessionId && <div className="voice-studio-heading__tools">
        <div className="segmented" role="group" aria-label={uiText("配音模式")}>
          <button aria-pressed={mode === 'single'} disabled={switching||!mode} onClick={() => void select('single')}>{uiText("单人配音")}</button>
          <button aria-pressed={mode === 'dialogue'} disabled={switching||!mode} onClick={() => void select('dialogue')}>{uiText("多人角色配音")}</button>
        </div>
        <button className="btn" disabled={creating} onClick={() => void create()}>{uiText("新建配音")}</button>
      </div>}
    </header>
    {modeError&&<p role="alert">{uiText(modeError)}{!mode&&<button className="btn" onClick={()=>setRetry(retry+1)}>{uiText('重试读取')}</button>}</p>}
    {sessionId && !mode ? <p role="status">{uiText('正在打开配音项目…')}</p> : sessionId && mode === 'dialogue' ? <DialogueStudio showResults={showResults} key={sessionId} sessionId={sessionId} onEditCandidate={onEditCandidate} /> : sessionId ? <VoiceGenerationDialog showResults={showResults} key={sessionId} sessionId={sessionId} onClose={onClose} onSaved={async () => undefined} onEditCandidate={onEditCandidate} /> : <section className="card">
      <p>{uiText("新建文稿配音，设置声音与朗读参数。")}</p>
      <button className="btn btn--primary" disabled={creating} onClick={() => void create()}>{uiText("新建文稿配音")}</button>
    </section>}
  </>
}
