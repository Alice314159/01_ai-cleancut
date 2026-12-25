import type {
  RenderTranscript,
  DialoguePlan,
  DialogueJob,
  RoleVoice,
  VoiceModel,
  VoiceOptions,
  VoiceJob,
  AudioQualityReport,
  AudioVersion,
  DenoiseMode,
  EditDecision,
  EnhancementJob,
  RoleAssignment,
  MediaJob,
  RenderOutput,
  TranscriptToken,
  TranscriptionJob,
  Warning,
} from '../types/api'

/**
 * 后端地址。开发时后端默认跑在 8001；部署时通过 VITE_API_BASE 覆盖。
 */
const mobileBackend = typeof window !== 'undefined' && typeof window.__CLEANCUT_API_BASE__ === 'string' ? window.__CLEANCUT_API_BASE__ : undefined
export const API_BASE = mobileBackend ?? import.meta.env.VITE_API_BASE ?? 'http://127.0.0.1:8001'
export const WS_BASE = API_BASE.replace(/^http/, 'ws')

/** SessionsPage 用的精简会话视图，对应后端 RecordingSessionListItemOut。 */
export type SessionListItem = {
  id: string
  title: string
  projectId: string
  captureMode: 'batch' | 'live' | 'script'
  captureStatus: string
  localPersistenceStatus: string
  uploadStatus: string
  serverMergeStatus: string
  liveAnalysisStatus: string
  processingStatus: string
  totalDurationMs: number
  originalMedia?: { filename: string; sizeBytes: number; hasVideo: boolean } | null
  transcription?: { status: string; progress: number; errorMessage?: string | null } | null
  createdAt?: string | null
  lastEditedAt?: string | null
  emptyDraft?: boolean
  hasVoiceDraft?: boolean
  hasRender?: boolean
  renderStale?: boolean
  /** 尚未确认的剪辑建议条数（旧后端没有这个字段时按 0 处理） */
  pendingDecisionCount?: number
}

/** 会话详情，对应后端 RecordingSessionOut。 */
export type SessionDetail = {
  id: string
  title: string
  projectId: string
  captureMode: 'batch' | 'live' | 'script'
  analysisLocality: 'local'
  captureStatus: string
  localPersistenceStatus: string
  uploadStatus: string
  serverMergeStatus: string
  liveAnalysisStatus: string
  processingStatus: string
  deviceLabel: string
  actualSampleRate: number
  channelCount: number
  originalMedia?: { filename: string; sizeBytes: number; hasVideo: boolean; width?: number; height?: number; videoCodec?: string } | null
  mimeType: string
  lookbackWindowMs: number
  committedDurationMs: number
  totalDurationMs: number
  captureProcessing: {
    applied: boolean
    unknown: boolean
    echoCancellationRequested: boolean
    echoCancellationActual: string
    noiseSuppressionRequested: boolean
    noiseSuppressionActual: string
    autoGainControlRequested: boolean
    autoGainControlActual: string
  }
  clockDrift: Record<string, number | boolean> | null
  warnings: Warning[]
}

export class DecisionConflictError extends Error {
  current: EditDecision
  constructor(current: EditDecision) {
    super('这条决策已被其他操作修改')
    this.current = current
  }
}

class ApiError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  // FormData bodies need the browser's own multipart boundary header; setting
  // Content-Type ourselves here would strip it and break the upload.
  const isFormData = init?.body instanceof FormData
  const res = await fetch(`${API_BASE}${path}`, {
    headers: isFormData ? (init?.headers ?? {}) : { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
    ...init,
  })
  if (!res.ok) {
    const text = await res.text().catch(() => '')
    let message = text || res.statusText
    let body
    try { body = JSON.parse(text) } catch { /* Non-JSON error body. */ }
    if (res.status === 409 && body?.detail?.code === 'decision_conflict') {
      throw new DecisionConflictError(body.detail.current)
    }
    if (typeof body?.detail === 'string') message = body.detail
    throw new ApiError(res.status, message)
  }
  if (res.status === 204) return undefined as T
  return (await res.json()) as T
}

/** 404 视为"还没有"，调用方按 null 处理，不当成错误抛出。 */
async function requestOrNull<T>(path: string): Promise<T | null> {
  try {
    return await request<T>(path)
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) return null
    throw e
  }
}

export type EditHistoryStatus = { canUndo: boolean; canRedo: boolean; undoLabel: string | null; redoLabel: string | null }

export const api = {
  planDialogue(text: string, paragraphPauseMs: number) {
    return request<DialoguePlan>('/api/dialogue/plan', { method: 'POST', body: JSON.stringify({ text, paragraphPauseMs }) })
  },
  dialogueJobs(sessionId: string) { return request<DialogueJob[]>(`/api/sessions/${sessionId}/dialogue-jobs`) },
  generateDialogue(sessionId: string, text: string, paragraphPauseMs: number, roles: Record<string, RoleVoice>, order: string[], files: Record<string, File>) {
    const form = new FormData()
    form.append('options', JSON.stringify({ text, paragraphPauseMs, roles, confirmed: true }))
    order.forEach(name => {if(!roles[name].voice_profile_id)form.append('files', files[name])})
    return request<DialogueJob>(`/api/sessions/${sessionId}/dialogue-jobs`, { method: 'POST', body: form })
  },
  regenerateDialogue(sessionId: string, jobId: string, index: number, text: string, style: string, speed: number) {
    return request<DialogueJob>(`/api/sessions/${sessionId}/dialogue-jobs/${jobId}/regenerate`, {
      method: 'POST', body: JSON.stringify({ index, text, style, speed }),
    })
  },
  dialogueExportUrl(sessionId: string, jobId: string, format: 'srt' | 'zip') {
    return `${API_BASE}/api/sessions/${sessionId}/dialogue-jobs/${jobId}/export?format=${format}`
  },
  planVoiceScript(text: string, paragraphPauseMs: number, model = 'qwen3-tts-base', segmentTarget: 35 | 65 | 95 = 65) {
    return request<{ parts: ({ text: string } | { pause_ms: number })[]; totalSegments: number; pauseMs: number }>('/api/voice-script/plan', {
      method: 'POST', body: JSON.stringify({ text, paragraphPauseMs, model, segmentTarget }),
    })
  },
  async voiceAudio(sessionId: string, versionId: string) {
    const response = await fetch(`${API_BASE}/api/sessions/${sessionId}/versions/${versionId}/audio`)
    if (!response.ok) throw new Error('配音音频读取失败，请重新打开候选后重试')
    return response.blob()
  },
  voiceModels() { return request<VoiceModel[]>('/api/voice-models') },
  cleanupEmptyDrafts(ids:string[]) { return request<{removed:string[];skipped:string[]}>(`/api/sessions/cleanup-empty-drafts`,{method:'POST',body:JSON.stringify({ids})}) },
  voiceStudioMode(sessionId:string) { return request<{mode:'single'|'dialogue'}>(`/api/sessions/${sessionId}/voice-studio`) },
  saveVoiceStudioMode(sessionId:string,mode:'single'|'dialogue') { return request(`/api/sessions/${sessionId}/voice-studio`,{method:'PUT',body:JSON.stringify({mode})}) },
  updateVoiceCandidate(sessionId:string,jobId:string,metadata:{name?:string;final?:boolean;ignored_index?:number;ignored?:boolean}) {
    return request(`/api/sessions/${sessionId}/voice-jobs/${jobId}`,{method:'PATCH',body:JSON.stringify(metadata)})
  },
  deleteVoiceCandidate(sessionId:string,jobId:string) {
    return request<void>(`/api/sessions/${sessionId}/voice-jobs/${jobId}`,{method:'DELETE'})
  },
  controlVoiceJob(sessionId: string, jobId: string, action: 'stop' | 'resume') {
    return request<VoiceJob>(`/api/sessions/${sessionId}/voice-jobs/${jobId}/${action}`, {method:'POST'})
  },
  retryVoiceSegment(sessionId: string, jobId: string, index: number, text: string) {
    return request<VoiceJob>(`/api/sessions/${sessionId}/voice-jobs/${jobId}/retry-segment`, {
      method: 'POST', body: JSON.stringify({ index, text }),
    })
  },
  voiceSentenceUrl(sessionId: string, jobId: string, index: number) {
    return `${API_BASE}/api/sessions/${sessionId}/voice-jobs/${jobId}/sentences/${index}/audio`
  },
  voiceSentenceDownloadUrl(sessionId: string, jobId: string, index: number, name: string) {
    return `${API_BASE}/api/sessions/${sessionId}/voice-jobs/${jobId}/sentences/${index}/audio?${new URLSearchParams({ download: 'true', name })}`
  },
  voiceJobs(sessionId: string) { return request<VoiceJob[]>(`/api/sessions/${sessionId}/voice-jobs`) },
  voiceDiagnostics(sessionId:string,jobId:string) {
    return request<{failure:Record<string,unknown>;runnerLog:string}>(`/api/sessions/${sessionId}/voice-jobs/${jobId}/diagnostics`)
  },
  verifyVoice(sessionId: string, jobId: string) {
    return request<VoiceJob>(`/api/sessions/${sessionId}/voice-jobs/${jobId}/verify`, { method: 'POST' })
  },
  regenerateVoice(sessionId: string, jobId: string, index: number, text: string) {
    return request<VoiceJob>(`/api/sessions/${sessionId}/voice-jobs/${jobId}/regenerate`, {
      method: 'POST', body: JSON.stringify({ index, text }),
    })
  },
  generateVoice(sessionId: string, file: File | null, options: VoiceOptions) {
    const form = new FormData(); if(file && !options.voice_profile_id)form.append('file', file); form.append('options', JSON.stringify(options))
    return request<VoiceJob>(`/api/sessions/${sessionId}/voice-jobs`, { method: 'POST', body: form })
  },
  applyVoice(sessionId: string, jobId: string, startMs: number, endMs: number, sourceVersionId: string, decisions: EditDecision[]) {
    return request<EditDecision>(`/api/sessions/${sessionId}/voice-jobs/${jobId}/apply`, { method: 'POST', body: JSON.stringify({
      startMs, endMs, sourceVersionId, expectedRevisions: Object.fromEntries(decisions.map((d) => [d.id, d.revision ?? 0])),
    }) })
  },
  getHistory(sessionId: string) { return request<EditHistoryStatus>(`/api/sessions/${sessionId}/history`) },
  restoreHistory(sessionId: string, direction: 'undo' | 'redo', decisions: EditDecision[]) {
    return request<EditDecision[]>(`/api/sessions/${sessionId}/history/${direction}`, {
      method: 'POST', body: JSON.stringify({ expectedRevisions: Object.fromEntries(decisions.map((d) => [d.id, d.revision ?? 0])) }),
    })
  },
  createSession(body: { title?: string; captureMode?: 'batch' | 'live' | 'script'; deviceLabel?: string; projectId?: string }) {
    return request<SessionDetail>('/api/sessions', { method: 'POST', body: JSON.stringify(body) })
  },
  listSessions() {
    return request<SessionListItem[]>('/api/sessions')
  },
  discardEmptySession(id: string) {
    return request<{ discarded: boolean }>(`/api/sessions/${id}/discard-empty`, { method: 'POST' })
  },
  getSession(id: string) {
    return request<SessionDetail>(`/api/sessions/${id}`)
  },
  updateSession(id: string, body: { title?: string; projectId?: string }) {
    return request<SessionDetail>(`/api/sessions/${id}`, { method: 'PATCH', body: JSON.stringify(body) })
  },
  deleteSession(id: string) {
    return request<void>(`/api/sessions/${id}`, { method: 'DELETE' })
  },
  stopSession(id: string) {
    return request<SessionDetail>(`/api/sessions/${id}/stop`, { method: 'POST' })
  },
  importAudio(id: string, file: File) {
    const body = new FormData()
    body.append('file', file)
    return request<SessionDetail>(`/api/sessions/${id}/import`, { method: 'POST', body })
  },
  getVersions(id: string) {
    return request<AudioVersion[]>(`/api/sessions/${id}/versions`)
  },
  getRoles(id: string) {
    return request<RoleAssignment[]>(`/api/sessions/${id}/roles`)
  },
  getQuality(id: string) {
    return requestOrNull<AudioQualityReport>(`/api/sessions/${id}/quality`)
  },
  getWaveform(id: string, buckets = 200) {
    return requestOrNull<{ envelope: number[] }>(`/api/sessions/${id}/waveform?buckets=${buckets}`)
  },
  audioUrl(sessionId: string, versionId: string) {
    return `${API_BASE}/api/sessions/${sessionId}/versions/${versionId}/audio`
  },
  getWarnings(id: string) {
    return request<Warning[]>(`/api/sessions/${id}/warnings`)
  },
  triggerEnhancement(id: string, mode: DenoiseMode | 'auto' | 'conservative' | 'aggressive') {
    return request<EnhancementJob>(`/api/sessions/${id}/enhancement`, {
      method: 'POST',
      body: JSON.stringify({ mode }),
    })
  },
  getEnhancement(id: string, jobId: string) {
    return request<EnhancementJob>(`/api/sessions/${id}/enhancement/${jobId}`)
  },
  getLatestEnhancement(id: string) {
    return requestOrNull<EnhancementJob>(`/api/sessions/${id}/enhancement`)
  },
  addManualDecision(id: string, startMs: number, endMs: number) {
    return request<EditDecision>(`/api/sessions/${id}/decisions`, {
      method: 'POST', body: JSON.stringify({ startMs, endMs }),
    })
  },
  saveRetake(id: string, blob: Blob, startMs: number, endMs: number, sourceVersionId: string, decisions: EditDecision[]) {
    const body = new FormData()
    body.append('file', blob, 'retake.webm')
    body.append('startMs', String(startMs))
    body.append('endMs', String(endMs))
    body.append('sourceVersionId', sourceVersionId)
    body.append('snapshot', JSON.stringify({ expectedRevisions: Object.fromEntries(decisions.map((d) => [d.id, d.revision])) }))
    return request<EditDecision>(`/api/sessions/${id}/retakes`, { method: 'POST', body })
  },
  render(id: string, smoothCuts = false) {
    return request<RenderOutput>(`/api/sessions/${id}/render`, { method: 'POST', body: JSON.stringify({ smoothCuts }) })
  },
  startRenderJob(id: string, smoothCuts = false) {
    return request<MediaJob>(`/api/sessions/${id}/render-jobs`, { method: 'POST', body: JSON.stringify({ smoothCuts }) })
  },
  startVideoJob(id: string, versionId: string) {
    return request<MediaJob>(`/api/sessions/${id}/render/${versionId}/video-jobs`, { method: 'POST' })
  },
  getMediaJob(id: string, jobId: string) {
    return request<MediaJob>(`/api/sessions/${id}/media-jobs/${jobId}`)
  },
  cancelMediaJob(id: string, jobId: string) {
    return request<MediaJob>(`/api/sessions/${id}/media-jobs/${jobId}/cancel`, { method: 'POST' })
  },
  mediaJobFileUrl(id: string, jobId: string) {
    return `${API_BASE}/api/sessions/${id}/media-jobs/${jobId}/file`
  },
  getRender(id: string) {
    return requestOrNull<RenderOutput>(`/api/sessions/${id}/render`)
  },
  downloadUrl(id: string, versionId: string, name?: string) {
    const query = new URLSearchParams({ download: 'true', ...(name ? { name } : {}) })
    return `${API_BASE}/api/sessions/${id}/versions/${versionId}/audio?${query}`
  },
  suggestDecisions(id: string, transcriptionJobId: string) {
    return request<{ addedCount: number; decisions: EditDecision[] }>(`/api/sessions/${id}/decisions/suggest`, {
      method: 'POST', body: JSON.stringify({ transcriptionJobId }),
    })
  },
  getDecisions(id: string) {
    return request<EditDecision[]>(`/api/sessions/${id}/decisions`)
  },
  updateDecision(sessionId: string, decisionId: string, accepted: boolean | null, expectedRevision?: number) {
    return request<EditDecision>(`/api/sessions/${sessionId}/decisions/${decisionId}`, {
      method: 'PATCH',
      body: JSON.stringify({ accepted, expectedRevision }),
    })
  },
  rejectPendingSuggestions(sessionId: string, decisions: EditDecision[]) {
    return request<EditDecision[]>(`/api/sessions/${sessionId}/decisions/reject-suggestions`, { method: 'POST', body: JSON.stringify({ expectedRevisions: Object.fromEntries(decisions.map((d) => [d.id, d.revision])) }) })
  },
  confirmDecisions(sessionId: string, decisions: EditDecision[]) {
    return request<EditDecision[]>(`/api/sessions/${sessionId}/decisions/confirm`, { method: 'POST', body: JSON.stringify({ expectedRevisions: Object.fromEntries(decisions.map((d) => [d.id, d.revision])) }) })
  },
  startTranscription(id: string, language: 'auto' | 'zh' | 'en') {
    return request<TranscriptionJob>(`/api/sessions/${id}/transcription`, {
      method: 'POST', body: JSON.stringify({ language }),
    })
  },
  getTranscriptionSettings() {
    return request<TranscriptionSettings>('/api/settings/transcription')
  },
  saveTranscriptionSettings(quality: TranscriptionQuality) {
    return request<TranscriptionSettings>('/api/settings/transcription', { method: 'PUT', body: JSON.stringify({ quality }) })
  },
  getLatestTranscription(id: string) {
    return requestOrNull<TranscriptionJob>(`/api/sessions/${id}/transcription`)
  },
  getTranscription(id: string, jobId: string) {
    return request<TranscriptionJob>(`/api/sessions/${id}/transcription/${jobId}`)
  },
  getRenderTranscript(id: string, versionId: string) {
    return request<RenderTranscript>(`/api/sessions/${id}/render/${versionId}/transcript`)
  },
  transcribeRender(id: string, versionId: string, language: 'auto' | 'zh' | 'en') {
    return request<TranscriptionJob>(`/api/sessions/${id}/render/${versionId}/transcription`, {
      method: 'POST', body: JSON.stringify({ language }),
    })
  },
  async downloadRenderSubtitles(id: string, versionId: string, format: 'txt' | 'srt' = 'srt') {
    const response = await fetch(`${API_BASE}/api/sessions/${id}/render/${versionId}/subtitles?format=${format}`)
    if (!response.ok) {
      const error = await response.json().catch(() => null)
      throw new Error(error?.detail ?? '成片字幕导出失败')
    }
    return response.blob()
  },
  async downloadTranscript(id: string, transcriptionJobId: string, format: 'txt' | 'srt') {
    const query = new URLSearchParams({ transcriptionJobId, format })
    const response = await fetch(`${API_BASE}/api/sessions/${id}/transcript/export?${query}`)
    if (!response.ok) {
      const error = await response.json().catch(() => null)
      throw new Error(error?.detail ?? '转写导出失败')
    }
    return response.blob()
  },
  getTranscript(id: string) {
    return request<TranscriptToken[]>(`/api/sessions/${id}/transcript`)
  },
}

export type TranscriptionQuality = 'fast' | 'accurate'
export interface TranscriptionSettings {
  quality: TranscriptionQuality
  fastModel: string
  accurateModel: string
  accurateModelReady: boolean
}
