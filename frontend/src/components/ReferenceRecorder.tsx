import { uiLabel, uiText, useLocale } from "../lib/i18n"
import { useEffect, useRef, useState } from 'react'

let captureOwner: symbol | null = null

/** Capture a local candidate; it is uploaded only when the user starts synthesis. */
export function ReferenceRecorder({ onUse, disabled = false, onBusyChange }: { onUse: (file: File) => void; disabled?: boolean; onBusyChange?: (busy: boolean) => void }) {
  useLocale()
  const owner = useRef(Symbol())
  const busyCallback = useRef(onBusyChange)
  busyCallback.current = onBusyChange
  const recorder = useRef<MediaRecorder | null>(null)
  const stream = useRef<MediaStream | null>(null)
  const mounted = useRef(true)
  const [recording, setRecording] = useState(false)
  const [requesting, setRequesting] = useState(false)
  const [seconds, setSeconds] = useState(0)
  const [candidate, setCandidate] = useState<File | null>(null)
  const [url, setUrl] = useState('')
  const [message, setMessage] = useState('')
  useEffect(() => { mounted.current=true;return () => { mounted.current=false; if(captureOwner===owner.current)captureOwner=null; busyCallback.current?.(false); if(recorder.current?.state==='recording') recorder.current.stop(); stream.current?.getTracks().forEach(t=>t.stop()) } }, [])
  useEffect(() => { if(!candidate) { setUrl('');return };const value=URL.createObjectURL(candidate);setUrl(value);return ()=>URL.revokeObjectURL(value) }, [candidate])
  useEffect(() => { if(!recording)return;const start=performance.now();const interval=window.setInterval(()=>{const elapsed=(performance.now()-start)/1000;setSeconds(Math.min(30,elapsed));if(elapsed>=29.5 && recorder.current?.state==='recording')recorder.current.stop()},100);return ()=>clearInterval(interval) }, [recording])
  const start=async()=>{
    if(captureOwner!==null){setMessage('已有参考录音正在采集，请先停止。');return}
    captureOwner=owner.current;busyCallback.current?.(true)
    setRequesting(true);setMessage('')
    try {
      if(!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder)throw Error('当前浏览器不支持录音，请使用新版 Chrome 或 Safari，并通过 localhost 访问。')
      const capture=await navigator.mediaDevices.getUserMedia({audio:{echoCancellation:false,noiseSuppression:false,autoGainControl:false}})
      if(!mounted.current){if(captureOwner===owner.current)captureOwner=null;capture.getTracks().forEach(t=>t.stop());return}
      stream.current=capture
      const next=new MediaRecorder(capture);recorder.current=next;const chunks:Blob[]=[];let failed=false;const began=performance.now()
      next.ondataavailable=e=>{if(e.data.size)chunks.push(e.data)}
      next.onerror=()=>{failed=true;if(captureOwner===owner.current)captureOwner=null;busyCallback.current?.(false);capture.getTracks().forEach(t=>t.stop());if(mounted.current){setRecording(false);setMessage('录音失败，请检查麦克风后重试。')}}
      next.onstop=()=>{
        if(captureOwner===owner.current)captureOwner=null;busyCallback.current?.(false);capture.getTracks().forEach(t=>t.stop());if(!mounted.current)return;setRecording(false)
        if(failed)return
        const duration=(performance.now()-began)/1000
        if(duration<3){setMessage('录音不足 3 秒，请重新录制。');return}
        if(duration>30.8){setMessage('录音超过 30 秒，请保持页面在前台并重新录制。');return}
        const mime=next.mimeType||'audio/webm';const file=new File(chunks,`reference-${Date.now()}.${mime.includes('mp4')?'m4a':mime.includes('ogg')?'ogg':'webm'}`,{type:mime})
        if(!file.size || file.size>20*1024*1024){setMessage('录音为空或超过 20 MB，请重试。');return}
        setCandidate(file);setMessage('先试听，满意后点击“使用这段参考录音”。')
      }
      setCandidate(null);setSeconds(0);next.start(250);setRecording(true)
    } catch(error) {if(captureOwner===owner.current)captureOwner=null;busyCallback.current?.(false);stream.current?.getTracks().forEach(t=>t.stop());setMessage(error instanceof Error?error.message:'无法使用麦克风')}
    finally {if(mounted.current)setRequesting(false)}
  }
  return <div className="reference-recorder"><div className="workflow-actions"><button type="button" className="btn" disabled={disabled || requesting || recording} onClick={()=>void start()}>{requesting?uiText("等待麦克风权限…"):candidate?uiText("重新录制参考声音"):uiText("录制参考声音")}</button>{recording && <><span role="status">{uiText("录音中")}{seconds.toFixed(1)}{uiText("/ 30 秒")}</span><button type="button" className="btn btn--primary" onClick={()=>recorder.current?.state==='recording'&&recorder.current.stop()}>{uiText("停止并试听")}</button></>}</div><small>{uiText("录制 3～30 秒，安静环境下自然说话；接近 30 秒自动停止。点击生成前不会上传录音。")}</small>{url && <><audio controls src={url} aria-label={uiText("参考录音试听")}/><button type="button" className="btn" disabled={disabled || recording} onClick={()=>{if(candidate){onUse(candidate);setMessage('已选用这段参考录音。')}}}>{uiText("使用这段参考录音")}</button><button type="button" className="btn btn--link" disabled={disabled || recording} onClick={()=>setCandidate(null)}>{uiText("丢弃候选")}</button></>}{message && <p role="status">{uiLabel(message)}</p>}</div>
}
