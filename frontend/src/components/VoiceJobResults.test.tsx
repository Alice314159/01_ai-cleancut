import { afterEach, describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { VoiceJobResults } from './VoiceJobResults'
import { setLocale } from '../lib/i18n'
import type { VoiceJob } from '../types/api'

const base: VoiceJob = { id:'job1', sessionId:'session1', model:'qwen3-tts-base', status:'COMPLETED',
  progress:1, completedSegments:2, totalSegments:2, resultVersionId:'audio1', resultDurationMs:2000, errorMessage:null,
  options:{model:'qwen3-tts-base',text:'用户文稿',reference_text:'',language:'zh',style:'',speed:1,emotion_strength:.6} }
afterEach(() => setLocale('zh', false))

describe('generation results', () => {
  it('separates the running job from an interrupted attempt instead of counting them as saved candidates', () => {
    const renderCandidate = vi.fn(() => <audio controls />)
    const html = renderToStaticMarkup(<VoiceJobResults jobs={[
      {...base,id:'running',status:'GENERATING',resultVersionId:null},
      {...base,id:'failed',status:'FAILED',resultVersionId:null,errorMessage:'服务退出中断了声音生成，请重新生成。'},
    ]} modelName={() => 'Qwen3-TTS Base'}>{renderCandidate}</VoiceJobResults>)
    expect(html).toContain('当前生成任务')
    expect(html).toContain('可试听候选（0）')
    expect(html).toContain('<details class="voice-failed-history"><summary>未完成任务（1）')
    expect(html.match(/class="voice-task-progress"/g)).toHaveLength(1)
    expect(html).not.toContain('<audio')
    expect(renderCandidate).not.toHaveBeenCalled()
  })

  it('numbers completed candidates separately and preserves multiple real results from the same model', () => {
    const html = renderToStaticMarkup(<VoiceJobResults jobs={[{...base,id:'new'}, {...base,id:'old'}]}
      modelName={() => 'Qwen3-TTS Base'}>{job => <p>{job.id}</p>}</VoiceJobResults>)
    expect(html).toContain('可试听候选（2）')
    expect(html).toContain('候选 2')
    expect(html).toContain('候选 1')
    expect(html).toContain('<p>new</p>')
    expect(html).not.toContain('<p>old</p>')
    expect(html.match(/role="tabpanel"/g)).toHaveLength(1)
    expect(html.match(/role="tab"/g)).toHaveLength(2)
    expect(html).not.toContain('失败记录')
    expect(html).not.toContain('当前生成任务')
  })

  it('does not offer playback for completed records that have no published audio', () => {
    setLocale('en', false)
    const html = renderToStaticMarkup(<VoiceJobResults jobs={[{...base,resultVersionId:null}]}
      modelName={() => 'Qwen3-TTS Base'}>{() => <audio controls />}</VoiceJobResults>)
    expect(html).toContain('Playable candidates (0)')
    expect(html).toContain('Unfinished tasks (1)')
    expect(html).not.toContain('<audio')
  })
})

it('offers manual sentence playback and stop while generation is running',()=>{
  const html=renderToStaticMarkup(<VoiceJobResults jobs={[{...base,status:'GENERATING',resultVersionId:null,
    readySegments:[{index:2,ordinal:1,text:'已经生成的第二句',durationMs:1200}]}]}
    modelName={()=>'Qwen3-TTS Base'}>{()=>null}</VoiceJobResults>)
  expect(html).toContain('停止生成')
  expect(html).toContain('已经生成的第二句')
  expect(html).toContain('试听第 2 句')
  expect(html).toContain('/sentences/2/audio')
  expect(html).toContain('http://127.0.0.1:8001/api/')
  expect(html).not.toMatch(/autoplay|autoPlay/)
})

it('shows stopped-task recovery without counting it as a completed candidate',()=>{
  const html=renderToStaticMarkup(<VoiceJobResults jobs={[{...base,status:'CANCELLED',canResume:true,resultVersionId:null}]}
    modelName={()=>'Qwen3-TTS Base'}>{()=>null}</VoiceJobResults>)
  // The latest unfinished task gets its own recovery card; older history stays collapsed.
  expect(html).toMatch(/<section class="voice-recovery-card"[^>]*>.*上次生成未完成.*继续剩余部分/)
  expect(html).toContain('<details class="voice-failed-history"><summary>未完成任务（1）')
  expect(html).not.toContain('voice-failed-history" open')
  expect(html).toContain('可试听候选（0）')
})

it('shows candidate name, final selection and changed sentence in either language',()=>{
  setLocale('en',false)
  // Names and the final mark appear on the candidate tabs, which show once there are two candidates.
  const html=renderToStaticMarkup(<VoiceJobResults jobs={[{...base,options:{...base.options,candidate_name:'My preferred take',candidate_final:true,
    regenerated_index:2,segments:[{index:0,text:'a',audioVersionId:'a',startMs:0,endMs:100},{index:2,text:'b',audioVersionId:'b',startMs:100,endMs:200}]}},
    {...base,id:'job0'}]}
    modelName={()=>'Qwen3-TTS Base'}>{()=>null}</VoiceJobResults>)
  expect(html).toMatch(/role="tab"[^>]*aria-selected="true"[^>]*>My preferred take<small> · Sentence 2 changed<\/small> · Final version/)
  expect(html).toContain('Unmark final version')
  expect(html).toContain('Changed in this version: sentence 2')
  expect(html).toContain('Delete this record')
  expect(html).not.toMatch(/[\u4e00-\u9fff]/)
})

it('lists every finished sentence as a compact row and marks the newest',()=>{
  const ready=Array.from({length:14},(_,i)=>({index:i*2,ordinal:i,text:`第${i+1}句的内容`,durationMs:1000+i}))
  const html=renderToStaticMarkup(<VoiceJobResults jobs={[{...base,status:'GENERATING',resultVersionId:null,completedSegments:14,totalSegments:19,readySegments:ready}]}
    modelName={()=>'Qwen3-TTS Base'}>{()=>null}</VoiceJobResults>)
  expect(html).toContain('已完成句子 <span>14 / 19</span>')
  expect(html.match(/<li/g)?.length).toBe(14)
  expect(html).toContain('第14句的内容')
  expect(html).toMatch(/<li class="is-latest"><b>第 14 句/)
})


it('offers a per-sentence WAV download named after the sentence',()=>{
  const html=renderToStaticMarkup(<VoiceJobResults jobs={[{...base,status:'GENERATING',resultVersionId:null,
    readySegments:[{index:4,ordinal:2,text:'第三句',role:'老师',durationMs:900}]}]} modelName={()=>'Qwen3-TTS Base'}>{()=>null}</VoiceJobResults>)
  expect(html).toContain('aria-label="下载第 3 句"')
  expect(html).toContain('/sentences/4/audio?download=true&amp;name=%E7%AC%AC3%E5%8F%A5-%E8%80%81%E5%B8%88')
})

it('shows the name, changed sentence and final mark of a lone candidate',()=>{
  const html=renderToStaticMarkup(<VoiceJobResults jobs={[{...base,options:{...base.options,candidate_name:'我的定稿',candidate_final:true,
    regenerated_index:2,segments:[{index:0,text:'a',audioVersionId:'a',startMs:0,endMs:100},{index:2,text:'b',audioVersionId:'b',startMs:100,endMs:200}]}}]}
    modelName={()=>'Qwen3-TTS Base'}>{()=>null}</VoiceJobResults>)
  expect(html).not.toContain('role="tab"')
  expect(html).toContain('<strong class="voice-candidate__name">我的定稿<small> · 改第 2 句</small> · 最终版</strong>')
  const unnamed=renderToStaticMarkup(<VoiceJobResults jobs={[base]} modelName={()=>'Qwen3-TTS Base'}>{()=>null}</VoiceJobResults>)
  expect(unnamed).toContain('<strong class="voice-candidate__name">候选 1</strong>')
  expect(unnamed).not.toContain('最终版</strong>')
})
