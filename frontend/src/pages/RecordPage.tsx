import { uiText, useLocale } from "../lib/i18n"
import { useMemo } from 'react'
import { Card, Chip, KV, Stat } from '../components/Bits'
import { GuardBanner } from '../components/GuardBanner'
import { LevelMeter } from '../components/LevelMeter'
import { WaveformRibbon } from '../components/WaveformRibbon'
import { envelope as mockEnvelope } from '../mock/data'
import { readBackup } from '../lib/recordingBackup'
import { dur, tc } from '../lib/format'
import type { useRecordingSocket } from '../lib/useRecordingSocket'
import type { SessionDetail } from '../lib/api'

const FALLBACK_WAVE = mockEnvelope(190)

export function RecordPage({
  sessionId,
  session,
  onSessionChange,
  onContinue,
  recording,
}: {
  sessionId: string
  session: SessionDetail | null
  onSessionChange: () => void
  onContinue: () => void
  recording: ReturnType<typeof useRecordingSocket>
}) {
  useLocale()
  const {
    captureState,
    saveState,
    connError,
    rmsDbfs,
    peakDbfs,
    committedDurationMs,
    liveEnvelope,
    qualityEvents,
    start,
    pause,
    resume,
    stop,
  } = recording

  const warning = qualityEvents.find((e) => e.severity === 'warning')
  const notices = qualityEvents.filter((e) => e.severity === 'notice')
  const cp = session?.captureProcessing

  const downloadBackup = async () => {
    try {
      const blob = await readBackup(sessionId)
      if (!blob) { window.alert(uiText('没有待恢复的本地备份。正常保存后备份会自动清理。')); return }
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url; link.download = `recording-backup-${sessionId}.${blob.type.includes('mp4') ? 'mp4' : blob.type.includes('ogg') ? 'ogg' : 'webm'}`
      link.click(); window.setTimeout(() => URL.revokeObjectURL(url), 1000)
    } catch { window.alert(uiText('无法读取浏览器备份。')) }
  }
  const handleStop = async () => {
    await stop()
    onSessionChange()
  }

  const stateLabel = useMemo(() => {
    switch (captureState) {
      case 'RECORDING':
        return { text: '● 录制中', tone: 'provisional' as const }
      case 'PAUSED':
        return { text: '已暂停', tone: undefined }
      case 'STOPPED':
        return { text: '已停止', tone: 'committed' as const }
      default:
        return { text: '未开始', tone: undefined }
    }
  }, [captureState])

  return (
    <>
      <div className="page-head">
        <div>
          <div className="eyebrow">{uiText("01 · 录制")}</div>
          <h1>{uiText("语音录制")}</h1>
          <p>{uiText("录制过程中检测音量、削波和突发噪声。保存后自动尝试本机转写；录制中暂不识别文字或口误。")}</p>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <Chip tone={stateLabel.tone}>{uiText(stateLabel.text)}</Chip>
        </div>
      </div>

      {saveState !== 'idle' && <p role="status">{saveState === 'saving' ? uiText("保存中：正在等待服务端确认全部录音…") : saveState === 'saved' ? uiText("录音已保存，正在准备转写与剪辑。") : uiText("连接异常或保存未确认，请下载本地备份核对。")}</p>}
      {(captureState === 'STOPPED' || session?.captureStatus === 'STOPPED') && (
        <Card title={uiText("录音已结束")} hint={uiText("下一步转写文字、选择需要删除的内容，再试听导出。降噪可按需使用。")}>
          <button className="btn btn--primary" onClick={onContinue}>{uiText("下一步：转写与剪辑")}</button>
        </Card>
      )}
      {connError && (
        <div className="card" style={{ marginBottom: 'var(--sp-4)', color: 'var(--sig-danger)' }}>
          {uiText(connError)}
        </div>
      )}

      {warning && (
        <div style={{ marginBottom: 'var(--sp-4)' }}>
          <GuardBanner event={warning} />
        </div>
      )}

      <div style={{ marginBottom: 'var(--sp-4)' }}>
        <WaveformRibbon
          title={uiText("录制波形")}
          hint={
            liveEnvelope.length > 0
              ? uiText("波形柱来自实时电平采样（每 2.5 秒一根），不是装饰曲线")
              : uiText("尚未开始录制，下方为占位曲线")
          }
          envelope={liveEnvelope.length > 0 ? liveEnvelope : FALLBACK_WAVE}
          durationMs={Math.max(committedDurationMs, 1000)}
          committedMs={committedDurationMs}
          playheadMs={committedDurationMs}
        />
      </div>

      <div className="grid grid--main" style={{ marginBottom: 'var(--sp-4)' }}>
        <Card
          title={uiText("录制控制")}
          action={<span className="mono" style={{ color: 'var(--text-faint)' }}>{tc(committedDurationMs)}</span>}
        >
          <div className="grid grid--3" style={{ marginBottom: 'var(--sp-4)' }}>
            <Stat k={uiText("已录")} v={dur(committedDurationMs)} />
            <Stat k={uiText("已确认")} v={dur(committedDurationMs)} />
            <Stat k={uiText("质量提醒")} v={String(qualityEvents.length)} note={warning ? uiText("含严重警告") : undefined} />
          </div>

          <div style={{ marginBottom: 'var(--sp-4)' }}>
            <LevelMeter rmsDbfs={rmsDbfs} peakDbfs={peakDbfs} />
          </div>

          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {captureState === 'IDLE' && (
              <button className="btn btn--primary" onClick={start}>{uiText("开始录制")}</button>
            )}
            {captureState === 'RECORDING' && (
              <>
                <button className="btn" onClick={pause}>{uiText("暂停")}</button>
                <button className="btn btn--primary" onClick={handleStop}>{uiText("停止并保存")}</button>
              </>
            )}
            {captureState === 'PAUSED' && (
              <>
                <button className="btn btn--primary" onClick={resume}>{uiText("继续")}</button>
                <button className="btn" onClick={handleStop}>{uiText("停止并保存")}</button>
              </>
            )}
            {captureState === 'STOPPED' && <Chip tone="committed">{uiText("已停止，可前往「复核」页")}</Chip>}
          </div>
          <p className="card__hint" style={{ marginTop: 'var(--sp-3)', marginBottom: 0 }}>{uiText("停止后会完成最后一片上传并分析录音，质量报告就绪后可在「增强」页触发降噪。")}</p>
        </Card>

        <Card title={uiText("输入设备")} hint={uiText("开始录制后读取浏览器报告的设备设置；未提供的处理状态显示为未知。")}>
          {session ? (
            <>
              <KV k={uiText("采样率")} v={session.captureStatus === 'IDLE' ? uiText("尚未读取") : uiText("{0} kHz · {1} 声道", [session.actualSampleRate / 1000, session.channelCount])} />
              <KV k={uiText("编码")} v={session.captureStatus === 'IDLE' ? uiText("尚未读取") : session.mimeType} />
              {cp && (
                <>
                  <KV k={uiText("回声消除")} v={cp.echoCancellationActual === 'true' ? uiText("开") : cp.echoCancellationActual === 'false' ? uiText("关") : uiText("未知（未录制）")} />
                  <KV k={uiText("噪声抑制")} v={cp.noiseSuppressionActual === 'true' ? uiText("开") : cp.noiseSuppressionActual === 'false' ? uiText("关") : uiText("未知（未录制）")} />
                  <KV k={uiText("自动增益")} v={cp.autoGainControlActual === 'true' ? uiText("开") : cp.autoGainControlActual === 'false' ? uiText("关") : uiText("未知（未录制）")} />
                </>
              )}
            </>
          ) : (
            <p className="card__hint">{uiText("会话信息加载中…")}</p>
          )}
        </Card>
      </div>

      <button className="btn btn--link" disabled={captureState === 'RECORDING' || captureState === 'PAUSED' || saveState === 'saving'} onClick={() => void downloadBackup()}>{uiText("下载未完成录音的本地备份")}</button>
      <Card title={uiText("守卫提醒")} hint={uiText("提醒不打断录制，你可以忽略它们继续说。")}>
        <div style={{ display: 'grid', gap: 8 }}>
          {notices.length === 0 && <p className="card__hint">{uiText("暂无提醒。")}</p>}
          {notices.map((e) => (
            <GuardBanner key={e.id} event={e} />
          ))}
        </div>
      </Card>
    </>
  )
}
