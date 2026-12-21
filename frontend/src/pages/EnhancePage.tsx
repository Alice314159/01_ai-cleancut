import { uiLabel, uiText, useLocale } from "../lib/i18n"
import { AudioComparison } from '../components/AudioComparison'
import { useEffect, useState } from 'react'
import { Card, Chip, KV } from '../components/Bits'
import { WarningList } from '../components/WarningList'
import { CONTENT_TYPE_LABEL, GRADE_LABEL, db } from '../lib/format'
import { api } from '../lib/api'
import type { AudioQualityReport, AudioVersion, EnhancementJob, RoleAssignment } from '../types/api'
import { pollDelay } from '../lib/pollDelay'

const MODES: { key: 'auto' | 'conservative' | 'aggressive'; label: string; note: string }[] = [
  { key: 'conservative', label: '轻度', note: '保守，优先自然度' },
  { key: 'auto', label: '均衡', note: '一般室内口播' },
  { key: 'aggressive', label: '较强', note: '噪声明显时，可能损失高频' },
]

export function EnhancePage({
  sessionId,
  versions,
  roles,
  onDataChange,
  onContinue,
}: {
  sessionId: string
  versions: AudioVersion[]
  roles: RoleAssignment[]
  onDataChange: () => void
  onContinue: () => void
}) {
  useLocale()
  const [quality, setQuality] = useState<AudioQualityReport | null>(null)
  const [job, setJob] = useState<EnhancementJob | null>(null)
  const [mode, setMode] = useState<'auto' | 'conservative' | 'aggressive'>('auto')
  const [triggering, setTriggering] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [qualityPending, setQualityPending] = useState(true)
  const [retry, setRetry] = useState(0)

  useEffect(() => {
    let cancelled = false
    let timer: number | undefined
    setQuality(null)
    setJob(null)
    setQualityPending(true)
    setError(null)
    void api.getLatestEnhancement(sessionId).then((latest) => {
      if (!cancelled) setJob(latest)
    }).catch((e) => { if (!cancelled) setError(e.message) })
    const load = async () => {
      try {
        const [report, session] = await Promise.all([api.getQuality(sessionId), api.getSession(sessionId)])
        if (cancelled) return
        setQuality(report)
        if (report) {
          setQualityPending(false)
          onDataChange()
        } else if (session.liveAnalysisStatus === 'FAILED') {
          setQualityPending(false)
          setError('音频分析失败，无法生成质量报告。请重新录制或重新导入音频。')
        } else if (session.captureStatus !== 'IDLE' && session.liveAnalysisStatus !== 'FINALIZED') {
          timer = window.setTimeout(load, pollDelay(800))
        } else {
          setQualityPending(false)
        }
      } catch (e) {
        if (!cancelled) {
          setQualityPending(false)
          setError(e instanceof Error ? e.message : '加载失败')
        }
      }
    }
    void load()
    return () => { cancelled = true; window.clearTimeout(timer) }
  }, [sessionId, onDataChange, retry])

  const jobId = job?.id
  const jobStatus = job?.status
  useEffect(() => {
    if (!jobId || !jobStatus || !['QUEUED', 'PROCESSING', 'QUALITY_CHECKING'].includes(jobStatus)) return
    let cancelled = false
    let timer: number | undefined
    const poll = async () => {
      try {
        const latest = await api.getEnhancement(sessionId, jobId)
        if (cancelled) return
        setJob(latest)
        setError(null)
        if (!['QUEUED', 'PROCESSING', 'QUALITY_CHECKING'].includes(latest.status)) {
          onDataChange()
          return
        }
      } catch (e) {
        if (cancelled) return
        setError(e instanceof Error ? e.message : '进度查询失败，正在重试')
      }
      if (!cancelled) timer = window.setTimeout(poll, pollDelay(800))
    }
    timer = window.setTimeout(poll, 800)
    return () => { cancelled = true; window.clearTimeout(timer) }
  }, [jobId, jobStatus, sessionId, onDataChange])

  const handleTrigger = async () => {
    setTriggering(true)
    setError(null)
    try {
      const created = await api.triggerEnhancement(sessionId, mode)
      setJob(created)
    } catch (e) {
      setError(e instanceof Error ? e.message : '无法启动增强')
    } finally {
      setTriggering(false)
    }
  }

  const pageHead = (
    <div className="page-head">
      <div>
        <div className="eyebrow">{uiText("可选 · 音质优化")}</div>
        <h1>{uiText("降噪与试听")}</h1>
        <p>{uiText("选择降噪强度，试听前后差异，满意后继续剪辑。原始素材保留。")}</p>
      </div>
    </div>
  )

  if (!quality) {
    return (
      <>
        {pageHead}
        <div className="card">
          <p className="card__hint" role="status">
            {uiLabel(error ?? (qualityPending ? '录音分析中，完成后会自动显示质量报告…' : '还没有质量报告，请先完成一次录制。'))}
          </p>
          {uiLabel(error && <button className="btn" onClick={() => setRetry((value) => value + 1)}>{uiText("重新加载")}</button>)}
        </div>
      </>
    )
  }

  const gradeTone =
    quality.qualityGrade === 'EXCELLENT' || quality.qualityGrade === 'GOOD'
      ? 'ok'
      : quality.qualityGrade === 'FAIR'
        ? 'warn'
        : 'bad'

  const failed = job?.voiceProtection.filter((m) => !m.pass) ?? []
  const chainChanged = job ? job.actualChain.join('>') !== job.requestedChain.join('>') : false
  const jobRunning = job && ['QUEUED', 'PROCESSING', 'QUALITY_CHECKING', 'FALLING_BACK'].includes(job.status)

  const metrics = [
    ['估算信噪比', quality.estimatedSnrDb.toFixed(1), 'dB'],
    ['综合响度', quality.integratedLufs.toFixed(1), 'LUFS'],
    ['噪声底', quality.noiseFloorDbfs.toFixed(1), 'dBFS'],
    ['真峰值', quality.truePeakDbtp.toFixed(1), 'dBTP'],
    ['削波比例', (quality.clippingRatio * 100).toFixed(2), '%'],
    ['人声占比', (quality.speechCoverage * 100).toFixed(0), '%'],
    ['电流声概率', quality.humProbability.toFixed(2), ''],
    ['混响评分', quality.reverbScore.toFixed(2), ''],
  ]
  const statusLabels: Record<string, string> = {
    QUEUED: '等待增强', PROCESSING: '正在降噪', QUALITY_CHECKING: '检查人声保护',
    FALLING_BACK: '正在回退', COMPLETED: '增强完成', COMPLETED_WITH_FALLBACK: '已保留此前输出', FAILED: '增强失败',
  }
  const roleLabels: Record<string, string> = {
    TIMEBASE: '时间基准', ASR_SOURCE: '语音识别', REVIEW_SOURCE: '复核源',
    RENDER_SOURCE: '剪辑试听／渲染', EXPORT_SOURCE: '导出', REFERENCE_SOURCE: '参考',
  }

  return (
    <div className="enhance-page">
      {pageHead}
      {(error || job?.errorMessage) && <div className="status-banner status-banner--warning" role="alert">{uiLabel(error || job?.errorMessage)}</div>}
      <div className="enhance-summary-strip"><span>{uiText("原音音质")}<Chip tone={gradeTone === 'ok' ? 'committed' : gradeTone === 'warn' ? 'provisional' : 'danger'}>{uiLabel(GRADE_LABEL[quality.qualityGrade])}</Chip></span><span>{uiLabel(quality.gradeReason)}</span></div>
      <div className="enhance-workspace">


        <Card title={uiText("1 · 设置降噪")} hint={uiText("不确定时先选择均衡；较强降噪可能影响自然度。")}>
          <div className="denoise-modes" role="group" aria-label={uiText("降噪强度")}>
            {MODES.map((m) => <button key={m.key} aria-pressed={mode === m.key} disabled={triggering || !!jobRunning} onClick={() => setMode(m.key)}><strong>{uiLabel(m.label)}</strong><small>{uiLabel(m.note)}</small></button>)}
          </div>
          <p className="denoise-mode-note">{uiLabel(MODES.find((m) => m.key === mode)?.note)}</p>
          <button className="btn btn--primary denoise-start" onClick={handleTrigger} disabled={triggering || !!jobRunning}>
            {triggering ? uiText("正在启动…") : jobRunning ? uiText("处理中 {0}%", [Math.round((job?.progress ?? 0) * 100)]) : job ? uiText("按当前强度重新降噪") : uiText("开始降噪")}
          </button>
          {job && <div className="enhancement-status" role="status">
            <strong>{statusLabels[job.status] ?? job.status}</strong>
            <div className="enhancement-progress"><span>{jobRunning ? uiText("阶段进度 {0}%", [Math.round(job.progress * 100)]) : job.status === 'COMPLETED' ? uiText("处理完成 100%") : statusLabels[job.status] ?? job.status}</span><progress aria-label={uiText("降噪处理进度")} max={1} value={job.status === 'COMPLETED' ? 1 : job.progress} /><small>{job.status === 'QUEUED' ? uiText("等待本机处理资源") : jobRunning ? job.progress < .35 ? uiText("正在读取并解码原始素材") : job.progress < .7 ? uiText("正在处理音频噪声") : uiText("正在检查输出与人声保护") : job.errorMessage ?? uiText("可以试听原音与可用降噪结果。")}{jobRunning ? uiText(" · 按实际处理阶段更新，不是剩余时间估计。") : ''}</small></div>
            {!jobRunning && job.enhancementSuccess !== null && <span>{job.enhancementSuccess ? uiText("噪声下降 {0} dB · 人声保护通过", [db(job.noiseReductionDb)]) : failed.length ? uiText("人声保护未通过，输出保留此前版本。请试听核对。") : uiText("未生成可用增强结果，原音频保留。")}</span>}
          </div>}

        </Card>
        <div className="enhance-comparison-column">      {versions.find(version => version.versionType === 'original') && <AudioComparison key={`${sessionId}-${job?.resultVersionId ?? 'original'}`} sessionId={sessionId} beforeId={versions.find(version => version.versionType === 'original')!.id} afterId={job?.enhancementSuccess === true ? job.resultVersionId ?? undefined : undefined} />}
        </div>
      </div>
      <div className="enhance-next-step">          <div className="enhance-continue">
            <button className="btn btn--primary" onClick={onContinue} disabled={triggering || !!jobRunning}>{uiText("继续剪辑")}</button>
            <span>{uiText("降噪为可选步骤，音质满意可直接继续。")}</span>
          </div>
      </div>
      <details className="enhance-secondary"><summary>{uiText("音质分析与详细指标")}</summary>        <Card title={uiText("质量报告")} action={<Chip tone={gradeTone === 'ok' ? 'committed' : gradeTone === 'warn' ? 'provisional' : 'danger'}>{uiLabel(GRADE_LABEL[quality.qualityGrade])}</Chip>}
          hint={quality.gradeReason}>
          <dl className="quality-dashboard">
            {metrics.map(([label, value, unit]) => <div className="quality-metric" key={label}>
              <dt>{uiLabel(label)}</dt><dd>{value}<span>{unit}</span></dd>
            </div>)}
          </dl>
          <div className="quality-context">
            <span title={uiText("类型置信度 {0}", [quality.contentTypeConfidence.toFixed(2)])}>{uiText("素材类型")}<strong>{uiLabel(CONTENT_TYPE_LABEL[quality.contentType] ?? quality.contentType)}</strong></span>
            <span>{uiText("识别到的噪声")}<strong>{quality.noiseTypes.map(item => uiText(item)).join(', ') || uiText("无")}</strong></span>
          </div>
          <p className="card__hint quality-footnote">{uiText("以上为信号分析估算值，结合试听判断音质。")}</p>
        </Card>
      </details>

      {job && <div className="enhance-protection">
        <details className="protection-details">
          <summary><span>{uiText("人声保护与处理详情")}</span><span className={`protection-summary ${failed.length ? 'protection-summary--warning' : ''}`}>
            {jobRunning ? uiText("检查中") : job.voiceProtection.length ? uiText("{0} / {1} 项通过", [job.voiceProtection.length - failed.length, job.voiceProtection.length]) : uiText("暂无检查结果")}
          </span></summary>
          <p className="card__hint">{uiText("通过音色相似度、频谱质心偏移和动态范围检查后才会切换输出；指标为信号分析近似值。")}</p>
          {job.voiceProtection.map((m) => <KV key={m.key} k={`${m.pass ? '✓' : '!' } ${uiText(m.label)}${m.hard ? uiText(' · 硬约束') : ''}`}
            v={`${m.value}${m.unit ? ` ${m.unit}` : ''} / ${m.target}`} tone={m.pass ? 'ok' : 'bad'} />)}
          <KV k={uiText("请求处理链")} v={job.requestedChain.join(' → ') || '—'} />
          <KV k={uiText("实际处理链")} v={job.actualChain.join(' → ') || '—'} tone={chainChanged ? 'warn' : undefined} />
          <KV k={uiText("任务状态")} v={job.status} />
        </details>
        {job.warnings.length > 0 && <div className="status-banner status-banner--warning"><WarningList warnings={job.warnings} /></div>}
      </div>}



      <details className="enhance-secondary"><summary>{uiText("历史音频版本（")}{versions.length}）</summary><Card title={uiText("音频版本")} hint={uiText("高亮行为当前剪辑试听／渲染使用的版本；角色标签说明各版本的用途。")}>
        <div className="audio-versions">
          <table className="table audio-version-table">
            <thead><tr><th>{uiText("版本与用途")}</th><th>{uiText("试听对比")}</th><th>{uiText("音频信息")}</th></tr></thead>
            <tbody>
              {versions.length === 0 && <tr><td colSpan={3}>{uiText("还没有音频版本。")}</td></tr>}
              {versions.map((v) => {
                const rs = roles.filter((r) => r.audioVersionId === v.id)
                const current = rs.some((r) => r.role === 'RENDER_SOURCE')
                return <tr key={v.id} className={current ? 'audio-version--active' : undefined}>
                  <td data-label="版本与用途">
                    <div className="audio-version-name"><strong>{uiLabel(v.label)}</strong>{current && <span className="audio-current-badge">{uiText("当前剪辑源")}</span>}</div>
                    <div className="audio-version-roles">{rs.map((r) => <span key={r.role} title={r.role}>{roleLabels[r.role] ?? r.role}</span>)}{!rs.length && <span>{uiText("历史／独立片段")}</span>}</div>
                  </td>
                  <td data-label="试听对比"><audio aria-label={uiText("试听 {0} {1}", [v.label, v.id])} controls preload="metadata" src={api.audioUrl(sessionId, v.id)} onPlay={(event) => {
                    const currentAudio = event.currentTarget
                    document.querySelectorAll<HTMLMediaElement>('audio,video').forEach((audio) => { if (audio !== currentAudio) audio.pause() })
                  }} /></td>
                  <td data-label="音频信息"><span className="mono">{v.sampleRate / 1000} kHz · {(v.durationMs / 1000).toFixed(1)}{uiText("秒")}</span>
                    <details className="audio-version-details"><summary>{uiText("技术详情")}</summary><div>
                      <span>{uiText("类型：")}{v.versionType}</span><span>{uiText("延迟：")}{v.latencyMs} ms</span>
                      <span>{uiText("引擎：")}{v.engine} {v.engineVersion !== '—' ? v.engineVersion : ''}</span>
                      <span>{v.determinism === 'deterministic' ? uiText("可重建") : v.determinism === 'version_stable' ? uiText("同版本内一致") : uiText("不可复现")}</span>
                    </div></details>
                  </td>
                </tr>
              })}
            </tbody>
          </table>
        </div>
      </Card></details>
    </div>
  )
}
