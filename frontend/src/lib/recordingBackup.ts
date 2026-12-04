/** Keep the complete container until the server confirms the final sequence. */
type Chunk = { key: string; sessionId: string; sequence: number; blob: Blob }
function database(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('cleancut-recordings', 1)
    request.onupgradeneeded = () => {
      const store = request.result.createObjectStore('chunks', { keyPath: 'key' })
      store.createIndex('sessionId', 'sessionId')
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}
async function transaction<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await database()
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction('chunks', mode)
      const request = run(tx.objectStore('chunks'))
      tx.oncomplete = () => resolve(request.result)
      tx.onerror = () => reject(tx.error)
      tx.onabort = () => reject(tx.error ?? new Error('本地备份写入中断'))
    })
  } finally { db.close() }
}
export async function backupChunk(sessionId: string, sequence: number, blob: Blob) {
  await transaction('readwrite', (store) => store.put({ key: `${sessionId}:${sequence}`, sessionId, sequence, blob }))
}
export async function readBackup(sessionId: string): Promise<Blob | null> {
  const chunks = await transaction<Chunk[]>('readonly', (store) => store.index('sessionId').getAll(sessionId))
  chunks.sort((a, b) => a.sequence - b.sequence)
  if (!chunks.length) return null
  return new Blob(chunks.map((chunk) => chunk.blob), { type: chunks[0].blob.type || 'audio/webm' })
}
export async function clearBackup(sessionId: string) {
  const db = await database()
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('chunks', 'readwrite')
      const request = tx.objectStore('chunks').index('sessionId').openCursor(IDBKeyRange.only(sessionId))
      request.onsuccess = () => { const cursor = request.result; if (cursor) { cursor.delete(); cursor.continue() } }
      tx.oncomplete = () => resolve()
      tx.onerror = () => reject(tx.error)
      tx.onabort = () => reject(tx.error)
    })
  } finally { db.close() }
}
