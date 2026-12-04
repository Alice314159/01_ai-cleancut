import { readSessionSort, sortSessions, type SessionSort, type SessionSortKey } from '../lib/sessionSort'
import { DeleteMaterialDialog } from '../components/DeleteMaterialDialog'
import { uiLabel, uiText, useLocale } from "../lib/i18n"
import { paginate } from '../lib/pagination'
import { TranscriptionProgress } from '../components/TranscriptionProgress'
import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import { Chip } from '../components/Bits'
import { WorkspaceStart } from '../components/WorkspaceStart'
import { materialAction, materialDestination, materialFinished, materialStatus, materialGroup, materialCounts, workspaceRefreshDelay, type MaterialGroup } from '../lib/workflow'
import { dur } from '../lib/format'
import { api, type SessionListItem } from '../lib/api'
import type { RouteKey } from '../components/AppShell'

const MODE_LABEL: Record<'live' | 'batch' | 'script', string> = { live: '在线录制', batch: '录后处理', script: '文稿配音' }

const PROCESSING_LABEL: Record<string, { label: string; tone?: 'committed' | 'provisional' | 'danger' }> = {
  NOT_STARTED: { label: '待处理' },
  QUEUED: { label: '排队中', tone: 'provisional' },
  PROCESSING: { label: '处理中', tone: 'provisional' },
  QUALITY_CHECKING: { label: '质检中', tone: 'provisional' },
  FALLING_BACK: { label: '已降级处理', tone: 'danger' },
  DONE: { label: '已完成', tone: 'committed' },
  COMPLETED: { label: '已完成', tone: 'committed' },
  COMPLETED_WITH_FALLBACK: { label: '已降级完成', tone: 'danger' },
  FAILED: { label: '失败', tone: 'danger' },
}

const UPLOAD_LABEL: Record<string, string> = { NOT_STARTED: '尚未收到', COMPLETED: '已接收', UPLOADING: '上传中', STREAMING: '接收中', PAUSED_BY_POLICY: '已暂停', FAILED: '失败' }
const MERGE_LABEL: Record<string, string> = { NOT_STARTED: '待合并', MERGING: '合并校验中', VERIFIED: '已校验', FAILED: '失败' }
export function SessionsPage({
  onSelectSession,
  onCreateSession,
  onImportAudio,
  importing,
  defaultProjectId,
  recorder,
  onDeleted,
  onCreateVoice,
}: {
  onSelectSession: (id: string, route: RouteKey, showResults?: boolean) => void
  onCreateSession: (projectId?: string) => void
  onImportAudio: (file: File, projectId?: string) => void
  importing: boolean
  defaultProjectId: string
  recorder?: import('react').ReactNode
  onDeleted?: (id: string) => void
  onCreateVoice: (projectId?: string) => void
}) {
  const locale = useLocale()
  const [sort,setSort]=useState<SessionSort>(()=>{try{return readSessionSort(localStorage.getItem('cleancut.workspaceSort'))}catch{return readSessionSort(null)}})
  useEffect(()=>{try{localStorage.setItem('cleancut.workspaceSort',JSON.stringify(sort))}catch{/* Sorting remains available in memory. */}},[sort])
  const changeSort=(key:SessionSortKey)=>setSort(previous=>({key,direction:previous.key===key?(previous.direction==='asc'?'desc':'asc'):key.endsWith('At')?'desc':'asc'}))
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(20)
  const [jumpPage, setJumpPage] = useState('')
  const [rows, setRows] = useState<SessionListItem[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [taskFilter, setTaskFilter] = useState<'all' | MaterialGroup>('all')
  const [search, setSearch] = useState('')
  const [projectFilter, setProjectFilter] = useState('')
  const [projectInput, setProjectInput] = useState(defaultProjectId)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [expandedId, setExpandedId] = useState<string | null>(null)
  const [editTitle, setEditTitle] = useState('')
  const [editProject, setEditProject] = useState('')
  const [deletingId, setDeletingId] = useState<string | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [rowError, setRowError] = useState<string | null>(null)
  const deletedIds = useRef(new Set<string>())

  const refreshNow=useRef<()=>void>(()=>{})
  const revision=useRef(0)
  const mutation=useRef(false)
  const [refreshing,setRefreshing]=useState(false)
  const [cleanupIds,setCleanupIds]=useState<string[]|null>(null)
  const [cleanupBusy,setCleanupBusy]=useState(false)
  const [cleanupMessage,setCleanupMessage]=useState('')
  const cleanupDialog=useRef<HTMLDialogElement>(null)
  useEffect(()=>{if(cleanupIds)cleanupDialog.current?.showModal();else cleanupDialog.current?.close()},[cleanupIds])
  useEffect(() => {
    let cancelled=false,inFlight=false
    let latest:SessionListItem[]=[]
    let timer:number|undefined
    const refresh=async()=>{
      if(inFlight)return
      inFlight=true;setRefreshing(true)
      window.clearTimeout(timer)
      const captured=revision.current
      try {
        const data=await api.listSessions()
        if(!cancelled&&captured===revision.current){latest=data.filter(row=>!deletedIds.current.has(row.id));setRows(latest);setError(null)}
      } catch(e){if(!cancelled)setError(e instanceof Error?e.message:'加载会话列表失败')}
      finally {inFlight=false;if(!cancelled){setLoading(false);setRefreshing(false);timer=window.setTimeout(refresh,workspaceRefreshDelay(latest,document.hidden))}}
    }
    const visible=()=>{if(!document.hidden)void refresh()}
    refreshNow.current=()=>void refresh()
    document.addEventListener('visibilitychange',visible)
    void refresh()
    return()=>{cancelled=true;window.clearTimeout(timer);document.removeEventListener('visibilitychange',visible)}
  }, [])

  const projects = useMemo(() => Array.from(new Set(rows.map((r) => r.projectId))).sort(), [rows])

  const scopedRows=useMemo(()=>{
    const q=search.trim().toLowerCase()
    return rows.filter(row=>(!projectFilter||row.projectId===projectFilter)&&(!q||row.title.toLowerCase().includes(q)||row.id.toLowerCase().includes(q)))
  },[rows,search,projectFilter])
  const counts=useMemo(()=>materialCounts(scopedRows),[scopedRows])
  const filteredRows=useMemo(()=>scopedRows.filter(row=>taskFilter==='all'||materialGroup(row)===taskFilter),[scopedRows,taskFilter])
  const duplicateTitles=useMemo(()=>{const titles=new Map<string,number>();rows.forEach(row=>titles.set(row.title,(titles.get(row.title)??0)+1));return titles},[rows])
  const emptyDrafts=scopedRows.filter(row=>row.emptyDraft)
  const deletingRow=rows.find(row=>row.id===deletingId)
  useEffect(()=>{if(deletingId&&!deletingRow)setDeletingId(null)},[deletingId,deletingRow])
  const GROUP_LABEL:Record<MaterialGroup,string>={active:'进行中',pending:'待处理',failed:'需重试',done:'已完成'}
  const sortedRows=useMemo(()=>sortSessions(filteredRows,sort,locale),[filteredRows,sort,locale])
  const pagination = paginate(sortedRows, page, pageSize)
  useEffect(() => { setPage(1); setJumpPage('') }, [search, projectFilter, taskFilter, pageSize, sort.key, sort.direction])
  useEffect(() => { if (page !== pagination.page) setPage(pagination.page) }, [page, pagination.page])
  const formatDate = (value?: string | null) => value && !Number.isNaN(Date.parse(value)) ? new Date(value).toLocaleString(locale === 'zh' ? 'zh-CN' : 'en-US', {year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false}) : uiText('未记录')

  const projectStats=useMemo(()=>({count:scopedRows.length,totalMs:scopedRows.reduce((sum,row)=>sum+row.totalDurationMs,0)}),[scopedRows])

  const newSessionProject = projectInput.trim() || 'proj_default'

  const startEdit = (row: SessionListItem) => {
    setDeletingId(null)
    setRowError(null)
    setEditingId(row.id)
    setEditTitle(row.title)
    setEditProject(row.projectId)
  }

  const saveEdit = async (id: string) => {
    if(mutation.current)return
    const title = editTitle.trim()
    const projectId = editProject.trim()
    if (!title || !projectId) { setRowError('标题和项目都不能为空。'); return }
    mutation.current=true
    revision.current++
    setBusyId(id)
    setRowError(null)
    try {
      const updated = await api.updateSession(id, { title, projectId })
      setRows((rs) => rs.map((r) => r.id === id ? { ...r, title: updated.title, projectId: updated.projectId } : r))
      setEditingId(null)
    } catch (e) {
      setRowError(e instanceof Error ? e.message : '保存失败，请重试。')
    } finally {
      mutation.current=false
      revision.current++
      setBusyId(null)
    }
  }

  const confirmDelete = async (id: string) => {
    if(mutation.current)return
    mutation.current=true
    revision.current++
    setBusyId(id)
    setRowError(null)
    try {
      await api.deleteSession(id)
      deletedIds.current.add(id)
      setRows((rs) => rs.filter((r) => r.id !== id))
      setDeletingId(null)
      onDeleted?.(id)
    } catch (e) {
      setRowError(e instanceof Error ? e.message : '删除失败，请重试。')
    } finally {
      mutation.current=false
      revision.current++
      setBusyId(null)
    }
  }

  const cleanup=async()=>{
    if(!cleanupIds||mutation.current)return
    mutation.current=true
    setCleanupBusy(true);setCleanupMessage('');revision.current++
    try{
      const result=await api.cleanupEmptyDrafts(cleanupIds)
      result.removed.forEach(id=>{deletedIds.current.add(id);onDeleted?.(id)})
      setRows(old=>old.filter(row=>!result.removed.includes(row.id)))
      setCleanupIds(null)
      setCleanupMessage(uiText('已清理 {0} 条空草稿；{1} 条因状态变化保留。',[result.removed.length,result.skipped.length]))
    }catch(e){setCleanupMessage(e instanceof Error?e.message:'清理失败，请重试。')}
    finally{mutation.current=false;revision.current++;setCleanupBusy(false)}
  }

  return (
    <section className="workspace-page">
      <div className="page-head sessions-heading">
        <div>
          <h1>{uiText("工作台")}<span className="sessions-count">{uiText('全部项目 · {0}',[rows.length])}</span></h1>
        </div>
        <div className="workspace-project"><span title={newSessionProject}>{uiText('新任务归属：')}{newSessionProject}</span><details><summary>{uiText('更改项目')}</summary><label>{uiText('项目')}<input list="project-suggestions" value={projectInput} onChange={e=>setProjectInput(e.target.value)} aria-label={uiText('新建会话所属项目')}/></label></details></div>
      </div>
      <datalist id="project-suggestions">{projects.map(project=><option key={project} value={project}/>)}</datalist>
      <WorkspaceStart onRecord={() => onCreateSession(newSessionProject)} onImport={file => onImportAudio(file, newSessionProject)} onVoice={() => onCreateVoice(newSessionProject)} importing={importing}/>
      {recorder}
      <h2 className="workspace-section-title">{uiText('我的素材')}</h2>

      <section className="sessions-toolbar" aria-label={uiText("录制记录工具栏")}>
        <div className="segmented" role="group" aria-label={uiText('按处理进度筛选')}>{(['all','active','pending','failed','done'] as const).map(key=><button key={key} aria-pressed={taskFilter===key} onClick={()=>setTaskFilter(key)}>{uiText(key==='all'?'全部':GROUP_LABEL[key])} {counts[key]}</button>)}</div>
        <div className="sessions-toolbar__filters">
          <input type="search" value={search} onChange={(event) => setSearch(event.target.value)}
            placeholder={uiText("按标题或会话 ID 搜索")} aria-label={uiText("搜索会话")} />
          <select aria-label={uiText("按项目筛选")} value={projectFilter} onChange={(event) => setProjectFilter(event.target.value)}>
            <option value="">{uiText("全部项目（")}{rows.length}）</option>
            {projects.map((p) => <option key={p} value={p}>{p}（{rows.filter((r) => r.projectId === p).length}）</option>)}
          </select>
        </div>
        <div className="workspace-sort"><label>{uiText('排序字段')}<select value={sort.key} onChange={event=>changeSort(event.target.value as SessionSortKey)}>{([['title','名称'],['captureMode','来源类型'],['projectId','所属项目'],['status','处理状态'],['totalDurationMs','时长'],['lastEditedAt','最后编辑时间'],['createdAt','创建时间']] as const).map(([key,label])=><option key={key} value={key}>{uiText(label)}</option>)}</select></label><button type="button" className="btn btn--link" onClick={()=>changeSort(sort.key)}>{uiText(sort.direction==='asc'?'升序 ↑':'降序 ↓')}</button></div>
        <div className="sessions-project-setting"><span>{uiText('显示 {0} 条记录',[filteredRows.length])}</span><details className="workspace-statistics"><summary>{uiText('当前范围统计')}</summary><div>
          <p>{uiText('计数范围：{0}；包含当前搜索结果。需重试单独计数。',[projectFilter||uiText('全部项目')])}</p>
          <p>{uiText('素材数')} {projectStats.count} · {uiText('总时长')} {dur(projectStats.totalMs)} · {uiText('平均时长')} {dur(projectStats.count?projectStats.totalMs/projectStats.count:0)}</p>
          <p>{uiText('有活动任务时每 2 秒更新；空闲时每 30 秒更新，也可手动刷新。项目下拉框括号为该项目总数。')}</p>
        </div></details><button className="btn btn--link" disabled={refreshing} onClick={()=>refreshNow.current()}>{uiText(refreshing?'刷新中…':'刷新列表')}</button>
          <button className="btn btn--link" disabled={!emptyDrafts.length} onClick={()=>{setCleanupMessage('');setCleanupIds(emptyDrafts.slice(0,100).map(row=>row.id))}}>{uiText('清理空草稿（{0}）',[emptyDrafts.length])}</button>
        </div>
        {cleanupMessage&&!cleanupIds&&<p role="status">{uiLabel(cleanupMessage)}</p>}
      </section>

      <div className="sessions-table-scroll"><table className="sessions-compact-table sessions-workspace-table" aria-label={uiText("素材处理列表")}>
        <thead><tr><th scope="col" className="asset-number">{uiText('序号')}</th>{([['title','文件名称'],['status','处理进度'],['totalDurationMs','时长'],['lastEditedAt','最后编辑时间']] as const).map(([key,label])=><th key={key} aria-sort={sort.key===key?(sort.direction==='asc'?'ascending':'descending'):'none'}><button type="button" className="table-sort-button" onClick={()=>changeSort(key)}>{uiText(label)} <span aria-hidden="true">{sort.key===key?(sort.direction==='asc'?'↑':'↓'):'↕'}</span></button></th>)}<th>{uiText('继续处理')}</th><th>{uiText('管理')}</th></tr></thead><tbody>
        {loading && <tr><td colSpan={7}>{uiText("加载中…")}</td></tr>}
        {error && <tr><td colSpan={7} role="alert">{uiLabel(error)}</td></tr>}
        {!loading && !error && rows.length === 0 && (
          <tr><td colSpan={7}>{uiText("还没有素材。从上方选择一种方式开始。")}</td></tr>
        )}
        {!loading && !error && rows.length > 0 && filteredRows.length === 0 && (
          <tr><td colSpan={7}>{uiText("没有符合当前筛选条件的素材。")}</td></tr>
        )}
        {pagination.items.map((r, index) => {
          const status = PROCESSING_LABEL[r.processingStatus] ?? { label: r.processingStatus }
          const busy = busyId === r.id
          const open = () => onSelectSession(r.id, materialDestination(r), materialFinished(r))

          if (editingId === r.id) {
            return (
              <tr key={r.id}><td colSpan={7}><div className="session-inline-editor">
                <div style={{ display: 'flex', gap: 'var(--sp-4)', flexWrap: 'wrap' }}>
                  <div className="session-row__main" style={{ display: 'grid', gap: 8, maxWidth: 360 }}>
                    <label className="cut-field" style={{ marginBottom: 0 }}>{uiText("标题")}<input value={editTitle} onChange={(event) => setEditTitle(event.target.value)} aria-label={uiText("重命名标题")} disabled={busy} />
                    </label>
                    <label className="cut-field" style={{ marginBottom: 0 }}>{uiText("项目")}<input list="project-suggestions" value={editProject} onChange={(event) => setEditProject(event.target.value)} aria-label={uiText("修改所属项目")} disabled={busy} />
                    </label>
                  </div>
                  <div className="session-row__acts">
                    <button className="btn btn--primary" disabled={busy} onClick={() => void saveEdit(r.id)}>{busy ? uiText("保存中…") : uiText("保存")}</button>
                    <button className="btn" disabled={busy} onClick={() => setEditingId(null)}>{uiText("取消")}</button>
                  </div>
                </div>
                {rowError && <p className="card__hint" role="alert" style={{ color: 'var(--sig-danger)', margin: 0 }}>{uiLabel(rowError)}</p>}
              </div></td></tr>
            )
          }

          return (
            <Fragment key={r.id}><tr className="workspace-asset-row">
              <td className="asset-number">{pagination.offset + index + 1}</td>
              <td><div className="asset-title-group"><button className="session-table-name" title={r.title} onClick={open}>{r.title}</button><span className="material-type">{uiText(MODE_LABEL[r.captureMode])}{(duplicateTitles.get(r.title)??0)>1&&<> · #{r.id.slice(-6)}</>}</span></div></td>
              <td>{r.transcription && ['QUEUED','LOADING_MODEL','TRANSCRIBING','FAILED'].includes(r.transcription.status) ? <TranscriptionProgress compact job={r.transcription} /> : <Chip tone={materialGroup(r)==='done'?'committed':materialGroup(r)==='failed'?'danger':'provisional'}>{uiText(materialStatus(r))}</Chip>}</td>
              <td>{r.totalDurationMs>0?dur(r.totalDurationMs):uiText(r.emptyDraft?'空草稿，可清理':r.captureMode==='script'?'尚无完整配音':'尚无音频')}</td>
              <td className="session-date" title={r.lastEditedAt ?? undefined}>{formatDate(r.lastEditedAt||r.createdAt)}</td>
              <td><button className="btn" onClick={open}>{uiText(materialAction(r))} →</button></td>
              <td><button className="btn btn--link" aria-expanded={expandedId===r.id} aria-controls={`material-details-${r.id}`} onClick={()=>setExpandedId(expandedId===r.id?null:r.id)}>{uiText('更多')} <span aria-hidden="true">{expandedId===r.id?'−':'+'}</span></button></td>
            </tr>{expandedId===r.id&&<tr className="workspace-detail-row"><td colSpan={7}><div className="session-more" id={`material-details-${r.id}`}>
              <div className="session-more__metadata"><p>{r.originalMedia?.filename || r.title}</p><p>{r.projectId} · #{r.id.slice(-6)} · {uiText('创建时间：')}{formatDate(r.createdAt)}</p></div>
              {r.captureMode!=='script'&&<div className="session-more__stages"><SessionStage label={uiText("接收")} value={UPLOAD_LABEL[r.uploadStatus] ?? r.uploadStatus} status={r.uploadStatus}/><SessionStage label={uiText("校验")} value={MERGE_LABEL[r.serverMergeStatus] ?? r.serverMergeStatus} status={r.serverMergeStatus}/><SessionStage label={uiText("增强")} value={status.label} status={r.processingStatus}/></div>}
              <div className="session-table-actions"><button className="btn" disabled={busy} onClick={()=>startEdit(r)}>{uiText('重命名或修改项目')}</button><button className="btn btn--danger" aria-label={uiText('删除会话')} disabled={busy} onClick={()=>{setDeletingId(r.id);setRowError(null)}}>{uiText('删除')}</button></div>
            </div></td></tr>}</Fragment>
          )
        })}
      </tbody></table></div>
      <DeleteMaterialDialog row={deletingRow} busy={!!busyId} error={rowError} onCancel={()=>setDeletingId(null)} onConfirm={id=>void confirmDelete(id)}/>
      <dialog ref={cleanupDialog} className="workspace-confirm" aria-labelledby="cleanup-title" onCancel={event=>{event.preventDefault();if(!cleanupBusy)setCleanupIds(null)}}>
        <h2 id="cleanup-title">{uiText('清理空草稿')}</h2><p>{uiText('仅清理没有文稿、音频、参考声音和生成任务的空草稿。')}</p>
        <ul>{rows.filter(row=>cleanupIds?.includes(row.id)).map(row=><li key={row.id}>{row.title} · #{row.id.slice(-6)} · {formatDate(row.lastEditedAt||row.createdAt)}</li>)}</ul>
        {cleanupMessage&&<p role="alert">{uiLabel(cleanupMessage)}</p>}
        <div className="confirm-actions"><button className="btn" autoFocus disabled={cleanupBusy} onClick={()=>setCleanupIds(null)}>{uiText('取消')}</button><button className="btn btn--danger" disabled={cleanupBusy} onClick={()=>void cleanup()}>{uiText(cleanupBusy?'清理中…':'确认清理')}</button></div>
      </dialog>
      <nav className="sessions-pagination" aria-label={uiText("素材列表分页")}>
        <span>{pagination.pages===1?uiText('显示 {0} 条记录',[filteredRows.length]):<>{uiText("共")}{filteredRows.length}{uiText("条 ·")}{pagination.offset + 1}–{pagination.offset + pagination.items.length}{uiText("条")}</>}</span>
        {pagination.pages>1&&<>
        <label>{uiText("每页")}<select aria-label={uiText("每页条数")} value={pageSize} onChange={e => setPageSize(Number(e.target.value))}>{[10,20,50,100].map(size => <option key={size} value={size}>{size}{uiText("条")}</option>)}</select></label>
        <button className="btn" disabled={pagination.page === 1} onClick={() => setPage(1)}>{uiText("首页")}</button>
        <button className="btn" disabled={pagination.page === 1} onClick={() => setPage(pagination.page-1)}>{uiText("上一页")}</button>
        <span>{uiText("第")}{pagination.page} / {pagination.pages}{uiText("页")}</span>
        <button className="btn" disabled={pagination.page === pagination.pages} onClick={() => setPage(pagination.page+1)}>{uiText("下一页")}</button>
        <button className="btn" disabled={pagination.page === pagination.pages} onClick={() => setPage(pagination.pages)}>{uiText("末页")}</button>
        <form onSubmit={event => { event.preventDefault(); const value=Number(jumpPage); if(Number.isInteger(value) && value >= 1 && value <= pagination.pages) {setPage(value);setJumpPage('')} }}><label>{uiText("跳至")}<input aria-label={uiText("跳转页码")} type="number" min={1} max={pagination.pages} step={1} value={jumpPage} required onChange={e => setJumpPage(e.target.value)} />{uiText("页")}</label><button className="btn" type="submit">{uiText("跳转")}</button></form>
        </>}
      </nav>
    </section>
  )
}


function SessionStage({ label, value, status }: { label: string; value: string; status: string }) {
  useLocale()
  const tone = ['STOPPED', 'COMPLETED', 'VERIFIED', 'DONE'].includes(status) ? 'done'
    : ['FAILED', 'DEVICE_LOST', 'ABANDONED', 'FALLING_BACK', 'COMPLETED_WITH_FALLBACK'].includes(status) ? 'failed'
    : ['NOT_STARTED', 'IDLE', 'NOT_APPLICABLE'].includes(status) ? 'idle' : 'active'
  return <span className={`session-stage session-stage--${tone}`}>
    <span className="session-stage__label">{uiLabel(label)}</span>
    <span className="session-stage__value"><i aria-hidden="true" />{uiText(value)}</span>
  </span>
}
