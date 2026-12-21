import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { useTranscriptAnalysis } from './useTranscriptAnalysis'
import { lineClock } from './format'
import type { TranscriptToken } from '../types/api'

function token(id: number, text: string, startMs: number, endMs: number): TranscriptToken {
  return { id: `t${id}`, text, startMs, endMs, jobId: 'job' } as TranscriptToken
}

function Lines({ tokens }: { tokens: TranscriptToken[] }) {
  const { transcriptParagraphs } = useTranscriptAnalysis(tokens, [])
  return <>{transcriptParagraphs.map(line => <p key={line[0].token.id}>{lineClock(line[0].token.startMs)}|{line.map(({ token }) => token.text).join('')}</p>)}</>
}

describe('transcript lines with times', () => {
  it('starts a new line after each sentence and shows its start time', () => {
    const tokens = [token(1, '今天我们来讲剪辑。', 0, 2000), token(2, '先看第一步怎么做。', 2200, 4000), token(3, '然后是导出。', 65000, 66000)]
    const html = renderToStaticMarkup(<Lines tokens={tokens} />)
    expect(html).toBe('<p>0:00|今天我们来讲剪辑。</p><p>0:02|先看第一步怎么做。</p><p>1:05|然后是导出。</p>')
  })

  it('keeps a very short sentence with the next one', () => {
    const html = renderToStaticMarkup(<Lines tokens={[token(1, '好。', 0, 300), token(2, '我们开始今天的内容。', 400, 2000)]} />)
    expect(html).toBe('<p>0:00|好。我们开始今天的内容。</p>')
  })

  it('formats long recordings with hours', () => {
    expect(lineClock(3_725_400)).toBe('1:02:05')
    expect(lineClock(59_999)).toBe('0:59')
  })
})
