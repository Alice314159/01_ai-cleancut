import { uiLabel, uiText, useLocale } from "../lib/i18n"
import { useRef, useState } from 'react'
import { API_BASE } from '../lib/api'

export function DocumentImport({ onText, disabled, maxLength, hasText = false }: { onText: (text: string) => void; disabled?: boolean; maxLength: number; hasText?: boolean }) {
  useLocale()
  const input = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  return <div className="document-import"><button type="button" className="btn" disabled={disabled || busy} onClick={() => input.current?.click()}>{busy ? uiText("正在读取文档…") : uiText("从文档导入文字")}</button>
    <input ref={input} type="file" hidden accept=".txt,.rtf,.doc,.docx,.epub,.md,.html,.htm" onChange={async e => {
      const file=e.target.files?.[0]; e.target.value=''; if (!file) return
      if (file.size > 20*1024*1024) { setMessage('文件超过 20 MB，请拆分后导入。'); return }
      setBusy(true);setMessage('')
      try {
        const form=new FormData();form.append('file',file)
        const response=await fetch(`${API_BASE}/api/documents/text`,{method:'POST',body:form})
        const result=await response.json()
        if (!response.ok) throw Error(typeof result.detail === 'string' ? result.detail : '文档读取失败')
        if (result.text.length>maxLength) throw Error(`提取到 ${result.text.length} 字符，此输入框上限 ${maxLength}。请先拆分文档，未覆盖已有文字。`)
        if (hasText && !window.confirm(uiText('用文档正文替换当前文字？'))) return
        onText(result.text);setMessage(`已读取 ${file.name} · ${result.text.length} 字符，请检查后再生成。`)
      } catch (error) { setMessage(error instanceof Error ? error.message : '文档读取失败') }
      finally { setBusy(false) }
    }}/><small>{uiText("TXT / RTF / DOC / DOCX / EPUB / MD / HTML · 最大 20 MB")}</small>{message && <p role="status">{uiLabel(message)}</p>}</div>
}
