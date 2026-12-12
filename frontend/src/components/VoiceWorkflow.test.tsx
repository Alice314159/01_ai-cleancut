import { afterEach, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import type { ReactNode } from 'react'
import type { LoadedVoiceDraft } from '../lib/voiceDraft'
import { VoiceGenerationDialog } from './VoiceGenerationDialog'
import { DialogueStudio } from './DialogueStudio'
import { ReviewPage } from '../pages/ReviewPage'
import { WorkspaceStart } from './WorkspaceStart'
import { setLocale } from '../lib/i18n'

const fixture = vi.hoisted(() => ({ step:0 }))
vi.mock('../lib/voiceDraft', () => ({
  VoiceDraftBoundary: ({children}: {children:(draft:LoadedVoiceDraft)=>ReactNode}) => children({
    state:{voiceStep:fixture.step,dialogueStep:fixture.step,text:'我的测试文稿',modelId:'qwen3-tts-base'},files:{},revision:1,
  }),
  useVoiceDraftSaving: () => ({status:'草稿已保存',save:async()=>true}),
}))
afterEach(() => setLocale('zh',false))

const navOf=(html:string)=>html.match(/<nav.*?<\/nav>/)?.[0] ?? ''

it.each([0,2])('restores saved setup step %s at voice selection and keeps the script', step => {
  fixture.step=step
  const html=renderToStaticMarkup(<VoiceGenerationDialog sessionId="session1" onClose={()=>{}} onSaved={async()=>{}}/>)
  const nav=navOf(html)
  expect(nav.match(/<button/g)).toHaveLength(3)
  expect(nav).toContain('aria-current="step"><b>1</b>选择声音')
  expect(nav).toContain('文稿与分段')
  expect(nav).toContain('试听与交付')
  expect(html).toContain('<section class="voice-step-panel"><h3>1 · 选择声音</h3>')
  expect(html).toContain('我的测试文稿')
  expect(html).toContain('<details class="voice-advanced" hidden="">')
  expect(html).toContain('下一步：准备文稿')
  expect(html).not.toContain('下一步 →')
})

it('restores saved setup step 1 at script and segmentation with more settings available but collapsed', () => {
  fixture.step=1
  const html=renderToStaticMarkup(<VoiceGenerationDialog sessionId="session1" onClose={()=>{}} onSaved={async()=>{}}/>)
  expect(navOf(html)).toContain('aria-current="step"><b>2</b>文稿与分段')
  expect(html).toContain('<section class="voice-step-panel"><h3>2 · 准备文稿与分段</h3>')
  expect(html).toContain('我的测试文稿')
  expect(html).toContain('<details class="voice-advanced">')
  expect(html).not.toContain('<details class="voice-advanced" open')
  expect(html).toContain('返回选择声音')
  expect(html).toContain('生成配音')
})

it('provides three clear starting points in either interface language', () => {
  setLocale('en',false)
  const html=renderToStaticMarkup(<WorkspaceStart onRecord={()=>{}} onVoice={()=>{}} onImport={()=>{}} importing={false}/>)
  expect(html).toContain('New recording')
  expect(html).toContain('New voice project')
  expect(html).toContain('type="file"')
  expect(html).not.toMatch(/[\u4e00-\u9fff]/)
})

it('opens an explicit voice result link even when the saved draft was being edited', () => {
  fixture.step=0
  const html=renderToStaticMarkup(<VoiceGenerationDialog showResults sessionId="session1" onClose={()=>{}} onSaved={async()=>{}}/>)
  expect(html).toContain('aria-current="step"><b>3</b>试听与交付')
  expect(html).toContain('返回文稿，调整分段')
})

it.each([
  [0, '<b>1</b>台词与角色', '下一步：分配角色声音'],
  [1, '<b>2</b>为角色选声音', '生成多人配音'],
] as const)('restores multiplayer setup step %s with the matching panel and action', (step, current, action) => {
  fixture.step=step
  const html=renderToStaticMarkup(<DialogueStudio sessionId="session1" onEditCandidate={async()=>{}}/>)
  const nav=navOf(html)
  expect(nav.match(/<button/g)).toHaveLength(3)
  expect(nav).toContain(`aria-current="step">${current}`)
  expect(nav).toContain('试听与交付')
  expect(html).toContain('我的测试文稿')
  expect(html).toContain('2 · 为每个角色选择声音')
  expect(html).toContain(action)
  expect(html).not.toContain('下一步 →')
  expect(html.match(/<section class="voice-step-panel">/g)).toHaveLength(1)
})

it('opens an explicit finished-material link at preview and export', () => {
  const html=renderToStaticMarkup(<ReviewPage sessionId="session1" initialStep="export" onDataChange={()=>{}} onEnhance={()=>{}}/>)
  expect(html).toContain('review-step--export')
  expect(html).toContain('aria-current="step"><b>3</b>')
})

it('opens with the engine the user picked last rather than the one saved with the draft', () => {
  fixture.step=1
  const store=new Map([['cleancut.voiceModel','index-tts-2.5']])
  vi.stubGlobal('localStorage',{getItem:(key:string)=>store.get(key)??null,setItem:(key:string,value:string)=>{store.set(key,value)},removeItem:(key:string)=>{store.delete(key)}})
  try {
    const html=renderToStaticMarkup(<VoiceGenerationDialog sessionId="session1" onClose={()=>{}} onSaved={async()=>{}}/>)
    expect(html).toContain('声音引擎 ·index-tts-2.5')
  } finally { vi.unstubAllGlobals() }
})

it('keeps more settings collapsed behind a summary of the values in effect', () => {
  fixture.step=1
  const html=renderToStaticMarkup(<VoiceGenerationDialog sessionId="session1" onClose={()=>{}} onSaved={async()=>{}}/>)
  const advanced=html.match(/<details class="voice-advanced">.*?<\/details>/)?.[0] ?? ''
  expect(advanced).not.toContain('open=""')
  expect(advanced).toContain('段落静音 600ms')
  expect(advanced).toContain('自动识别中英文')
  expect(advanced).toContain('aria-pressed="true">600ms</button>')
  expect(advanced).toMatch(/>\+ (<!-- -->)?1s</)
})
