import { uiLabel, uiText, useLocale } from "../lib/i18n"
import { TranscriptionProgress } from '../components/TranscriptionProgress'
import { LiveTranscript } from '../components/LiveTranscript'
import { useTranscriptAnalysis, PAUSE_THRESHOLD_MS } from '../lib/useTranscriptAnalysis'
import { VoiceGenerationDialog } from '../components/VoiceGenerationDialog'
import { EditPreview } from '../components/EditPreview'
import { RenderTranscriptPanel } from '../components/RenderTranscriptPanel'
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { RetakeDialog, type RetakeTarget } from '../components/RetakeDialog'
import { Card, Chip } from '../components/Bits'
import { WarningList } from '../components/WarningList'
import { WaveformRibbon } from '../components/WaveformRibbon'
import { envelope as mockEnvelope } from '../mock/data'
import { ACTION_LABEL, dur, parseTc, tc } from '../lib/format'
import { api, API_BASE, DecisionConflictError, type SessionDetail, type EditHistoryStatus } from '../lib/api'
import type { AudioVersion, EditDecision, RenderOutput, TranscriptionJob, TranscriptToken, Warning } from '../types/api'
import type { RoleAssignment } from '../types/api'
import { TimebaseStrip } from '../components/TimebaseStrip'
import { ReviewAudioPlayer } from '../components/ReviewAudioPlayer'

const FALLBACK_WAVE = mockEnvelope(190, 19)

function formatTimecodeInput(raw: string): { value: string; digits: string } {
  const digits = raw.replace(/\D/g, '').slice(0, 9)
  if (digits.length <= 2) return { value: digits, digits }
  if (digits.length <= 4) return { value: `${digits.slice(0, 2)}:${digits.slice(2)}`, digits }
  if (digits.length <= 6) return { value: `${digits.slice(0, 2)}:${digits.slice(2, 4)}:${digits.slice(4)}`, digits }
  return { value: `${digits.slice(0, 2)}:${digits.slice(2, 4)}:${digits.slice(4, 6)}.${digits.slice(6)}`, digits }
}

/** 转写词和"停顿间隙"共用的可选中范围——两者都只需要这三个字段。 */
type SelectableSpan = { jobId?: string | null; startMs: number; endMs?: number | null }

export function ReviewPage({ sessionId, onDataChange, onEnhance, initialStep = 'edit', versions = [], roles = [] }: { sessionId: string; onDataChange: () => void; onEnhance: () => void; initialStep?: 'edit' | 'export'; versions?: AudioVersion[]; roles?: RoleAssignment[] }) {
  useLocale()
  const [history, setHistory] = useState<EditHistoryStatus | null>(null)
  const [voiceTarget, setVoiceTarget] = useState<RetakeTarget | null>(null)
  const [retake, setRetake] = useState<RetakeTarget | null>(null)
  const [session, setSession] = useState<SessionDetail | null>(null)
  const [source, setSource] = useState<AudioVersion | null>(null)
  const [decisions, setDecisions] = useState<EditDecision[]>([])
  useEffect(() => {
    let cancelled = false
    void api.getHistory(sessionId).then((value) => { if (!cancelled) setHistory(value) }).catch(() => { if (!cancelled) setHistory(null) })
    return () => { cancelled = true }
  }, [sessionId, decisions])
  const [transcript, setTranscript] = useState<TranscriptToken[]>([])
  const [warnings, setWarnings] = useState<Warning[]>([])
  const [waveform, setWaveform] = useState<number[] | null>(null)
  const [rendered, setRendered] = useState<RenderOutput | null>(null)
  const [asrJob, setAsrJob] = useState<TranscriptionJob | null>(null)
  const [suggestionMessage, setSuggestionMessage] = useState('')
  const suggestedJobIdRef = useRef<string | null>(null)
  const [language, setLanguage] = useState<'auto' | 'zh' | 'en'>('auto')
  const masterAudioRef = useRef<HTMLAudioElement | null>(null)
  const audioRef = useRef<HTMLMediaElement | null>(null)
  const previewEndRef = useRef<number | null>(null)
  const previewStartRef = useRef<number | null>(null)
  const previewSkipRef = useRef<{startMs:number;endMs:number}|null>(null)
  const wordAnchorRef = useRef<SelectableSpan | null>(null)
  const draggingRef = useRef(false)
  const dragStartRef = useRef<SelectableSpan | null>(null)
  const dragMovedRef = useRef(false)
  const suppressClickRef = useRef(false)
  const [filter, setFilter] = useState<'all' | 'review' | 'done'>('all')
  const [busy, setBusy] = useState(false)
  const busyRef = useRef(false)
  const loadRevisionRef = useRef(0)
  const [conflict, setConflict] = useState<{ current: EditDecision; intended: boolean | null } | null>(null)
  const [smoothCuts, setSmoothCuts] = useState(false)
  const [rendering, setRendering] = useState(false)
  const [showDeliveryPulse,setShowDeliveryPulse]=useState(false)
  const [downloadMessage,setDownloadMessage]=useState('')
  const [loaded, setLoaded] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const snapshotDialogRef = useRef<HTMLDialogElement | null>(null)
  const [manualStartSeconds, setManualStartSeconds] = useState('')
  const [manualEndSeconds, setManualEndSeconds] = useState('')
  const manualEndInputRef = useRef<HTMLInputElement | null>(null)
  const [wordSelection, setWordSelection] = useState<{ startMs: number; endMs: number } | null>(null)
  const [reviewStep, setReviewStep] = useState<'edit' | 'decisions' | 'export'>(initialStep)
  const [extrasOpen,setExtrasOpen]=useState(false)
  const [expandedDecisions, setExpandedDecisions] = useState<Set<string>>(new Set())
  const didAutoExpandDecisionRef = useRef(false)
  const [sourceHighlightRange,setSourceHighlightRange]=useState<{startMs:number;endMs:number}|null>(null)
  const [hoveredDecisionId, setHoveredDecisionId] = useState<string | null>(null)
  const [previewDecisionId, setPreviewDecisionId] = useState<string | null>(null)
  const [contextPreview,setContextPreview]=useState<{decisionId:string;startMs:number;endMs:number;currentMs:number;status:'playing'|'paused'|'done';mode:'context'|'splice'}|null>(null)
  const [decisionFeedback,setDecisionFeedback]=useState('')
  const [textEditFeedback,setTextEditFeedback]=useState<{message:string;canUndo:boolean}|null>(null)
  const [playingTokenId, setPlayingTokenId] = useState<string | null>(null)
  const [originalPlaying, setOriginalPlaying] = useState(false)
  const [originalCurrentMs,setOriginalCurrentMs]=useState(0)
  const transcriptRerunDialogRef=useRef<HTMLDialogElement|null>(null)

  const loadAll = useCallback(async () => {
    const revision = ++loadRevisionRef.current
    const [detail, ds, ts, ws, output, versions, roles, transcriptionJob] = await Promise.all([
      api.getSession(sessionId), api.getDecisions(sessionId), api.getTranscript(sessionId),
      api.getWarnings(sessionId), api.getRender(sessionId), api.getVersions(sessionId), api.getRoles(sessionId), api.getLatestTranscription(sessionId),
    ])
    if (revision !== loadRevisionRef.current) return detail
    setSession(detail); setDecisions(ds); setTranscript(ts); setWarnings(ws); setRendered(output); setAsrJob(transcriptionJob)
    const sourceId = roles.find((role) => role.role === 'RENDER_SOURCE')?.audioVersionId
    setSource(versions.find((version) => version.id === sourceId) ?? null)
    setLoaded(true)
    return detail
  }, [sessionId])

  useEffect(() => {
    let cancelled = false
    let timer: number | undefined
    const load = async () => {
      try {
        const detail = await loadAll()
        if (cancelled) return
        if (detail.captureStatus !== 'IDLE' && !['FINALIZED', 'FAILED'].includes(detail.liveAnalysisStatus)) {
          timer = window.setTimeout(load, 800)
        } else if (detail.liveAnalysisStatus === 'FINALIZED') {
          const wave = await api.getWaveform(sessionId, 190)
          if (!cancelled) setWaveform(wave?.envelope ?? null)
        }
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : '复核数据加载失败')
      }
    }
    void load()
    return () => { cancelled = true; loadRevisionRef.current += 1; window.clearTimeout(timer) }
  }, [loadAll, sessionId])

  const syncOriginalPosition = useCallback((media: HTMLMediaElement) => {
    const currentMs = media.currentTime * 1000
    setOriginalCurrentMs(currentMs)
    const active = transcript.find(token => token.jobId && token.endMs != null && token.startMs <= currentMs && currentMs < token.endMs)
    setPlayingTokenId(previous => previous === (active?.id ?? null) ? previous : active?.id ?? null)
  }, [transcript])
  useEffect(() => {
    if (!originalPlaying) return
    let frame = 0
    const tick = () => {
      const media = audioRef.current
      if (!media || media.paused || media.ended) return
      syncOriginalPosition(media)
      frame = window.requestAnimationFrame(tick)
    }
    frame = window.requestAnimationFrame(tick)
    return () => window.cancelAnimationFrame(frame)
  }, [originalPlaying, syncOriginalPosition])

  const pendingRepetitions = decisions.filter((d) => d.source === 'transcript_rule' && d.action === 'DELETE_REPETITION' && d.accepted === null).length
  const asrJobId = asrJob?.id
  const asrStatus = asrJob?.status
  const asrRunning = !!asrStatus && ['QUEUED', 'LOADING_MODEL', 'TRANSCRIBING'].includes(asrStatus)
  // Finalization publishes session readiness just before auto-ASR is enqueued.
  // Discover that job even if the first parallel page load raced with enqueue.
  useEffect(() => {
    if (session?.liveAnalysisStatus !== 'FINALIZED' || asrJobId) return
    let cancelled = false
    let timer: number | undefined
    let attempts = 0
    const discover = async () => {
      try {
        const job = await api.getLatestTranscription(sessionId)
        if (cancelled) return
        if (job && !busyRef.current) { setAsrJob(job); return }
      } catch { /* Manual transcription remains available if discovery fails. */ }
      if (!cancelled && ++attempts < 5) timer = window.setTimeout(discover, 1000)
    }
    timer = window.setTimeout(discover, 500)
    return () => { cancelled = true; window.clearTimeout(timer) }
  }, [session?.liveAnalysisStatus, asrJobId, sessionId])

  const transcriptJobId = transcript[0]?.jobId
  useEffect(() => {
    if (asrStatus !== 'COMPLETED' || !asrJobId || transcriptJobId === asrJobId) return
    let cancelled = false
    let timer: number | undefined
    const refreshCompleted = async () => {
      if (busyRef.current) { timer = window.setTimeout(refreshCompleted, 300); return }
      const revision = loadRevisionRef.current
      try {
        const [tokens, updatedDecisions, output] = await Promise.all([api.getTranscript(sessionId), api.getDecisions(sessionId), api.getRender(sessionId)])
        if (cancelled) return
        if (busyRef.current || revision !== loadRevisionRef.current) { timer = window.setTimeout(refreshCompleted, 300); return }
        setTranscript(tokens); setDecisions(updatedDecisions); setRendered(output)
      } catch (e) { if (!cancelled) setError(e instanceof Error ? e.message : '转写完成，但文字加载失败，请刷新重试') }
    }
    void refreshCompleted()
    return () => { cancelled = true; window.clearTimeout(timer) }
  }, [asrStatus, asrJobId, transcriptJobId, sessionId])
  useEffect(() => {
    if (!asrRunning || !asrJobId) return
    let cancelled = false
    let timer: number | undefined
    const poll = async () => {
      try {
        const latest = await api.getTranscription(sessionId, asrJobId)
        if (cancelled) return
        if (latest.status === 'COMPLETED') {
          if (busyRef.current) { timer = window.setTimeout(poll, 300); return }
          const revision = loadRevisionRef.current
          const [tokens, updatedDecisions, output] = await Promise.all([api.getTranscript(sessionId), api.getDecisions(sessionId), api.getRender(sessionId)])
          if (cancelled) return
          if (busyRef.current || revision !== loadRevisionRef.current) { timer = window.setTimeout(poll, 300); return }
          setTranscript(tokens); setDecisions(updatedDecisions); setRendered(output); setSuggestionMessage('')
          wordAnchorRef.current = null; setWordSelection(null)
        }
        setAsrJob(latest)
        if (latest.status === 'COMPLETED' || latest.status === 'FAILED') return
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : '转写进度读取失败，正在重试')
      }
      if (!cancelled) timer = window.setTimeout(poll, 600)
    }
    timer = window.setTimeout(poll, 300)
    return () => { cancelled = true; window.clearTimeout(timer) }
  }, [asrRunning, asrJobId, sessionId])

  const perform = async (operation: () => Promise<void>) => {
    if (busyRef.current) return
    busyRef.current = true; loadRevisionRef.current += 1; setBusy(true); setError(null)
    try {
      await operation()
    } catch (e) {
      setError(e instanceof Error ? e.message : '操作失败，请重试')
    } finally {
      busyRef.current = false; setBusy(false)
    }
  }

  const saveChoice = async (decision: EditDecision, accepted: boolean | null) => {
    try {
      const updated = await api.updateDecision(sessionId, decision.id, accepted, decision.revision)
      setDecisions((ds) => ds.map((d) => d.id === updated.id ? updated : d))
      setConflict(null)
      setRendered((previous) => previous ? { ...previous, stale: true } : null)
      setDecisionFeedback(accepted===true?'已标记为删除':accepted===false?'已标记为保留':'已重新打开此建议')
      window.setTimeout(()=>setDecisionFeedback(''),3500)
      if (accepted !== null) {
        const next = decisions.find((item) => item.id !== updated.id && item.accepted === null && !item.hardProtected && item.action !== 'KEEP_PROTECTED')
        if (next) {
          setFilter('review')
          setExpandedDecisions(new Set([next.id]))
          window.setTimeout(() => jumpToDecision(next.id), 80)
        } else {
          setExpandedDecisions(new Set())
        setFilter('all')
        }
      }
    } catch (e) {
      if (!(e instanceof DecisionConflictError)) throw e
      setConflict({ current: e.current, intended: accepted })
      setDecisions((ds) => ds.map((d) => d.id === e.current.id ? e.current : d))
      setRendered((previous) => previous ? { ...previous, stale: true } : null)
    }
  }

  const set = (id: string, accepted: boolean | null) => perform(async () => {
    const decision = decisions.find((d) => d.id === id)
    if (decision) await saveChoice(decision, accepted)
  })

  // 原音 / 成片 / 各条重录试听共享同一个滚动区域，同时播放会互相干扰，所以一个开始播放就暂停其它的。
  const pauseOtherReviewAudio = (event: { currentTarget: HTMLMediaElement }) => {
    document.querySelectorAll<HTMLMediaElement>('.review-workspace audio, .review-source audio, .review-source video').forEach((audio) => {
      if (audio !== event.currentTarget) audio.pause()
    })
  }
  const updateOriginalTime = (event:{currentTarget:HTMLMediaElement}) => {
    const media=event.currentTarget
    const currentMs=media.currentTime*1000
    const skip=previewSkipRef.current
    if(skip&&currentMs>=skip.startMs&&currentMs<skip.endMs){previewSkipRef.current=null;media.currentTime=skip.endMs/1000;syncOriginalPosition(media);return}
    setContextPreview(previous=>previous?{...previous,currentMs,status:previewEndRef.current!=null&&media.currentTime>=previewEndRef.current?'done':previous.status}:previous)
    if(previewEndRef.current!=null&&media.currentTime>=previewEndRef.current){media.pause();previewEndRef.current=null;previewStartRef.current=null}
    syncOriginalPosition(media)
  }
  const handleOriginalPlay = (event:{currentTarget:HTMLMediaElement}) => {setOriginalPlaying(true);setContextPreview(previous=>previewEndRef.current!=null&&previous?{...previous,status:'playing'}:null);syncOriginalPosition(event.currentTarget);pauseOtherReviewAudio(event)}
  const handleOriginalPause = (event:{currentTarget:HTMLMediaElement}) => {setOriginalPlaying(false);setContextPreview(previous=>previous&&previous.status==='playing'?{...previous,status:'paused'}:previous);syncOriginalPosition(event.currentTarget)}
  const handleOriginalSeeking = (event:{currentTarget:HTMLMediaElement}) => {const media=event.currentTarget;const currentMs=media.currentTime*1000;if(previewStartRef.current!=null&&previewEndRef.current!=null&&(currentMs<previewStartRef.current-100||currentMs>previewEndRef.current*1000+100)){previewStartRef.current=null;previewEndRef.current=null;previewSkipRef.current=null;setContextPreview(null);setPreviewDecisionId(null)}syncOriginalPosition(media)}
  const handleOriginalEnd = (event:{currentTarget:HTMLMediaElement}) => {setOriginalPlaying(false);setContextPreview(previous=>previous?{...previous,status:'done'}:previous);previewEndRef.current=null;previewStartRef.current=null;previewSkipRef.current=null;syncOriginalPosition(event.currentTarget)}

  const focusDecisionPosition = (decision:EditDecision) => {
    const media=audioRef.current
    previewEndRef.current=null;previewStartRef.current=null;previewSkipRef.current=null
    media?.pause()
    if(media) media.currentTime=Math.max(0,decision.startMs/1000)
    setContextPreview(null)
    setPreviewDecisionId(decision.id)
    setSourceHighlightRange({startMs:decision.startMs,endMs:decision.endMs})
  }

  const usePlayheadForRange=(field:'start'|'end')=>{
    const timecode=tc(originalCurrentMs)
    if(field==='start'){
      setManualStartSeconds(timecode)
      window.requestAnimationFrame(()=>manualEndInputRef.current?.focus())
    } else setManualEndSeconds(timecode)
  }

  const toggleDecisionDetail = (id: string) => setExpandedDecisions((prev) => prev.has(id) ? new Set() : new Set([id]))

  const choiceLabel = (accepted: boolean | null) => accepted === null ? '待确认' : accepted ? '接受' : '拒绝'

  const handleConfirmAll = () => perform(async () => {
    setDecisions(await api.confirmDecisions(sessionId, decisions))
    setFilter('all')
    setExpandedDecisions(new Set())
    setRendered((previous) => previous ? { ...previous, stale: true } : null)
    setDecisionFeedback('待确认建议已全部删除')
    window.setTimeout(()=>setDecisionFeedback(''),3500)
  })

  const handleRejectSuggestions = () => perform(async () => {
    setDecisions(await api.rejectPendingSuggestions(sessionId, decisions))
    setFilter('all')
    setExpandedDecisions(new Set())
    setRendered((previous) => previous ? { ...previous, stale: true } : null)
    setDecisionFeedback('待确认建议已全部保留')
    window.setTimeout(()=>setDecisionFeedback(''),3500)
  })

  const previewRange = (startMs: number, endMs: number, decisionId: string | null = null, skipRange: {startMs:number;endMs:number}|null = null) => {
    const audio = audioRef.current
    if (!audio) return
    previewStartRef.current=startMs
    previewEndRef.current = endMs / 1000
    previewSkipRef.current=skipRange
    audio.currentTime = Math.max(0, startMs / 1000)
    setPreviewDecisionId(decisionId)
    const decision=decisionId?decisions.find(item=>item.id===decisionId):null
    setSourceHighlightRange(decision?{startMs:decision.startMs,endMs:decision.endMs}:null)
    setContextPreview(decisionId?{decisionId,startMs,endMs,currentMs:startMs,status:'playing',mode:skipRange?'splice':'context'}:null)
    void audio.play().catch(() => {
      previewEndRef.current = null
      previewStartRef.current = null
      previewSkipRef.current = null
      setContextPreview(null)
      setError('试听未能自动开始，请点击播放器。')
    })
  }

  const clearWordSelection = () => {
    wordAnchorRef.current = null
    setWordSelection(null)
  }

  const showTextEditToast = (message:string,canUndo=true) => setTextEditFeedback({message,canUndo})
  useEffect(()=>{
    if(!textEditFeedback)return
    const timer=window.setTimeout(()=>setTextEditFeedback(null),6000)
    return ()=>window.clearTimeout(timer)
  },[textEditFeedback])

  useEffect(() => {
    if (!wordSelection) return
    const clearOnOutsidePointer = (event: PointerEvent) => {
      const target = event.target
      if (!(target instanceof Element)) return
      if (target.closest('.transcript-word, .transcript-pause, .word-selection-bar')) return
      clearWordSelection()
    }
    document.addEventListener('pointerdown', clearOnOutsidePointer)
    return () => document.removeEventListener('pointerdown', clearOnOutsidePointer)
  }, [wordSelection])

  const addRange = (event: FormEvent) => {
    event.preventDefault()
    void perform(async () => {
      const start = parseTc(manualStartSeconds)
      const end = parseTc(manualEndSeconds)
      if (!manualStartSeconds || !manualEndSeconds || !Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start) {
        throw new Error('请填写有效的开始和结束时间，结束时间必须更晚。')
      }
      if(end>totalMs) throw new Error(`结束时间不能超过音频总长 ${(totalMs/1000).toFixed(1)} 秒。`)
      const created = await api.addManualDecision(sessionId, start, end)
      setDecisions((ds) => [...ds, created].sort((a, b) => a.startMs - b.startMs))
      setRendered((previous) => previous ? { ...previous, stale: true } : null)
      try { setHistory(await api.getHistory(sessionId)) } catch { /* history also refreshes when decisions update */ }
      showTextEditToast(uiText("已添加删除区间"))
      clearWordSelection()
    })
  }

  const handleDeleteSelectedText = () => perform(async () => {
    if (!wordSelection) return
    const deletedText=transcript.filter(token=>token.jobId&&token.endMs!=null&&token.startMs>=wordSelection.startMs&&token.endMs<=wordSelection.endMs).map(token=>token.text).join('').trim()
    const exactExisting=decisions.find(decision=>decision.action==='DELETE_SELECTION'&&decision.startMs===wordSelection.startMs&&decision.endMs===wordSelection.endMs)
    if(exactExisting){
      if(exactExisting.accepted!==true){
        const updated=await api.updateDecision(sessionId,exactExisting.id,true,exactExisting.revision)
        setDecisions(previous=>previous.map(item=>item.id===updated.id?updated:item))
        try{setHistory(await api.getHistory(sessionId))}catch{/* history refresh is non-critical */}
      }
    } else {
      const created = await api.addManualDecision(sessionId, wordSelection.startMs, wordSelection.endMs)
      setDecisions((ds) => [...ds, created].sort((a, b) => a.startMs - b.startMs))
    }
    setRendered((previous) => previous ? { ...previous, stale: true } : null)
    try { setHistory(await api.getHistory(sessionId)) } catch { /* history also refreshes when decisions update */ }
    showTextEditToast(uiText("已删除 “{0}”",[deletedText||tc(wordSelection.endMs-wordSelection.startMs)]))
    clearWordSelection()
  })

  const undoTextEdit = () => perform(async () => {
    setDecisions(await api.restoreHistory(sessionId, 'undo', decisions))
    try { setHistory(await api.getHistory(sessionId)) } catch { /* history also refreshes when decisions update */ }
    setRendered((old) => old ? { ...old, stale: true } : null)
    setTextEditFeedback(null)
    clearWordSelection()
  })

  const undoCutAtToken=(decision:EditDecision)=>perform(async()=>{
    const restored=await api.updateDecision(sessionId,decision.id,false,decision.revision)
    setDecisions(previous=>previous.map(item=>item.id===restored.id?restored:item))
    setRendered(previous=>previous?{...previous,stale:true}:null)
    try{setHistory(await api.getHistory(sessionId))}catch{/* history refresh is non-critical */}
    showTextEditToast(uiText("已恢复此处原文"),false)
  })

  const openRetake = (startMs: number, endMs: number, text = '', mode: 'record' | 'generate' = 'record') => {
    if (!source || !Number.isFinite(startMs) || !Number.isFinite(endMs) || startMs < 0 || endMs <= startMs || endMs > (session?.totalDurationMs ?? 0)) {
      setError('请先选择有效的重录范围，或填写开始和结束时间。')
      return
    }
    audioRef.current?.pause()
    document.querySelectorAll<HTMLMediaElement>('audio, video').forEach((audio) => audio.pause())
    const target = { startMs, endMs, text, totalMs: session?.totalDurationMs ?? source.durationMs, sourceId: source.id, decisions }
    if (mode === 'generate') setVoiceTarget(target); else setRetake(target)
  }

  const handleRender = () => perform(async () => {
    setRendering(true)
    try {
      setRendered(await api.render(sessionId, smoothCuts))
      setShowDeliveryPulse(true)
      window.setTimeout(()=>setShowDeliveryPulse(false),1800)
      setReviewStep('export')
      onDataChange()
    } finally { setRendering(false) }
  })

  const announceDownload=(message:string)=>{
    setDownloadMessage(message)
    window.setTimeout(()=>setDownloadMessage(''),3000)
  }

  const handleTranscribe = () => perform(async () => {
    setAsrJob(await api.startTranscription(sessionId, language))
  })

  const requestTranscription=()=>{
    if(transcript.length){transcriptRerunDialogRef.current?.showModal();return}
    void handleTranscribe()
  }

  const handleExportMaster = () => perform(async () => {
    if (!rendered) return
    const blob = await api.downloadRenderSubtitles(sessionId, rendered.version.id)
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url; link.download = 'transcript-master.srt'
    document.body.appendChild(link); link.click(); link.remove()
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
    announceDownload(rendered.stale?'已开始下载上一次成片 SRT':'已开始下载成片 SRT')
  })

  const handleExportTranscript = (format: 'txt' | 'srt') => perform(async () => {
    const jobId = transcript[0]?.jobId
    if (!jobId) return
    const blob = await api.downloadTranscript(sessionId, jobId, format)
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url; link.download = `transcript-original.${format}`
    document.body.appendChild(link); link.click(); link.remove()
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
  })

  const handleSuggest = (continueToReview = false) => perform(async () => {
    const jobId = transcript[0]?.jobId
    if (!jobId) return
    const result = await api.suggestDecisions(sessionId, jobId)
    suggestedJobIdRef.current = jobId
    setDecisions(result.decisions)
    setSuggestionMessage(result.addedCount ? `新增 ${result.addedCount} 条建议，请试听后接受或拒绝。` : '没有新增建议；已处理或重叠的区间会跳过。')
    if (result.addedCount) setRendered((previous) => previous ? { ...previous, stale: true } : null)
    if (continueToReview && result.addedCount) {
      const firstPending = result.decisions.find((decision) => decision.accepted === null && !decision.hardProtected && decision.action !== 'KEEP_PROTECTED')
      if (firstPending) {
        setFilter('review')
        setExpandedDecisions(new Set([firstPending.id]))
        setReviewStep('decisions')
        window.requestAnimationFrame(() => {
          const decision = document.getElementById(`decision-${firstPending.id}`)
          decision?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
          decision?.querySelector<HTMLButtonElement>('.decision__row')?.focus({ preventScroll: true })
        })
      }
    }
  })

  const selectWord = (span: SelectableSpan, extend: boolean) => {
    if (!span.jobId || span.endMs == null) return
    const anchor = extend ? wordAnchorRef.current : null
    const start = Math.min(anchor?.startMs ?? span.startMs, span.startMs)
    const end = Math.max(anchor?.endMs ?? span.endMs, span.endMs)
    if (!extend || !anchor) wordAnchorRef.current = span
    setWordSelection({ startMs: start, endMs: end })
  }

  // Playback highlights words without moving the user's viewport.

  // Pointer Events 同时覆盖鼠标、触控笔和触屏。点选/拖选只改变选区，试听由选区工具栏显式触发。
  // 未发生拖动时保留 click：第一次点选起点，第二次点击可直接扩展，手机无需 Shift。
  useEffect(() => {
    const stopDrag = () => {
      if (!draggingRef.current) return
      draggingRef.current = false
      if (dragMovedRef.current) {
        suppressClickRef.current = true
        window.setTimeout(() => { suppressClickRef.current = false }, 0)
        wordAnchorRef.current = null
      }
      dragStartRef.current = null
      dragMovedRef.current = false
    }
    window.addEventListener('pointerup', stopDrag)
    window.addEventListener('pointercancel', stopDrag)
    return () => {
      window.removeEventListener('pointerup', stopDrag)
      window.removeEventListener('pointercancel', stopDrag)
    }
  }, [])

  const startWordDrag = (span: SelectableSpan, event: {
    button: number
    pointerId: number
    currentTarget: { hasPointerCapture: (id: number) => boolean; releasePointerCapture: (id: number) => void }
  }) => {
    if (event.button !== 0) return
    // Touch pointers are captured by default. Release capture so entering another word
    // produces pointerenter events and uses the same drag path as a mouse.
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
    draggingRef.current = true
    dragStartRef.current = span
    dragMovedRef.current = false
  }

  const dragOverWord = (span: SelectableSpan) => {
    if (!draggingRef.current || !dragStartRef.current) return
    if (!dragMovedRef.current) selectWord(dragStartRef.current, false)
    dragMovedRef.current = true
    selectWord(span, true)
  }

  const clickWord = (span: SelectableSpan) => {
    if (suppressClickRef.current) return
    if (wordAnchorRef.current) {
      selectWord(span, true)
      wordAnchorRef.current = null
      return
    }
    selectWord(span, false)
  }

  const wordSelectionText = useMemo(() => {
    if (!wordSelection) return ''
    return transcript
      .filter((t) => t.jobId && t.endMs != null && t.startMs >= wordSelection.startMs && t.endMs! <= wordSelection.endMs)
      .map((t) => t.text).join('')
  }, [wordSelection, transcript])
  const wordSelectionSummary = wordSelectionText || (wordSelection ? uiText('选中停顿 · {0}',[tc(wordSelection.endMs-wordSelection.startMs)]) : '')
  const selectedAcceptedCuts=useMemo(()=>wordSelection?decisions.filter(decision=>decision.accepted===true&&decision.action.startsWith('DELETE_')&&!decision.hardProtected&&decision.startMs<wordSelection.endMs&&decision.endMs>wordSelection.startMs):[],[decisions,wordSelection])

  const undoSelectedCuts=()=>perform(async()=>{
    if(!selectedAcceptedCuts.length)return
    for(const decision of selectedAcceptedCuts){
      const updated=await api.updateDecision(sessionId,decision.id,false,decision.revision)
      setDecisions(previous=>previous.map(item=>item.id===updated.id?updated:item))
      setRendered(previous=>previous?{...previous,stale:true}:null)
    }
    setDecisionFeedback('已恢复所选片段原音')
    window.setTimeout(()=>setDecisionFeedback(''),3500)
    clearWordSelection()
  })

  const pending = decisions.filter((d) => !d.hardProtected && d.action !== 'KEEP_PROTECTED' && d.accepted === null)
  const processed = decisions.filter(d => !d.hardProtected && d.action !== 'KEEP_PROTECTED' && d.accepted !== null)
  const decisionNumbers = useMemo(() => new Map([...decisions].sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs || a.id.localeCompare(b.id)).map((decision, index) => [decision.id, index + 1])), [decisions])
  const shown = (filter === 'review' ? pending : filter === 'done' ? processed : decisions).slice().sort((a, b) => decisionNumbers.get(a.id)! - decisionNumbers.get(b.id)!)
  useEffect(() => {
    if (!loaded || didAutoExpandDecisionRef.current) return
    didAutoExpandDecisionRef.current = true
    if (pending.length) setExpandedDecisions(new Set([pending[0].id]))
  }, [loaded, pending])

  const jumpToDecision = (id: string) => {
    setHoveredDecisionId(id)
    setExpandedDecisions(new Set([id]))
    if (filter === 'review' && !pending.some((p) => p.id === id)) setFilter('all')
    setReviewStep('decisions')
    window.requestAnimationFrame(() => {
      const decision = document.getElementById(`decision-${id}`)
      decision?.scrollIntoView({ behavior: 'instant', block: 'nearest' })
      decision?.querySelector<HTMLButtonElement>('.decision__row')?.focus({ preventScroll: true })
    })
  }

  const { tokenDecisionInfo, transcriptParagraphs, sentenceInfo } = useTranscriptAnalysis(transcript, decisions)

  // "试听上下文"扩到覆盖这条决策的完整句子，而不是前后各拍脑袋加一段固定秒数——
  // 识别本身可能有错，掐头去尾的固定窗口容易听不出前后语境到底对不对。
  // 但识别不出标点，说话人一口气不停顿几十秒时"这句话"会被判断成一大段——
  // 所以每侧再设一个上限，超出部分不再跟着句子边界走，避免试听变成听一整段独白。
  const MAX_SENTENCE_CONTEXT_MS = 6000
  const sentenceRangeForDecision = (d: EditDecision) => {
    const coveredSentences = transcript
      .filter((t) => t.jobId && t.endMs != null && t.startMs < d.endMs && t.endMs > d.startMs)
      .map((t) => sentenceInfo.tokenToSentence.get(t.id))
      .filter((index): index is number => index != null)
    if (!coveredSentences.length) return { startMs: Math.max(0, d.startMs - 1000), endMs: Math.min(totalMs, d.endMs + 2000) }
    const first = sentenceInfo.sentences[Math.min(...coveredSentences)]
    const last = sentenceInfo.sentences[Math.max(...coveredSentences)]
    return {
      startMs: Math.max(0, first.startMs, d.startMs - MAX_SENTENCE_CONTEXT_MS),
      endMs: Math.min(totalMs, last.endMs, d.endMs + MAX_SENTENCE_CONTEXT_MS),
    }
  }

  const totalMs = session?.totalDurationMs ?? 0
  const rangeStartMs=parseTc(manualStartSeconds)
  const rangeEndMs=parseTc(manualEndSeconds)
  const hasManualRange=!!manualStartSeconds&&!!manualEndSeconds
  const manualRangeValid=hasManualRange&&Number.isFinite(rangeStartMs)&&Number.isFinite(rangeEndMs)&&rangeStartMs>=0&&rangeEndMs>rangeStartMs&&rangeEndMs<=totalMs
  const manualRangeError=hasManualRange?(!Number.isFinite(rangeStartMs)||!Number.isFinite(rangeEndMs)?uiText("时间格式应为 时:分:秒.毫秒，例如 00:00:10.500。"):rangeStartMs<0||rangeEndMs<0?uiText("时间不能为负数。"):rangeEndMs<=rangeStartMs?uiText("结束时间必须大于开始时间。"):rangeEndMs>totalMs?uiText("结束时间不能超过音频总长 {0}。",[tc(totalMs)]):''):''
  const savedMs = useMemo(() => {
    const intervals = decisions.filter((d) => d.accepted && !d.hardProtected && d.action.startsWith('DELETE_'))
      .map((d) => [Math.max(0, d.startMs), Math.min(totalMs, d.endMs)])
      .filter(([start, end]) => end > start).sort((a, b) => a[0] - b[0])
    let end = 0
    let saved = 0
    for (const [start, nextEnd] of intervals) {
      saved += Math.max(0, nextEnd - Math.max(start, end))
      end = Math.max(end, nextEnd)
    }
    return saved + decisions.filter((d) => d.accepted && d.action === 'REPLACE_AUDIO').reduce((sum, d) => sum + d.endMs - d.startMs - (d.replacementDurationMs ?? 0), 0)
  }, [decisions, totalMs])
  const confirmedCutStats=useMemo(()=>{
    const intervals=decisions.filter(d=>d.accepted===true&&!d.hardProtected&&d.action.startsWith('DELETE_')).map(d=>[Math.max(0,d.startMs),Math.min(totalMs,d.endMs)] as const).filter(([start,end])=>end>start).sort((a,b)=>a[0]-b[0])
    let count=0,end=0,durationMs=0
    for(const [start,nextEnd] of intervals){if(start>=end){count++;durationMs+=nextEnd-start}else durationMs+=Math.max(0,nextEnd-end);end=Math.max(end,nextEnd)}
    return {count,durationMs}
  },[decisions,totalMs])

  const goToSection = (id: string) => {
    if (id === 'review-decisions' && pending.length) { setFilter('review'); jumpToDecision(pending[0].id); return }
    setReviewStep(id === 'review-output' ? 'export' : id === 'review-decisions' ? 'decisions' : 'edit')
    window.requestAnimationFrame(() => {
      const section = document.getElementById(id)
      section?.scrollIntoView({ behavior: 'smooth', block: 'start' })
      const control = section?.querySelector<HTMLElement>('select, input:not(:disabled), button:not(:disabled)')
      ;(control ?? section)?.focus({ preventScroll: true })
    })
  }

  const playingSentenceIdx = playingTokenId != null ? sentenceInfo.tokenToSentence.get(playingTokenId) : undefined

  const ready = loaded && session?.liveAnalysisStatus === 'FINALIZED' && !!source
  const suggestionsNeedSearch = Boolean(transcript[0]?.jobId && decisions.length === 0 && suggestedJobIdRef.current !== transcript[0].jobId)
  const nextStep = pending.length
    ? { label: '去确认 {0} 条建议', values: [pending.length], target: 'review-decisions' }
    : rendered && !rendered.stale
      ? { label: '试听并导出成片', target: 'review-output' }
      : !transcript.length
        ? { label: asrJob?.status === 'FAILED' ? '重试转写' : '开始本机转写', target: 'review-transcript' }
        : suggestionsNeedSearch
          ? { label: '查找剪辑建议', target: 'review-suggestions' }
        : decisions.length === 0 && warnings.length === 0
          ? { label: '确认无误，生成完整成片', target: 'review-output' }
          : decisions.length === 0
            ? { label: '保留原音，生成成片', target: 'review-output' }
          : { label: '生成剪辑成片', target: 'review-output' }

  const outputActionLabel = pending.length
    ? '试听已确认内容 · {0} 条待确认'
    : rendered && !rendered.stale
      ? '试听成片并导出'
      : '生成成片并试听'
  const proceedToOutput = () => {
    if (pending.length === 0 && (!rendered || rendered.stale)) void handleRender()
    goToSection('review-output')
  }

  const transcriptStepStatus = asrRunning
    ? '转写中'
    : asrJob?.status === 'FAILED'
      ? '转写失败 · 可重试'
      : transcript.length
        ? confirmedCutStats.count
          ? `已转写 · 已删 ${confirmedCutStats.count} 处`
          : '转写就绪'
        : ready
          ? '等待转写'
          : '等待录音分析'

  const isVideo = session?.originalMedia?.hasVideo ?? session?.mimeType.startsWith('video/') ?? false
  const snapshotError = error?.includes('没有转写快照') ? error : null
  useEffect(() => {
    const dialog = snapshotDialogRef.current
    if (snapshotError && dialog && !dialog.open) dialog.showModal()
  }, [snapshotError])

  return (
    <>
      {textEditFeedback&&<div className="text-edit-feedback" role="status" aria-live="polite"><span>{textEditFeedback.message}</span>{textEditFeedback.canUndo&&<button className="text-edit-feedback__undo" disabled={busy||asrRunning||!history?.canUndo} title={uiText("撤销")} onClick={()=>void undoTextEdit()}>{uiText("撤销")}</button>}<button className="text-edit-feedback__close" aria-label={uiText("关闭")} title={uiText("关闭")} onClick={()=>setTextEditFeedback(null)}>×</button></div>}
      {voiceTarget && <VoiceGenerationDialog sessionId={sessionId} target={voiceTarget} onClose={() => setVoiceTarget(null)} onSaved={async () => {
        setRendered((previous) => previous ? { ...previous, stale: true } : null); clearWordSelection()
        try { await loadAll(); onDataChange() } catch { setError('配音替换已保存，请刷新数据查看最新剪辑。') }
      }} />}
      {retake && <RetakeDialog sessionId={sessionId} target={retake} onClose={() => setRetake(null)} onSaved={async () => {
        setRendered((previous) => previous ? { ...previous, stale: true } : null)
        clearWordSelection()
        try { await loadAll(); onDataChange() } catch { setError('重录已保存，请刷新数据查看最新剪辑。') }
      }} />}
      {snapshotError && <dialog ref={snapshotDialogRef} className="transcript-snapshot-dialog" aria-labelledby="transcript-snapshot-title" onCancel={()=>setError(null)}>
        <button type="button" className="transcript-snapshot-dialog__close" aria-label={uiText("关闭")} title={uiText("关闭")} onClick={()=>setError(null)}>×</button>
        <div className="transcript-snapshot-dialog__icon" aria-hidden="true">!</div>
        <h2 id="transcript-snapshot-title">{uiText("成片缺少转写快照")}</h2>
        <p>{uiLabel(snapshotError)}。{uiText("请先完成转写，再重新生成成片。")}</p>
        <div className="workflow-actions"><button className="btn btn--primary" onClick={()=>{setError(null);goToSection('review-transcript')}}>{uiText("前往转写")}</button><button className="btn" disabled={busy} onClick={() => void perform(async () => { await loadAll() })}>{uiText("刷新数据")}</button></div>
      </dialog>}
      <dialog ref={transcriptRerunDialogRef} className="transcript-rerun-dialog" aria-labelledby="transcript-rerun-title">
        <h2 id="transcript-rerun-title">{uiText("重新转写当前音频？")}</h2>
        <p>{uiText("转写完成后会替换现有文字和时间戳，并移除未处理的自动建议。已确认的剪辑选择会保留在原时间位置，不会自动匹配新文字。")}</p>
        <div className="workflow-actions"><button className="btn" onClick={()=>transcriptRerunDialogRef.current?.close()}>{uiText("取消")}</button><button className="btn btn--primary" disabled={busy||asrRunning} onClick={()=>{transcriptRerunDialogRef.current?.close();void handleTranscribe()}}>{uiText("重新转写")}</button></div>
      </dialog>
      {error && !snapshotError && <div className="action-alert action-alert--error" role="alert" aria-live="assertive"><strong>{uiText("操作未完成")}</strong><p>{uiLabel(error)}</p><button className="btn" disabled={busy} onClick={() => void perform(async () => { await loadAll() })}>{uiText("刷新数据")}</button></div>}
      <div className="page-head review-page-head">
        <div>
          <h1>{uiText("转写与剪辑")}</h1>
          <p>{uiText("按顺序完成转写、文字剪辑、确认建议，再生成并导出成片。原始录音始终保留。")}</p>
        </div>
      </div>
      <nav className="review-step-tabs" aria-label={uiText("复核步骤")}>
        <button type="button" aria-current={reviewStep === 'edit' ? 'step' : undefined} onClick={() => goToSection('review-transcript')}><b>1</b><span className="review-step-tabs__copy">{uiText("转写与文字剪辑")}<small>{uiText("生成转写，选词试听并剪辑")}</small></span><em className={`review-step-badge${asrRunning?' is-pending':asrJob?.status==='FAILED'?' is-stale':transcript.length?' is-complete':' is-neutral'}`}>{uiText(transcriptStepStatus)}</em></button>
        <button type="button" aria-current={reviewStep === 'decisions' ? 'step' : undefined} onClick={() => pending.length?jumpToDecision(pending[0].id):goToSection('review-decisions')}><b>2</b><span className="review-step-tabs__copy">{uiText("确认剪辑建议")}<small>{uiText("逐条试听，决定采用或保留")}</small></span><em className={`review-step-badge${pending.length?' is-pending':decisions.length?' is-complete':' is-neutral'}`}>{pending.length?uiText("待确认 {0}",[pending.length]):decisions.length?uiText("已复核"):uiText("无需确认")}</em></button>
        <button type="button" aria-current={reviewStep === 'export' ? 'step' : undefined} onClick={() => goToSection('review-output')}><b>3</b><span className="review-step-tabs__copy">{uiText("生成试听与导出")}<small>{uiText("生成成片、试听并下载")}</small></span><em className={`review-step-badge${rendering?' is-pending':rendered?.stale?' is-stale':rendered?' is-complete':' is-neutral'}`}>{rendering?uiText("生成中"):rendered?.stale?uiText("需重生成"):rendered?uiText("已就绪"):uiText("待生成")}</em></button>
      </nav>
      {conflict && <Card title={uiText("剪辑选择冲突")}>
        <p role="alert">“{conflict.current.text}{uiText("”：最新选择为")}{choiceLabel(conflict.current.accepted)}{uiText("，你的选择为")}{choiceLabel(conflict.intended)}。</p>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button className="btn" disabled={busy} onClick={() => void perform(async () => { await loadAll(); setConflict(null) })}>{uiText("采用最新选择")}</button>
          <button className="btn" disabled={busy} onClick={() => void perform(() => saveChoice(conflict.current, conflict.intended))}>{uiText("应用我的选择")}</button>
          <button className="btn" disabled={busy} onClick={() => void perform(() => saveChoice(conflict.current, null))}>{uiText("改为待确认")}</button>
          <button className="btn" disabled={busy} onClick={() => setConflict(null)}>{uiText("暂不处理")}</button>
        </div>
        <p className="card__hint">{uiText("暂不处理不会写入；列表已显示服务器返回的选择。再次提交仍会检查是否有新修改。")}</p>
      </Card>}
      {!ready && <div className="card" role="status">{session?.liveAnalysisStatus === 'FAILED' ? uiText("音频分析失败，请重新录制或重新导入音频。") : session?.captureStatus === 'STOPPED' ? uiText("录音已保存，正在完成上传、合并和完整性检查。音频就绪后会自动开始转写。") : uiText("请先完成录制或导入音频；保存并完成分析后，会进入转写与剪辑。")}</div>}

      <section className="review-source card" aria-label={uiText("原始音频试听")}>
        <div className="review-source__heading"><div className="review-source__heading-title"><strong>{uiText("原始素材")}</strong><details className="review-source__tech"><summary aria-label={uiText("音源与技术信息")} title={uiText("音源与技术信息")}>ⓘ</summary><div className="review-source__tech-body"><TimebaseStrip versions={versions} roles={roles}/><span>{isVideo ? uiText("视频素材") : uiText("音频素材")}{session?.actualSampleRate?` · ${session.actualSampleRate} Hz / ${session.channelCount}${uiText("声道")}`:''}{session?.originalMedia?.sizeBytes != null ? ` · ${(session.originalMedia.sizeBytes / 1024 / 1024).toFixed(1)} MB` : ''}{session?.originalMedia?.width ? ` · ${session.originalMedia.width} × ${session.originalMedia.height}` : ''}</span></div></details></div><span className="review-source__summary">{dur(totalMs)}{Math.abs(savedMs)<0.5?` · ${uiText("尚未选择删减内容")}`:` · ${savedMs>0?uiText("预计缩短"):uiText("预计增加")} ${dur(Math.abs(savedMs))}`}</span></div>
        {isVideo && <p className="card__hint">{uiText("画面与原始音轨同步播放；选择词句后可试听对应画面。若浏览器不支持此编码，请下载原始素材查看。")}</p>}
        {source && <div className="review-source__player-row"><div className="review-audio-player review-audio-player--source">{isVideo ? <video ref={element=>{audioRef.current=element}} onTimeUpdate={updateOriginalTime} onSeeking={handleOriginalSeeking} onSeeked={event=>syncOriginalPosition(event.currentTarget)} onPlay={handleOriginalPlay} onPause={handleOriginalPause} onEnded={handleOriginalEnd} aria-label={uiText("原始视频预览")} controls preload="metadata" src={`${API_BASE}/api/sessions/${sessionId}/original`} style={{width:'100%'}}/> : <ReviewAudioPlayer ref={element=>{audioRef.current=element}} onTimeUpdate={updateOriginalTime} onSeeking={handleOriginalSeeking} onSeeked={event=>syncOriginalPosition(event.currentTarget)} onPlay={handleOriginalPlay} onPause={handleOriginalPause} onEnded={handleOriginalEnd} src={`${API_BASE}/api/sessions/${sessionId}/original`} ariaLabel={uiText("剪辑前试听")} highlightRange={manualRangeValid?{startMs:rangeStartMs,endMs:rangeEndMs}:wordSelection??sourceHighlightRange}/>}</div><div className="review-source__player-actions"><a className="iconbtn" aria-label={uiText("下载原始素材")} title={uiText("下载原始素材")} href={`${API_BASE}/api/sessions/${sessionId}/original?download=true`}>↓</a>
        {transcript.length > 0 && <button type="button" className="iconbtn" aria-label={uiText("定位到当前字幕")} title={uiText("定位到当前字幕")} onClick={() => {
          const currentMs = (audioRef.current?.currentTime ?? 0) * 1000
          const token = transcript.find(item => item.endMs != null && item.startMs <= currentMs && currentMs < item.endMs) ?? transcript.find(item => item.startMs >= currentMs && item.endMs != null)
          if (!token) return
          setReviewStep('edit')
          window.requestAnimationFrame(() => document.getElementById(`tok-${token.id}`)?.scrollIntoView({behavior:'smooth',block:'center'}))
        }}>⌖</button>}</div></div>}
      </section>
      <div className={`review-workspace review-workspace--guided review-step--${reviewStep}`}>
        <div className="review-transcript-column">
          <Card id="review-transcript" title={uiText("转写文本")}>
            <div className="review-transcript-toolbar">
              <div className="review-transcript-toolbar__group"><label>{uiText("识别语言")}<select aria-label={uiText("识别语言")} value={language} disabled={busy || asrRunning} onChange={(event) => setLanguage(event.target.value as 'auto' | 'zh' | 'en')}>
                <option value="auto">{uiText("自动识别")}</option><option value="zh">{uiText("中文")}</option><option value="en">{uiText("英文")}</option>
              </select></label><button className={!transcript.length ? 'btn btn--primary' : 'btn'} onClick={requestTranscription} disabled={busy || !ready || asrRunning}>
                {asrRunning ? uiText("转写进行中…") : transcript.length ? uiText("重新转写") : asrJob?.status==='FAILED'?uiText("重试转写"):uiText("开始本机转写")}
              </button>
              </div>
              {transcript.length > 0 && <div className="review-transcript-toolbar__group"><button className="btn" onClick={() => void handleSuggest()} disabled={busy || !ready || asrRunning || transcript.some((token) => !token.jobId || token.endMs == null)}>{uiText("重新查找重复与语气词")}</button><details className="export-menu review-transcript-export">
                <summary className="btn">{uiText("导出原始转写")}</summary><div className="export-menu__list" role="menu">
                  {(['txt', 'srt'] as const).map((format) => <button key={format} role="menuitem" disabled={busy || asrRunning || transcript.some((t) => !t.jobId || t.endMs == null)} onClick={(event) => { handleExportTranscript(format); event.currentTarget.closest('details')?.removeAttribute('open') }}>{format.toUpperCase()} · {uiText(format==='txt'?"原始文字":"原始时间轴")}</button>)}
                </div>
              </details></div>}
              <div className="review-transcript-toolbar__meta">
                <div className="review-transcript-toolbar__actions">
                  <button className="iconbtn review-history-button" aria-label={uiText("撤销")} title={history?.undoLabel ? `${uiText("撤销")}: ${uiText(history.undoLabel)}` : uiText("撤销")} disabled={busy || asrRunning || !history?.canUndo} onClick={() => void perform(async () => { setDecisions(await api.restoreHistory(sessionId, 'undo', decisions)); setRendered((old) => old ? { ...old, stale: true } : null); clearWordSelection() })}>↶</button>
                  <button className="iconbtn review-history-button" aria-label={uiText("重做")} title={history?.redoLabel ? `${uiText("重做")}: ${uiText(history.redoLabel)}` : uiText("重做")} disabled={busy || asrRunning || !history?.canRedo} onClick={() => void perform(async () => { setDecisions(await api.restoreHistory(sessionId, 'redo', decisions)); setRendered((old) => old ? { ...old, stale: true } : null); clearWordSelection() })}>↷</button>
                  <button className="btn review-enhance-link" disabled={busy || asrRunning} onClick={onEnhance}>{uiText("需要降噪？调整音质")}</button>
                  {!transcript.length && decisions.length === 0 && ready && <button className="btn review-enhance-link" disabled={busy || asrRunning} onClick={handleRender}>{uiText("跳过转写，导出完整音频")}</button>}
                  {reviewStep !== 'export' && <button className="btn btn--primary review-next-action" disabled={!ready || busy || asrRunning || !!conflict} onClick={() => {
                    if (nextStep.target === 'review-decisions') setFilter('review')
                    if (nextStep.target === 'review-transcript' && !transcript.length) void handleTranscribe()
                    if (nextStep.target === 'review-output' && (!rendered || rendered.stale)) void handleRender()
                    if (nextStep.target === 'review-suggestions') { void handleSuggest(true); return }
                    goToSection(nextStep.target)
                  }}>{uiText(nextStep.label, 'values' in nextStep ? nextStep.values : undefined)}</button>}
                </div>
                <details className="transcript-help review-transcript-help"><summary className="btn btn--link" aria-label={uiText("选词说明")} title={uiText("选词说明")}>ⓘ</summary><div className="transcript-help__content"><p>{uiText("点击一个词设为起点，再点另一个词扩选；也可以拖动选词。点击文字只选择，不会自动播放。")}</p><p>{uiText("选中后可试听、删除或重录；已删除文字可重新选中后撤销。导出原始转写不会包含剪辑结果。")}</p></div></details>
                <span className={`review-transcript-status${asrRunning?' is-busy':asrJob?.status==='FAILED'?' is-error':transcript.length?' is-ready':''}`} role="status">{asrRunning?<TranscriptionProgress job={asrJob!} durationMs={totalMs} compact/>:asrJob?.status==='FAILED'?uiText("转写失败"):transcript.length?uiText("转写完成 · {0} 个词",[transcript.length]):asrJob?.status==='COMPLETED'?uiText("未识别到可编辑文字"):uiText("尚未转写")}</span>
              </div>
            </div>
            {asrRunning&&transcript.length>0&&<p className="transcript-rerun-note" role="status">{uiText("重新转写期间，上一版文字暂不可编辑；完成后将显示新结果。")}</p>}
            {pendingRepetitions > 0 && <button className="pill-badge pill-badge--warn" onClick={() => goToSection('review-decisions')}>{uiText("疑似重复")}{pendingRepetitions}{uiText("处 · 复核 →")}</button>}
            {suggestionMessage && <p role="status">{uiText(suggestionMessage)}</p>}
            {asrJob?.status==='FAILED'&&<p className="action-alert action-alert--error" role="alert">{uiText(asrJob.errorMessage||"转写未完成，请重试。")}</p>}
            {asrJob?.status==='COMPLETED'&&!transcript.length&&<p className="card__hint" role="status">{uiText("转写已完成，但没有识别到可编辑文字。")}</p>}
            {transcript.some((token) => !token.jobId) && <p className="card__hint">{uiText("未标记时间的文字来自历史候选，不是语音识别结果。")}</p>}

            {asrRunning && asrJob && <LiveTranscript job={asrJob} />}
            <div className="transcript" hidden={asrRunning}>
              {transcriptParagraphs.map((paragraph) => <p className="transcript-paragraph" key={paragraph[0].token.id}>{paragraph.map(({ token, index }) => {
                const prev = transcript[index - 1]
                const gapMs = prev?.jobId && prev.endMs != null && token.jobId && token.endMs != null
                  ? token.startMs - prev.endMs : 0
                const pause: SelectableSpan | null = gapMs >= PAUSE_THRESHOLD_MS
                  ? { jobId: token.jobId, startMs: prev.endMs!, endMs: token.startMs } : null
                const wordInfo = tokenDecisionInfo.words.get(token.id)
                const pauseInfo = pause ? tokenDecisionInfo.pauses.get(token.id) : undefined
                const replaced = !!wordInfo?.replaced
                const cut = !!wordInfo?.cut
                const pendingCut = !!wordInfo?.pendingCut
                const pendingRepeat = !!wordInfo?.pendingRepeat
                const pauseCut = !!pauseInfo?.cut
                const pausePendingCut = !!pauseInfo?.pendingCut
                const pausePendingRepeat = !!pauseInfo?.pendingRepeat
                const tokenSelected = token.endMs != null && !!wordSelection && token.startMs >= wordSelection.startMs && token.endMs <= wordSelection.endMs
                const pauseSelected = !!pause && !!wordSelection && pause.startMs >= wordSelection.startMs && pause.endMs! <= wordSelection.endMs
                const tokenUndoSelected = tokenSelected && selectedAcceptedCuts.some(decision=>decision.startMs<token.endMs!&&decision.endMs>token.startMs)
                const pauseUndoSelected = pauseSelected && !!pause && selectedAcceptedCuts.some(decision=>decision.startMs<pause.endMs!&&decision.endMs>pause.startMs)
                const tokenDecision = wordInfo?.decision
                const acceptedCutDecision = cut ? decisions.find(decision=>decision.accepted===true&&!decision.hardProtected&&decision.action.startsWith('DELETE_')&&decision.startMs<=token.startMs&&decision.endMs>=token.endMs!) : undefined
                const pauseDecision = pauseInfo?.decision
                const tokenLinked = !!tokenDecision && (hoveredDecisionId === tokenDecision.id || previewDecisionId === tokenDecision.id)
                const pauseLinked = !!pauseDecision && (hoveredDecisionId === pauseDecision.id || previewDecisionId === pauseDecision.id)
                const tokenPlaying = token.id === playingTokenId
                const tokenSentencePlaying = playingSentenceIdx != null && sentenceInfo.tokenToSentence.get(token.id) === playingSentenceIdx
                const pauseSentencePlaying = !!pause && playingSentenceIdx != null && sentenceInfo.tokenToSentence.get(token.id) === playingSentenceIdx
                return (
                  <span key={token.id} style={{ display: 'contents' }}>
                    {pause && (
                      <button
                        className={`transcript-pause${pauseCut ? ' tok--cut' : ''}${pausePendingCut ? ' tok--pending-cut' : ''}${pausePendingRepeat ? ' tok--pending-repeat' : ''}${pauseSelected ? ' tok--selected' : ''}${pauseUndoSelected ? ' tok--undo-selected' : ''}${pauseLinked ? ' tok--linked' : ''}${pauseSentencePlaying ? ' tok--sentence-playing' : ''}`}
                        disabled={busy || asrRunning}
                        title={uiText("停顿 {0} 秒 · 点击或拖选可选择/删除", [(gapMs / 1000).toFixed(1)])}
                        onPointerDown={(event) => startWordDrag(pause, event)}
                        onPointerEnter={() => dragOverWord(pause)}
                        onMouseEnter={() => { if (pauseDecision) setHoveredDecisionId(pauseDecision.id) }}
                        onMouseLeave={() => setHoveredDecisionId((id) => (id === pauseDecision?.id ? null : id))}
                        onClick={() => clickWord(pause)}
                      >
                        ‧‧‧{(gapMs / 1000).toFixed(1)}s
                      </button>
                    )}
                    {token.jobId && token.endMs != null ? (
                      <span className={`transcript-token-wrap${acceptedCutDecision?' transcript-token-wrap--cut':''}`}>
                      <button id={`tok-${token.id}`} className={`transcript-word${replaced ? ' tok--replaced' : ''}${cut ? ' tok--cut' : ''}${pendingCut ? ' tok--pending-cut' : ''}${pendingRepeat ? ' tok--pending-repeat' : ''}${tokenSelected ? ' tok--selected' : ''}${tokenUndoSelected ? ' tok--undo-selected' : ''}${tokenLinked ? ' tok--linked' : ''}${tokenSentencePlaying ? ' tok--sentence-playing' : ''}${tokenPlaying ? ' tok--playing' : ''}`} disabled={busy || asrRunning}
                        title={uiText("点击选择；拖动扩选")}
                        aria-label={uiText("{0} – {1}{2}{3}", [tc(token.startMs), tc(token.endMs), pendingCut ? ' · 有待确认的删除建议' : '', replaced ? ' · 此处已应用重录，文字仍为原录音' : ''])}
                        onPointerDown={(event) => startWordDrag(token, event)}
                        onPointerEnter={() => dragOverWord(token)}
                        onMouseEnter={() => { if (tokenDecision) setHoveredDecisionId(tokenDecision.id) }}
                        onMouseLeave={() => setHoveredDecisionId((id) => (id === tokenDecision?.id ? null : id))}
                        onClick={() => clickWord(token)}>{token.text}</button>
                        {acceptedCutDecision&&<button type="button" className="transcript-token-undo" aria-label={uiText("撤销此处删除")} title={uiText("撤销此处删除")} disabled={busy||asrRunning} onPointerDown={event=>event.stopPropagation()} onClick={event=>{event.preventDefault();event.stopPropagation();void undoCutAtToken(acceptedCutDecision)}}>↶</button>}
                      </span>
                    ) : <span>{token.text}</span>}
                  </span>
                )
              })}</p>)}
            </div>
            {wordSelection && (
              <div className={`word-selection-bar${selectedAcceptedCuts.length>0?' word-selection-bar--undo':''}`}>
                <div className="word-selection-bar__heading"><strong>{uiText("已选内容")}</strong><span>{wordSelectionText?`“${wordSelectionText}”`:wordSelectionSummary}</span><small>{tc(wordSelection.startMs)} – {tc(wordSelection.endMs)}</small><button type="button" className="iconbtn word-selection-bar__clear" aria-label={uiText("取消选择")} title={uiText("取消选择")} disabled={busy} onClick={clearWordSelection}>×</button></div>
                {selectedAcceptedCuts.length>0&&<span className="word-selection-bar__undo-note">{uiText("绿色高亮 {0} 个已删除区间；撤销将恢复完整区间的原音。",[selectedAcceptedCuts.length])}</span>}
                <div className="word-selection-bar__actions">
                  {selectedAcceptedCuts.length>0?<button className="btn btn--primary" disabled={busy} onClick={()=>void undoSelectedCuts()}>{uiText("撤销命中的删除区间")}</button>:<button className="btn btn--primary" disabled={busy} onClick={handleDeleteSelectedText}>{uiText("删除选中文字")}</button>}
                  <button className="btn" disabled={busy||!source} onClick={()=>previewRange(Math.max(0,wordSelection.startMs-500),Math.min(totalMs,wordSelection.endMs+500))}>{uiText("试听选区及前后")}</button>
                  <details className="review-selection-more"><summary className="btn">{uiText("替换片段")}</summary><div><button className="btn" disabled={busy || !ready || asrRunning} onClick={(event) => {event.currentTarget.closest('details')?.removeAttribute('open');openRetake(wordSelection.startMs, wordSelection.endMs, wordSelectionText)}}>{uiText("重录选中片段")}</button><button className="btn" disabled={busy || !ready || asrRunning} onClick={(event) => {event.currentTarget.closest('details')?.removeAttribute('open');openRetake(wordSelection.startMs, wordSelection.endMs, wordSelectionText, 'generate')}}>{uiText("用我的声音生成")}</button></div></details>
                </div>
              </div>
            )}
            <details id="review-advanced" className="advanced-editor">
              <summary className="advanced-editor__summary"><span>{uiText("高级：按时间精确选区")}</span><span className="advanced-editor__duration">{uiText("总长 {0} · 播放位置 {1}",[tc(totalMs),tc(originalCurrentMs)])}</span></summary>
              <form onSubmit={addRange} className="advanced-editor__form">
                <div className="advanced-editor__fields">
                  <label className="advanced-editor__time-field">{uiText("开始")}<span className="advanced-editor__time-control"><input aria-label={uiText("开始时间 时分秒毫秒")} aria-describedby={manualRangeError ? "advanced-editor-range-error" : undefined} type="text" inputMode="numeric" placeholder="00:00:00.000" title={uiText("格式：时:分:秒.毫秒")} required value={manualStartSeconds} onChange={(event) => { const input=event.currentTarget; const raw=input.value; const digitCount=(raw.slice(0,input.selectionStart??raw.length).match(/\d/g)||[]).length; const formatted=formatTimecodeInput(raw); setManualStartSeconds(formatted.value); if(formatted.digits.length===9&&Number.isFinite(parseTc(formatted.value))) window.requestAnimationFrame(()=>manualEndInputRef.current?.focus()); else window.requestAnimationFrame(()=>{const node=input;let caret=0,seen=0;while(caret<formatted.value.length&&seen<digitCount){if(/\d/.test(formatted.value[caret]))seen++;caret++}node.setSelectionRange(caret,caret)}) }} disabled={busy || !ready}/><button className="btn advanced-editor__set-current" type="button" title={`${uiText("取当前播放位置")} · ${tc(originalCurrentMs)}`} disabled={busy||!source} onClick={()=>usePlayheadForRange('start')}>{uiText("取当前")}</button></span></label>
                  <label className="advanced-editor__time-field">{uiText("结束")}<span className="advanced-editor__time-control"><input ref={manualEndInputRef} aria-label={uiText("结束时间 时分秒毫秒")} aria-describedby={manualRangeError ? "advanced-editor-range-error" : undefined} type="text" inputMode="text" placeholder="00:00:00.000" title={uiText("格式：时:分:秒.毫秒")} required value={manualEndSeconds} onChange={(event) => setManualEndSeconds(event.target.value)} disabled={busy || !ready}/><button className="btn advanced-editor__set-current" type="button" title={`${uiText("取当前播放位置")} · ${tc(originalCurrentMs)}`} disabled={busy||!source} onClick={()=>usePlayheadForRange('end')}>{uiText("取当前")}</button></span></label>
                  {manualRangeError&&<p className="advanced-editor__range-error" id="advanced-editor-range-error" role="alert">{manualRangeError}</p>}
                </div>
                <div className="advanced-editor__actions">
                  <button className="btn advanced-editor__delete" type="submit" title={uiText("剔除起止时间之间的音频。")} disabled={busy||!ready||!manualRangeValid}>{uiText("删除这段")}</button>
                  <button className="btn" type="button" title={uiText("用你的声音重新生成这段音频。")} disabled={busy||!ready||asrRunning||!manualRangeValid} onClick={()=>openRetake(rangeStartMs,rangeEndMs,'','generate')}>{uiText("用我的声音生成")}</button>
                  <button className="btn" type="button" title={uiText("录制一段音频替换这个时间范围。")} disabled={busy||!ready||asrRunning||!manualRangeValid} onClick={()=>openRetake(rangeStartMs,rangeEndMs)}>{uiText("重录此范围")}</button>
                </div>
              </form>
            </details>
          </Card>
        </div>
        <aside id="review-tools-panel" className="review-tools-column" aria-label={uiText("复核操作")}>
      <section id="review-output" tabIndex={-1} className="review-output-panel" aria-labelledby="review-output-title" aria-busy={rendering}>
        <div className="review-output-panel__heading"><div><h2 id="review-output-title">{uiText("3 · 生成试听与导出")}</h2><p>{uiText("先生成最新成片，试听确认后下载音频或字幕。")}</p></div>{rendered && (rendered.stale?<button type="button" className="review-output-panel__state is-stale" disabled={busy||!ready||!!conflict} title={uiText("点击重新生成成片")} onClick={handleRender}>{rendering?uiText("生成中"):uiText("成片需要更新 · 点击重新生成")}</button>:<span className="review-output-panel__state">{uiText("成片已就绪")}</span>)}</div>
        {pending.length>0&&<p className="review-pending-note" role="status">{uiText("仍有 {0} 条建议未确认；当前预览和生成只使用已确认的剪辑。",[pending.length])} <button type="button" className="btn btn--link" onClick={()=>goToSection('review-decisions')}>{uiText("去确认建议")}</button></p>}
        {source && <div className="review-audio-player review-audio-player--preview"><div className="review-audio-player__label"><strong>{uiText("剪辑预览 · 只播放已确认的剪辑")}</strong></div><EditPreview sessionId={sessionId} sourceId={source.id} durationMs={totalMs} decisions={decisions} compact /></div>}
        <div className="render-actions review-render-controls">
          <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <input type="checkbox" checked={smoothCuts} disabled={busy} onChange={(event) => setSmoothCuts(event.target.checked)} />{uiText("平滑剪辑")}</label>
          {/* 成片已是最新时，主操作是下方的试听和下载，这里降为次要的“重新生成” */}
          <button className={rendered && !rendered.stale && !rendering ? 'btn' : 'btn btn--primary'} disabled={busy || !ready || !!conflict} onClick={handleRender}>
            {rendering ? uiText("渲染中…") : rendered && !rendered.stale ? uiText("重新生成") : uiText("生成剪辑音频")}
          </button>
        </div>
        {rendering && <div className="review-render-progress" role="status" aria-live="polite"><span>{uiText("正在生成剪辑音频 · 正在拼接并校验成片…")}</span><progress aria-label={uiText("成片生成进度")}/></div>}
        {pending.length > 0 && <button className="review-pending-pill" onClick={() => goToSection('review-decisions')}>{uiText("⚠ 待确认")}{pending.length}{uiText("条 · 去处理 →")}</button>}

        {rendered && <section className={`review-delivery-card${rendered.stale?' is-stale':''}${showDeliveryPulse?' is-fresh':''}`} aria-labelledby="review-delivery-title">
          <header className="review-delivery-card__heading"><div><h3 id="review-delivery-title">{uiText("最终成片")}</h3><p role="status">{rendered.stale?uiText("剪辑已变化 · 以下是上一次成片"):uiText("最新成片已就绪")}</p></div>{rendered.stale?<button type="button" className="review-delivery-card__badge is-stale" disabled={busy||!ready||!!conflict} title={uiText("点击重新生成成片")} onClick={handleRender}>{rendering?uiText("生成中"):uiText("需重新生成")}</button>:<span className="review-delivery-card__badge">{uiText("可下载")}</span>}</header>
          <div className="review-delivery-card__facts"><span><b>{(rendered.version.durationMs / 1000).toFixed(3)}{uiText(" 秒")}</b>{uiText("成片时长")}</span><span><b>{Math.abs(rendered.removedDurationMs) < 0.5 ? uiText("完整音频") : <>{rendered.removedDurationMs >= 0 ? uiText("缩短") : uiText("增加")} {Math.abs(rendered.removedDurationMs / 1000).toFixed(3)}{uiText("秒")}</>}</b>{uiText("剪辑结果")}</span>{rendered.version.engine.endsWith('_fade')&&<span><b>{uiText("平滑剪辑")}</b>{uiText("处理方式")}</span>}</div>
          {rendered.hasReplacements && <p className="card__hint">{uiText("此成片包含重录，生成后会自动转写成片，完成后可直接下载匹配的字幕。")}</p>}
          <div className="review-audio-player review-audio-player--rendered"><div className="review-audio-player__label"><strong>{uiText("剪辑成片")}</strong><span>{(rendered.version.durationMs / 1000).toFixed(3)}{uiText(" 秒")}{rendered.version.engine.endsWith('_fade')?` · ${uiText("平滑剪辑")}`:''}</span></div><ReviewAudioPlayer ref={masterAudioRef} onPlay={pauseOtherReviewAudio} src={api.audioUrl(sessionId, rendered.version.id)} ariaLabel={uiText("剪辑成片试听")} key={rendered.version.id}/></div>
          {rendered.timeline && <details className="review-delivery-timeline"><summary>{uiText("成片片段来源与时间")}</summary>
            <table className="table"><thead><tr><th>{uiText("成片时间")}</th><th>{uiText("对应原录音")}</th><th>{uiText("内容来源")}</th></tr></thead><tbody>{rendered.timeline.map((piece,index)=><tr key={index}><td>{tc(Math.round(piece.output_start_frame*1000/piece.sample_rate))} – {tc(Math.round(piece.output_end_frame*1000/piece.sample_rate))}</td><td>{tc(Math.round(piece.source_start_frame*1000/piece.sample_rate))} – {tc(Math.round(piece.source_end_frame*1000/piece.sample_rate))}</td><td>{piece.kind==='replacement'?uiText("替换片段"):uiText("原录音")}</td></tr>)}</tbody></table>
          </details>}
          <section className={`review-export-actions${rendered.stale?' is-stale':''}`} aria-label={uiText("导出成片")}>
            <header><div><h4>{uiText("成片导出")}</h4><p>{rendered.stale?uiText("以下文件为上一次成片"):uiText("下载剪辑音频，或导出配套字幕")}</p></div><span>{rendered.stale?uiText("过期版本"):uiText("最新版本")}</span></header>
            {rendered.stale&&<p className="review-export-actions__warning">{uiText("当前剪辑有改动，请重新生成后再导出最新成片。")}</p>}
            <div className="review-export-actions__buttons">
              <a className={`btn review-download-primary${rendered.stale?' is-stale':''}`} href={api.downloadUrl(sessionId, rendered.version.id)} onClick={()=>announceDownload(rendered.stale?"已开始下载上一次成片 WAV":"已开始下载成片 WAV")}><span aria-hidden="true">↓</span>{rendered.stale ? uiText("下载上一次成片 WAV") : uiText("下载成片 WAV")}</a>
              {!rendered.hasReplacements && isVideo && <a className={`btn review-download-secondary${rendered.stale?' is-stale':''}`} href={`${api.downloadUrl(sessionId, rendered.version.id).split('/versions/')[0]}/render/${rendered.version.id}/video`} onClick={()=>announceDownload("已开始下载同步裁剪 MP4")}><span aria-hidden="true">↓</span>{uiText("同步裁剪并导出 MP4")}</a>}
              {!rendered.hasReplacements && <button className={`btn review-download-secondary${rendered.stale?' is-stale':''}`} disabled={busy} onClick={handleExportMaster}><span aria-hidden="true">▤</span>{rendered.stale ? uiText("导出上一次成片 SRT") : uiText("导出成片 SRT")}</button>}
            </div>
            {downloadMessage&&<p className="review-download-feedback" role="status" aria-live="polite">✓ {uiText(downloadMessage)}</p>}
          </section>
          {rendered.hasReplacements && <RenderTranscriptPanel key={rendered.version.id} sessionId={sessionId} versionId={rendered.version.id} audioRef={masterAudioRef} stale={rendered.stale} />}
        </section>}
      </section>

        {decisions.length === 0 && <Card id="review-decisions-empty" title={uiText("2 · 暂无剪辑建议")}><p>{uiText("没有需要确认的自动建议。若文字剪辑无误，可以直接生成完整成片。")}</p><button className="btn" onClick={() => goToSection('review-transcript')}>{uiText("回到文字剪辑")}</button><button className="btn btn--primary" disabled={busy||!ready} onClick={proceedToOutput}>{uiText(outputActionLabel)}</button></Card>}
        {decisions.length > 0 && (
        <Card
          id="review-decisions"
          title={uiText("2 · 确认要删除的片段")}
          hint={uiText("点击片段展开文本问题与试听上下文；聚焦后按 A 删除、R 保留。")}
          action={
            <div className="decision-batch-acts">
              <button
                className={pending.length > 0 ? 'btn btn--primary' : 'btn'}
                onClick={handleConfirmAll}
                disabled={busy || pending.length === 0}
              >{uiText("确认全部待定项")}{pending.length > 0 ? ` (${pending.length})` : ''}
              </button>
              <button className="btn" onClick={handleRejectSuggestions}
                disabled={busy || !pending.some((d) => d.source === 'transcript_rule')}>{uiText("拒绝待定建议")}</button>
            </div>
          }
        >
        <div className="segmented" role="group" aria-label={uiText("筛选")}>
          <button aria-pressed={filter === 'all'} onClick={() => setFilter('all')}>{uiText("全部")}{decisions.length}
          </button>
          <button aria-pressed={filter === 'review'} onClick={() => setFilter('review')}>{uiText("待确认")}{pending.length}
          </button>
          <button aria-pressed={filter === 'done'} onClick={() => setFilter('done')}>{uiText("已处理")}{processed.length}</button>
        </div>
          {pending.length===0&&decisions.length>0&&<div className="decision-all-done" role="status"><div><strong>{uiText("所有建议已处理")}</strong><span>{uiText("已处理的决定仍可撤销并修改")}</span><span>{uiText("预计缩短 {0}",[dur(confirmedCutStats.durationMs)])}</span></div><button className="btn btn--primary" disabled={busy||!ready} onClick={proceedToOutput}>{uiText(outputActionLabel)}</button></div>}
          {shown.length === 0 && <p className="card__hint">{uiText("没有符合筛选条件的决策。")}</p>}
          {decisionFeedback&&<p className="decision-feedback" role="status" aria-live="polite">✓ {uiText(decisionFeedback)}{rendered?` · ${uiText("成片需要更新")}`:''}</p>}
          <div className="decision-list">
          {shown.map((d) => {
            const expanded = expandedDecisions.has(d.id)
            const linked = hoveredDecisionId === d.id || previewDecisionId === d.id
            const processed = d.accepted !== null && !d.hardProtected && d.action !== 'KEEP_PROTECTED'
            const issueLabel=d.action==='DELETE_REPETITION'?'疑似重复词句':d.action==='DELETE_STUTTER'?'疑似口吃':d.action==='DELETE_FILLER'?'语气词':d.action==='DELETE_SELECTION'?'手动删减':d.action==='REPLACE_AUDIO'?'重录替换':ACTION_LABEL[d.action]
            const affectedTokens=transcript.filter(token=>token.jobId&&token.endMs!=null&&token.startMs<d.endMs&&token.endMs>d.startMs)
            const beforeTokens=transcript.filter(token=>token.jobId&&token.endMs!=null&&token.endMs<=d.startMs).slice(-16)
            const afterTokens=transcript.filter(token=>token.jobId&&token.startMs>=d.endMs).slice(0,16)
            const beforeFull=beforeTokens.map(token=>token.text).join('')
            const afterFull=afterTokens.map(token=>token.text).join('')
            const beforeText=`${beforeFull.length>48?'…':''}${beforeFull.slice(-48)}`
            const afterText=`${afterFull.slice(0,48)}${afterFull.length>48?'…':''}`
            const removedText=affectedTokens.map(token=>token.text).join('')||d.text
            const snippetText=d.action==='DELETE_SELECTION'?removedText:d.text
            const sameRangeCount=decisions.filter(item=>item.action===d.action&&item.startMs===d.startMs&&item.endMs===d.endMs).length
            return (
              <div className={`decision${processed ? ' decision--processed' : ''}${expanded ? ' decision--expanded' : ''}${linked ? ' decision--linked' : ''}`} key={d.id} id={`decision-${d.id}`}
                onKeyDown={(event) => {
                  if (busy || d.hardProtected) return
                  const key = event.key.toLowerCase()
                  if (key !== 'a' && key !== 'r') return
                  event.preventDefault()
                  const accepted=key==='a'
                  if(d.accepted===accepted)return
                  const next = event.currentTarget.nextElementSibling as HTMLElement | null
                  set(d.id, accepted)
                  window.requestAnimationFrame(() => next?.querySelector<HTMLElement>('.decision__row')?.focus())
                }}
              >
                <button
                  type="button"
                  className="decision__row"
                  aria-expanded={expanded}
                  onClick={() => { focusDecisionPosition(d); toggleDecisionDetail(d.id) }}
                  onMouseEnter={() => setHoveredDecisionId(d.id)}
                  onMouseLeave={() => setHoveredDecisionId((id) => (id === d.id ? null : id))}
                  /* 用键盘（Tab / A / R）逐条处理时，同样高亮转写中的对应原文 */
                  onFocus={() => setHoveredDecisionId(d.id)}
                  onBlur={() => setHoveredDecisionId((id) => (id === d.id ? null : id))}
                >
                  <span className="decision__tc">
                    <span className="decision__number" aria-label={uiText("片段 {0}", [decisionNumbers.get(d.id)])}>#{String(decisionNumbers.get(d.id)).padStart(2, '0')}</span>
                    {tc(d.startMs)}<span className="decision__dur">+{((d.endMs - d.startMs) / 1000).toFixed(1)}s</span>
                  </span>
                  <span className="decision__snippet">
                    <Chip tone={d.action === 'KEEP_PROTECTED' ? 'protect' : !processed&&d.source==='transcript_rule'?'provisional':undefined}>{uiLabel(issueLabel)}</Chip>
                    {sameRangeCount>1&&<Chip tone="provisional">{uiText("相同时间范围 ×{0}",[sameRangeCount])}</Chip>}
                    {processed ? <span className="decision__processed"><span aria-hidden="true">✓</span>{uiText("已处理 ·")}{d.accepted ? d.action === 'REPLACE_AUDIO' ? uiText("应用替换") : uiText("删除") : uiText("保留")}</span> : !d.hardProtected && d.action !== 'KEEP_PROTECTED' ? <Chip tone="provisional">{uiText("待确认")}</Chip> : <Chip tone="protect">{uiText("已保护")}</Chip>}
                    <span className="decision__snippet-text" title={snippetText}>{snippetText}</span>
                  </span>
                  <span className="decision__chevron" aria-hidden="true">{expanded ? '▾' : '▸'}</span>
                </button>

                <div className="decision__quickacts">
                  {!processed && !d.hardProtected && d.action !== 'KEEP_PROTECTED' && <>
                    <button type="button" className="btn decision__quick-choice decision__quick-choice--apply" disabled={busy} onClick={()=>set(d.id,true)}>{uiText(d.action==='REPLACE_AUDIO'?'使用新录音':'使用修改后的')}</button>
                    <button type="button" className="btn decision__quick-choice" disabled={busy} onClick={()=>set(d.id,false)}>{uiText(d.action==='REPLACE_AUDIO'?'保留原录音':'保留修改前')}</button>
                  </>}
                  {processed && <button type="button" className="btn decision__reopen" disabled={busy} aria-label={uiText("撤销片段 {0} 的决定", [decisionNumbers.get(d.id)])} title={uiText("撤销此决定，重新选择删除或保留")} onClick={() => {
                    set(d.id, null)
                    setFilter('all')
                    setExpandedDecisions(new Set([d.id]))
                  }}>↶ {uiText("撤销决定")}</button>}
                </div>

                {expanded && (
                  <div className="decision__detail">
                    <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                      {d.hardProtected && <Chip tone="protect">{uiText("需先解除保护")}</Chip>}
                      <span className="mono" style={{ fontSize: 'var(--step--1)', color: 'var(--text-faint)' }}>
                        {d.source === 'transcript_rule' ? uiText("文字规则建议") : d.confidence.toFixed(2)}
                      </span>
                    </div>
                    {contextPreview?.decisionId===d.id&&<div className={`decision__preview-status is-${contextPreview.status}`} role="status" aria-live="polite"><div className="decision__preview-status-line"><span className="decision__preview-dot"/>{contextPreview.mode==='splice'?(contextPreview.status==='playing'?uiText("正在试听删后衔接"):contextPreview.status==='done'?uiText("删后衔接试听完成"):uiText("删后衔接试听已暂停")):contextPreview.status==='playing'?uiText("正在试听上下文"):contextPreview.status==='done'?uiText("上下文试听完成"):uiText("上下文试听已暂停")} <span>{tc(contextPreview.currentMs)} / {tc(contextPreview.endMs)}</span></div><progress max="1" value={Math.min(1,Math.max(0,(contextPreview.currentMs-contextPreview.startMs)/Math.max(1,contextPreview.endMs-contextPreview.startMs)))}/></div>}
                    <div className="decision__context-comparison" aria-label={uiText("删除前后语境") }>
                      <span><small>{uiText("前文")}</small><span>{beforeText||'…'}</span></span><b aria-hidden="true">→</b><span className="is-cut"><small>{uiText("拟删")}</small><s>{removedText}</s></span><b aria-hidden="true">→</b><span><small>{uiText("后文")}</small><span>{afterText||'…'}</span></span>
                    </div>
                    <details className="decision__reason"><summary>{uiText("识别说明")}</summary><p className="decision__why">{uiText(d.reason)}</p></details>
                    {d.replacementVersionId && <>
                      <p className="card__hint">{uiText("新录音")}{((d.replacementDurationMs ?? 0) / 1000).toFixed(3)}{uiText("秒 ·")}{d.accepted ? uiText("已应用，可撤销恢复原片段") : uiText("未应用")}</p>
                      <audio aria-label={uiText("已保存的重录试听")} controls preload="none" src={api.audioUrl(sessionId, d.replacementVersionId)}
                        onPlay={(event) => { pauseOtherReviewAudio(event); setPreviewDecisionId(d.id) }}
                        onPause={() => setPreviewDecisionId((id) => (id === d.id ? null : id))}
                        style={{ width: '100%', minWidth: 0 }} />
                      <button className="btn" disabled={busy} onClick={() => set(d.id, !d.accepted)}>{d.accepted ? uiText("撤销重录") : uiText("使用此重录")}</button>
                    </>}
                    <div className="decision__acts">
                      <button className="btn btn--primary decision__preview-button" disabled={!source} onClick={() => {
                        const range = sentenceRangeForDecision(d)
                        previewRange(range.startMs, range.endMs, d.id)
                      }}>▶ {uiText(contextPreview?.decisionId===d.id&&contextPreview.status==='playing'?"重新试听上下文":"试听上下文")}</button>
                      {d.action.startsWith('DELETE_')&&<button className="btn" disabled={!source} onClick={()=>{const range=sentenceRangeForDecision(d);previewRange(range.startMs,range.endMs,d.id,{startMs:d.startMs,endMs:d.endMs})}}>⇥ {uiText("试听删后衔接")}</button>}
                      {!d.hardProtected && d.action !== 'KEEP_PROTECTED' && <button className="btn" disabled={busy || !ready || asrRunning} onClick={() => openRetake(d.startMs, d.endMs, d.text)}>{uiText("重录这段")}</button>}
                    </div>
                  </div>
                )}
              </div>
            )
          })}
          </div>
          <div className="review-step-footer"><div className="review-step-footer__summary">{pending.length>0?<span className="is-pending">{uiText("还有 {0} 条建议待确认；未确认项不会加入成片。",[pending.length])}</span>:confirmedCutStats.count>0?<span>{uiText("预计缩短 {0} · 已删 {1} 处",[dur(confirmedCutStats.durationMs),confirmedCutStats.count])}</span>:<span>{uiText("当前将完整保留原音")}</span>}{rendered?.stale&&<span className="is-stale">{uiText("成片需要重新生成")}</span>}</div><button className="btn btn--primary" disabled={busy||!ready} onClick={proceedToOutput}>{uiText(outputActionLabel,pending.length?[pending.length]:undefined)}</button></div>
        </Card>
        )}

        </aside>

      </div>


      <details className="review-extras" open={extrasOpen} onToggle={event=>setExtrasOpen(event.currentTarget.open)}><summary>{uiText("更多处理信息")} · {uiText("处理提醒（")}{warnings.length}）{totalMs>0?` · ${uiText("完整波形与剪辑标记")}`:''}</summary>
        <div className="review-extras__content"><section><h3>{uiText("本次处理的提醒")}</h3><WarningList warnings={warnings}/></section>{totalMs > 0 && <section><h3>{uiText("时间线 · 判定")}</h3><WaveformRibbon title={uiText("时间线 · 判定")} hint={waveform ? uiText("波形来自真实录音振幅") : uiText("波形为占位曲线（未取到真实录音数据）")} envelope={waveform ?? FALLBACK_WAVE} durationMs={totalMs} decisions={decisions}/></section>}</div>
      </details>
    </>
  )
}
