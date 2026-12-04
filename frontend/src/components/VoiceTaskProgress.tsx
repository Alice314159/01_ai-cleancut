import { uiLabel, uiText, useLocale } from "../lib/i18n"
import { useEffect, useMemo, useState } from 'react'
import type { VoiceJob } from '../types/api'
export function voiceTime(seconds:number) {
  const value=Math.max(0,Math.ceil(seconds))
  if(value<60)return uiText('{0} 秒', [value])
  if(value<3600)return uiText('{0} 分 {1} 秒', [Math.floor(value/60), value%60])
  return uiText('{0} 小时 {1} 分', [Math.floor(value/3600), Math.floor(value%3600/60)])
}
type ProgressJob=Pick<VoiceJob,'status'|'progress'|'completedSegments'|'totalSegments'|'errorMessage'|'phase'|'elapsedSeconds'|'etaSeconds'|'currentSegment'|'currentText'|'lastUpdateSeconds'>
export function VoiceTaskProgress({job}:{job:ProgressJob}) {
  useLocale()
  const active=job.status==='QUEUED'||job.status==='GENERATING'
  const [,setTick]=useState(0)
  const sample=useMemo(()=>({received:Date.now(),elapsed:job.elapsedSeconds,eta:job.etaSeconds}),[job])
  useEffect(()=>{if(!active)return;const timer=setInterval(()=>setTick(value=>value+1),1000);return()=>clearInterval(timer)},[active])
  const age=active?(Date.now()-sample.received)/1000:0
  const elapsed=sample.elapsed==null?null:sample.elapsed+age
  const eta=sample.eta==null?null:sample.eta-age
  const percent=job.status==='COMPLETED'?100:Math.min(99,Math.floor(job.progress*100))
  const phase=job.phase??(job.status==='QUEUED'?'queued':job.status==='COMPLETED'?'completed':job.status==='FAILED'?'failed':'preparing')
  const phaseLabel:Record<string,string>={queued:'排队等待本机处理',preparing:'准备引擎 / 生成首段',loading_model:'正在加载声音模型与参考声音',synthesizing:`正在生成第 ${job.currentSegment || Math.min(job.totalSegments,job.completedSegments+1)} / ${job.totalSegments} 段`,finalizing:'正在合并音频并保存结果',completed:'声音已生成',failed:'声音生成失败'}
  return <section className={`voice-task-progress${job.status==='FAILED'?' voice-task-progress--failed':''}`} aria-label={uiText("配音生成进度")}><div className="voice-task-progress__heading"><strong role="status">{uiLabel(phaseLabel[phase]??phase)}</strong><b>{percent}%</b></div><progress max={100} value={percent} aria-label={uiText("配音生成进度")}/><div className="voice-task-progress__stats"><span>{uiText("已完成")}<strong>{job.completedSegments} / {job.totalSegments}{uiText("段")}</strong></span><span>{job.status==='QUEUED'?uiText("已等待"):uiText("已用时间")} <strong>{elapsed==null?uiText("未记录"):voiceTime(elapsed)}</strong></span><span>{uiText("预计剩余")}<strong>{job.status==='COMPLETED'?uiText("已完成"):!active?uiText("已结束"):eta!=null&&eta>0?uiText("约 {0}", [voiceTime(eta)]):job.completedSegments===0?uiText("首段完成后估算"):uiText("正在重新估算")}</strong></span></div>{job.currentText&&active&&<p className="voice-task-progress__text">{uiText("当前片段：")}{job.currentText}</p>}{active&&<small>{phase==='loading_model'?uiText("首次加载可能较慢，暂时不能准确估计剩余时间。"):uiText("剩余时间根据已完成片段估算，受文稿长度和本机速度影响，可能波动。")}{job.lastUpdateSeconds!=null&&job.lastUpdateSeconds+age>60?uiText(" 最近一次片段进度更新：{0}前。", [voiceTime(job.lastUpdateSeconds+age)]):''}</small>}{job.status==='FAILED'&&<p role="alert">{uiLabel(job.errorMessage)}</p>}</section>
}
