import type { SessionListItem } from '../lib/api'
import { uiText, useLocale } from '../lib/i18n'
import { materialGroup, materialStatus } from '../lib/workflow'

const compactLabels: Record<string, string> = {
  '正在录音': '录音中', '正在导入素材': '导入中', '正在生成配音': '生成中',
  '正在转写': '转写中', '正在准备素材': '准备中',
  '生成未完成 · 可重试': '生成失败 · 可重试',
  '转写失败 · 可重试': '转写失败 · 可重试', '处理失败 · 需重试': '处理失败 · 可重试',
  '分析失败 · 可重试': '分析失败 · 可重试',
  '配音草稿': '待配音', '可以开始剪辑': '待剪辑',
  '剪辑已变化 · 待更新': '待更新成片', '尚未开始录音': '待录音',
}

export function MaterialStatus({ row }: { row: SessionListItem }) {
  useLocale()
  const group = materialGroup(row)
  const description = materialStatus(row)
  let label = uiText(compactLabels[description] ?? description)
  if (description === '正在转写' && row.transcription?.status === 'TRANSCRIBING') {
    const progress = Number.isFinite(row.transcription.progress) ? row.transcription.progress : 0
    label = uiText('转写 {0}%', [Math.floor(Math.max(0, Math.min(.99, progress)) * 100)])
  }
  const detail = row.transcription?.status === 'FAILED' ? row.transcription.errorMessage : null
  return <span className="material-status" data-group={group} title={detail ? `${uiText(description)} · ${uiText(detail)}` : uiText(description)}>
    <i aria-hidden="true"/><span>{label}</span>
  </span>
}
