import type { ReactNode } from 'react'

export type RouteKey = 'record' | 'enhance' | 'review' | 'sessions'

export const ROUTES: {
  key: RouteKey
  label: string
  glyph: string
  badge?: string
}[] = [
  // 按实际使用顺序：先在会话里新建/导入，再录制、（可选）增强，最后剪辑并导出。
  // 不再标 00–03 编号：剪辑页内有自己的步骤条，两套编号同时出现会互相打架。
  { key: 'sessions', label: '会话', glyph: '☰' },
  { key: 'record', label: '录制', glyph: '●' },
  { key: 'enhance', label: '增强', glyph: '≈', badge: '可选' },
  { key: 'review', label: '剪辑导出', glyph: '✂' },
]

/**
 * 桌面用左侧栏，移动用底部 tab。同一套页面组件，靠容器查询切换布局，
 * 不做两份实现——录制页在手机上要能用，是这个产品的基本前提而不是附加需求。
 */
export function AppShell({
  route,
  sessionId,
  hideRecord = false,
  onNavigate,
  strip,
  children,
}: {
  route: RouteKey
  sessionId: string | null
  /** 导入的会话没有录制环节，导航里不再给一个只有提示语的空页面 */
  hideRecord?: boolean
  onNavigate: (r: RouteKey) => void
  strip: ReactNode
  children: ReactNode
}) {
  const routes = hideRecord ? ROUTES.filter((r) => r.key !== 'record') : ROUTES
  return (
    <div className="app-root">
      <a className="skip-link" href="#main-content">
        跳转到主要内容
      </a>
      <div className="shell">
        <nav className="rail" aria-label="主导航">
          <div className="rail__brand">
            <div className="rail__mark">
              CleanCut<span>.</span>
            </div>
            <div className="rail__sub">中英文口播去重与剪辑</div>
          </div>

          <div className="rail__nav">
            {routes.map((r) => (
              <button
                key={r.key}
                className="navitem"
                aria-current={route === r.key ? 'page' : undefined}
                onClick={() => onNavigate(r.key)}
              >
                <span className="navitem__idx" aria-hidden="true">{r.glyph}</span>
                <span>{r.label}</span>
                {r.badge && <span className="navitem__badge">{r.badge}</span>}
              </button>
            ))}
          </div>

          <div className="rail__foot mono">
            {sessionId ?? '未选择会话'}
            <br />
            本机音频处理
          </div>
        </nav>

        <main className="main" id="main-content" tabIndex={-1}>
          {strip}
          <div className="main__scroll">
            {/* 手机端只在会话列表显示品牌；进入会话后首屏留给内容（会话 ID 对用户没有意义）。 */}
            {route === 'sessions' && (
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

      <nav className="tabbar" aria-label="主导航">
        {routes.map((r) => (
          <button
            key={r.key}
            aria-current={route === r.key ? 'page' : undefined}
            onClick={() => onNavigate(r.key)}
          >
            <span className="tabbar__glyph">{r.glyph}</span>
            <span>{r.label}</span>
          </button>
        ))}
      </nav>
    </div>
  )
}
