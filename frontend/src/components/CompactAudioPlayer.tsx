import { useEffect, useRef, useState } from 'react'
import { uiText, useLocale } from '../lib/i18n'

export function CompactAudioPlayer({src,durationMs,label}:{src:string;durationMs:number;label:string}) {
  useLocale()
  const audio=useRef<HTMLAudioElement>(null)
  const [playing,setPlaying]=useState(false),[position,setPosition]=useState(0),[failed,setFailed]=useState(false)
  const [loaded,setLoaded]=useState(false)
  const [duration,setDuration]=useState(durationMs/1000)
  useEffect(()=>{setPlaying(false);setPosition(0);setFailed(false);setLoaded(false);setDuration(durationMs/1000)},[src,durationMs])
  const toggle=async()=>{
    const player=audio.current
    if(!player)return
    if(!player.paused){player.pause();return}
    try{setFailed(false);await player.play()}catch{setFailed(true)}
  }
  return <div className="compact-audio">
    <button type="button" className="compact-audio__toggle" data-player-toggle aria-label={playing?uiText('暂停试听'):label} aria-pressed={playing} onClick={()=>void toggle()}>{playing?'Ⅱ':'▶'}</button>
    <input type="range" disabled={!loaded} aria-label={uiText('试听进度')} min={0} max={Math.max(duration,.01)} step={.05} value={Math.min(position,duration)} onChange={event=>{const value=Number(event.target.value);if(audio.current&&audio.current.readyState>0){audio.current.currentTime=value;setPosition(value)}}}/>
    <span>{position>0?`${position.toFixed(1)} / `:''}{uiText('{0} 秒',[duration.toFixed(2)])}</span>
    <audio ref={audio} src={src} preload="none" onPlay={event=>{setPlaying(true);document.querySelectorAll<HTMLMediaElement>('audio,video').forEach(other=>{if(other!==event.currentTarget)other.pause()})}}
      onPause={()=>setPlaying(false)} onEnded={()=>setPlaying(false)} onTimeUpdate={()=>setPosition(audio.current?.currentTime??0)}
      onLoadedMetadata={()=>{setLoaded(true);const value=audio.current?.duration;if(value&&Number.isFinite(value))setDuration(value)}} onError={()=>{setPlaying(false);setFailed(true)}}/>
    {failed&&<span role="alert">{uiText('本句音频暂时无法播放，请重新加载后再试听。')}<button type="button" className="btn btn--link" onClick={()=>{setFailed(false);audio.current?.load()}}>{uiText('重新加载音频')}</button></span>}
  </div>
}
