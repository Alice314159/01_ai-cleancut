import { useEffect, useState } from 'react'
import { uiText, useLocale } from '../lib/i18n'
import { api, type TranscriptionQuality, type TranscriptionSettings as Settings } from '../lib/api'

/** Fast or more accurate local transcription; used for automatic and manual transcription. */
export function TranscriptionSettings() {
  useLocale()
  const [settings, setSettings] = useState<Settings | null>(null)
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  useEffect(() => {
    let alive = true
    api.getTranscriptionSettings().then(value => { if (alive) setSettings(value) })
      .catch(() => { if (alive) setError('无法读取转写设置，请确认本机服务已启动。') })
    return () => { alive = false }
  }, [])
  const choose = async (quality: TranscriptionQuality) => {
    if (!settings || settings.quality === quality) return
    setSaving(true); setError('')
    try { setSettings(await api.saveTranscriptionSettings(quality)) }
    catch { setError('转写设置未保存，请重试。') }
    finally { setSaving(false) }
  }
  if (!settings) return error ? <p className="card__hint" role="alert">{uiText(error)}</p> : <p className="card__hint" role="status">{uiText('正在读取转写设置…')}</p>
  return <fieldset className="transcription-quality" disabled={saving}>
    <legend>{uiText('转写模式')}</legend>
    <label><input type="radio" name="transcription-quality" checked={settings.quality === 'fast'} onChange={() => void choose('fast')} />
      <span><b>{uiText('快速')}</b> · {settings.fastModel}<small>{uiText('速度快，中英混说时偶尔听错或漏词。')}</small></span></label>
    <label><input type="radio" name="transcription-quality" checked={settings.quality === 'accurate'} onChange={() => void choose('accurate')} />
      <span><b>{uiText('更准')}</b> · {settings.accurateModel}<small>{uiText('识别和词的时间更准，大约慢 2 到 3 倍。')}{settings.accurateModelReady ? '' : uiText('首次使用需要联网下载模型（small 约 480 MB）。')}</small></span></label>
    {error && <p className="card__hint" role="alert">{uiText(error)}</p>}
    <p className="card__hint">{uiText('录音或导入完成后自动转写会用这里的设置；已有的转写不变，需要时可在复核页重新转写。')}</p>
  </fieldset>
}
