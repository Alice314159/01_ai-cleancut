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

it.each([0,1,2])('restores legacy setup step %s with voice and script together and settings collapsed', step => {
  fixture.step=step
  const html=renderToStaticMarkup(<VoiceGenerationDialog sessionId="session1" onClose={()=>{}} onSaved={async()=>{}}/>)
  const nav=html.match(/<nav.*?<\/nav>/)?.[0] ?? ''
  expect(nav.match(/<button/g)).toHaveLength(2)
  expect(nav).toContain('准备配音')
  expect(nav).toContain('试听结果')
  expect(html).toContain('我的测试文稿')
  expect(html).toContain('<details class="voice-advanced">')
  expect(html).not.toContain('下一步 →')
  expect(html).toContain('生成配音')
  expect(html.match(/<section class="voice-step-panel">/g)?.length).toBeGreaterThanOrEqual(3)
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
  expect(html).toContain('aria-current="step"><b>2</b>试听结果')
  expect(html).toContain('返回准备，调整整段')
})

it.each([0,1])('migrates multiplayer setup step %s into one preparation screen', step => {
  fixture.step=step
  const html=renderToStaticMarkup(<DialogueStudio sessionId="session1" onEditCandidate={async()=>{}}/>)
  const nav=html.match(/<nav.*?<\/nav>/)?.[0] ?? ''
  expect(nav.match(/<button/g)).toHaveLength(2)
  expect(html).toContain('我的测试文稿')
  expect(html).toContain('为每个角色选择声音')
  expect(html).toContain('生成多人配音')
  expect(html).not.toContain('下一步 →')
  expect(html.match(/<section class="voice-step-panel">/g)).toHaveLength(2)
})

it('opens an explicit finished-material link at preview and export', () => {
  const html=renderToStaticMarkup(<ReviewPage sessionId="session1" initialStep="export" onDataChange={()=>{}} onEnhance={()=>{}}/>)
  expect(html).toContain('review-step--export')
  expect(html).toContain('aria-current="step"><b>3</b>')
})
