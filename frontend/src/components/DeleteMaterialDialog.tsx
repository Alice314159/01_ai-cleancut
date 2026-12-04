import {useEffect,useRef} from 'react'
import type {SessionListItem} from '../lib/api'
import {dur} from '../lib/format'
import {uiLabel,uiText,useLocale} from '../lib/i18n'

export function DeleteMaterialDialog({row,busy,error,onCancel,onConfirm}:{row?:SessionListItem;busy:boolean;error:string|null;onCancel:()=>void;onConfirm:(id:string)=>void}) {
  const locale=useLocale()
  const dialog=useRef<HTMLDialogElement>(null)
  useEffect(()=>{if(row)dialog.current?.showModal();else dialog.current?.close()},[row?.id])
  const timestamp=row?.lastEditedAt||row?.createdAt
  const date=timestamp&&!Number.isNaN(Date.parse(timestamp))?new Date(timestamp).toLocaleString(locale==='zh'?'zh-CN':'en-US',{year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false}):uiText('未记录')
  return <dialog ref={dialog} className="workspace-confirm" aria-labelledby="delete-material-title" onCancel={event=>{event.preventDefault();if(!busy)onCancel()}}>
    {row&&<><h2 id="delete-material-title">{uiText('删除「{0}」？',[row.title])}</h2>
      <p>{uiText(({live:'在线录制',batch:'录后处理',script:'文稿配音'})[row.captureMode])} · {row.totalDurationMs>0?dur(row.totalDurationMs):uiText(row.emptyDraft?'空草稿':'尚无完整音频')} · #{row.id.slice(-6)}</p>
      <p>{uiText('最后编辑：')}{date}</p>
      <p>{uiText(row.emptyDraft?'此草稿没有文稿、音频或生成任务。':'文稿、配音候选、音频和剪辑记录都会一并清除。')}</p>
      <strong className="delete-warning">{uiText('永久删除后不可恢复。')}</strong>
      {error&&<p role="alert">{uiLabel(error)}</p>}
      <div className="confirm-actions"><button type="button" className="btn" autoFocus disabled={busy} onClick={onCancel}>{uiText('取消')}</button><button type="button" className="btn btn--danger" disabled={busy} onClick={()=>onConfirm(row.id)}>{uiText(busy?'删除中…':'确认删除')}</button></div>
    </>}
  </dialog>
}
