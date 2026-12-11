import { uiText, useLocale } from '../lib/i18n'
import { ThemeSwitcher } from '../components/ThemeSwitcher'

export function SettingsPage() {
  useLocale()
  return <section className="settings-page">
    <header className="page-head">
      <div>
        <h1>{uiText('设置')}</h1>
        <p>{uiText('调整 CleanCut 的界面语言和外观。')}</p>
      </div>
    </header>
    <section className="card settings-card" aria-labelledby="settings-appearance-title">
      <div className="card__title">
        <h2 id="settings-appearance-title">{uiText('语言与外观')}</h2>
        <p className="card__hint">{uiText('更改会自动保存在此设备。')}</p>
      </div>
      <ThemeSwitcher />
    </section>
  </section>
}
