import type { SessionListItem } from './api'
import type { RouteKey } from '../components/AppShell'

/** Explicit result links win; otherwise resume editing unless a task is active. */
export function voiceEntryStep({ savedStep, resultStep, hasJobs, hasActiveJobs, showResults = false }: {
  savedStep?: number; resultStep: number; hasJobs: boolean; hasActiveJobs: boolean; showResults?: boolean
}) {
  if (showResults || hasActiveJobs) return resultStep
  if (savedStep != null) return savedStep === resultStep ? resultStep : 0
  return hasJobs ? resultStep : 0
}

export function materialFinished(row: SessionListItem) {
  return row.captureMode === 'script' ? row.processingStatus === 'DONE' && row.totalDurationMs > 0 : !!row.hasRender && !row.renderStale
}

export function materialDestination(row: SessionListItem): RouteKey {
  if (row.captureMode === 'script') return 'voices'
  if (row.captureMode === 'live' && ['IDLE', 'RECORDING', 'PAUSED'].includes(row.captureStatus)) return 'record'
  return 'review'
}

export function materialStatus(row: SessionListItem) {
  if (materialGroup(row)==='active') {
    if(row.captureStatus==='RECORDING')return '正在录音'
    if(row.captureStatus==='IMPORTING')return '正在导入素材'
    if(row.captureMode==='script')return '正在生成配音'
    if(['QUEUED','LOADING_MODEL','TRANSCRIBING'].includes(row.transcription?.status??''))return '正在转写'
    return '正在准备素材'
  }
  if (materialGroup(row)==='failed') {
    if(row.captureMode==='script')return '生成未完成 · 可重试'
    if(row.transcription?.status==='FAILED')return '转写失败 · 可重试'
    return '处理失败 · 需重试'
  }
  if (row.captureMode === 'script') {
    if (['QUEUED', 'PROCESSING'].includes(row.processingStatus)) return '正在生成配音'
    if (row.processingStatus === 'FAILED') return '生成未完成 · 可重试'
    if (materialFinished(row)) return '配音已生成'
    return row.hasVoiceDraft ? '配音草稿' : '待填写文稿'
  }
  if (materialFinished(row)) return '成片已就绪'
  // 列表上直接看出剪辑进度：还有建议没确认、或已转写只差剪辑
  if (row.pendingDecisionCount) return `待确认 ${row.pendingDecisionCount} 条建议`
  if (row.hasRender && row.renderStale) return '剪辑已变化 · 待更新'
  if (row.transcription?.status === 'COMPLETED') return '已转写 · 可以剪辑'
  if (row.captureStatus === 'RECORDING') return '正在录音'
  if (row.captureStatus === 'PAUSED') return '录音已暂停'
  if (row.liveAnalysisStatus === 'FAILED') return '分析失败 · 可重试'
  if (row.liveAnalysisStatus === 'FINALIZED') return '可以开始剪辑'
  if (row.captureStatus === 'IDLE') return '尚未开始录音'
  return '正在准备素材'
}

export function materialAction(row: SessionListItem) {
  if (row.captureMode === 'script') return materialFinished(row) ? '试听配音' : ['QUEUED', 'PROCESSING'].includes(row.processingStatus) ? '查看进度' : '继续配音'
  if (materialDestination(row) === 'record') return '继续录音'
  if (materialFinished(row)) return '查看成片'
  if (row.pendingDecisionCount) return '确认建议'
  return row.liveAnalysisStatus === 'FINALIZED' ? '剪辑音频' : '查看进度'
}

export type MaterialGroup = 'active'|'pending'|'failed'|'done'
export function materialActive(row:SessionListItem) {
  return ['RECORDING','IMPORTING','RECONNECTING'].includes(row.captureStatus)
    || ['UPLOADING','STREAMING'].includes(row.uploadStatus)
    || row.serverMergeStatus==='MERGING' || row.liveAnalysisStatus==='FINALIZING'
    || ['QUEUED','PROCESSING','QUALITY_CHECKING'].includes(row.processingStatus)
    || ['QUEUED','LOADING_MODEL','TRANSCRIBING'].includes(row.transcription?.status??'')
}
export function materialGroup(row:SessionListItem):MaterialGroup {
  if(materialActive(row))return 'active'
  if(['FAILED','DEVICE_LOST'].includes(row.captureStatus)||[row.processingStatus,row.liveAnalysisStatus,row.uploadStatus,row.serverMergeStatus,row.transcription?.status].includes('FAILED'))return 'failed'
  return materialFinished(row)?'done':'pending'
}
export function materialCounts(rows:SessionListItem[]) {
  return rows.reduce((counts,row)=>{counts[materialGroup(row)]++;counts.all++;return counts},{all:0,active:0,pending:0,failed:0,done:0})
}
export function workspaceRefreshDelay(rows:SessionListItem[],hidden=false) {
  return !hidden&&rows.some(materialActive)?2000:30000
}
