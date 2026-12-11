import { getLocale, uiText, useLocale } from '../lib/i18n'

/** File name for one sentence, e.g. "第3句-老师"; the server strips characters unsafe in file names. */
export const sentenceFileName = (ordinal: number, role?: string) => uiText('第 {0} 句', [ordinal + 1])
  .replace(/\s+/g, getLocale() === 'zh' ? '' : '-') + (role ? `-${role}` : '')

export function SentenceDownload({ href, ordinal }: { href: string; ordinal: number }) {
  useLocale()
  return <a className="sentence-download" href={href} download aria-label={uiText('下载第 {0} 句', [ordinal + 1])} title={uiText('下载本句 WAV')}>
    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 4v11M7 10l5 5 5-5M5 20h14"/></svg>
  </a>
}
