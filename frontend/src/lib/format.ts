import { uiText } from './i18n'
/** 时间码统一 hh:mm:ss.mmm，毫秒固定三位，避免把时间误读成十进制秒。 */
export function tc(ms: number): string {
  const sign = ms < 0 ? '-' : ''
  const v = Math.abs(Math.round(ms))
  const h = Math.floor(v / 3600000)
  const m = Math.floor((v % 3600000) / 60000)
  const s = Math.floor((v % 60000) / 1000)
  const f = v % 1000
  return `${sign}${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(f).padStart(3, '0')}`
}

/** Parse the UI timecode format hh:mm:ss.mmm into milliseconds. */
export function parseTc(value: string): number {
  const match = value.trim().match(/^(\d{2,}):(\d{2}):(\d{2})\.(\d{3})$/)
  if (!match) return Number.NaN
  const [, hours, minutes, seconds, milliseconds] = match
  if (Number(minutes) > 59 || Number(seconds) > 59) return Number.NaN
  return Number(hours) * 3600000 + Number(minutes) * 60000 + Number(seconds) * 1000 + Number(milliseconds)
}

/** 时长用人读格式，不带毫秒——用于"已录 12 分 04 秒"这类叙述位置。 */
export function dur(ms: number): string {
  const total = Math.round(ms / 1000)
  const m = Math.floor(total / 60)
  const s = total % 60
  return m > 0 ? uiText('{0} 分 {1} 秒', [m, String(s).padStart(2, '0')]) : uiText('{0} 秒', [s])
}

export function pct(v: number, digits = 1): string {
  return `${(v * 100).toFixed(digits)}%`
}

export function db(v: number, digits = 1): string {
  return `${v > 0 ? '+' : ''}${v.toFixed(digits)}`
}

/** WS 电平帧的振幅（0..1）转 dBFS，用于 LevelMeter；-60 是电平表的下限，不是真实的数字静音。 */
export function toDbfs(amplitude: number): number {
  return amplitude <= 0 ? -60 : Math.max(-60, 20 * Math.log10(amplitude))
}

export const CONTENT_TYPE_LABEL: Record<string, string> = {
  single_speaker_speech: '单人口播',
  multi_speaker_speech: '多人对话',
  speech_with_music: '人声 + 背景音乐',
  speech_with_overlapping_noise: '人声 + 重叠干扰',
  music_dominant: '音乐为主',
  no_speech: '无人声',
  unknown: '未确定',
}

export const ACTION_LABEL: Record<string, string> = {
  REPLACE_AUDIO: '重录替换',
  DELETE_SELECTION: '删除选段',
  DELETE_REPETITION: '删除重读',
  DELETE_STUTTER: '删除口吃',
  DELETE_FILLER: '删除语气词',
  COMPRESS_SILENCE: '压缩静音',
  KEEP_PROTECTED: '保护保留',
}

export const GRADE_LABEL: Record<string, string> = {
  EXCELLENT: '优',
  GOOD: '良',
  FAIR: '一般',
  POOR: '差',
  UNUSABLE: '不可用',
}

/** Start time of a transcript line: m:ss, or h:mm:ss from one hour on. */
export function lineClock(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000))
  const h = Math.floor(total / 3600), m = Math.floor((total % 3600) / 60), s = total % 60
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`
}
