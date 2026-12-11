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
import { ACTION_LABEL, dur, tc } from '../lib/format'
import { api, API_BASE, DecisionConflictError, type SessionDetail, type EditHistoryStatus } from '../lib/api'
import type { AudioVersion, EditDecision, RenderOutput, TranscriptionJob, TranscriptToken, Warning } from '../types/api'

const FALLBACK_WAVE = mockEnvelope(190, 19)

/** 转写词和"停顿间隙"共用的可选中范围——两者都只需要这三个字段。 */
type SelectableSpan = { jobId?: string | null; startMs: number; endMs?: number | null }

export function ReviewPage({ sessionId, onDataChange, onEnhance, initialStep = 'edit' }: { sessionId: string; onDataChange: () => void; onEnhance: () => void; initialStep?: 'edit' | 'export' }) {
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
  const [language, setLanguage] = useState<'auto' | 'zh' | 'en'>('auto')
  const masterAudioRef = useRef<HTMLAudioElement | null>(null)
  const audioRef = useRef<HTMLMediaElement | null>(null)
  const previewEndRef = useRef<number | null>(null)
  const wordAnchorRef = useRef<SelectableSpan | null>(null)
  const draggingRef = useRef(false)
  const dragStartRef = useRef<SelectableSpan | null>(null)
  const dragMovedRef = useRef(false)
  const suppressClickRef = useRef(false)
  const wordSelectionRef = useRef<{ startMs: number; endMs: number } | null>(null)
  const [filter, setFilter] = useState<'all' | 'review' | 'done'>('all')
  const [busy, setBusy] = useState(false)
  const busyRef = useRef(false)
  const loadRevisionRef = useRef(0)
  const [conflict, setConflict] = useState<{ current: EditDecision; intended: boolean | null } | null>(null)
  const [smoothCuts, setSmoothCuts] = useState(false)
  const [rendering, setRendering] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [startSeconds, setStartSeconds] = useState('')
  const [endSeconds, setEndSeconds] = useState('')
  const [wordSelection, setWordSelection] = useState<{ startMs: number; endMs: number } | null>(null)
  const [reviewStep, setReviewStep] = useState<'edit' | 'decisions' | 'export'>(initialStep)
  const [expandedDecisions, setExpandedDecisions] = useState<Set<string>>(new Set())
  const [hoveredDecisionId, setHoveredDecisionId] = useState<string | null>(null)
  const [previewDecisionId, setPreviewDecisionId] = useState<string | null>(null)
  const [playingTokenId, setPlayingTokenId] = useState<string | null>(null)
  const [originalPlaying, setOriginalPlaying] = useState(false)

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

  const toggleDecisionDetail = (id: string) => setExpandedDecisions((prev) => {
    const next = new Set(prev)
    if (next.has(id)) next.delete(id); else next.add(id)
    return next
  })

  const choiceLabel = (accepted: boolean | null) => accepted === null ? '待确认' : accepted ? '接受' : '拒绝'

  const handleConfirmAll = () => perform(async () => {
    setDecisions(await api.confirmDecisions(sessionId, decisions))
    setRendered((previous) => previous ? { ...previous, stale: true } : null)
  })

  const handleRejectSuggestions = () => perform(async () => {
    setDecisions(await api.rejectPendingSuggestions(sessionId, decisions))
    setRendered((previous) => previous ? { ...previous, stale: true } : null)
  })

  const previewRange = (startMs: number, endMs: number, decisionId: string | null = null) => {
    const audio = audioRef.current
    if (!audio) return
    previewEndRef.current = endMs / 1000
    audio.currentTime = Math.max(0, startMs / 1000)
    setPreviewDecisionId(decisionId)
    void audio.play().catch(() => {
      previewEndRef.current = null
      setError('试听未能自动开始，请点击播放器。')
    })
  }

  const clearWordSelection = () => {
    wordAnchorRef.current = null
    setWordSelection(null)
    setStartSeconds(''); setEndSeconds('')
  }

  const addRange = (event: FormEvent) => {
    event.preventDefault()
    void perform(async () => {
      const start = Math.round(Number(startSeconds) * 1000)
      const end = Math.round(Number(endSeconds) * 1000)
      if (!startSeconds || !endSeconds || !Number.isFinite(start) || !Number.isFinite(end) || end <= start) {
        throw new Error('请填写有效的开始和结束时间，结束时间必须更晚。')
      }
      const created = await api.addManualDecision(sessionId, start, end)
      setDecisions((ds) => [...ds, created].sort((a, b) => a.startMs - b.startMs))
      setRendered((previous) => previous ? { ...previous, stale: true } : null)
      clearWordSelection()
    })
  }

  const handleDeleteSelectedText = () => perform(async () => {
    if (!wordSelection) return
    const created = await api.addManualDecision(sessionId, wordSelection.startMs, wordSelection.endMs)
    setDecisions((ds) => [...ds, created].sort((a, b) => a.startMs - b.startMs))
    setRendered((previous) => previous ? { ...previous, stale: true } : null)
    clearWordSelection()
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
      setReviewStep('export')
      onDataChange()
    } finally { setRendering(false) }
  })

  const handleTranscribe = () => perform(async () => {
    setAsrJob(await api.startTranscription(sessionId, language))
  })

  const handleExportMaster = () => perform(async () => {
    if (!rendered) return
    const blob = await api.downloadRenderSubtitles(sessionId, rendered.version.id)
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url; link.download = 'transcript-master.srt'
    document.body.appendChild(link); link.click(); link.remove()
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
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

  const handleSuggest = () => perform(async () => {
    const jobId = transcript[0]?.jobId
    if (!jobId) return
    const result = await api.suggestDecisions(sessionId, jobId)
    setDecisions(result.decisions)
    setSuggestionMessage(result.addedCount ? `新增 ${result.addedCount} 条建议，请试听后接受或拒绝。` : '没有新增建议；已处理或重叠的区间会跳过。')
    if (result.addedCount) setRendered((previous) => previous ? { ...previous, stale: true } : null)
  })

  const selectWord = (span: SelectableSpan, extend: boolean, options?: { preview?: boolean }) => {
    if (!span.jobId || span.endMs == null) return
    const anchor = extend ? wordAnchorRef.current : null
    const start = Math.min(anchor?.startMs ?? span.startMs, span.startMs)
    const end = Math.max(anchor?.endMs ?? span.endMs, span.endMs)
    if (!extend || !anchor) wordAnchorRef.current = span
    setStartSeconds((start / 1000).toFixed(3)); setEndSeconds((end / 1000).toFixed(3))
    setWordSelection({ startMs: start, endMs: end })
    if (options?.preview !== false) previewRange(start, end)
  }

  useEffect(() => { wordSelectionRef.current = wordSelection }, [wordSelection])

  // Playback highlights words without moving the user's viewport.

  // Pointer Events 同时覆盖鼠标、触控笔和触屏。拖动途中不试听，松开后才试听一次。
  // 未发生拖动时保留 click：第一次点选起点，第二次点击可直接扩展，手机无需 Shift。
  useEffect(() => {
    const stopDrag = () => {
      if (!draggingRef.current) return
      draggingRef.current = false
      if (dragMovedRef.current) {
        suppressClickRef.current = true
        const sel = wordSelectionRef.current
        if (sel) previewRange(sel.startMs, sel.endMs)
        window.setTimeout(() => { suppressClickRef.current = false }, 0)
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
    if (!dragMovedRef.current) selectWord(dragStartRef.current, false, { preview: false })
    dragMovedRef.current = true
    selectWord(span, true, { preview: false })
  }

  const clickWord = (span: SelectableSpan) => {
    if (suppressClickRef.current) return
    selectWord(span, wordAnchorRef.current !== null)
  }

  const wordSelectionText = useMemo(() => {
    if (!wordSelection) return ''
    return transcript
      .filter((t) => t.jobId && t.endMs != null && t.startMs >= wordSelection.startMs && t.endMs! <= wordSelection.endMs)
      .map((t) => t.text).join('')
  }, [wordSelection, transcript])

  const pending = decisions.filter((d) => !d.hardProtected && d.action !== 'KEEP_PROTECTED' && d.accepted === null)
  const processed = decisions.filter(d => !d.hardProtected && d.action !== 'KEEP_PROTECTED' && d.accepted !== null)
  const decisionNumbers = useMemo(() => new Map([...decisions].sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs || a.id.localeCompare(b.id)).map((decision, index) => [decision.id, index + 1])), [decisions])
  const shown = (filter === 'review' ? pending : filter === 'done' ? processed : decisions).slice().sort((a, b) => decisionNumbers.get(a.id)! - decisionNumbers.get(b.id)!)

  const jumpToDecision = (id: string) => {
    setHoveredDecisionId(id)
    setExpandedDecisions((prev) => { const next = new Set(prev); next.add(id); return next })
    if (filter === 'review' && !pending.some((p) => p.id === id)) setFilter('all')
    setReviewStep('decisions')
    window.requestAnimationFrame(() => {
      const decision = document.getElementById(`decision-${id}`)
      decision?.scrollIntoView({ behavior: 'instant', block: 'nearest' })
      decision?.querySelector<HTMLButtonElement>('.decision__row')?.focus({ preventScroll: true })
    })
  }

  const jumpToTranscript = (d: EditDecision) => {
    const anchor = transcript.find((t) => t.jobId && t.endMs != null && t.startMs < d.endMs && t.endMs > d.startMs)
    if (!anchor) return
    setReviewStep('edit')
    window.requestAnimationFrame(() => {
      document.getElementById(`tok-${anchor.id}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' })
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
  const nextStep = pending.length
    ? { label: '去确认建议', target: 'review-decisions' }
    : rendered && !rendered.stale
      ? { label: '试听并下载', target: 'review-output' }
      : !transcript.length
        ? { label: '开始转写', target: 'review-transcript' }
        : decisions.length === 0
          ? { label: '开始选词剪辑', target: 'review-transcript' }
          : { label: '生成成片', target: 'review-output' }

  const isVideo = session?.originalMedia?.hasVideo ?? session?.mimeType.startsWith('video/') ?? false
  const OriginalPlayer = isVideo ? 'video' : 'audio'

  return (
    <>
      {voiceTarget && <VoiceGenerationDialog sessionId={sessionId} target={voiceTarget} onClose={() => setVoiceTarget(null)} onSaved={async () => {
        setRendered((previous) => previous ? { ...previous, stale: true } : null); clearWordSelection()
        try { await loadAll(); onDataChange() } catch { setError('配音替换已保存，请刷新数据查看最新剪辑。') }
      }} />}
      {retake && <RetakeDialog sessionId={sessionId} target={retake} onClose={() => setRetake(null)} onSaved={async () => {
        setRendered((previous) => previous ? { ...previous, stale: true } : null)
        clearWordSelection()
        try { await loadAll(); onDataChange() } catch { setError('重录已保存，请刷新数据查看最新剪辑。') }
      }} />}
      {error && <div className="card" role="alert">{uiLabel(error)} <button className="btn" disabled={busy} onClick={() => void perform(async () => { await loadAll() })}>{uiText("刷新数据")}</button></div>}
      <div className="page-head">
        <div>
          <div className="eyebrow">{uiText("02 · 剪辑与导出")}</div>
          <h1>{uiText("复核与剪辑")}</h1>
          <p>{uiText("先听原音，再删掉不需要的词句，最后试听并导出。原始素材始终保留。")}</p>
        </div>

      </div>

      <div className="workflow-actions" style={{ marginBottom: 12 }}>
        <button className="btn" disabled={busy || asrRunning || !history?.canUndo} title={history?.undoLabel ?? ''} onClick={() => void perform(async () => {
          setDecisions(await api.restoreHistory(sessionId, 'undo', decisions)); setRendered((old) => old ? { ...old, stale: true } : null); clearWordSelection()
        })}>{uiText("撤销")}{history?.canUndo ? `：${uiText(history.undoLabel)}` : ''}</button>
        <button className="btn" disabled={busy || asrRunning || !history?.canRedo} title={history?.redoLabel ?? ''} onClick={() => void perform(async () => {
          setDecisions(await api.restoreHistory(sessionId, 'redo', decisions)); setRendered((old) => old ? { ...old, stale: true } : null); clearWordSelection()
        })}>{uiText("重做")}{history?.canRedo ? `：${uiText(history.redoLabel)}` : ''}</button>
      </div>

      <section className="workflow-guide review-workflow" aria-label={uiText("剪辑流程")}>

        <p role="status">{!ready ? (session?.liveAnalysisStatus === 'FAILED' ? uiText("音频分析失败，请重新录制或导入。") : uiText("正在准备音频，请等待分析完成。")) : asrRunning ? uiText("正在转写，你可以先试听音频。") : conflict ? uiText("请先处理下方的选择冲突。") : pending.length ? <>{uiText("还有 ")}<button type="button" className="pill-badge pill-badge--warn" onClick={() => { setFilter('review'); goToSection('review-decisions') }}>{pending.length}{uiText(" 条待确认")}</button>{uiText(" 建议，接受后才会删除。")}</> : rendered && !rendered.stale ? uiText("成片已生成，试听满意后下载音频和字幕。") : !transcript.length ? uiText("先转写文字，再直接选择需要删除的词句；也可以用秒数手动剪辑。") : decisions.length === 0 ? uiText("转写已完成。点击文字选中要删除的内容，或生成剪辑建议。") : uiText("选择已确认，可以生成成片了。")}</p>
        <div className="workflow-actions">
          <button key={nextStep.target} data-target={nextStep.target} className="btn btn--primary" disabled={!ready || busy || asrRunning || !!conflict}
            onClick={(event) => {
              const target = event.currentTarget.dataset.target!
              if (target === 'review-decisions') setFilter('review')
              if (target === 'review-transcript' && !transcript.length) void handleTranscribe()
              if (target === 'review-output' && (!rendered || rendered.stale)) void handleRender()
              goToSection(target)
            }}>{uiLabel(nextStep.label)}</button>
          {!transcript.length && decisions.length === 0 && ready && (
            <button className="btn" disabled={busy || asrRunning} onClick={handleRender}>{uiText("跳过转写，导出完整音频")}</button>
          )}
          <button className="btn btn--link" onClick={onEnhance} disabled={busy || asrRunning}>{uiText("需要降噪？调整音质")}</button>
        </div>
      </section>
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
      {!ready && <div className="card" role="status">{session?.liveAnalysisStatus === 'FAILED' ? uiText("音频分析失败，请重新录制或重新导入音频。") : uiText("请先完成录制或导入音频，分析就绪后即可剪辑。")}</div>}

      <section className="review-source card" aria-label={uiText("原始音频试听")}>
        <div className="review-source__heading"><div><strong>{session?.title || uiText("原始素材")}</strong><p className="review-source__filename">{session?.originalMedia?.filename || (session?.captureMode === 'live' ? uiText("麦克风录音") : uiText("历史素材：未记录原始文件名"))}</p></div><span>{dur(totalMs)}{uiText("· 预计")}{savedMs >= 0 ? uiText("缩短") : uiText("增加")} {dur(Math.abs(savedMs))}{uiText("· 原文件保留")}</span></div>
        <p className="card__hint">{isVideo ? uiText("视频素材") : uiText("音频素材")}{session?.originalMedia?.sizeBytes != null ? ` · ${(session.originalMedia.sizeBytes / 1024 / 1024).toFixed(1)} MB` : ''}{session?.originalMedia?.width ? ` · ${session.originalMedia.width} × ${session.originalMedia.height}` : ''} · {session?.actualSampleRate} Hz / {session?.channelCount}{uiText("声道")}</p>
        {isVideo && <p className="card__hint">{uiText("画面与原始音轨同步播放；选择词句后可试听对应画面。若浏览器不支持此编码，请下载原始素材查看。")}</p>}
        {source && <OriginalPlayer ref={element => { audioRef.current = element }} onTimeUpdate={(event) => {
          if (previewEndRef.current != null && event.currentTarget.currentTime >= previewEndRef.current) {
            event.currentTarget.pause()
            previewEndRef.current = null
          }
          syncOriginalPosition(event.currentTarget)
        }} onSeeking={event => syncOriginalPosition(event.currentTarget)} onSeeked={event => syncOriginalPosition(event.currentTarget)} onPlay={event => {setOriginalPlaying(true); syncOriginalPosition(event.currentTarget); pauseOtherReviewAudio(event)}} onPause={event => {setOriginalPlaying(false); syncOriginalPosition(event.currentTarget); previewEndRef.current = null; setPreviewDecisionId(null)}} onEnded={event => {setOriginalPlaying(false);syncOriginalPosition(event.currentTarget)}} aria-label={isVideo ? uiText("原始视频预览") : uiText("剪辑前试听")} controls preload="metadata" src={`${API_BASE}/api/sessions/${sessionId}/original`} style={{ width: '100%' }} />}
        {source && <a className="btn btn--link" href={`${API_BASE}/api/sessions/${sessionId}/original?download=true`}>{uiText("下载原始素材")}</a>}
        {source && transcript.length > 0 && <button type="button" className="btn btn--link" onClick={() => {
          const currentMs = (audioRef.current?.currentTime ?? 0) * 1000
          const token = transcript.find(item => item.endMs != null && item.startMs <= currentMs && currentMs < item.endMs) ?? transcript.find(item => item.startMs >= currentMs && item.endMs != null)
          if (!token) return
          setReviewStep('edit')
          window.requestAnimationFrame(() => document.getElementById(`tok-${token.id}`)?.scrollIntoView({behavior:'smooth',block:'center'}))
        }}>{uiText("定位到当前字幕")}</button>}
      </section>
      <nav className="review-step-tabs" aria-label={uiText("复核步骤")}>
        <button type="button" aria-current={reviewStep === 'edit' ? 'step' : undefined} onClick={() => setReviewStep('edit')}><b>1</b><span>{uiText("文字剪辑")}<small>{uiText("转写并选择要删的内容")}</small></span></button>
        <button type="button" aria-current={reviewStep === 'decisions' ? 'step' : undefined} onClick={() => setReviewStep('decisions')}><b>2</b><span>{uiText("确认建议")}<small>{pending.length ? uiText("{0} 条待确认", [pending.length]) : uiText("检查已选的剪辑")}</small></span></button>
        <button type="button" aria-current={reviewStep === 'export' ? 'step' : undefined} onClick={() => setReviewStep('export')}><b>3</b><span>{uiText("试听与导出")}<small>{uiText("生成音频或视频成片")}</small></span></button>
      </nav>

      <div className={`review-workspace review-workspace--guided review-step--${reviewStep}`}>
        <div className="review-transcript-column">
          <Card id="review-transcript" title={uiText("1 · 选中不需要的文字")} hint={uiText("音频在本机处理。首次使用会下载模型；时间戳为模型估计，删除前请试听核对。")}>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              <label>{uiText("识别语言")}<select aria-label={uiText("识别语言")} value={language} disabled={busy || asrRunning} onChange={(event) => setLanguage(event.target.value as 'auto' | 'zh' | 'en')}>
                <option value="auto">{uiText("自动识别")}</option><option value="zh">{uiText("中文")}</option><option value="en">{uiText("英文")}</option>
              </select></label>
              <button className={transcript.length ? 'btn' : 'btn btn--primary'} onClick={handleTranscribe} disabled={busy || !ready || asrRunning}>
                {asrRunning ? uiText("转写进行中…") : uiText("开始本机转写")}
              </button>
            </div>
            {transcript.length > 0 && <>
              <button className="btn" onClick={handleSuggest} disabled={busy || !ready || asrRunning || transcript.some((token) => !token.jobId || token.endMs == null)}>{uiText("查找重复与语气词")}</button>
              <p className="card__hint">{uiText("相邻重复会自动提示，语气词可手动查找；建议需试听确认。")}</p>
            </>}
            {pendingRepetitions > 0 && <button className="pill-badge pill-badge--warn" onClick={() => goToSection('review-decisions')}>{uiText("疑似重复")}{pendingRepetitions}{uiText("处 · 复核 →")}</button>}
            {suggestionMessage && <p role="status">{uiText(suggestionMessage)}</p>}
            {asrJob && <TranscriptionProgress job={asrJob} durationMs={totalMs} />}
            {transcript.length === 0 && !asrRunning && <p className="card__hint">{asrJob?.status === 'COMPLETED' ? uiText("未识别到可转写的语音。") : uiText("转写完成后，点击起点和终点，或拖过多个词来选择，再点“删除选中文字”。词间停顿也可选择删除。")}</p>}
            {transcript.some((token) => !token.jobId) && <p className="card__hint">{uiText("未标记时间的文字来自历史候选，不是语音识别结果。")}</p>}
            {transcript.some((token) => token.jobId) && <details className="transcript-help"><summary>{uiText("选词与剪辑说明")}</summary><p className="card__hint">{uiText("点击一个词确定起点，再点另一词扩展范围；也可直接拖选。手机和电脑操作一致。“‧‧‧0.8s”表示可选的词间停顿。选中后可删除或重录；导出转写仍对应剪辑前录音。")}</p></details>}
            {transcript.length > 0 && <details className="export-menu">
              <summary className="btn btn--link">{uiText("导出转写 ▾")}</summary>
              <div className="export-menu__list" role="menu">
                {(['txt', 'srt'] as const).map((format) => <button key={format} role="menuitem"
                  disabled={busy || asrRunning || !transcript.length || transcript.some((t) => !t.jobId || t.endMs == null)}
                  onClick={(event) => { handleExportTranscript(format); event.currentTarget.closest('details')?.removeAttribute('open') }}>{format.toUpperCase()}{uiText("文本")}</button>)}
              </div>
            </details>}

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
                const tokenDecision = wordInfo?.decision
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
                        className={`transcript-pause${pauseCut ? ' tok--cut' : ''}${pausePendingCut ? ' tok--pending-cut' : ''}${pausePendingRepeat ? ' tok--pending-repeat' : ''}${pauseSelected ? ' tok--selected' : ''}${pauseLinked ? ' tok--linked' : ''}${pauseSentencePlaying ? ' tok--sentence-playing' : ''}`}
                        disabled={busy}
                        title={uiText("停顿 {0} 秒 · 点击或拖选可一并试听/删除", [(gapMs / 1000).toFixed(1)])}
                        onPointerDown={(event) => startWordDrag(pause, event)}
                        onPointerEnter={() => dragOverWord(pause)}
                        onMouseEnter={() => { if (pauseDecision) setHoveredDecisionId(pauseDecision.id) }}
                        onMouseLeave={() => setHoveredDecisionId((id) => (id === pauseDecision?.id ? null : id))}
                        onClick={() => { clickWord(pause); if (pauseDecision) jumpToDecision(pauseDecision.id) }}
                      >
                        ‧‧‧{(gapMs / 1000).toFixed(1)}s
                      </button>
                    )}
                    {token.jobId && token.endMs != null ? (
                      <button id={`tok-${token.id}`} className={`transcript-word${replaced ? ' tok--replaced' : ''}${cut ? ' tok--cut' : ''}${pendingCut ? ' tok--pending-cut' : ''}${pendingRepeat ? ' tok--pending-repeat' : ''}${tokenSelected ? ' tok--selected' : ''}${tokenLinked ? ' tok--linked' : ''}${tokenSentencePlaying ? ' tok--sentence-playing' : ''}${tokenPlaying ? ' tok--playing' : ''}`} disabled={busy}
                        title={uiText("{0} – {1}{2}{3} · 点击起点和终点，或拖动跨词选择", [tc(token.startMs), tc(token.endMs), pendingCut ? ' · 有待确认的删除建议' : '', replaced ? ' · 此处已应用重录，文字仍为原录音' : ''])}
                        onPointerDown={(event) => startWordDrag(token, event)}
                        onPointerEnter={() => dragOverWord(token)}
                        onMouseEnter={() => { if (tokenDecision) setHoveredDecisionId(tokenDecision.id) }}
                        onMouseLeave={() => setHoveredDecisionId((id) => (id === tokenDecision?.id ? null : id))}
                        onClick={() => { clickWord(token); if (tokenDecision) jumpToDecision(tokenDecision.id) }}>{token.text}</button>
                    ) : <span>{token.text}</span>}
                  </span>
                )
              })}</p>)}
            </div>
            {wordSelection && (
              <div className="word-selection-bar" style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginTop: 8, padding: 8, background: 'var(--surface-2)', borderRadius: 'var(--radius)' }}>
                <span className="card__hint" style={{ margin: 0 }}>{uiText("已选中「")}{wordSelectionText}」· {tc(wordSelection.startMs)} – {tc(wordSelection.endMs)}
                </span>
                <button className="btn btn--primary" disabled={busy} onClick={handleDeleteSelectedText}>{uiText("删除选中文字")}</button>
                <details className="review-selection-more"><summary className="btn">{uiText("重录 / 声音生成")}</summary><div><button className="btn" disabled={busy || !ready || asrRunning} onClick={() => openRetake(wordSelection.startMs, wordSelection.endMs, wordSelectionText)}>{uiText("重录选中片段")}</button>
                <button className="btn" disabled={busy || !ready || asrRunning} onClick={() => openRetake(wordSelection.startMs, wordSelection.endMs, wordSelectionText, 'generate')}>{uiText("用我的声音生成")}</button></div></details>
                <button className="btn" disabled={busy} onClick={() => previewRange(Math.max(0, wordSelection.startMs - 500), Math.min(totalMs, wordSelection.endMs + 500))}>{uiText("试听边界前后")}</button>
                <button className="btn btn--link" disabled={busy} onClick={clearWordSelection}>{uiText("取消选择")}</button>
              </div>
            )}
            <div className="review-step-footer"><button className="btn btn--primary" disabled={!ready} onClick={() => setReviewStep(pending.length ? 'decisions' : 'export')}>{pending.length ? uiText("下一步：确认 {0} 条建议", [pending.length]) : uiText("下一步：试听与导出")}</button></div>
          </Card>
        </div>
        <aside id="review-tools-panel" className="review-tools-column" aria-label={uiText("复核操作")}>
      <Card id="review-output" title={uiText("3 · 试听并导出成片")} hint={uiText("先试听剪辑前音频。确认删除内容后生成成片；重叠区间只删除一次。")}>

        {source && <EditPreview sessionId={sessionId} sourceId={source.id} durationMs={totalMs} decisions={decisions} />}
        <div className="render-actions">
          <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <input type="checkbox" checked={smoothCuts} disabled={busy} onChange={(event) => setSmoothCuts(event.target.checked)} />{uiText("平滑剪辑")}</label>
          <button className="btn btn--primary" disabled={busy || !ready || pending.length > 0 || !!conflict} onClick={handleRender}>
            {rendering ? uiText("渲染中…") : uiText("生成剪辑音频")}
          </button>
        </div>
        {pending.length > 0 && <button className="review-pending-pill" onClick={() => goToSection('review-decisions')}>{uiText("⚠ 待确认")}{pending.length}{uiText("条 · 去处理 →")}</button>}

        {rendered && (
          <div style={{ marginTop: 12 }}>
            <p role="status">{rendered.stale ? uiText("选择或音频源已变化，下方是上一次成片，请重新生成。") : uiText("成片已就绪。")}{uiText("时长")}{(rendered.version.durationMs / 1000).toFixed(3)}{uiText("秒，")}{rendered.removedDurationMs >= 0 ? uiText("缩短") : uiText("增加")} {Math.abs(rendered.removedDurationMs / 1000).toFixed(3)}{uiText("秒，")}{rendered.version.engine.endsWith('_fade') ? uiText("已启用平滑剪辑") : uiText("直接拼接")}。</p>
            {rendered.timeline && <details><summary>{uiText("成片片段来源与时间")}</summary>
              <table className="table"><thead><tr><th>{uiText("成片时间")}</th><th>{uiText("对应原录音")}</th><th>{uiText("内容来源")}</th></tr></thead><tbody>
                {rendered.timeline.map((piece, index) => <tr key={index}>
                  <td>{tc(Math.round(piece.output_start_frame * 1000 / piece.sample_rate))} – {tc(Math.round(piece.output_end_frame * 1000 / piece.sample_rate))}</td>
                  <td>{tc(Math.round(piece.source_start_frame * 1000 / piece.sample_rate))} – {tc(Math.round(piece.source_end_frame * 1000 / piece.sample_rate))}</td>
                  <td>{piece.kind === 'replacement' ? uiText("替换片段") : uiText("原录音")}</td>
                </tr>)}
              </tbody></table>
            </details>}
            {rendered.hasReplacements && <p className="card__hint">{uiText("此成片包含重录，生成后会自动转写成片，完成后可直接下载匹配的字幕。")}</p>}
            <audio ref={masterAudioRef} aria-label={uiText("成片试听")} key={rendered.version.id} controls preload="metadata" onPlay={pauseOtherReviewAudio} src={api.audioUrl(sessionId, rendered.version.id)} style={{ width: '100%' }} />
            <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
              <a className="btn" href={api.downloadUrl(sessionId, rendered.version.id)}>{rendered.stale ? uiText("下载上一次成片 WAV") : uiText("下载成片 WAV")}</a>
              {!rendered.hasReplacements && isVideo && <a className="btn" href={`${api.downloadUrl(sessionId, rendered.version.id).split('/versions/')[0]}/render/${rendered.version.id}/video`}>{uiText("同步裁剪并导出 MP4")}</a>}
              {!rendered.hasReplacements && <button className="btn" disabled={busy} onClick={handleExportMaster}>{rendered.stale ? uiText("导出上一次成片 SRT") : uiText("导出成片 SRT")}</button>}
            </div>
            {rendered.hasReplacements && <RenderTranscriptPanel key={rendered.version.id} sessionId={sessionId} versionId={rendered.version.id} audioRef={masterAudioRef} stale={rendered.stale} />}
          </div>
        )}
      </Card>

          <Card id="review-advanced">
        <details className="advanced-editor">
          <summary>{uiText("高级剪辑：按时间输入删除区间或重录")}</summary>
          <form onSubmit={addRange} className="advanced-editor__form">
            <label className="cut-field">{uiText("开始（秒）")}<input aria-label={uiText("开始时间（秒）")} type="number" min="0" max={totalMs / 1000} step="0.001" required value={startSeconds} onChange={(event) => setStartSeconds(event.target.value)} disabled={busy || !ready} /></label>
            <label className="cut-field">{uiText("结束（秒）")}<input aria-label={uiText("结束时间（秒）")} type="number" min="0.001" max={totalMs / 1000} step="0.001" required value={endSeconds} onChange={(event) => setEndSeconds(event.target.value)} disabled={busy || !ready} /></label>
            <button className="btn" type="submit" disabled={busy || !ready}>{uiText("添加删除区间")}</button>
            <button className="btn" type="button" disabled={busy || !ready || asrRunning || !startSeconds || !endSeconds} onClick={() => openRetake(Math.round(Number(startSeconds) * 1000), Math.round(Number(endSeconds) * 1000), '', 'generate')}>{uiText("用我的声音生成")}</button>
            <button className="btn" type="button" disabled={busy || !ready || asrRunning || !startSeconds || !endSeconds} onClick={() => openRetake(Math.round(Number(startSeconds) * 1000), Math.round(Number(endSeconds) * 1000))}>{uiText("重录此时间范围")}</button>
          </form>
        </details>
          </Card>
        {decisions.length === 0 && <Card id="review-decisions-empty" title={uiText("2 · 暂无剪辑建议")}><p>{uiText("你可以回到文字剪辑选词删除，或保留完整素材直接生成成片。")}</p><button className="btn" onClick={() => setReviewStep('edit')}>{uiText("回到文字剪辑")}</button><button className="btn btn--primary" onClick={() => setReviewStep('export')}>{uiText("保留完整素材，继续")}</button></Card>}
        {decisions.length > 0 && (
        <Card
          id="review-decisions"
          title={uiText("2 · 确认要删除的片段")}
          hint={uiText("点击一行展开详情；聚焦某条决策后按 A 接受、R 拒绝，无需逐个点击。")}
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
          {shown.length === 0 && <p className="card__hint">{uiText("没有符合筛选条件的决策。")}</p>}
          <p className="card__hint">{uiText("片段按时间编号；选择删除或保留后显示绿色对号。删除在生成成片时应用；点击“重新处理”可重新确认。")}</p>
          <div className="decision-list">
          {shown.map((d) => {
            const expanded = expandedDecisions.has(d.id)
            const linked = hoveredDecisionId === d.id || previewDecisionId === d.id
            const processed = d.accepted !== null && !d.hardProtected && d.action !== 'KEEP_PROTECTED'
            return (
              <div className={`decision${processed ? ' decision--processed' : ''}${expanded ? ' decision--expanded' : ''}${linked ? ' decision--linked' : ''}`} key={d.id} id={`decision-${d.id}`}
                onKeyDown={(event) => {
                  if (busy || d.hardProtected) return
                  const key = event.key.toLowerCase()
                  if (key !== 'a' && key !== 'r') return
                  event.preventDefault()
                  const next = event.currentTarget.nextElementSibling as HTMLElement | null
                  set(d.id, key === 'a' ? (d.accepted === true ? null : true) : (d.accepted === false ? null : false))
                  window.requestAnimationFrame(() => next?.querySelector<HTMLElement>('.decision__row')?.focus())
                }}
              >
                <button
                  type="button"
                  className="decision__row"
                  aria-expanded={expanded}
                  onClick={() => toggleDecisionDetail(d.id)}
                  onMouseEnter={() => setHoveredDecisionId(d.id)}
                  onMouseLeave={() => setHoveredDecisionId((id) => (id === d.id ? null : id))}
                >
                  <span className="decision__tc">
                    <span className="decision__number" aria-label={uiText("片段 {0}", [decisionNumbers.get(d.id)])}>#{String(decisionNumbers.get(d.id)).padStart(2, '0')}</span>
                    {tc(d.startMs)}<span className="decision__dur">+{((d.endMs - d.startMs) / 1000).toFixed(1)}s</span>
                  </span>
                  <span className="decision__snippet">
                    <Chip tone={d.action === 'KEEP_PROTECTED' ? 'protect' : undefined}>{uiLabel(ACTION_LABEL[d.action])}</Chip>
                    {processed ? <span className="decision__processed"><span aria-hidden="true">✓</span>{uiText("已处理 ·")}{d.accepted ? d.action === 'REPLACE_AUDIO' ? uiText("应用替换") : uiText("删除") : uiText("保留")}</span> : !d.hardProtected && d.action !== 'KEEP_PROTECTED' ? <Chip tone="provisional">{uiText("待确认")}</Chip> : <Chip tone="protect">{uiText("已保护")}</Chip>}
                    <span className="decision__snippet-text">{d.text}</span>
                  </span>
                  <span className="decision__chevron" aria-hidden="true">{expanded ? '▾' : '▸'}</span>
                </button>

                <div className="decision__quickacts">
                  {processed && <button type="button" className="btn btn--link decision__reopen" disabled={busy} aria-label={uiText("重新处理片段 {0}", [decisionNumbers.get(d.id)])} onClick={() => {
                    set(d.id, null)
                    setFilter('all')
                    setExpandedDecisions(previous => new Set(previous).add(d.id))
                  }}>{uiText("重新处理")}</button>}
                  <button
                    className="iconbtn"
                    aria-pressed={d.accepted === true}
                    aria-label={uiText("接受（快捷键 A）")}
                    title={uiText("接受（快捷键 A）")}
                    disabled={busy || d.hardProtected}
                    onClick={() => set(d.id, d.accepted === true ? null : true)}
                  >
                    {d.action === 'REPLACE_AUDIO' ? uiText("应用") : uiText("删除")}
                  </button>
                  <button
                    className="iconbtn"
                    aria-pressed={d.accepted === false}
                    aria-label={uiText("拒绝（快捷键 R）")}
                    title={uiText("拒绝（快捷键 R）")}
                    disabled={busy || d.hardProtected}
                    onClick={() => set(d.id, d.accepted === false ? null : false)}
                  >{uiText("保留")}</button>
                </div>

                {expanded && (
                  <div className="decision__detail">
                    <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                      {d.hardProtected && <Chip tone="protect">{uiText("需先解除保护")}</Chip>}
                      <span className="mono" style={{ fontSize: 'var(--step--1)', color: 'var(--text-faint)' }}>
                        {d.source === 'transcript_rule' ? uiText("文字规则建议") : d.confidence.toFixed(2)}
                      </span>
                    </div>
                    <p className="decision__why">{uiText(d.reason)}</p>
                    {d.replacementVersionId && <>
                      <p className="card__hint">{uiText("新录音")}{((d.replacementDurationMs ?? 0) / 1000).toFixed(3)}{uiText("秒 ·")}{d.accepted ? uiText("已应用，可撤销恢复原片段") : uiText("未应用")}</p>
                      <audio aria-label={uiText("已保存的重录试听")} controls preload="none" src={api.audioUrl(sessionId, d.replacementVersionId)}
                        onPlay={(event) => { pauseOtherReviewAudio(event); setPreviewDecisionId(d.id) }}
                        onPause={() => setPreviewDecisionId((id) => (id === d.id ? null : id))}
                        style={{ width: '100%', minWidth: 0 }} />
                      <button className="btn" disabled={busy} onClick={() => set(d.id, !d.accepted)}>{d.accepted ? uiText("撤销重录") : uiText("使用此重录")}</button>
                    </>}
                    <div className="decision__acts">
                      {!d.hardProtected && d.action !== 'KEEP_PROTECTED' && <button className="btn" disabled={busy || !ready || asrRunning} onClick={() => openRetake(d.startMs, d.endMs, d.text)}>{uiText("重录这段")}</button>}
                      <button className="btn" disabled={!source} onClick={() => {
                        const range = sentenceRangeForDecision(d)
                        previewRange(range.startMs, range.endMs, d.id)
                        jumpToTranscript(d)
                      }}>{uiText("试听上下文")}</button>
                    </div>
                  </div>
                )}
              </div>
            )
          })}
          </div>
          <div className="review-step-footer"><button className="btn btn--primary" disabled={pending.length > 0} onClick={() => setReviewStep('export')}>{uiText("下一步：试听与导出")}</button></div>
        </Card>
        )}

        <details className="review-notices"><summary>{uiText("处理提醒（")}{warnings.length}）</summary><Card title={uiText("本次处理的提醒")}>
          <WarningList warnings={warnings} />
        </Card></details>
        </aside>

      </div>


      {totalMs > 0 && (
        <details className="review-waveform"><summary>{uiText("查看完整波形与剪辑标记")}</summary>
          <WaveformRibbon
            title={uiText("时间线 · 判定")}
            hint={waveform ? uiText("波形来自真实录音振幅") : uiText("波形为占位曲线（未取到真实录音数据）")}
            envelope={waveform ?? FALLBACK_WAVE}
            durationMs={totalMs}
            decisions={decisions}
          />
        </details>
      )}
    </>
  )
}
