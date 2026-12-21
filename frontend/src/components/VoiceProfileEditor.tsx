import { useEffect, useState } from 'react'
import { uiLabel, uiText, useLocale } from '../lib/i18n'
import { api, API_BASE } from '../lib/api'
import type { RoleVoice, VoiceModel } from '../types/api'
import { LanguageOptions, languageFor } from './LanguageOptions'

export type EditableVoice = { id: string; name: string; options: RoleVoice }

/** Edit a saved voice's name and default reading settings; the reference recording stays the same. */
export function VoiceProfileEditor({ voice, disabled = false, onSaved }: {
  voice: EditableVoice; disabled?: boolean; onSaved: (voice: EditableVoice) => void | Promise<void>
}) {
  useLocale()
  const [name, setName] = useState(voice.name)
  const [draft, setDraft] = useState<RoleVoice>(voice.options)
  const [models, setModels] = useState<VoiceModel[]>([])
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState('')
  useEffect(() => { setName(voice.name); setDraft(voice.options); setMessage('') }, [voice.id, voice.name, voice.options])
  useEffect(() => { void api.voiceModels().then(setModels).catch(() => setModels([])) }, [])
  const model = models.find(item => item.id === draft.model)
  const changed = name.trim() !== voice.name || (['model', 'reference_text', 'language', 'style', 'speed'] as const)
    .some(key => draft[key] !== voice.options[key])
  const save = async () => {
    setSaving(true); setMessage('')
    try {
      const response = await fetch(`${API_BASE}/api/voice-library/${voice.id}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: name.trim(), options: { model: draft.model, reference_text: draft.reference_text,
          language: draft.language, style: draft.style, speed: draft.speed } }),
      })
      if (!response.ok) {
        const detail = await response.json().catch(() => null)
        throw Error(typeof detail?.detail === 'string' ? detail.detail : '保存失败，请重试')
      }
      const saved = await response.json()
      await onSaved({ id: saved.id, name: saved.name, options: saved.options })
      setMessage('声音设置已保存。')
    } catch (error) { setMessage(error instanceof Error ? error.message : '保存失败，请重试') }
    finally { setSaving(false) }
  }
  const busy = disabled || saving
  return <form className="voice-profile-editor" onSubmit={event => { event.preventDefault(); if (changed && name.trim()) void save() }}>
    <label>{uiText('声音名称')}<input aria-label={uiText('重命名声音')} maxLength={100} required value={name} disabled={busy} onChange={event => setName(event.target.value)} /></label>
    <label>{uiText('声音引擎')}<select value={draft.model} disabled={busy} onChange={event => setDraft(old => ({ ...old, model: event.target.value, language: languageFor(event.target.value, old.language) }))}>
      {models.length ? models.map(item => <option key={item.id} value={item.id}>{item.name}{item.configured ? '' : ` · ${uiText('未配置')}`}</option>) : <option value={draft.model}>{draft.model}</option>}
    </select></label>
    <label>{uiText('参考文字')}<textarea rows={2} maxLength={2000} value={draft.reference_text} disabled={busy} placeholder={uiText('只填写这段录音里实际说出的内容')} onChange={event => setDraft(old => ({ ...old, reference_text: event.target.value }))} /></label>
    <label>{uiText('语言')}<select value={languageFor(draft.model, draft.language)} disabled={busy} onChange={event => setDraft(old => ({ ...old, language: event.target.value as RoleVoice['language'] }))}><LanguageOptions model={draft.model} /></select></label>
    {(model?.style ?? true) && <label>{uiText('默认语气')}<input maxLength={200} value={draft.style} disabled={busy} onChange={event => setDraft(old => ({ ...old, style: event.target.value }))} /></label>}
    {(model?.speed ?? true) && <label>{uiText('默认语速')} {draft.speed.toFixed(2)}{uiText('倍')}<input type="range" min="0.5" max="2" step="0.05" value={draft.speed} disabled={busy} onChange={event => setDraft(old => ({ ...old, speed: Number(event.target.value) }))} /></label>}
    <div className="voice-library-actions"><button type="submit" className="btn btn--primary" disabled={busy || !changed || !name.trim()}>{saving ? uiText('正在保存…') : uiText('保存修改')}</button></div>
    {message && <p role="status">{uiLabel(message)}</p>}
  </form>
}
