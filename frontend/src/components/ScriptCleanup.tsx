import { useState } from 'react'
import { findBoilerplate, removeBoilerplate } from '../lib/scriptCleanup'
import { uiText, useLocale } from '../lib/i18n'
export function ScriptCleanup({text,onChange,disabled}:{text:string;onChange:(text:string)=>void;disabled?:boolean}) {
  useLocale()
  const matches=findBoilerplate(text)
  const [snapshot,setSnapshot]=useState<{before:string;after:string}|null>(null)
  const [excluded,setExcluded]=useState<{text:string;indexes:number[]}>({text:'',indexes:[]})
  const kept=excluded.text===text?excluded.indexes:[]
  const selected=matches.filter(line=>!kept.includes(line.index))
  const [ignored,setIgnored]=useState<string|null>(null)
  return <>
    {matches.length>0&&ignored!==text&&<details className="script-cleanup"><summary>{uiText('检测到 {0} 行可能的非正文',[matches.length])}</summary>
      <p>{uiText('仅移除勾选行，正文不会自动改写。')}</p>
      <ul>{matches.map(line=><li key={line.index}><label><input type="checkbox" checked={!kept.includes(line.index)} onChange={event=>setExcluded({text,indexes:event.target.checked?kept.filter(index=>index!==line.index):[...kept,line.index]})}/>{line.text}</label></li>)}</ul>
      <button type="button" className="btn" disabled={disabled||!selected.length} onClick={()=>{const after=removeBoilerplate(text,selected.map(line=>line.index));setSnapshot({before:text,after});onChange(after)}}>{uiText('移除这些行')}</button>
      <button type="button" className="btn btn--link" onClick={()=>setIgnored(text)}>{uiText('保留全部内容')}</button>
    </details>}
    {snapshot&&text===snapshot.after&&<p role="status">{uiText('已清理非正文。')}<button type="button" className="btn btn--link" disabled={disabled} onClick={()=>{onChange(snapshot.before);setSnapshot(null)}}>{uiText('撤销清理')}</button></p>}
  </>
}
