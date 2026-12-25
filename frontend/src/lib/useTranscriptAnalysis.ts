import { useMemo } from 'react'
import type { EditDecision, TranscriptToken } from '../types/api'

export const PAUSE_THRESHOLD_MS = 400
// 后端现在会尽量把识别到的标点带回来（较新的转写才有）；没有标点的旧转写，
// 再退回用比词间停顿更长的停顿去近似"这句话说完了"。
const SENTENCE_PAUSE_MS = 600
const SENTENCE_END_RE = /[。！？.!?][”’"']?\s*$/
/** Transcript lines: a very short sentence joins the next one; a long run without an ending is split. */
export const LINE_MIN_CHARS = 8
export const LINE_MAX_CHARS = 120

export function useTranscriptAnalysis(transcript: TranscriptToken[], decisions: EditDecision[]) {
  const coveredBy = (startMs: number, endMs: number, accepted: boolean | null) =>
    decisions.some((d) => d.accepted === accepted && !d.hardProtected && d.action.startsWith('DELETE_') && d.startMs <= startMs && d.endMs >= endMs)

  // 疑似重复的待定建议单独标记，方便在正文中和其它待定删除（如手动选段）区分开。
  const coveredByRepetition = (startMs: number, endMs: number) =>
    decisions.some((d) => d.accepted === null && d.source === 'transcript_rule' && d.action === 'DELETE_REPETITION' && !d.hardProtected && d.startMs <= startMs && d.endMs >= endMs)

  // 正文 ↔ 决策列表联动：给定一段时间范围，找到覆盖它的那条决策（用于悬停高亮和点击定位）。
  // 重录会在同一个时间范围留下一条已拒绝的旧决策和一条新的 REPLACE_AUDIO 决策；
  // 联动时要认新的那条，不能随便捞到数组里排在前面、其实已经作废的旧决策。
  const decisionForRange = (startMs: number, endMs: number) => {
    const covering = decisions.filter((d) => d.startMs < endMs && d.endMs > startMs)
    return covering.find((d) => d.accepted !== false) ?? covering[0]
  }

  // 每个词/停顿相对决策列表的状态（是否删除、疑似重复、关联哪条决策）只在转写或决策变化时才需要
  // 重新扫描一遍（O(词数×决策数)）。悬停、试听高亮、当前播放词这些高频状态不应该触发这个重算，
  // 不然长录音配合逐词播放高亮会很卡——所以这里单独缓存，渲染时只做轻量的 O(1) 查表。
  const tokenDecisionInfo = useMemo(() => {
    const words = new Map<string, { cut: boolean; pendingCut: boolean; pendingRepeat: boolean; replaced: boolean; decision?: EditDecision }>()
    const pauses = new Map<string, { cut: boolean; pendingCut: boolean; pendingRepeat: boolean; decision?: EditDecision }>()
    transcript.forEach((token, index) => {
      if (token.jobId && token.endMs != null) {
        const replaced = decisions.some((d) => d.accepted && d.action === 'REPLACE_AUDIO' && d.startMs < token.endMs! && token.startMs < d.endMs)
        const cut = coveredBy(token.startMs, token.endMs, true)
        const pendingCut = !cut && coveredBy(token.startMs, token.endMs, null)
        const pendingRepeat = pendingCut && coveredByRepetition(token.startMs, token.endMs)
        const decision = decisionForRange(token.startMs, token.endMs)
        words.set(token.id, { cut, pendingCut, pendingRepeat, replaced, decision })
      }
      const prev = transcript[index - 1]
      const gapMs = prev?.jobId && prev.endMs != null && token.jobId && token.endMs != null ? token.startMs - prev.endMs : 0
      if (gapMs >= PAUSE_THRESHOLD_MS && prev?.endMs != null) {
        const startMs = prev.endMs
        const endMs = token.startMs
        const cut = coveredBy(startMs, endMs, true)
        const pendingCut = !cut && coveredBy(startMs, endMs, null)
        const pendingRepeat = pendingCut && coveredByRepetition(startMs, endMs)
        const decision = decisionForRange(startMs, endMs)
        pauses.set(token.id, { cut, pendingCut, pendingRepeat, decision })
      }
    })
    return { words, pauses }
  }, [transcript, decisions])

  const transcriptParagraphs = useMemo(() => {
    const paragraphs: { token: TranscriptToken; index: number }[][] = []
    let length = 0
    transcript.forEach((token, index) => {
      const previous = transcript[index - 1]
      const gap = previous?.endMs != null ? token.startMs - previous.endMs : 0
      // One line per sentence (or per clear pause), so each line can show its start time.
      if (!paragraphs.length || gap >= 1500 || (length >= LINE_MIN_CHARS && SENTENCE_END_RE.test(previous?.text ?? '')) || length >= LINE_MAX_CHARS) {
        paragraphs.push([]); length = 0
      }
      paragraphs[paragraphs.length - 1].push({ token, index })
      length += token.text.length
    })
    return paragraphs
  }, [transcript])

  // 切出"句子"用来给播放高亮和"试听上下文"定边界。优先认识别带回来的标点（。！？等）——
  // 没有标点的旧转写，才退回用比词间停顿更长的停顿去近似句读。
  const sentenceInfo = useMemo(() => {
    const sentences: { startMs: number; endMs: number }[] = []
    const tokenToSentence = new Map<string, number>()
    transcript.forEach((token, index) => {
      if (!token.jobId || token.endMs == null) return
      const prev = transcript[index - 1]
      const gap = prev?.jobId && prev.endMs != null ? token.startMs - prev.endMs : Infinity
      const prevEndedSentence = !!prev?.jobId && SENTENCE_END_RE.test(prev.text)
      if (!sentences.length || gap >= SENTENCE_PAUSE_MS || prevEndedSentence) sentences.push({ startMs: token.startMs, endMs: token.endMs })
      else sentences[sentences.length - 1].endMs = token.endMs
      tokenToSentence.set(token.id, sentences.length - 1)
    })
    return { sentences, tokenToSentence }
  }, [transcript])

  return { tokenDecisionInfo, transcriptParagraphs, sentenceInfo }
}
