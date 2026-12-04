/** Local calendar date plus a monotonically increasing daily number. Names remain editable. */
export function createVoiceName(existing: string[], date = new Date()) {
  const day = `${date.getFullYear()}${String(date.getMonth()+1).padStart(2,'0')}${String(date.getDate()).padStart(2,'0')}`
  const prefix = `我的声音-${day}-`
  const numbers = existing.filter(name=>name.startsWith(prefix)).map(name=>Number(name.slice(prefix.length))).filter(Number.isInteger)
  return prefix+String(Math.max(0,...numbers)+1).padStart(2,'0')
}
