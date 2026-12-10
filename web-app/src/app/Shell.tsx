/* eslint-disable react-refresh/only-export-components */
import { Suspense, useEffect, type ReactNode } from 'react'
import { AlertBanner } from './AlertBanner'
import { IDualSim, IGauge, IGlobe, IHome, ISim, ISignal, IMoon, ISun } from '../icons'
import { Mark } from '../ui/Mark'
import { Spinner } from '../ui/primitives'

export type Group = 'home' | 'signal' | 'network' | 'modem' | 'identity' | 'clash' | 'system'

export const NAV: { id: Group; label: string; icon: (p: { size?: number; className?: string }) => ReactNode }[] = [
  { id: 'home', label: "首页", icon: (p) => <IHome {...p} /> },
  { id: 'signal', label: "信号", icon: (p) => <ISignal {...p} /> },
  { id: 'network', label: "网络", icon: (p) => <IGlobe {...p} /> },
  { id: 'modem', label: "移动网络", icon: (p) => <ISim {...p} /> },
  { id: 'identity', label: "双卡标识", icon: (p) => <IDualSim {...p} /> },
  { id: 'clash', label: 'Clash', icon: (p) => <IGlobe {...p} /> },
  { id: 'system', label: "系统", icon: (p) => <IGauge {...p} /> },
]

const GROUP_TITLES: Record<Group, string> = {
  clash: 'Clash 代理',
  home: "首页",
  signal: "信号",
  network: "网络",
  modem: "移动网络",
  identity: "双卡与设备标识",
  system: "系统",
}

// ── Shell ─────────────────────────────────────────────────────────────────────

export default function Shell({
  group,
  onNavigate,
  theme,
  onToggleTheme,
  children,
}: {
  group: Group
  onNavigate: (g: Group) => void
  theme: 'light' | 'dark'
  onToggleTheme: () => void
  children: ReactNode
}) {
  // Lock body scroll while nothing needs it; keeps mobile address bar behavior sane.
  useEffect(() => {
    document.body.style.overflow = ''
  }, [])

  const themeIcon =
    theme === 'dark' ? <ISun size={17} /> : <IMoon size={17} />

  return (
    <div className="field-shell flex h-full w-full min-w-0 bg-bg">
      {/* Desktop sidebar */}
      <aside className="field-sidebar hidden w-56 shrink-0 flex-col border-r border-line/8 bg-surface lg:flex">
        <div className="field-brand flex items-center gap-2.5 px-5 pb-5 pt-6">
          <Mark size={22} className="shrink-0 text-ink" />
          <div className="min-w-0">
            <p className="truncate font-display text-sm font-semibold tracking-[-0.01em] text-ink">U60 Pro<span className="field-brand-edition">CONTROL STUDIO</span></p>
            <p className="tnum truncate font-mono text-caption text-ink3">{window.location.hostname}</p>
          </div>
        </div>

        <nav aria-label="主导航" className="flex-1 space-y-0.5 px-3">
          {NAV.map((item) => (
            <button
              key={item.id}
              onClick={() => onNavigate(item.id)}
              className={`field-nav-item flex w-full items-center gap-2.5 whitespace-nowrap rounded-ctl px-3 py-2 text-body font-semibold transition-colors coarse:min-h-11 ${
                group === item.id
                  ? 'field-nav-active bg-surface2 text-ink [&>svg]:text-accent'
                  : 'text-ink2 hover:bg-surface2 hover:text-ink'
              }`}
              aria-current={group === item.id ? 'page' : undefined}
            >
              {item.icon({ size: 17 })}
              {item.label}
            </button>
          ))}
        </nav>

        <div className="border-t border-line/8 px-5 py-3">
          <button
            onClick={onToggleTheme}
            className="flex items-center gap-2 text-meta font-medium text-ink2 transition-colors hover:text-ink coarse:min-h-11"
          >
            {themeIcon}
            {theme === 'dark' ? "浅色模式" : "深色模式"}
          </button>
        </div>
      </aside>

      {/* Main column */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Mobile top bar */}
        <header
          className="flex min-h-12 shrink-0 items-center justify-between border-b border-line/8 bg-surface px-4 lg:hidden"
          style={{ paddingTop: 'env(safe-area-inset-top)' }}
        >
          <span className="font-display text-base font-semibold tracking-[-0.01em] text-ink">{GROUP_TITLES[group]}</span>
          <button
            onClick={onToggleTheme}
            className="flex h-8 w-8 items-center justify-center rounded-ctl text-ink2 transition-colors hover:bg-surface2 hover:text-ink coarse:h-11 coarse:w-11"
            aria-label="切换主题"
          >
            {themeIcon}
          </button>
        </header>

        <main tabIndex={-1} className="min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto">
          <div className="field-page mx-auto w-full max-w-shell px-4 pb-24 pt-4 lg:px-6 lg:pb-10 lg:pt-6">
            <AlertBanner />
            <Suspense
              fallback={
                <div className="flex justify-center py-20 text-ink3">
                  <Spinner size={22} />
                </div>
              }
            >
              {children}
            </Suspense>
          </div>
        </main>

        {/* Mobile bottom tabs */}
        <nav
          aria-label="主导航"
          className="fixed inset-x-0 bottom-0 z-30 border-t border-line/8 bg-surface lg:hidden"
          style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}
        >
          <div className="mx-auto flex max-w-md items-stretch justify-around">
            {NAV.map((item) => {
              const active = group === item.id
              return (
                <button
                  key={item.id}
                  onClick={() => onNavigate(item.id)}
                  className={`focus-inset -mt-px flex min-h-11 min-w-0 flex-1 flex-col items-center gap-0.5 border-t-2 px-0.5 pb-1.5 pt-2 text-[10px] font-semibold whitespace-nowrap transition-colors sm:text-caption ${
                    active ? 'border-accent text-ink [&>svg]:text-accent' : 'border-transparent text-ink3 hover:text-ink2'
                  }`}
                  aria-current={active ? 'page' : undefined}
                >
                  {item.icon({ size: 20 })}
                  {item.label}
                </button>
              )
            })}
          </div>
        </nav>
      </div>
    </div>
  )
}
