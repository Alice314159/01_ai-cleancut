import { uiText, useLocale } from '../lib/i18n'

/** Language choices for a voice engine; automatic Chinese/English detection is the default. */
export function LanguageOptions({ model }: { model: string }) {
  useLocale()
  return <><option value="auto">{uiText('自动识别中英文')}</option>{model !== 'cosyvoice-3' && <><option value="zh">{uiText('中文')}</option><option value="en">{uiText('英文')}</option></>}</>
}

export const languageFor = (model: string, language?: string): 'auto' | 'zh' | 'en' =>
  model === 'cosyvoice-3' ? 'auto' : language === 'zh' || language === 'en' ? language : 'auto'
