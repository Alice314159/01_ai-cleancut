import { afterEach, describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { api } from './api'
import { followMediaJob, jobPercent } from './mediaJob'
import { MediaJobProgress } from '../components/MediaJobProgress'
import type { MediaJob } from '../types/api'

const job = (patch: Partial<MediaJob> = {}): MediaJob => ({ id: 'media_1', kind: 'render', status: 'RUNNING', progress: 0, message: null, versionId: null, fileReady: false, ...patch })

afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers() })

describe('jobPercent', () => {
  it('never shows 100 before the job has finished', () => {
    expect(jobPercent(null)).toBe(0)
    expect(jobPercent(job({ progress: 0.426 }))).toBe(42)
    expect(jobPercent(job({ progress: 1 }))).toBe(99)
    expect(jobPercent(job({ status: 'COMPLETED', progress: 1 }))).toBe(100)
  })
})

describe('followMediaJob', () => {
  it('reports each update until the job completes', async () => {
    vi.useFakeTimers()
    const replies = [job({ progress: 0.5 }), job({ status: 'COMPLETED', progress: 1, versionId: 'av_1' })]
    vi.spyOn(api, 'getMediaJob').mockImplementation(async () => replies.shift()!)
    const seen: number[] = []
    const done = followMediaJob('s1', job(), (j) => seen.push(j.progress), 10)
    await vi.runAllTimersAsync()
    await expect(done).resolves.toMatchObject({ status: 'COMPLETED', versionId: 'av_1' })
    expect(seen).toEqual([0, 0.5, 1])
  })

  it('resolves a cancelled job and rejects a failed one with its message', async () => {
    vi.useFakeTimers()
    vi.spyOn(api, 'getMediaJob').mockResolvedValueOnce(job({ status: 'CANCELLED', message: '已取消' }))
    const cancelled = followMediaJob('s1', job(), () => {}, 10)
    await vi.runAllTimersAsync()
    await expect(cancelled).resolves.toMatchObject({ status: 'CANCELLED' })
    vi.spyOn(api, 'getMediaJob').mockResolvedValueOnce(job({ status: 'FAILED', message: '视频渲染失败' }))
    const failed = followMediaJob('s1', job(), () => {}, 10)
    const assertion = expect(failed).rejects.toThrow('视频渲染失败')
    await vi.runAllTimersAsync()
    await assertion
  })

  it('rides out a brief network error', async () => {
    vi.useFakeTimers()
    vi.spyOn(api, 'getMediaJob').mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(job({ status: 'COMPLETED', progress: 1 }))
    const done = followMediaJob('s1', job(), () => {}, 10)
    await vi.runAllTimersAsync()
    await expect(done).resolves.toMatchObject({ status: 'COMPLETED' })
  })
})

describe('MediaJobProgress', () => {
  it('shows the percentage and a cancel button', () => {
    const html = renderToStaticMarkup(<MediaJobProgress label="正在生成剪辑音频" job={job({ progress: 0.3 })} cancelling={false} onCancel={() => {}} />)
    expect(html).toContain('30%')
    expect(html).toContain('value="30"')
    expect(html).toContain('取消')
    expect(html).not.toContain('disabled')
  })

  it('disables cancel while cancelling and before the job starts', () => {
    expect(renderToStaticMarkup(<MediaJobProgress label="x" job={job()} cancelling onCancel={() => {}} />)).toContain('正在取消')
    expect(renderToStaticMarkup(<MediaJobProgress label="x" job={null} cancelling={false} onCancel={() => {}} />)).toContain('disabled')
  })
})
