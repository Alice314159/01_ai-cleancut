import type {SessionListItem} from './api'
import {materialGroup} from './workflow'
export const SESSION_SORT_KEYS=['title','captureMode','projectId','status','totalDurationMs','lastEditedAt','createdAt'] as const
export type SessionSortKey=typeof SESSION_SORT_KEYS[number]
export type SessionSort={key:SessionSortKey;direction:'asc'|'desc'}
export const DEFAULT_SESSION_SORT:SessionSort={key:'lastEditedAt',direction:'desc'}
export function readSessionSort(value:string|null):SessionSort {
  try{const parsed=JSON.parse(value??'null');if(SESSION_SORT_KEYS.includes(parsed?.key)&&['asc','desc'].includes(parsed?.direction))return {key:parsed.key,direction:parsed.direction}}catch{/* Defaults also cover invalid old preferences. */}
  return DEFAULT_SESSION_SORT
}
export function sortSessions(rows:SessionListItem[],sort:SessionSort,locale:string) {
  const collator=new Intl.Collator(locale==='zh'?'zh-CN':'en',{numeric:true,sensitivity:'base'})
  const date=(value?:string|null)=>value&&Number.isFinite(Date.parse(value))?Date.parse(value):null
  const value=(row:SessionListItem):string|number|null=>{
    switch(sort.key){
      case 'lastEditedAt':return date(row.lastEditedAt||row.createdAt)
      case 'createdAt':return date(row.createdAt)
      case 'status':return {active:0,pending:1,failed:2,done:3}[materialGroup(row)]
      default:return row[sort.key]
    }
  }
  return [...rows].sort((a,b)=>{
    const left=value(a),right=value(b)
    if(left==null&&right!=null)return 1
    if(right==null&&left!=null)return -1
    const compared=left==null||right==null?0:typeof left==='number'&&typeof right==='number'?left-right:collator.compare(String(left),String(right))
    if(compared)return compared*(sort.direction==='asc'?1:-1)
    return (date(b.createdAt)??0)-(date(a.createdAt)??0)||collator.compare(a.id,b.id)
  })
}
