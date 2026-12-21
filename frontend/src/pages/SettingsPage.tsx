import { uiText, useLocale } from '../lib/i18n'
import { ThemeSwitcher } from '../components/ThemeSwitcher'
import { TranscriptionSettings } from '../components/TranscriptionSettings'

export function SettingsPage() {
  useLocale()
  return <section className="settings-page">
    <header className="page-head">
      <div>
        <h1>{uiText('设置')}</h1>
        <p>{uiText('调整 CleanCut 的界面语言、外观和本机转写。')}</p>
      </div>
    </header>
    <section className="card settings-card" aria-labelledby="settings-appearance-title">
      <div className="card__title">
        <h2 id="settings-appearance-title">{uiText('语言与外观')}</h2>
        <p className="card__hint">{uiText('更改会自动保存在此设备。')}</p>
      </div>
      <ThemeSwitcher />
    </section>
    <section className="card settings-card" aria-labelledby="settings-transcription-title">
      <div className="card__title">
        <h2 id="settings-transcription-title">{uiText('本机转写')}</h2>
        <p className="card__hint">{uiText('转写在这台电脑上进行，录音不会上传。')}</p>
      </div>
      <TranscriptionSettings />
    </section>
  </section>
}
