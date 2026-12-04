import { uiLabel, uiText, useLocale } from "../lib/i18n"
import { useState, type ReactNode } from 'react'
import { ThemeSwitcher } from './ThemeSwitcher'

export type RouteKey = 'record' | 'enhance' | 'review' | 'sessions' | 'voices'
export type MainRouteKey = 'sessions' | 'voices'

export const ROUTES: {
  key: MainRouteKey
  label: string
  glyph: string
  /** Top-level destinations; material processing steps stay inside the workspace. */
  step: string
  badge?: string
}[] = [
  { key: 'sessions', label: '工作台', glyph: '☰', step: '☰' },
  { key: 'voices', label: '配音', glyph: '♫', step: '♫' },
]

/**
 * 桌面用左侧栏，移动用底部 tab。同一套页面组件，靠容器查询切换布局，
 * 不做两份实现——录制页在手机上要能用，是这个产品的基本前提而不是附加需求。
 */
export function AppShell({
  route,
  sessionId,
  onNavigate,
  strip,
  children,
}: {
  route: RouteKey
  sessionId: string | null
  onNavigate: (r: MainRouteKey) => void
  strip: ReactNode
  children: ReactNode
}) {
  useLocale()
  const [collapsed,setCollapsed]=useState(()=>{
    try{return localStorage.getItem('cleancut.sidebarCollapsed')==='true'}catch{return false}
  })
  const toggleSidebar=()=>{
    const next=!collapsed
    setCollapsed(next)
    try{localStorage.setItem('cleancut.sidebarCollapsed',String(next))}catch{/* Keep the preference for this visit when storage is unavailable. */}
  }
  const activeRoute = route === 'voices' ? 'voices' : 'sessions'
  return (
    <div className="app-root">
      <a className="skip-link" href="#main-content">{uiText("跳转到主要内容")}</a>
      <div className="shell" data-sidebar-collapsed={collapsed}>
        <nav id="desktop-navigation" className="rail" aria-label={uiText("主导航")}>
          <div className="rail__brand">
            <button type="button" className="rail__toggle" aria-expanded={!collapsed} aria-controls="desktop-navigation" aria-label={uiText(collapsed?'展开左侧导航':'折叠左侧导航')} title={uiText(collapsed?'展开左侧导航':'折叠左侧导航')} onClick={toggleSidebar}><span aria-hidden="true">{collapsed?'»':'«'}</span></button>
            <div className="rail__compact-brand" aria-label="CleanCut" title="CleanCut">CC<span>.</span></div>
            <div className="rail__mark">
              CleanCut<span>.</span>
            </div>
            <div className="rail__sub">{uiText("中英文口播去重与剪辑")}</div>
          </div>

          <div className="rail__nav">
            {ROUTES.map((r) => (
              <button
                key={r.key}
                className="navitem"
                type="button"
                aria-label={uiText(r.label)}
                title={collapsed?uiText(r.label):undefined}
                aria-current={activeRoute === r.key ? 'page' : undefined}
                onClick={() => onNavigate(r.key)}
              >
                <span className="navitem__idx mono" aria-hidden="true">{uiLabel(r.step)}</span>
                <span className="navitem__label">{uiLabel(r.label)}</span>
                {r.badge && <span className="navitem__badge">{r.badge}</span>}
              </button>
            ))}
          </div>

          <div className="rail__foot mono">
            {sessionId ?? uiText("未选择会话")}
            <br />{uiText("本机音频处理")}</div>
        </nav>

        <main className="main" id="main-content" tabIndex={-1}>
          <ThemeSwitcher/>
          {strip}
          <div className="main__scroll">
            <div className="mobile-brand">
              <div className="rail__mark">
                CleanCut<span>.</span>
              </div>
              <span className="chip mono">{sessionId ?? uiText("未选择会话")}</span>
            </div>
            {children}
          </div>
        </main>
      </div>

      <nav className="tabbar" aria-label={uiText("主导航")}>
        {ROUTES.map((r) => (
          <button
            key={r.key}
            aria-current={activeRoute === r.key ? 'page' : undefined}
            onClick={() => onNavigate(r.key)}
          >
            <span className="tabbar__glyph">{r.glyph}</span>
            <span className="navitem__label">{uiLabel(r.label)}</span>
          </button>
        ))}
      </nav>
    </div>
  )
}
