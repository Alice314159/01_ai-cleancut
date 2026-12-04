import { uiText, useLocale } from '../lib/i18n'

const labels = { live: '在线录制', batch: '录后处理', script: '文稿配音' }

/** Shared silhouettes for the task entries and material rows. */
export function MaterialTypeIcon({ mode }: { mode: keyof typeof labels }) {
  useLocale()
  return <svg className="material-type-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" role="img" aria-label={uiText(labels[mode])}>
    <title>{uiText(labels[mode])}</title>
    {mode === 'live' ? <><rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 10v2a7 7 0 0 0 14 0v-2M12 19v3M8 22h8"/></>
      : mode === 'batch' ? <><path d="M4 14v-3a8 8 0 0 1 16 0v3"/><rect x="3" y="12" width="4" height="8" rx="2"/><rect x="17" y="12" width="4" height="8" rx="2"/></>
      : <><path d="M14 3H5v18h14V8zM14 3v5h5M8 12h8M8 16h6"/></>}
  </svg>
}
