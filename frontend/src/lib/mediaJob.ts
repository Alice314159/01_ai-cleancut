import { api } from './api'
import { pollDelay } from './pollDelay'
import type { MediaJob } from '../types/api'

const wait = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms) })

/**
 * 跟踪一个生成成片或导出 MP4 的任务，直到它完成、失败或被取消。
 * 每次拿到新进度都会调用 onUpdate；失败时抛出带后端说明的错误。
 */
export async function followMediaJob(sessionId: string, first: MediaJob, onUpdate: (job: MediaJob) => void, intervalMs = 400): Promise<MediaJob> {
  let job = first
  onUpdate(job)
  let misses = 0
  while (job.status === 'RUNNING') {
    await wait(pollDelay(intervalMs))
    try {
      job = await api.getMediaJob(sessionId, job.id)
      misses = 0
    } catch (error) {
      // 偶尔一次网络抖动不算失败；连续失败才放弃。
      misses += 1
      if (misses >= 5) throw error
      continue
    }
    onUpdate(job)
  }
  if (job.status === 'FAILED') throw new Error(job.message || '处理失败，请重试')
  return job
}

/** 进度百分比，0 到 100 的整数；正在进行的任务最多显示 99。 */
export function jobPercent(job: MediaJob | null): number {
  if (!job) return 0
  if (job.status === 'COMPLETED') return 100
  return Math.min(99, Math.max(0, Math.floor(job.progress * 100)))
}

/** 让浏览器下载一个地址，不离开当前页面。 */
export function startDownload(url: string) {
  const link = document.createElement('a')
  link.href = url
  link.rel = 'noopener'
  document.body.appendChild(link)
  link.click()
  link.remove()
}
