import {afterEach,expect,it} from 'vitest'
import {renderToStaticMarkup} from 'react-dom/server'
import {DeleteMaterialDialog} from './DeleteMaterialDialog'
import {setLocale} from '../lib/i18n'
import type {SessionListItem} from '../lib/api'
const row:SessionListItem={id:'rs_abcdef123456',title:'文稿配音',projectId:'default',captureMode:'script',captureStatus:'IDLE',localPersistenceStatus:'NOT_SUPPORTED',uploadStatus:'NOT_STARTED',serverMergeStatus:'NOT_STARTED',liveAnalysisStatus:'NOT_STARTED',processingStatus:'DONE',totalDurationMs:39000,lastEditedAt:'2026-11-29T21:30:00Z'}
afterEach(()=>setLocale('zh',false))
it('uses a modal with exact title, identifying metadata and cancel as the default action',()=>{
 const html=renderToStaticMarkup(<DeleteMaterialDialog row={row} busy={false} error={null} onCancel={()=>{}} onConfirm={()=>{}}/>)
 expect(html).toContain('<dialog')
 expect(html).toContain('删除「文稿配音」？')
 expect(html).toContain('#123456')
 expect(html).toContain('39')
 expect(html).toContain('最后编辑：')
 expect(html).toContain('<strong class="delete-warning">永久删除后不可恢复。</strong>')
 expect(html).toContain('autofocus="">取消')
 expect(html).toContain('class="btn btn--danger"')
})
it('explains an empty draft and translates the dialog controls',()=>{
 setLocale('en',false)
 const html=renderToStaticMarkup(<DeleteMaterialDialog row={{...row,title:'Empty test',totalDurationMs:0,emptyDraft:true}} busy={false} error={null} onCancel={()=>{}} onConfirm={()=>{}}/>)
 expect(html).toContain('This draft has no script, audio or generation task.')
 expect(html).not.toMatch(/[\u4e00-\u9fff]/)
})
