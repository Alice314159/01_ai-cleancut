import { afterEach, expect, it, vi } from 'vitest'
import { setLocale } from '../lib/i18n'
import { renderToStaticMarkup } from 'react-dom/server'
import { AppShell, type RouteKey } from './AppShell'

it.each<RouteKey>(['sessions','record','review','enhance','voices'])('keeps only top-level destinations and highlights the parent of %s', route => {
  const html = renderToStaticMarkup(<AppShell route={route} sessionId="session1" onNavigate={() => {}} strip={null}>content</AppShell>)
  const navigation = [...html.matchAll(/<nav\b.*?<\/nav>/g)].map(match => match[0])
  expect(navigation).toHaveLength(2)
  for (const [index,nav] of navigation.entries()) {
    expect(nav.match(/<button\b/g)).toHaveLength(index===0?3:2)
    expect(nav).not.toContain('复核')
    expect(nav).not.toContain('增强')
    const active = nav.match(/<button[^>]*aria-current="page".*?<\/button>/)?.[0]
    expect(active).toContain(route === 'voices' ? '配音' : '工作台')
  }
})

afterEach(()=>{vi.unstubAllGlobals();setLocale('zh',false)})

it('restores the collapsed sidebar with accessible icon destinations and an expand control',()=>{
  vi.stubGlobal('localStorage',{getItem:(key:string)=>key==='cleancut.sidebarCollapsed'?'true':null})
  const html=renderToStaticMarkup(<AppShell route="voices" sessionId={null} onNavigate={()=>{}} strip={null}>content</AppShell>)
  expect(html).toContain('data-sidebar-collapsed="true"')
  expect(html).toContain('aria-expanded="false"')
  expect(html).toContain('aria-label="展开左侧导航"')
  expect(html).toContain('aria-label="工作台" title="工作台"')
  expect(html).toContain('aria-label="配音" title="配音"')
  expect(html).toContain('class="tabbar"')
})
it('defaults to expanded when preferences are unavailable and translates the toggle',()=>{
  vi.stubGlobal('localStorage',{getItem:()=>{throw Error('blocked')}})
  setLocale('en',false)
  const html=renderToStaticMarkup(<AppShell route="sessions" sessionId={null} onNavigate={()=>{}} strip={null}>content</AppShell>)
  expect(html).toContain('data-sidebar-collapsed="false"')
  expect(html).toContain('aria-expanded="true"')
  expect(html).toContain('aria-label="Collapse sidebar"')
})

it.each<[RouteKey,boolean]>([['sessions',true],['voices',true],['record',false],['enhance',false],['review',false]])('shows the mobile brand row on %s: %s, and never the session id',(route,shown)=>{
  const html=renderToStaticMarkup(<AppShell route={route} sessionId="session1" onNavigate={()=>{}} strip={null}>content</AppShell>)
  expect(html.includes('class="mobile-brand"')).toBe(shown)
  expect(html).not.toContain('session1')
})
