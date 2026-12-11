import { forwardRef, useEffect, useRef, useState, type SyntheticEvent } from 'react'
import { uiText, useLocale } from '../lib/i18n'

type Props = {
  src: string
  ariaLabel?: string
  preload?: 'none' | 'metadata' | 'auto'
  onPlay?: (event: SyntheticEvent<HTMLAudioElement>) => void
  onPause?: (event: SyntheticEvent<HTMLAudioElement>) => void
  onTimeUpdate?: (event: SyntheticEvent<HTMLAudioElement>) => void
  onSeeking?: (event: SyntheticEvent<HTMLAudioElement>) => void
  onSeeked?: (event: SyntheticEvent<HTMLAudioElement>) => void
  onEnded?: (event: SyntheticEvent<HTMLAudioElement>) => void
  highlightRange?: { startMs: number; endMs: number } | null
}

function clock(seconds: number) {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00'
  const whole = Math.floor(seconds)
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`
}

export const ReviewAudioPlayer = forwardRef<HTMLAudioElement, Props>(function ReviewAudioPlayer({src,ariaLabel,preload='metadata',onPlay,onPause,onTimeUpdate,onSeeking,onSeeked,onEnded,highlightRange},ref) {
  useLocale()
  const [current,setCurrent]=useState(0)
  const [duration,setDuration]=useState(0)
  const [buffered,setBuffered]=useState(0)
  const [playing,setPlaying]=useState(false)
  const [volume,setVolume]=useState(1)
  const [muted,setMuted]=useState(false)
  const element=useRef<HTMLAudioElement|null>(null)
  useEffect(()=>{setCurrent(0);setDuration(0);setBuffered(0);setPlaying(false)},[src])
  const updateBuffered=(audio:HTMLAudioElement)=>{
    let end=0
    for(let i=0;i<audio.buffered.length;i++)end=Math.max(end,audio.buffered.end(i))
    setBuffered(end)
  }
  const seek=(seconds:number)=>{
    const audio=typeof ref==='function'?null:ref?.current
    if(audio&&Number.isFinite(seconds))audio.currentTime=seconds
  }
  const audioRef=(node:HTMLAudioElement|null)=>{
    element.current=node
    if(typeof ref==='function')ref(node)
    else if(ref)ref.current=node
  }
  return <div className="review-audio-control">
    <audio ref={audioRef} src={src} preload={preload} aria-label={ariaLabel??uiText('音频播放器')} onLoadedMetadata={event=>{setDuration(event.currentTarget.duration||0);updateBuffered(event.currentTarget)}} onDurationChange={event=>setDuration(event.currentTarget.duration||0)} onProgress={event=>updateBuffered(event.currentTarget)}
      onTimeUpdate={event=>{setCurrent(event.currentTarget.currentTime);updateBuffered(event.currentTarget);onTimeUpdate?.(event)}}
      onPlay={event=>{setPlaying(true);onPlay?.(event)}} onPause={event=>{setPlaying(false);onPause?.(event)}} onSeeking={onSeeking} onSeeked={onSeeked} onEnded={event=>{setPlaying(false);onEnded?.(event)}} />
    <div className="review-audio-control__row">
      <button type="button" className="review-audio-control__play" aria-label={uiText(playing?'Pause audio':'Play audio')} title={uiText(playing?'Pause audio':'Play audio')} onClick={()=>{const audio=element.current;if(audio){if(playing)audio.pause();else void audio.play()}}}>{playing?'Ⅱ':'▶'}</button>
      <span className="review-audio-control__time">{clock(current)}</span>
      <div className="review-audio-control__scrubber">
        {highlightRange&&duration>0&&<span className="review-audio-control__selection" aria-hidden="true" style={{left:`${Math.max(0,highlightRange.startMs/1000/duration*100)}%`,width:`${Math.max(0,Math.min(100,highlightRange.endMs/1000/duration*100)-Math.max(0,highlightRange.startMs/1000/duration*100))}%`}}/>}
        <span className="review-audio-control__buffer" style={{width:`${duration?Math.min(100,buffered/duration*100):0}%`}}/>
        <span className="review-audio-control__played" style={{width:`${duration?Math.min(100,current/duration*100):0}%`}}/>
        <input type="range" min={0} max={duration||0} step={0.05} value={Math.min(current,duration||0)} aria-label={uiText('播放进度')} onChange={event=>seek(Number(event.target.value))} />
      </div>
      <span className="review-audio-control__time">{clock(duration)}</span>
      <button type="button" className="review-audio-control__mute" aria-label={uiText(muted?'Unmute audio':'Mute audio')} title={uiText(muted?'Unmute audio':'Mute audio')} onClick={()=>{const audio=element.current;if(!audio)return;if(audio.muted||audio.volume===0){if(audio.volume===0){audio.volume=0.65;setVolume(0.65)}audio.muted=false}else audio.muted=true;setMuted(audio.muted)}}>{muted||volume===0?'×':'◖'}</button>
      <input className="review-audio-control__volume" type="range" min={0} max={1} step={0.05} value={muted?0:volume} aria-label={uiText('音量')} onChange={event=>{const next=Number(event.target.value);const audio=element.current;setVolume(next);setMuted(next===0);if(audio){audio.volume=next;audio.muted=next===0}}}/>
    </div>
  </div>
})
