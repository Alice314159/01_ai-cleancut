import { uiText, useLocale } from '../lib/i18n'
import { ImportAudioButton } from './ImportAudioButton'
import { MaterialTypeIcon } from './MaterialTypeIcon'

export function WorkspaceStart({ onRecord, onImport, onVoice, importing }: {
  onRecord: () => void; onImport: (file: File) => void; onVoice: () => void; importing: boolean
}) {
  useLocale()
  return <section className="workspace-start" aria-label={uiText('开始一个新任务')}>
    <div><MaterialTypeIcon mode="live"/><div className="workspace-start__copy"><h2>{uiText('录一段声音')}</h2><p>{uiText('麦克风实时录制')}</p></div><button className="btn btn--primary" onClick={onRecord}>{uiText('新建录音')}</button></div>
    <div><MaterialTypeIcon mode="batch"/><div className="workspace-start__copy"><h2>{uiText('剪辑已有文件')}</h2><p>{uiText('导入音频或视频')}</p></div><ImportAudioButton busy={importing} onImport={onImport}/></div>
    <div><MaterialTypeIcon mode="script"/><div className="workspace-start__copy"><h2>{uiText('把文稿变成声音')}</h2><p>{uiText('文稿生成配音')}</p></div><button className="btn" onClick={onVoice}>{uiText('新建配音')}</button></div>
  </section>
}
