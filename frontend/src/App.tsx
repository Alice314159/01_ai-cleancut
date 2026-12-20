import { uiLabel, uiText, useLocale } from "./lib/i18n"
import { useCallback, useEffect, useRef, useState } from 'react'
import { AppShell, type RouteKey } from './components/AppShell'
import { ErrorBoundary } from './components/ErrorBoundary'
import { ImportAudioButton } from './components/ImportAudioButton'
import { TimebaseStrip } from './components/TimebaseStrip'
import { RecordPage } from './pages/RecordPage'
import { EnhancePage } from './pages/EnhancePage'
import { VoiceStudioPage } from './pages/VoiceStudioPage'
import { ReviewPage } from './pages/ReviewPage'
import { SessionsPage } from './pages/SessionsPage'
import { SettingsPage } from './pages/SettingsPage'
import { useRecordingSocket } from './lib/useRecordingSocket'
import { api, type SessionDetail } from './lib/api'
import type { AudioVersion, RoleAssignment, VoiceJob } from './types/api'

const LAST_PROJECT_KEY = 'cleancut.lastProjectId'

function readLastProject(): string {
  try {
    return localStorage.getItem(LAST_PROJECT_KEY) || 'proj_default'
  } catch {
    return 'proj_default'
  }
}

export default function App() {
  useLocale()
  const [route, setRoute] = useState<RouteKey>('sessions')
  const [recorderOpen, setRecorderOpen] = useState(false)
  const [showResults, setShowResults] = useState(false)
  const [transition, setTransition] = useState('')
  const currentRoute = useRef<RouteKey>(route)
  currentRoute.current = route

  const [sessionId, setSessionId] = useState<string | null>(null)
  const selectedSession = useRef<string | null>(sessionId)
  selectedSession.current = sessionId
  const previousSession = useRef<string | null>(null)
  useEffect(() => {
    const previous = previousSession.current
    previousSession.current = sessionId
    if (previous && previous !== sessionId) {
      // The server rechecks content and active work; never delete based on a stale UI duration.
      void api.discardEmptySession(previous).catch(() => { /* Retried on next service startup. */ })
    }
  }, [sessionId])
  const recording = useRecordingSocket(sessionId)
  const recordingBusy = useRef(false)
  recordingBusy.current = ['RECORDING', 'PAUSED'].includes(recording.captureState) || recording.saveState === 'saving'
  const changingSession = useRef(false)
  const [session, setSession] = useState<SessionDetail | null>(null)
  const [versions, setVersions] = useState<AudioVersion[]>([])
  const [roles, setRoles] = useState<RoleAssignment[]>([])
  const [loadError, setLoadError] = useState<string | null>(null)
  const importing = false
  const importQueue = useRef<Promise<unknown>>(Promise.resolve())
  const [importTasks, setImportTasks] = useState<{id: string; name: string; status: 'queued' | 'processing' | 'done' | 'failed'; sessionId?: string; error?: string}[]>([])
  const importsActive = importTasks.some(task => task.status === 'queued' || task.status === 'processing')
  useEffect(() => {
    if (!importsActive) return
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = '' }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [importsActive])
  const [lastProjectId, setLastProjectId] = useState(readLastProject)

  const rememberProject = useCallback((id: string) => {
    setLastProjectId(id)
    try {
      localStorage.setItem(LAST_PROJECT_KEY, id)
    } catch {
      // Private browsing or storage disabled — the project name still gets used for this session.
    }
  }, [])

  const sessionLoadRef = useRef(0)

  const closeRecorder = async () => {
    setRecorderOpen(false)
    if (!sessionId || recording.saveState === 'partial') return
    const closingId = sessionId
    try {
      const result = await api.discardEmptySession(closingId)
      if (result.discarded && selectedSession.current === closingId) {
        sessionLoadRef.current += 1
        setSessionId(null); setSession(null); setVersions([]); setRoles([]); setLoadError(null)
      }
    } catch { /* Empty placeholders stay hidden and are cleaned on service startup. */ }
  }

  const refreshSession = useCallback(async () => {
    if (!sessionId) return
    const revision = ++sessionLoadRef.current
    try {
      const [s, v, r] = await Promise.all([
        api.getSession(sessionId),
        api.getVersions(sessionId),
        api.getRoles(sessionId),
      ])
      if (revision !== sessionLoadRef.current) return
      setSession(s)
      setVersions(v)
      setRoles(r)
      setLoadError(null)
    } catch (e) {
      if (revision !== sessionLoadRef.current) return
      setLoadError(e instanceof Error ? e.message : '加载会话失败')
    }
  }, [sessionId])

  useEffect(() => {
    void refreshSession()
    return () => { sessionLoadRef.current += 1 }
  }, [refreshSession])

  const handleSelectSession = useCallback(async (id: string, targetRoute: RouteKey, openResults = false) => {
    if (changingSession.current) return
    changingSession.current = true
    setTransition('正在打开素材…'); setLoadError(null)
    try {
      if (id !== sessionId && (recording.captureState === 'RECORDING' || recording.captureState === 'PAUSED' || recording.saveState === 'saving')) await recording.stop()
      if (id !== sessionId) {
        sessionLoadRef.current += 1
        setSession(null); setVersions([]); setRoles([]); setLoadError(null)
      }
      setSessionId(id); setShowResults(openResults)
      if (targetRoute === 'record') {setRecorderOpen(true);setRoute('sessions')}
      else {setRecorderOpen(false);setRoute(targetRoute)}
    } catch (e) { setLoadError(e instanceof Error ? e.message : '打开素材失败，请重试。') }
    finally { changingSession.current = false; setTransition('') }
  }, [sessionId, recording])

  const handleCreateSession = useCallback(async (projectId?: string) => {
    if (changingSession.current) return
    changingSession.current = true
    setTransition('正在新建录音…'); setLoadError(null)
    try {
      if (recording.captureState === 'RECORDING' || recording.captureState === 'PAUSED' || recording.saveState === 'saving') await recording.stop()
      const project = (projectId ?? lastProjectId).trim() || 'proj_default'
      rememberProject(project)
      const created = await api.createSession({ title: '未命名录制', captureMode: 'live', projectId: project })
      sessionLoadRef.current += 1
      setSessionId(created.id); setSession(created); setVersions([]); setRoles([])
      setShowResults(false); setRecorderOpen(true); setRoute('sessions')
    } catch (e) { setLoadError(e instanceof Error ? e.message : '新建录音失败，请重试。') }
    finally { changingSession.current = false; setTransition('') }
  }, [lastProjectId, rememberProject, recording])

  const handleImportAudio = useCallback((file: File, projectId?: string, openWhenReady = true) => {
    const selectionAtStart = selectedSession.current
    const openInWorkspace = openWhenReady && currentRoute.current === 'sessions'
    const id = crypto.randomUUID()
    const project = (projectId ?? lastProjectId).trim() || 'proj_default'
    rememberProject(project)
    setImportTasks(old => [...old.filter(task => task.status === 'queued' || task.status === 'processing' || old.indexOf(task) >= old.length - 8), {id, name: file.name, status: 'queued'}])
    const update = (patch: Partial<(typeof importTasks)[number]>) => setImportTasks(old => old.map(task => task.id === id ? {...task, ...patch} : task))
    const run = async () => {
      update({status:'processing'})
      try {
        const created = await api.createSession({title:file.name,captureMode:'batch',projectId:project})
        update({sessionId:created.id})
        const finalized = await api.importAudio(created.id,file)
        if (finalized.liveAnalysisStatus !== 'FINALIZED') throw Error('素材分析失败，请打开文件查看详情。')
        update({status:'done'})
        if (openInWorkspace && !recordingBusy.current && currentRoute.current === 'sessions' && selectedSession.current === selectionAtStart) await handleSelectSession(created.id, 'review')
        return created.id
      } catch (error) { update({status:'failed',error:error instanceof Error ? error.message : '导入失败'}); return null }
    }
    // Serial import analysis limits memory; adding files and editing other sessions remain available.
    const task = importQueue.current.then(run, run)
    importQueue.current = task
    return task
  }, [lastProjectId, rememberProject, handleSelectSession])

  const handleCreateVoice = async (projectId = lastProjectId) => {
    if (changingSession.current) return
    changingSession.current = true
    setTransition('正在新建配音…'); setLoadError(null)
    try {
      if (recording.captureState === 'RECORDING' || recording.captureState === 'PAUSED' || recording.saveState === 'saving') await recording.stop()
      rememberProject(projectId)
      const created = await api.createSession({ title: '文稿配音', captureMode: 'script', projectId })
      sessionLoadRef.current += 1
      setSessionId(created.id); setSession(created); setVersions([]); setRoles([]); setLoadError(null)
      setShowResults(false); setRecorderOpen(false); setRoute('voices')
    } catch (e) { setLoadError(e instanceof Error ? e.message : '文稿会话创建失败') }
    finally { changingSession.current = false; setTransition('') }
  }
  const handleEditVoice = async (job: VoiceJob) => {
    if (!job.resultVersionId) return
    const originRoute = currentRoute.current
    const blob = await api.voiceAudio(job.sessionId, job.resultVersionId)
    const importedId = await handleImportAudio(new File([blob], `配音-${job.id}.wav`, { type: 'audio/wav' }), session?.projectId, false)
    if (!importedId) throw Error('导入剪辑失败，请重试。')
    if (selectedSession.current === job.sessionId && currentRoute.current === originRoute) await handleSelectSession(importedId, 'review')
  }

  useEffect(() => {
    if (recording.stage?.stage === 'capture' || recording.stage?.stage === 'finalized') void refreshSession()
  }, [recording.stage, refreshSession])

  return (
    <div className="viewport-host" data-vp="desktop" data-native={window.__CLEANCUT_MOBILE__ ? 'true' : undefined}>
      <AppShell
        route={route}
        sessionId={sessionId}
        onNavigate={setRoute}
        strip={route === 'enhance' || route === 'record' ? <details className="technical-info"><summary>{uiText('音频版本信息')}</summary><TimebaseStrip versions={versions} roles={roles} /></details> : null}
      >
        {transition && <p className="status-banner" role="status">{uiText(transition)}</p>}
        {loadError && <div className="action-alert action-alert--error" role="alert">{uiText(loadError)}{sessionId && !session && <button className="btn" onClick={() => void refreshSession()}>{uiText('重试读取')}</button>}<button className="btn btn--link" onClick={() => setLoadError(null)}>{uiText('关闭提示')}</button></div>}
        {importTasks.length > 0 && <details className="import-queue card" open={importsActive || undefined}><summary>{uiText("导入任务 ·")}{importTasks.filter(task => task.status === 'queued' || task.status === 'processing').length}{uiText("项进行中 / 排队中")}</summary><p className="card__hint">{uiText("可以继续添加文件或编辑其他素材。为控制内存，按顺序导入分析；请保持此网页打开。")}</p>{importTasks.map(task => <div className="import-queue__row" key={task.id}><span>{task.name}</span><span>{uiLabel(({queued:'等待处理',processing:'正在导入分析',done:'导入完成 · 待剪辑',failed:'处理失败'})[task.status])}</span>{task.error && <small role="alert">{uiLabel(task.error)}</small>}{task.sessionId && <button className="btn" onClick={() => void handleSelectSession(task.sessionId!, 'review')}>{uiText("打开素材")}</button>}</div>)}</details>}
        {sessionId && route !== 'sessions' && route !== 'settings' && route !== 'voices' && <nav className="session-navigation" aria-label={uiText("素材步骤导航")}><button className="btn" onClick={() => setRoute('sessions')}>{uiText("← 工作台 / 文件列表")}</button><strong>{session?.title || uiText("正在加载素材…")}</strong></nav>}
        {route !== 'record' && !(route === 'sessions' && recorderOpen) && (recording.captureState === 'RECORDING' || recording.captureState === 'PAUSED' || recording.saveState === 'saving' || recording.saveState === 'partial') && <div className="status-banner" role="status">
          {recording.saveState === 'partial' ? uiText("录音保存未完全确认，请返回录制页下载本地备份。") : recording.saveState === 'saving' ? uiText("正在保存录音…") : recording.captureState === 'PAUSED' ? uiText("录音已暂停") : uiText("录音仍在进行")}
          <button className="btn" onClick={() => {setRecorderOpen(true);setRoute('sessions')}}>{uiText("返回录制")}</button>
          <button className="btn" disabled={recording.saveState === 'saving' || recording.saveState === 'partial'} onClick={() => void recording.stop()}>{uiText("停止并保存")}</button>
        </div>}
        <ErrorBoundary resetKey={`${route}:${sessionId ?? ''}`}>
        {route === 'record' &&
          (sessionId ? (
            session?.captureMode === 'batch' || session?.captureMode === 'script' ? (
              <ImportedSessionHasNoRecordPage onGoToReview={() => setRoute('review')} />
            ) : (
              <RecordPage recording={recording} key={sessionId} sessionId={sessionId} session={session} onSessionChange={refreshSession} onContinue={() => setRoute('review')} />
            )
          ) : (
            <NoSession onCreate={handleCreateSession} onImportAudio={handleImportAudio} importing={importing} />
          ))}
        {route === 'enhance' &&
          (sessionId ? (
            <EnhancePage key={sessionId} sessionId={sessionId} versions={versions} roles={roles} onDataChange={refreshSession} onContinue={() => setRoute('review')} />
          ) : (
            <NoSession onCreate={handleCreateSession} onImportAudio={handleImportAudio} importing={importing} />
          ))}
        {route === 'review' &&
          (sessionId ? (
            <ReviewPage key={sessionId} initialStep={showResults ? 'export' : 'edit'} sessionId={sessionId} onDataChange={refreshSession} onEnhance={() => setRoute('enhance')} versions={versions} roles={roles} />
          ) : (
            <NoSession onCreate={handleCreateSession} onImportAudio={handleImportAudio} importing={importing} />
          ))}
        {route === 'voices' && (sessionId && !session ? <p role="status">{uiText('正在打开配音项目…')}</p> : <VoiceStudioPage key={sessionId ?? 'new-voice'} sessionId={session?.captureMode === 'script' ? sessionId : null} sessionTitle={session?.title} onCreate={handleCreateVoice} onClose={() => setRoute('sessions')} showResults={showResults} onEditCandidate={handleEditVoice} />)}
        {route === 'settings' && <SettingsPage />}
        {route === 'sessions' && (
          <SessionsPage
            onCreateVoice={handleCreateVoice}
            onDeleted={id => {
              setImportTasks(tasks => tasks.filter(task => task.sessionId !== id))
              if (selectedSession.current !== id) return
              sessionLoadRef.current += 1
              setSessionId(null); setSession(null); setVersions([]); setRoles([])
              setRecorderOpen(false); setLoadError(null)
            }}
            onSelectSession={handleSelectSession}
            onCreateSession={handleCreateSession}
            onImportAudio={handleImportAudio}
            importing={importing}
            defaultProjectId={lastProjectId}
            recorder={recorderOpen && sessionId && session?.captureMode === 'live' ? <section className="home-recorder" aria-label={uiText("当前录制")}><div className="home-recorder-heading"><strong>{uiText("当前录制 ·")}{session.title}</strong><button className="btn btn--link" disabled={recording.captureState === 'RECORDING' || recording.captureState === 'PAUSED' || recording.saveState === 'saving'} onClick={() => void closeRecorder()}>{uiText("收起录制区")}</button></div><RecordPage recording={recording} key={sessionId} sessionId={sessionId} session={session} onSessionChange={refreshSession} onContinue={() => {setRecorderOpen(false);setRoute('review')}} /></section> : null}
          />
        )}
        </ErrorBoundary>
      </AppShell>


    </div>
  )
}

/** 导入音频的会话没有实时录制阶段——直接说明原因并给一条出路，而不是默默显示一个用不上的录制界面。 */
function ImportedSessionHasNoRecordPage({ onGoToReview }: { onGoToReview: () => void }) {
  useLocale()
  return (
    <div className="card" style={{ textAlign: 'center', padding: 32 }}>
      <p style={{ marginBottom: 'var(--sp-4)' }}>{uiText("音频已导入，可以直接转写和剪辑。需要改善噪声时，再选择音频增强。")}</p>
      <button className="btn btn--primary" onClick={onGoToReview}>{uiText("进入剪辑")}</button>
    </div>
  )
}

function NoSession({
  onCreate,
  onImportAudio,
  importing,
}: {
  onCreate: (projectId?: string) => void
  onImportAudio: (file: File, projectId?: string) => void
  importing: boolean
}) {
  useLocale()
  return (
    <div className="card" style={{ textAlign: 'center', padding: 32 }}>
      <p style={{ marginBottom: 'var(--sp-4)' }}>{uiText("还没有选中的会话。")}</p>
      <div style={{ display: 'flex', gap: 8, justifyContent: 'center' }}>
        <button className="btn btn--primary" onClick={() => onCreate()}>{uiText("开始新录制")}</button>
        <ImportAudioButton onImport={onImportAudio} busy={importing} />
      </div>
    </div>
  )
}
