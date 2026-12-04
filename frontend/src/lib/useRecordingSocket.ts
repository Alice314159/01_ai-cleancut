import { useCallback, useEffect, useRef, useState } from 'react'
import { backupChunk, clearBackup } from './recordingBackup'
import { api, WS_BASE } from './api'
import { toDbfs } from './format'
import type { QualityEvent } from '../types/api'

type CaptureState = 'IDLE' | 'RECORDING' | 'PAUSED' | 'STOPPED'
type StageMsg = { type: 'stage'; stage: string; status: string }
type QualityEventMsg = { type: 'quality_event' } & Pick<QualityEvent, 'id' | 'eventType' | 'severity' | 'clientTimestampMs' | 'message'>

function pickMimeType(): string {
  return ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4']
    .find((mime) => MediaRecorder.isTypeSupported(mime)) ?? ''
}

/** Owns capture until the last chunk is sent, including when the page unmounts. */
export function useRecordingSocket(sessionId: string | null) {
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved' | 'partial'>('idle')
  const receiptRef = useRef(new Map<string, { resolve: () => void; reject: (error: Error) => void }>())
  const sequenceRef = useRef(0)
  const bytesRef = useRef(0)
  const uploadFailedRef = useRef(false)
  const waitForReceipt = useCallback((key: string) => new Promise<void>((resolve, reject) => {
    const timer = window.setTimeout(() => { receiptRef.current.delete(key); reject(new Error('服务端保存确认超时，本地备份已保留')) }, 15000)
    receiptRef.current.set(key, { resolve: () => { window.clearTimeout(timer); resolve() }, reject: (error) => { window.clearTimeout(timer); reject(error) } })
  }), [])
  const [captureState, setCaptureState] = useState<CaptureState>('IDLE')
  const [connError, setConnError] = useState<string | null>(null)
  const [rmsDbfs, setRmsDbfs] = useState(-60)
  const [peakDbfs, setPeakDbfs] = useState(-60)
  const [committedDurationMs, setCommittedDurationMs] = useState(0)
  const [liveEnvelope, setLiveEnvelope] = useState<number[]>([])
  const [qualityEvents, setQualityEvents] = useState<QualityEventMsg[]>([])
  const [stage, setStage] = useState<StageMsg | null>(null)
  const wsRef = useRef<WebSocket | null>(null)
  const connectingRef = useRef<Promise<WebSocket> | null>(null)
  const recorderRef = useRef<MediaRecorder | null>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const pendingRef = useRef<Promise<void>>(Promise.resolve())
  const stoppingRef = useRef<Promise<void> | null>(null)
  const startingRef = useRef(false)
  const generationRef = useRef(0)

  const finish = useCallback((): Promise<void> => {
    if (stoppingRef.current) return stoppingRef.current
    const recorder = recorderRef.current
    const stream = streamRef.current
    const ws = wsRef.current
    const operation = (async () => {
      let uploadFailed = false
      setSaveState('saving')
      try {
        if (recorder && recorder.state !== 'inactive') {
          await new Promise<void>((resolve) => {
            recorder.addEventListener('stop', () => resolve(), { once: true })
            recorder.stop()
          })
        }
        stream?.getTracks().forEach((track) => track.stop())
        try {
          await pendingRef.current
        } catch {
          uploadFailed = true
        }
        uploadFailed = uploadFailed || uploadFailedRef.current
        if (ws?.readyState === WebSocket.OPEN && !uploadFailed) {
          const saved = waitForReceipt('saved')
          ws.send(JSON.stringify({ type: 'control', action: 'stop', chunkCount: sequenceRef.current, totalBytes: bytesRef.current }))
          await saved
          if (!uploadFailed && sessionId) await clearBackup(sessionId).catch(() => undefined)
          setSaveState(uploadFailed ? 'partial' : 'saved')
        } else if (sessionId) {
          await api.stopSession(sessionId)
          setSaveState('partial')
        }
        if (uploadFailed) setConnError((previous) => `${previous ? previous + ' ' : ''}部分音频未能上传，已保存服务端收到的录音。`)
      } catch (error) {
        setSaveState('partial')
        setConnError(error instanceof Error ? error.message : '录制收尾失败')
        if (sessionId) await api.stopSession(sessionId).catch(() => undefined)
      } finally {
        stream?.getTracks().forEach((track) => track.stop())
        if (recorderRef.current === recorder) recorderRef.current = null
        if (streamRef.current === stream) streamRef.current = null
        setCaptureState('STOPPED')
      }
    })()
    stoppingRef.current = operation
    void operation.finally(() => { stoppingRef.current = null })
    return operation
  }, [sessionId, waitForReceipt])

  const ensureSocket = useCallback((): Promise<WebSocket> => {
    if (wsRef.current?.readyState === WebSocket.OPEN) return Promise.resolve(wsRef.current)
    if (connectingRef.current) return connectingRef.current
    if (!sessionId) return Promise.reject(new Error('没有可用的会话'))
    const ws = new WebSocket(`${WS_BASE}/ws/recording/${sessionId}`)
    wsRef.current = ws
    const connection = new Promise<WebSocket>((resolve, reject) => {
      let opened = false
      const timeout = window.setTimeout(() => {
        reject(new Error('录制连接超时，请重试'))
        ws.close()
      }, 10000)
      ws.onopen = () => { opened = true; window.clearTimeout(timeout); resolve(ws) }
      ws.onerror = () => {
        window.clearTimeout(timeout)
        reject(new Error('WebSocket 连接失败'))
        setConnError('WebSocket 连接失败')
      }
      ws.onclose = () => {
        window.clearTimeout(timeout)
        reject(new Error('录制连接已关闭，请新建会话重试'))
        if (wsRef.current !== ws) return
        receiptRef.current.forEach((receipt) => receipt.reject(new Error('连接已断开，本地备份保留')))
        receiptRef.current.clear()
        wsRef.current = null
        if (opened && recorderRef.current && !stoppingRef.current) {
          setConnError('录制连接中断，已停止采集并保存已收到的音频。')
          void finish()
        }
      }
      ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(event.data)
          switch (msg.type) {
            case 'chunk_ack': {
              const key = `chunk:${msg.sequence}`
              receiptRef.current.get(key)?.resolve(); receiptRef.current.delete(key)
              break
            }
            case 'capture_saved':
              if (msg.chunkCount === sequenceRef.current && msg.totalBytes === bytesRef.current) receiptRef.current.get('saved')?.resolve()
              else receiptRef.current.get('saved')?.reject(new Error('保存确认与录音大小不一致，本地备份已保留'))
              receiptRef.current.delete('saved')
              break
            case 'level':
              setRmsDbfs(toDbfs(msg.rms)); setPeakDbfs(toDbfs(msg.peak))
              setCommittedDurationMs(msg.committedDurationMs)
              setLiveEnvelope((prev) => [...prev, Math.max(0.06, Math.min(1, msg.peak))])
              break
            case 'quality_event': setQualityEvents((prev) => [...prev, msg]); break
            case 'stage': setStage(msg); break
            case 'error':
              uploadFailedRef.current = true
              receiptRef.current.forEach((receipt) => receipt.reject(new Error(`录制请求未被接受：${msg.code}`)))
              receiptRef.current.clear()
              setConnError(`录制请求未被接受：${msg.code}`)
              void finish()
              break
          }
        } catch { /* Ignore malformed server messages. */ }
      }
    })
    connectingRef.current = connection
    void connection.then(
      () => { if (connectingRef.current === connection) connectingRef.current = null },
      () => { if (connectingRef.current === connection) connectingRef.current = null },
    )
    return connection
  }, [sessionId, finish])

  const start = useCallback(async () => {
    if (startingRef.current || recorderRef.current || stoppingRef.current) return
    startingRef.current = true
    const generation = generationRef.current
    setConnError(null)
    try {
      const ws = await ensureSocket()
      if (generation !== generationRef.current) return
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      if (generation !== generationRef.current || ws.readyState !== WebSocket.OPEN) {
        stream.getTracks().forEach((track) => track.stop())
        return
      }
      streamRef.current = stream
      const mimeType = pickMimeType()
      const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined)
      recorderRef.current = recorder
      pendingRef.current = Promise.resolve()
      sequenceRef.current = 0; bytesRef.current = 0; uploadFailedRef.current = false; setSaveState('idle')
      setLiveEnvelope([]); setQualityEvents([])
      recorder.ondataavailable = (event) => {
        if (!event.data.size) return
        // Serialize conversion and sending so chunk order matches the media container.
        const sequence = sequenceRef.current++
        bytesRef.current += event.data.size
        // Cache even after an earlier upload fails, so the last recorded chunk survives.
        const backup = sessionId ? backupChunk(sessionId, sequence, event.data).catch(() => {
          setConnError('浏览器本地备份不可用，请保持网络连接并及时停止保存。')
        }) : Promise.resolve()
        pendingRef.current = pendingRef.current.catch(() => undefined).then(async () => {
          await backup
          const buffer = await event.data.arrayBuffer()
          if (ws.readyState !== WebSocket.OPEN) throw new Error('录音上传连接已关闭')
          const receipt = waitForReceipt(`chunk:${sequence}`)
          ws.send(JSON.stringify({ type: 'chunk', sequence, size: buffer.byteLength }))
          ws.send(buffer)
          await receipt
        })
        void pendingRef.current.catch((error) => {
          uploadFailedRef.current = true
          setConnError(error instanceof Error ? error.message : '部分音频上传失败，本地备份已保留')
          if (!stoppingRef.current) void finish()
        })
      }
      recorder.onerror = () => { setConnError('音频采集失败，正在保存已录内容'); void finish() }
      const settings = stream.getAudioTracks()[0].getSettings()
      ws.send(JSON.stringify({ type: 'control', action: 'start', protocolVersion: 2, settings: { ...settings, mimeType: recorder.mimeType } }))
      recorder.start(1000)
      setCaptureState('RECORDING')
    } catch (error) {
      setConnError(error instanceof Error ? error.message : '无法开始录制')
      if (recorderRef.current) await finish()
      else {
        streamRef.current?.getTracks().forEach((track) => track.stop())
        streamRef.current = null
      }
    } finally { startingRef.current = false }
  }, [ensureSocket, finish, sessionId, waitForReceipt])

  const control = useCallback(async (action: 'pause' | 'resume') => {
    const recorder = recorderRef.current
    const ws = wsRef.current
    if (!recorder || stoppingRef.current) return
    try {
      if (ws?.readyState !== WebSocket.OPEN) throw new Error('录制连接已断开')
      if (action === 'pause' && recorder.state === 'recording') recorder.pause()
      else if (action === 'resume' && recorder.state === 'paused') recorder.resume()
      else return
      ws.send(JSON.stringify({ type: 'control', action }))
      setCaptureState(action === 'pause' ? 'PAUSED' : 'RECORDING')
    } catch (error) {
      setConnError(error instanceof Error ? error.message : '录制控制失败')
      await finish()
    }
  }, [finish])

  useEffect(() => {
    let cancelled = false
    setSaveState('idle'); setConnError(null); setStage(null); setLiveEnvelope([]); setQualityEvents([])
    if (sessionId) void api.getSession(sessionId).then((session) => {
      if (!cancelled && !startingRef.current && !recorderRef.current) {
        setCaptureState(session.captureStatus === 'IDLE' ? 'IDLE' : 'STOPPED')
        setCommittedDurationMs(session.committedDurationMs)
      }
    }).catch(() => undefined)
    return () => {
      cancelled = true
      generationRef.current += 1
      const ws = wsRef.current
      if (recorderRef.current) void finish().finally(() => ws?.close())
      else ws?.close()
    }
  }, [sessionId, finish])

  return {
    captureState, saveState, connError, rmsDbfs, peakDbfs, committedDurationMs, liveEnvelope,
    qualityEvents, stage, start,
    pause: () => control('pause'), resume: () => control('resume'), stop: finish,
  }
}
