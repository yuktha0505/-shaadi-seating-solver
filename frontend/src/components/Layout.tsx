import {
  AlertCircle,
  AlertTriangle,
  Armchair,
  Building2,
  CheckCircle2,
  Download,
  GitCompareArrows,
  Info,
  LayoutDashboard,
  LogOut,
  Menu,
  RefreshCw,
  ShieldCheck,
  Snowflake,
  Sparkles,
  Users,
  X,
} from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { useOptionalAuth } from '../context/AuthContext'
import { useSeating, type NavPage } from '../context/SeatingContext'
import { ValidationStatusBadge } from './ZoneBadge'

interface NavItem {
  id: NavPage
  label: string
  sublabel: string
  icon: typeof LayoutDashboard
}

const NAV_ITEMS: NavItem[] = [
  {
    id: 'dashboard',
    label: 'Organizer Dashboard',
    sublabel: 'Event overview & actions',
    icon: LayoutDashboard,
  },
  {
    id: 'venue',
    label: 'Venue & Tables',
    sublabel: 'Zones, warmth & access',
    icon: Building2,
  },
  {
    id: 'guests',
    label: 'Guest Management',
    sublabel: 'Profiles, CSV & conflicts',
    icon: Users,
  },
  {
    id: 'chart',
    label: 'Seating Chart',
    sublabel: 'Interactive table layout',
    icon: Armchair,
  },
  {
    id: 'results',
    label: 'Optimization Results',
    sublabel: 'Hard & soft diagnostics',
    icon: Sparkles,
  },
  {
    id: 'rsvp',
    label: 'RSVP Reoptimization',
    sublabel: 'Minimal-perturbation demo',
    icon: GitCompareArrows,
  },
  {
    id: 'cold-wave',
    label: 'Cold Wave Mode',
    sublabel: 'Heating incidents & reviews',
    icon: Snowflake,
  },
  {
    id: 'export',
    label: 'Export Plan',
    sublabel: 'CSV & JSON downloads',
    icon: Download,
  },
]

export function Layout({ children }: { children: ReactNode }) {
  const { authEnabled, user, logout } = useOptionalAuth()
  const {
    activePage,
    setActivePage,
    health,
    healthError,
    refreshHealth,
    plan,
    venue,
    pendingColdWaveProposal,
    isDemoEvent,
    banner,
    clearBanner,
    busyAction,
  } = useSeating()
  const [mobileOpen, setMobileOpen] = useState(false)

  const activePendingProposal = plan
    ? (pendingColdWaveProposal ?? plan.pending_cold_wave_proposal ?? null)
    : null

  const pendingCount = plan?.pending_rsvp_changes
    ? plan.pending_rsvp_changes.add_guests.length +
      plan.pending_rsvp_changes.cancel_guest_ids.length +
      plan.pending_rsvp_changes.update_guests.length
    : 0

  const handleSelectPage = (page: NavPage) => {
    setActivePage(page)
    setMobileOpen(false)
  }

  return (
    <div className="min-h-screen bg-[#FAF7F2] text-[#241E1C] flex flex-col lg:flex-row">
      {/* Mobile Header */}
      <header className="lg:hidden sticky top-0 z-30 flex items-center justify-between border-b border-[#E2D7C5] bg-white/95 backdrop-blur px-4 py-3">
        <div className="flex items-center gap-2.5">
          <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-[#6B1D2F] text-[#FBF5E8] font-serif font-bold text-lg shadow-xs">
            S
          </div>
          <div>
            <p className="font-serif text-base font-bold text-[#241E1C] leading-tight">
              Shaadi Seating Solver
            </p>
            <p className="text-xs text-[#635854]">
              {plan
                ? `${plan.plan_id} · v${plan.version} · ${
                    plan.revision !== undefined ? `r${plan.revision}` : 'r—'
                  }`
                : 'Winter Event Planner'}
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => setMobileOpen((o) => !o)}
          aria-label="Toggle navigation menu"
          className="rounded-lg border border-[#E2D7C5] p-2 text-[#241E1C] hover:bg-[#F3EDE2]"
        >
          {mobileOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
        </button>
      </header>

      {/* Sidebar */}
      <aside
        className={`${
          mobileOpen ? 'fixed inset-0 z-40 flex' : 'hidden'
        } lg:sticky lg:top-0 lg:flex lg:h-screen lg:w-72 lg:shrink-0 flex-col border-r border-[#E2D7C5] bg-white`}
      >
        {mobileOpen && (
          <div
            className="fixed inset-0 bg-black/30 lg:hidden"
            onClick={() => setMobileOpen(false)}
          />
        )}
        <div className="relative z-10 flex h-full w-72 flex-col bg-white">
          <div className="border-b border-[#E2D7C5] px-5 py-5">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-3">
                <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#6B1D2F] text-[#FBF5E8] font-serif font-bold text-xl shadow-xs">
                  S
                </div>
                <div>
                  <h1 className="font-serif text-lg font-bold tracking-tight text-[#241E1C]">
                    Shaadi Seating
                  </h1>
                  <p className="text-xs font-medium text-[#B68D40]">
                    Winter Comfort Optimizer
                  </p>
                </div>
              </div>
              {mobileOpen && (
                <button
                  type="button"
                  onClick={() => setMobileOpen(false)}
                  className="lg:hidden rounded-lg p-1 text-[#635854]"
                >
                  <X className="h-5 w-5" />
                </button>
              )}
            </div>

            {venue && (
              <div className="mt-4 rounded-lg border border-[#E2D7C5] bg-[#FAF7F2] px-3 py-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate text-xs font-semibold text-[#241E1C]">
                    {venue.name}
                  </span>
                  {isDemoEvent && (
                    <span className="shrink-0 rounded bg-[#FBF5E8] border border-[#E6D1A5] px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-[#8A6620]">
                      Demo
                    </span>
                  )}
                </div>
                <div className="mt-1.5 flex items-center justify-between text-xs text-[#635854]">
                  <span>
                    {plan ? `Plan ${plan.plan_id}` : 'Draft event'}
                  </span>
                  <span className="font-semibold text-[#6B1D2F]">
                    {plan
                      ? `v${plan.version} · ${
                          plan.revision !== undefined
                            ? `r${plan.revision}`
                            : 'r—'
                        }`
                      : 'Unsaved'}
                  </span>
                </div>
              </div>
            )}
          </div>

          <nav className="flex-1 overflow-y-auto px-3 py-4 space-y-1">
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon
              const isActive = activePage === item.id
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => handleSelectPage(item.id)}
                  className={`w-full flex items-center gap-3 rounded-xl px-3.5 py-2.5 text-left transition-colors ${
                    isActive
                      ? 'bg-[#6B1D2F] text-white shadow-xs'
                      : 'text-[#241E1C] hover:bg-[#F3EDE2]'
                  }`}
                >
                  <Icon
                    className={`h-4.5 w-4.5 shrink-0 ${
                      isActive ? 'text-[#FBF5E8]' : 'text-[#6B1D2F]'
                    }`}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate text-sm font-semibold">
                        {item.label}
                      </span>
                      {item.id === 'rsvp' && pendingCount > 0 && (
                        <span
                          className={`rounded-full px-1.5 py-0.5 text-[10px] font-bold ${
                            isActive
                              ? 'bg-white text-[#6B1D2F]'
                              : 'bg-[#6B1D2F] text-white'
                          }`}
                        >
                          {pendingCount}
                        </span>
                      )}
                      {item.id === 'cold-wave' && activePendingProposal && (
                        <span
                          className={`rounded-full px-1.5 py-0.5 text-[10px] font-bold ${
                            isActive
                              ? 'bg-white text-[#6B1D2F]'
                              : 'bg-amber-600 text-white'
                          }`}
                        >
                          Pending
                        </span>
                      )}
                    </div>
                    <p
                      className={`truncate text-xs ${
                        isActive ? 'text-[#F7ECEE]/90' : 'text-[#635854]'
                      }`}
                    >
                      {item.sublabel}
                    </p>
                  </div>
                </button>
              )
            })}
          </nav>

          {/* Backend Status Footer */}
          <div className="border-t border-[#E2D7C5] px-4 py-3.5 bg-[#FAF7F2]/70">
            {health ? (
              <div className="space-y-1 text-xs">
                <div className="flex items-center justify-between">
                  <span className="inline-flex items-center gap-1.5 font-semibold text-emerald-800">
                    <span className="h-2 w-2 rounded-full bg-emerald-500" />
                    Solver API Online
                  </span>
                  <button
                    type="button"
                    onClick={() => void refreshHealth()}
                    title="Refresh backend status"
                    className="rounded p-1 text-[#635854] hover:bg-[#E2D7C5]/50"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                  </button>
                </div>
                <p className="text-[#635854]">
                  OR-Tools {health.ortools_version} · Store: {health.storage_backend}
                </p>
              </div>
            ) : (
              <div className="space-y-1.5 text-xs">
                <div className="flex items-center justify-between text-red-800 font-semibold">
                  <span className="inline-flex items-center gap-1.5">
                    <span className="h-2 w-2 rounded-full bg-red-500" />
                    Backend Unreachable
                  </span>
                  <button
                    type="button"
                    onClick={() => void refreshHealth()}
                    className="rounded px-1.5 py-0.5 border border-red-300 bg-white text-red-800 hover:bg-red-50"
                  >
                    Retry
                  </button>
                </div>
                {healthError && (
                  <p className="text-[11px] text-red-700 line-clamp-2">
                    {healthError}
                  </p>
                )}
              </div>
            )}
          </div>
        </div>
      </aside>

      {/* Main Content */}
      <main className="flex-1 min-w-0">
        {/* Top Context Bar */}
        <div className="border-b border-[#E2D7C5] bg-white/80 backdrop-blur px-4 sm:px-8 py-3.5 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <span className="text-xs font-semibold uppercase tracking-wider text-[#B68D40]">
              {NAV_ITEMS.find((n) => n.id === activePage)?.label}
            </span>
            {plan && (
              <>
                <span className="text-[#E2D7C5]">/</span>
                <span className="text-xs font-mono text-[#635854] truncate">
                  {plan.plan_id} (v{plan.version} ·{' '}
                  {plan.revision !== undefined ? `r${plan.revision}` : 'r—'})
                </span>
              </>
            )}
          </div>

          <div className="flex items-center gap-2.5">
            {busyAction && (
              <span className="inline-flex items-center gap-1.5 rounded-full bg-[#FBF5E8] border border-[#E6D1A5] px-3 py-1 text-xs font-medium text-[#8A6620]">
                <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                Processing...
              </span>
            )}
            {plan ? (
              <ValidationStatusBadge
                status={plan.validation_report.status}
                compact
              />
            ) : venue ? (
              <ValidationStatusBadge status="DRAFT" compact />
            ) : null}
            {authEnabled && user && (
              <div
                data-testid="authenticated-user-controls"
                className="inline-flex items-center gap-2 rounded-full border border-[#E2D7C5] bg-[#FAF7F2] pl-3 pr-1.5 py-1 text-xs"
              >
                <ShieldCheck className="h-3.5 w-3.5 text-emerald-700 shrink-0" />
                <span className="max-w-[180px] truncate font-medium text-[#241E1C]">
                  {user.displayLabel}
                </span>
                <button
                  type="button"
                  onClick={() => void logout()}
                  className="inline-flex items-center gap-1 rounded-full border border-[#E2D7C5] bg-white px-2.5 py-0.5 font-semibold text-[#6B1D2F] hover:bg-[#F7ECEE]"
                >
                  <LogOut className="h-3 w-3" />
                  Sign out
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Global Notification Banner */}
        <div className="mx-auto max-w-7xl px-4 sm:px-8 pt-5">
          {plan && activePendingProposal && (
            <div
              role="status"
              data-testid="global-pending-cold-wave-banner"
              className="mb-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-950 shadow-xs"
            >
              <div className="flex items-start gap-2.5">
                <Snowflake className="h-5 w-5 shrink-0 text-amber-700 mt-0.5" />
                <div>
                  <p className="font-semibold">
                    Pending Cold Wave Proposal ({activePendingProposal.proposal_id})
                  </p>
                  <p className="mt-0.5 text-xs text-amber-900">
                    Target zone{' '}
                    <span className="font-mono font-semibold">
                      {activePendingProposal.target_zone_id}
                    </span>{' '}
                    → {activePendingProposal.target_operational_state}. Active
                    seating v{plan.version} ·{' '}
                    {plan.revision !== undefined ? `r${plan.revision}` : 'r—'}{' '}
                    is unchanged; RSVP updates are paused until reviewed.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => handleSelectPage('cold-wave')}
                className="shrink-0 self-start sm:self-auto rounded-lg bg-[#6B1D2F] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#4F1321]"
              >
                Open Cold Wave Mode
              </button>
            </div>
          )}

          {banner && (
            <div
              role="alert"
              className={`mb-5 flex items-start justify-between gap-3 rounded-xl border px-4 py-3 text-sm shadow-xs ${
                banner.type === 'success'
                  ? 'border-emerald-300 bg-emerald-50 text-emerald-950'
                  : banner.type === 'error'
                    ? 'border-red-300 bg-red-50 text-red-950'
                    : banner.type === 'warning'
                      ? 'border-amber-300 bg-amber-50 text-amber-950'
                      : 'border-[#D8B4BC] bg-[#F7ECEE] text-[#4F1321]'
              }`}
            >
              <div className="flex items-start gap-2.5">
                {banner.type === 'success' && (
                  <CheckCircle2 className="h-5 w-5 shrink-0 text-emerald-700 mt-0.5" />
                )}
                {banner.type === 'error' && (
                  <AlertCircle className="h-5 w-5 shrink-0 text-red-700 mt-0.5" />
                )}
                {banner.type === 'warning' && (
                  <AlertTriangle className="h-5 w-5 shrink-0 text-amber-700 mt-0.5" />
                )}
                {banner.type === 'info' && (
                  <Info className="h-5 w-5 shrink-0 text-[#6B1D2F] mt-0.5" />
                )}
                <div>
                  <p className="font-semibold">{banner.title}</p>
                  <p className="mt-0.5 text-xs opacity-90">{banner.message}</p>
                </div>
              </div>
              <button
                type="button"
                onClick={clearBanner}
                aria-label="Dismiss notification"
                className="rounded p-1 opacity-70 hover:opacity-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          )}

          <div className="pb-12">{children}</div>
        </div>
      </main>
    </div>
  )
}
