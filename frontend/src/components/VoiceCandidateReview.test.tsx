import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { ReferenceQualityPanel, VoiceCandidateReview, VoiceVerificationPanel } from './VoiceCandidateReview'
import type { VoiceJob, VoiceVerification } from '../types/api'

const job: VoiceJob = {
  id: 'job1', sessionId: 'session1', model: 'index-tts-2.5', status: 'COMPLETED', progress: 1,
  completedSegments: 1, totalSegments: 1, resultDurationMs: 1000, resultVersionId: 'audio1', errorMessage: null,
  options: { model: 'index-tts-2.5', text: '你好。', reference_text: '', language: 'zh', style: '', speed: 1, emotion_strength: .6 },
}

describe('voice candidate review', () => {
  it.each(['UNAVAILABLE', 'FAILED', 'QUEUED', 'RUNNING'] as const)('never labels %s as a successful check', status => {
    const verification: VoiceVerification = { status, message: '本机核对状态', disclaimer: '自动转写也可能出错' }
    const html = renderToStaticMarkup(<VoiceVerificationPanel job={{ ...job, verification }}/>)
    expect(html).not.toContain('未发现文字差异')
    expect(html).toContain('自动转写也可能出错')
    if (status === 'QUEUED' || status === 'RUNNING') expect(html).toContain('disabled')
  })

  it('shows a suspicious omission alongside original text and the matching audio', () => {
    const verification: VoiceVerification = { status: 'COMPLETED', message: '核对完成', disclaimer: '请试听确认', issueCount: 1,
      segments: [{ index: 2, text: '今天去公园', expected: '今天去公园', recognized: '今天公园', matches: false, issueCount: 1,
        audioVersionId: 'sentence2', startMs: 1000, endMs: 2000, issues: [{ kind: 'possible_omission', expected: '去', recognized: '' }] }] }
    const html = renderToStaticMarkup(<VoiceVerificationPanel job={{ ...job, verification }}/>)
    expect(html).toContain('1 处差异')
    expect(html).not.toContain('sentence-difference')
    expect(html).toContain('今天<mark>去</mark>公园')
    expect(html).toContain('/sessions/session1/versions/sentence2/audio')
    expect(html).toContain('请试听确认')
  })

  it('explains unavailable sentence editing for legacy candidates', () => {
    const html = renderToStaticMarkup(<VoiceCandidateReview job={job} disabled={false} onNewJob={() => {}}/>)
    expect(html).toContain('旧候选未保存逐句音频')
    expect(html).not.toContain('仅重新生成这句')
  })

  it('numbers spoken sentences independently of pause indexes', () => {
    const html = renderToStaticMarkup(<VoiceCandidateReview job={{ ...job, options: { ...job.options,
      segments: [{ index: 2, text: '你好。', audioVersionId: 'line2', startMs: 600, endMs: 1600 }] } }} disabled={false} onNewJob={() => {}}/>)
    expect(html).toContain('第 1 句')
    expect(html).not.toContain('第 3 句')
    expect(html).toContain('重生成')
  })

  it('renders one compact player per sentence and no editors until requested', () => {
    const lines=[{index:0,text:'第一句。',audioVersionId:'first',startMs:0,endMs:1000},{index:2,text:'第二句。',audioVersionId:'second',startMs:1200,endMs:2200}]
    const html=renderToStaticMarkup(<VoiceCandidateReview job={{...job,options:{...job.options,segments:lines}}} disabled onNewJob={()=>{}}/>)
    expect(html.match(/class="voice-sentence-preview"/g)).toHaveLength(2)
    expect(html.match(/<audio /g)).toHaveLength(2)
    expect(html).toContain('试听第 2 句')
    expect(html).not.toContain('<textarea')
    expect(html).not.toContain('controls=')
    expect(html).not.toMatch(/autoplay|autoPlay/)
  })

  it('shows unusable references without suggesting they passed', () => {
    const html = renderToStaticMarkup(<ReferenceQualityPanel quality={{ level: 'unusable', durationSeconds: 3,
      activeSeconds: 0, rmsDbfs: -180, clippingRatio: 0, messages: ['有效声音不足'], limitations: '请试听并核对参考文字' }}/>)
    expect(html).toContain('需要重新录制')
    expect(html).not.toContain('基础检查通过')
  })

  it('shows the reference score, the failing items and what to fix', () => {
    const html = renderToStaticMarkup(<ReferenceQualityPanel quality={{ level: 'unusable', score: 38, passScore: 70, durationSeconds: 12,
      activeSeconds: 10, rmsDbfs: -22, clippingRatio: 0, noiseFloorDb: -36, limitations: '请试听', messages: ['参考声音评分 38 分，需达到 70 分才能使用。'],
      scoreItems: [{ key: 'noise', label: '背景安静', score: 1, max: 30, hint: '停顿处底噪约 -36 dB，请在安静房间录音。' },
        { key: 'clipping', label: '无爆音', score: 10, max: 10, hint: null }] }}/>)
    expect(html).toContain('38<small>/100</small>')
    expect(html).toContain('低于 70 分，需要重新录制')
    expect(html).toContain('停顿处底噪约 -36 dB')
    expect(html).toContain('class="is-low"')
    expect(html).toContain('10/10')
  })

  it('shows partial failures separately and does not create a broken audio player for missing audio', () => {
    const verification: VoiceVerification = { status: 'PARTIAL', message: '1 句未能核对', disclaimer: '请试听',
      segments: [{ index: 2, expected: '今天去公园', recognized: '', matches: false, issueCount: 0,
        errorCode: 'AUDIO_MISSING', errorMessage: '本句音频缺失，未完成核对。',
        audioVersionId: 'missing-audio', startMs: 1000, endMs: 2000, issues: [] }] }
    const html = renderToStaticMarkup(<VoiceVerificationPanel job={{ ...job, verification }} onEditLine={() => {}}/>)
    expect(html).toContain('未完成核对')
    expect(html).toContain('1 句未完成核对')
    expect(html).not.toContain('/versions/missing-audio/audio')
    expect(html).not.toContain('未发现文字差异')
    // A single sentence needs no filter menu.
    expect(html).not.toContain('筛选核对句子')
    expect(html).toContain('修改这句')
  })

  it('labels retained results as previous results when a new run cannot start', () => {
    const verification: VoiceVerification = { status: 'FAILED', message: '模型未能加载', disclaimer: '请试听', resultsFromPreviousCheck: true,
      segments: [{ index: 0, expected: '你好', recognized: '你好', matches: true, issueCount: 0,
        audioVersionId: 'audio1', startMs: 0, endMs: 1000, issues: [] }] }
    const html = renderToStaticMarkup(<VoiceVerificationPanel job={{ ...job, verification }}/>)
    expect(html).toContain('上次核对结果，不代表本次核对已完成')
    expect(html).toContain('模型未能加载')
    expect(html).toContain('查看全部句子')
  })

  it('merges matching checks into the same sentence cards without a duplicate player', () => {
    const line={index:2,text:'今天去公园',audioVersionId:'line',startMs:0,endMs:1000}
    const verification:VoiceVerification={status:'COMPLETED',message:'完成',disclaimer:'请试听',segments:[{...line,expected:line.text,recognized:'今天公园',matches:false,issueCount:1,issues:[{kind:'possible_omission',expected:'去',recognized:''}]}]}
    const html=renderToStaticMarkup(<VoiceCandidateReview job={{...job,verification,options:{...job.options,segments:[line]}}} disabled={false} onNewJob={()=>{}}/>)
    expect(html.match(/class="voice-sentence-preview"/g)).toHaveLength(1)
    expect(html.match(/<audio /g)).toHaveLength(1)
    expect(html).toContain('<mark>去</mark>')
    expect(html).not.toContain('今天公园')
    expect(html).toContain('1 处差异')
    expect(html).not.toContain('review-filter')
    expect(html).not.toContain('<textarea')
  })
})

it('does not highlight proper-name substitutions before opening details',()=>{
  const line={index:0,text:'萨波斯基',audioVersionId:'line',startMs:0,endMs:1000}
  const verification:VoiceVerification={status:'COMPLETED',message:'完成',disclaimer:'请试听',segments:[{...line,expected:line.text,recognized:'撒波斯基',matches:false,issueCount:1,issues:[{kind:'possible_misread',expected:'萨',recognized:'撒'}]}]}
  const html=renderToStaticMarkup(<VoiceCandidateReview job={{...job,verification,options:{...job.options,segments:[line]}}} disabled={false} onNewJob={()=>{}}/>)
  expect(html).toContain('萨波斯基')
  expect(html).toContain('1 处差异')
  expect(html).not.toContain('<mark>')
  expect(html).not.toContain('撒波斯基')
  expect(html).not.toContain('sentence-difference')
})

it('keeps ignored sentences out of the default review queue without counting them as passed',()=>{
  const line={index:0,text:'Excerpt From',audioVersionId:'line',startMs:0,endMs:1000}
  const passed={index:2,text:'正文。',audioVersionId:'line2',startMs:1200,endMs:2000}
  const verification:VoiceVerification={status:'COMPLETED',message:'完成',disclaimer:'请试听',segments:[
    {...line,expected:line.text,recognized:'错误',matches:false,issueCount:1,issues:[]},
    {...passed,expected:passed.text,recognized:passed.text,matches:true,issueCount:0,issues:[]}]}
  const html=renderToStaticMarkup(<VoiceCandidateReview job={{...job,verification,options:{...job.options,segments:[line,passed],ignored_review_indexes:[0]}}} disabled={false} onNewJob={()=>{}}/>)
  expect(html).toContain('已忽略 (1)')
  expect(html).toContain('有差异 (0)')
  expect(html).toContain('全部句子 (2)')
  expect(html).toContain('查看全部句子')
  expect(html).not.toContain('class="voice-sentence-preview"')
  expect(html).not.toContain('核对通过')
})
