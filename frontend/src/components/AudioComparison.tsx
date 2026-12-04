import { uiLabel, uiText, useLocale } from "../lib/i18n"
import { useRef, useState } from 'react'
import { api } from '../lib/api'

export function AudioComparison({ sessionId, beforeId, afterId }: { sessionId: string; beforeId: string; afterId?: string }) {
  useLocale()
  const audio = useRef<HTMLAudioElement>(null)
  const pending = useRef<{time:number;playing:boolean;volume:number} | null>(null)
  const [side, setSide] = useState<'before'|'after'>('before')
  const [error, setError] = useState('')
  const chosen = side === 'after' && afterId ? afterId : beforeId
  const select = (next: 'before'|'after') => {
    if (next === side || (next === 'after' && !afterId)) return
    const player = audio.current
    pending.current = pending.current ?? (player ? {time:player.currentTime,playing:!player.paused,volume:player.volume} : null)
    player?.pause();setError('');setSide(next)
  }
  return <section className="audio-comparison" aria-label={uiText("降噪前后对比")}><h2>{uiText("2 · 试听前后对比")}</h2><div className="segmented" role="group" aria-label={uiText("选择试听版本")}><button type="button" aria-pressed={side==='before'} onClick={()=>select('before')}>{uiText("A · 原音")}</button><button type="button" aria-pressed={side==='after' && !!afterId} disabled={!afterId} onClick={()=>select('after')}>{uiText("B · 降噪后")}</button></div><p className="card__hint">{afterId?uiText("切换 A / B 保留播放位置和音量；播放中切换会继续试听同一段。"):uiText("完成降噪并通过人声保护检查后，即可切换对比。")}</p><audio ref={audio} controls preload="metadata" aria-label={side==='after'?uiText("降噪后试听"):uiText("降噪前试听")} src={api.audioUrl(sessionId,chosen)} onLoadedMetadata={()=>{
    const player=audio.current,position=pending.current;if(!player||!position)return
    pending.current=null
    player.currentTime=Math.min(position.time,Math.max(0,player.duration-.01));player.volume=position.volume
    if(position.playing)void player.play().catch(()=>setError('自动续播未启动，请点击播放。'))
  }} onPlay={event=>document.querySelectorAll<HTMLMediaElement>('audio,video').forEach(other=>{if(other!==event.currentTarget)other.pause()})} onError={()=>{pending.current=null;setError('此音频无法播放，请重新加载或检查文件。')}} />{error&&<p role="status">{uiLabel(error)}</p>}</section>
}
