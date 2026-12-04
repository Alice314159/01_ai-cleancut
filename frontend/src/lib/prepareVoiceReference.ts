import { API_BASE } from './api'
export async function prepareVoiceReference(file: File) {
  const form = new FormData(); form.append('file', file)
  const response = await fetch(`${API_BASE}/api/voice-library/prepare`, { method:'POST', body:form })
  const result = await response.json()
  if (!response.ok) throw Error(typeof result.detail === 'string' ? result.detail : '参考声音自动处理失败')
  const bytes = Uint8Array.from(atob(result.audioBase64), value => value.charCodeAt(0))
  return {file:new File([bytes],'自动参考片段.wav',{type:'audio/wav'}),text:result.text as string,notice:`已自动选取 ${result.startSeconds.toFixed(1)}–${result.endSeconds.toFixed(1)} 秒。${result.warnings.join(' ')}`}
}
