import { uiLabel, uiText, useLocale } from "../lib/i18n"
import { useState, type ReactNode } from 'react'

export type RouteKey = 'record' | 'enhance' | 'review' | 'sessions' | 'voices' | 'settings'
export type MainRouteKey = 'sessions' | 'voices' | 'settings'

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
  onNavigate,
  strip,
  children,
}: {
  route: RouteKey
  /** 保留给调用方；外壳本身不再显示会话 ID */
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
  const activeRoute = route === 'voices' ? 'voices' : route === 'settings' ? 'settings' : 'sessions'
  const topLevel = route === 'sessions' || route === 'voices' || route === 'settings'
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

          <a className="navitem rail__settings" href="#settings" aria-current={activeRoute === 'settings' ? 'page' : undefined}
            aria-label={uiText('设置')} title={collapsed ? uiText('设置') : undefined}
            onClick={event => { event.preventDefault(); onNavigate('settings') }}>
            <span className="navitem__idx" aria-hidden="true">⚙</span>
            <span className="navitem__label">{uiText('设置')}</span>
          </a>

          <div className="rail__foot" aria-label={uiText("本机音频处理")}>
            <svg className="rail__foot-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3 5 6v5c0 4.7 2.9 8.5 7 10 4.1-1.5 7-5.3 7-10V6l-7-3Zm0 3.1 4 1.7V11c0 3.1-1.5 5.8-4 7.1-2.5-1.3-4-4-4-7.1V7.8l4-1.7Z" /></svg>
            <span>{uiText("本机音频处理")}</span>
          </div>
        </nav>

        <main className="main" id="main-content" tabIndex={-1}>
          {strip}
          <div className="main__scroll">
            {/* 手机端只在顶层页面显示品牌行；进入素材后首屏留给内容（会话 ID 对用户没有意义）。 */}
            {topLevel && (
              <div className="mobile-brand">
                <div className="rail__mark">
                  CleanCut<span>.</span>
                </div>
              </div>
            )}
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
        <a className="tabbar__settings" href="#settings" aria-current={activeRoute === 'settings' ? 'page' : undefined}
          onClick={event => { event.preventDefault(); onNavigate('settings') }}>
          <span className="tabbar__glyph" aria-hidden="true">⚙</span>
          <span className="navitem__label">{uiText('设置')}</span>
        </a>
      </nav>
    </div>
  )
}
