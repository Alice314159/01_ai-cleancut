import { describe, expect, it, vi } from 'vitest'
import { DraftConflictError, DraftSaver } from './draftSaver'

const snapshot = (value: string) => ({signature: value, value})
function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: Error) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return {promise, resolve, reject}
}

describe('draft persistence', () => {
  it('does not acknowledge newer edits when an older save finishes', async () => {
    const first = deferred<number>(), second = deferred<number>()
    const submit = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    const saver = new DraftSaver(1, snapshot('original'), submit, vi.fn())
    saver.update(snapshot('A'))
    const saving = saver.save()
    await Promise.resolve()
    saver.update(snapshot('B'))
    first.resolve(2)
    await Promise.resolve()
    expect(saver.unsaved).toBe(true)
    expect(saver.status).toContain('正在保存')
    expect(submit.mock.calls).toEqual([['A', 1], ['B', 2]])
    second.resolve(3)
    expect(await saving).toBe(true)
    expect(saver.unsaved).toBe(false)
    expect(saver.status).toContain('已保存')
  })

  it('coalesces edits and saves a reversion made during an in-flight write', async () => {
    const first = deferred<number>()
    const submit = vi.fn().mockReturnValueOnce(first.promise).mockResolvedValueOnce(3)
    const saver = new DraftSaver(1, snapshot('original'), submit, vi.fn())
    saver.update(snapshot('A'))
    const saving = saver.save()
    await Promise.resolve()
    saver.update(snapshot('B'))
    saver.update(snapshot('original'))
    const alsoSaving = saver.save()
    expect(submit).toHaveBeenCalledTimes(1)
    first.resolve(2)
    expect(await saving).toBe(true)
    expect(await alsoSaving).toBe(true)
    expect(submit.mock.calls).toEqual([['A', 1], ['original', 2]])
  })

  it('retains unsaved state on failure and retries with the latest content', async () => {
    const submit = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(2)
    const saver = new DraftSaver(1, snapshot('original'), submit, vi.fn())
    saver.update(snapshot('A'))
    expect(await saver.save()).toBe(false)
    expect(saver.unsaved).toBe(true)
    expect(saver.status).toContain('失败')
    saver.update(snapshot('B'))
    expect(await saver.save()).toBe(true)
    expect(submit.mock.calls).toEqual([['A', 1], ['B', 1]])
  })

  it('blocks retries after a revision conflict instead of overwriting another window', async () => {
    const submit = vi.fn().mockRejectedValue(new DraftConflictError('conflict'))
    const saver = new DraftSaver(1, snapshot('original'), submit, vi.fn())
    saver.update(snapshot('A'))
    expect(await saver.save()).toBe(false)
    saver.update(snapshot('B'))
    expect(await saver.save()).toBe(false)
    expect(submit).toHaveBeenCalledTimes(1)
    expect(saver.unsaved).toBe(true)
  })

  it('keeps the unload guard when an uncertain failed save is reverted', async () => {
    const submit = vi.fn().mockRejectedValueOnce(new Error('response lost')).mockResolvedValueOnce(2)
    const saver = new DraftSaver(1, snapshot('original'), submit, vi.fn())
    saver.update(snapshot('A'))
    expect(await saver.save()).toBe(false)
    saver.update(snapshot('original'))
    expect(saver.unsaved).toBe(true)
    expect(await saver.save()).toBe(true)
    expect(submit.mock.calls).toEqual([['A', 1], ['original', 1]])
  })

  it('does not resubmit restored drafts but persists a new draft', async () => {
    const submit = vi.fn().mockResolvedValue(1)
    const restored = new DraftSaver(1, snapshot('A'), submit, vi.fn())
    expect(await restored.save()).toBe(true)
    expect(submit).not.toHaveBeenCalled()
    const fresh = new DraftSaver(0, snapshot('A'), submit, vi.fn())
    expect(fresh.unsaved).toBe(true)
    expect(await fresh.save()).toBe(true)
    expect(submit).toHaveBeenCalledWith('A', 0)
  })
})
