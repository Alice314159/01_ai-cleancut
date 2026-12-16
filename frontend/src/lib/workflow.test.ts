import { describe, expect, it } from 'vitest'
import type { SessionListItem } from './api'
import { materialAction, materialDestination, materialFinished, materialStatus, voiceEntryStep } from './workflow'

const row: SessionListItem = {id:'session1',title:'素材',projectId:'project1',captureMode:'batch',captureStatus:'STOPPED',
  localPersistenceStatus:'NOT_STARTED',uploadStatus:'COMPLETED',serverMergeStatus:'VERIFIED',liveAnalysisStatus:'FINALIZED',processingStatus:'NOT_STARTED',totalDurationMs:1000}

describe('material workflow', () => {
  it.each([2,3])('resumes the correct voice screen for result step %s', resultStep => {
    const previous = {resultStep,hasJobs:true,hasActiveJobs:false}
    expect(voiceEntryStep({...previous,savedStep:0})).toBe(0)
    expect(voiceEntryStep({...previous,savedStep:1})).toBe(0)
    expect(voiceEntryStep({...previous,savedStep:resultStep})).toBe(resultStep)
    expect(voiceEntryStep(previous)).toBe(resultStep)
    expect(voiceEntryStep({...previous,hasJobs:false})).toBe(0)
    expect(voiceEntryStep({...previous,savedStep:0,showResults:true})).toBe(resultStep)
    expect(voiceEntryStep({...previous,savedStep:0,hasActiveJobs:true})).toBe(resultStep)
  })
  it('opens imported material in editing, including while analysis is pending', () => {
    expect(materialDestination({...row,liveAnalysisStatus:'FINALIZING'})).toBe('review')
    expect(materialAction({...row,liveAnalysisStatus:'FINALIZING'})).toBe('查看进度')
    expect(materialAction(row)).toBe('剪辑音频')
  })
  it('resumes active recordings without routing them through enhancement', () => {
    const live = {...row,captureMode:'live' as const,captureStatus:'PAUSED'}
    expect(materialDestination(live)).toBe('record')
    expect(materialStatus(live)).toBe('录音已暂停')
  })
  it('counts finished voice projects without requiring an editing render', () => {
    const voice = {...row,captureMode:'script' as const,processingStatus:'DONE',hasVoiceDraft:true}
    expect(materialFinished(voice)).toBe(true)
    expect(materialStatus(voice)).toBe('配音已生成')
    expect(materialAction(voice)).toBe('试听配音')
    expect(materialDestination(voice)).toBe('voices')
  })
  it('distinguishes generating, failed and draft voice projects', () => {
    const voice = {...row,captureMode:'script' as const,hasVoiceDraft:true}
    expect(materialStatus({...voice,processingStatus:'PROCESSING'})).toBe('正在生成配音')
    expect(materialStatus({...voice,processingStatus:'FAILED'})).toBe('生成未完成 · 可重试')
    expect(materialStatus(voice)).toBe('配音草稿')
    expect(materialFinished(voice)).toBe(false)
  })
  it('keeps changed edits in the unfinished filter', () => {
    expect(materialFinished({...row,hasRender:true,renderStale:false})).toBe(true)
    expect(materialFinished({...row,hasRender:true,renderStale:true})).toBe(false)
    expect(materialAction({...row,hasRender:true,renderStale:false})).toBe('查看成片')
  })
  it('shows editing progress: pending suggestions first, then a finished transcript', () => {
    const transcribed = {...row,transcription:{status:'COMPLETED',progress:1,errorMessage:null}}
    expect(materialStatus(transcribed)).toBe('已转写 · 可以剪辑')
    expect(materialStatus({...transcribed,pendingDecisionCount:3})).toBe('待确认 3 条建议')
    expect(materialAction({...transcribed,pendingDecisionCount:3})).toBe('确认建议')
    expect(materialStatus({...transcribed,pendingDecisionCount:3,hasRender:true,renderStale:true})).toBe('待确认 3 条建议')
    expect(materialStatus({...transcribed,pendingDecisionCount:0,hasRender:true,renderStale:false})).toBe('成片已就绪')
  })
})

it('uses disjoint status buckets for counts and list filters',async()=>{
  const {materialCounts,materialGroup}=await import('./workflow')
  const items=[row,{...row,captureMode:'script' as const,processingStatus:'FAILED'}, {...row,captureMode:'script' as const,processingStatus:'PROCESSING'}, {...row,hasRender:true}]
  const counts=materialCounts(items)
  expect(counts).toEqual({all:4,pending:1,failed:1,active:1,done:1})
  for(const key of ['active','pending','failed','done'] as const)expect(items.filter(item=>materialGroup(item)===key)).toHaveLength(counts[key])
})
it('polls quickly only for active work and slows down while hidden',async()=>{
  const {workspaceRefreshDelay}=await import('./workflow')
  expect(workspaceRefreshDelay([row])).toBe(30000)
  expect(workspaceRefreshDelay([{...row,processingStatus:'PROCESSING'}])).toBe(2000)
  expect(workspaceRefreshDelay([{...row,processingStatus:'PROCESSING'}],true)).toBe(30000)
  expect(workspaceRefreshDelay([{...row,processingStatus:'FAILED'}])).toBe(30000)
})
