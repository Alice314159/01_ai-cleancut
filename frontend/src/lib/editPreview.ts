import type { EditDecision } from '../types/api'
export type PreviewPiece = { versionId: string; startMs: number; endMs: number; originalStartMs: number }

/** Assemble a non-destructive playlist in original time; unresolved suggestions are excluded. */
export function buildPreview(sourceId: string, durationMs: number, decisions: EditDecision[]): PreviewPiece[] {
  const protections = decisions.filter((d) => d.hardProtected || d.action === 'KEEP_PROTECTED')
  const cuts: { startMs: number; endMs: number; versionId?: string; durationMs?: number }[] = []
  const replacements = []
  for (const d of decisions) {
    if (d.accepted !== true || d.hardProtected || d.action === 'KEEP_PROTECTED') continue
    if (d.startMs < 0 || d.endMs <= d.startMs || d.endMs > durationMs) throw new Error('剪辑范围超出录音时长')
    if (protections.some((p) => d.startMs < p.endMs && p.startMs < d.endMs)) throw new Error('剪辑与保护片段重叠')
    if (d.action === 'REPLACE_AUDIO') {
      if (!d.replacementVersionId || !d.replacementDurationMs) throw new Error('替换音频尚未就绪')
      replacements.push({ startMs: d.startMs, endMs: d.endMs, versionId: d.replacementVersionId, durationMs: d.replacementDurationMs })
    } else if (d.action.startsWith('DELETE_')) cuts.push({ startMs: d.startMs, endMs: d.endMs })
    else throw new Error('当前选择包含不支持预览的剪辑')
  }
  cuts.sort((a, b) => a.startMs - b.startMs)
  const merged: typeof cuts = []
  for (const cut of cuts) {
    const previous = merged.at(-1)
    if (previous && cut.startMs <= previous.endMs) previous.endMs = Math.max(previous.endMs, cut.endMs)
    else merged.push({ ...cut })
  }
  const edits = [...merged, ...replacements].sort((a, b) => a.startMs - b.startMs)
  const pieces: PreviewPiece[] = []
  let cursor = 0
  for (const edit of edits) {
    if (edit.startMs < cursor) throw new Error('重录与其他剪辑重叠，请先处理冲突')
    if (edit.startMs > cursor) pieces.push({ versionId: sourceId, startMs: cursor, endMs: edit.startMs, originalStartMs: cursor })
    if (edit.versionId) pieces.push({ versionId: edit.versionId, startMs: 0, endMs: edit.durationMs!, originalStartMs: edit.startMs })
    cursor = edit.endMs
  }
  if (cursor < durationMs) pieces.push({ versionId: sourceId, startMs: cursor, endMs: durationMs, originalStartMs: cursor })
  if (!pieces.length) throw new Error('请至少保留一个音频片段')
  return pieces
}
