import {expect,it} from 'vitest'
import {readSessionSort,sortSessions} from './sessionSort'
import type {SessionListItem} from './api'
const base:SessionListItem={id:'a',title:'素材2',projectId:'p',captureMode:'script',captureStatus:'IDLE',localPersistenceStatus:'NOT_SUPPORTED',uploadStatus:'NOT_STARTED',serverMergeStatus:'NOT_STARTED',liveAnalysisStatus:'NOT_STARTED',processingStatus:'NOT_STARTED',totalDurationMs:2000}
it('sorts numeric fields and names naturally without mutating the input',()=>{
 const rows=[{...base,id:'b',title:'素材10',totalDurationMs:10000},base]
 expect(sortSessions(rows,{key:'title',direction:'asc'},'zh').map(row=>row.id)).toEqual(['a','b'])
 expect(sortSessions(rows,{key:'totalDurationMs',direction:'desc'},'zh').map(row=>row.id)).toEqual(['b','a'])
 expect(rows[0].id).toBe('b')
})
it('uses actual timestamps, keeps unknown dates last, and falls back to creation',()=>{
 const rows=[base,{...base,id:'c',createdAt:'2026-12-01T00:00:00Z'},{...base,id:'b',lastEditedAt:'2026-11-29T00:00:00Z'}]
 expect(sortSessions(rows,{key:'lastEditedAt',direction:'asc'},'zh').map(row=>row.id)).toEqual(['b','c','a'])
 expect(sortSessions(rows,{key:'lastEditedAt',direction:'desc'},'zh').map(row=>row.id)).toEqual(['c','b','a'])
})
it('keeps equal values stable across poll responses and validates saved settings',()=>{
 const a={...base,id:'a'},b={...base,id:'b'}
 expect(sortSessions([b,a],{key:'title',direction:'asc'},'en').map(row=>row.id)).toEqual(['a','b'])
 expect(readSessionSort('{broken')).toEqual({key:'lastEditedAt',direction:'desc'})
 expect(readSessionSort('{"key":"status","direction":"asc"}')).toEqual({key:'status',direction:'asc'})
})
