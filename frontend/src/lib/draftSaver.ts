export class DraftConflictError extends Error {}

export type DraftSnapshot<T> = { signature: string; value: T }

/** Serializes writes and acknowledges only the snapshot actually saved by the server. */
export class DraftSaver<T> {
  private confirmed: string | null
  private latest: DraftSnapshot<T>
  private active: Promise<void> | null = null
  private error = ''
  private blocked = false

  constructor(
    private revision: number,
    snapshot: DraftSnapshot<T>,
    private submit: (value: T, revision: number) => Promise<number>,
    private notify: () => void,
  ) {
    this.latest = snapshot
    this.confirmed = revision > 0 ? snapshot.signature : null
  }

  update(snapshot: DraftSnapshot<T>) { this.latest = snapshot }

  get unsaved() { return this.active !== null || this.latest.signature !== this.confirmed }

  get status() {
    if (this.error) return `保存失败：${this.error}。请勿关闭页面。`
    if (this.active) return '正在保存草稿…'
    return this.unsaved ? '待保存草稿…' : '✓ 草稿已保存到本机项目'
  }

  async save(): Promise<boolean> {
    if (this.blocked) return false
    if (!this.active && this.latest.signature !== this.confirmed) {
      this.error = ''
      this.active = Promise.resolve().then(async () => {
        // Edits arriving during a request are coalesced into the next snapshot.
        while (this.latest.signature !== this.confirmed) {
          const snapshot = this.latest
          this.revision = await this.submit(snapshot.value, this.revision)
          this.confirmed = snapshot.signature
        }
      }).catch((error: unknown) => {
        // A failed response may have followed a successful server commit. Even a
        // reversion to the previously confirmed text must be saved or reconciled.
        this.confirmed = null
        this.blocked = error instanceof DraftConflictError
        this.error = error instanceof Error ? error.message : '草稿保存失败'
      }).finally(() => {
        this.active = null
        this.notify()
      })
      this.notify()
    }
    await this.active
    return !this.error && !this.unsaved
  }
}
