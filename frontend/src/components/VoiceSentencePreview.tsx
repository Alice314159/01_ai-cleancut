import type { ReactNode } from 'react'
import { api } from '../lib/api'
import { uiText, useLocale } from '../lib/i18n'
import type { VoiceSegment } from '../types/api'
import { CompactAudioPlayer } from './CompactAudioPlayer'
import { SentenceDownload, sentenceFileName } from './SentenceDownload'

export function VoiceSentencePreview({sessionId,line,ordinal,role,children,audioUrl,downloadUrl,textContent,status,problem,missingAudio,actions,expanded,candidateChange}: {
  audioUrl?:string;downloadUrl?:string;sessionId:string;line:VoiceSegment;ordinal:number;role?:string;children?:ReactNode;candidateChange?:boolean;
  textContent?:ReactNode;status?:ReactNode;problem?:boolean;missingAudio?:boolean;actions?:ReactNode;expanded?:boolean
}) {
  useLocale()
  return <article className="voice-sentence-preview" data-review-index={line.index} data-problem={problem||undefined} data-expanded={expanded||undefined} data-candidate-change={candidateChange||undefined} tabIndex={0}>
    <header><strong>{uiText('第 {0} 句',[ordinal+1])}{role&&<> · {role}</>}</strong>{candidateChange&&<span className="candidate-change-tag">{uiText('本候选修改')}</span>}{status}
      {!missingAudio&&<CompactAudioPlayer src={audioUrl??api.audioUrl(sessionId,line.audioVersionId)} durationMs={line.endMs-line.startMs} label={uiText('试听第 {0} 句',[ordinal+1])}/>}
      {!missingAudio&&(downloadUrl||line.audioVersionId)&&<SentenceDownload ordinal={ordinal} href={downloadUrl??api.downloadUrl(sessionId,line.audioVersionId,sentenceFileName(ordinal,role))}/>}
      {actions}
    </header>
    <p className="voice-sentence-preview__text" title={line.text}>{textContent??line.text}</p>
    {children}
  </article>
}
