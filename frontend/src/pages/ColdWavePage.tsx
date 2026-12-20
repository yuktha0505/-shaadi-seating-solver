import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Clock,
  Layers,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Snowflake,
  Users,
  XCircle,
} from 'lucide-react'
import { useMemo, useState } from 'react'
import { SpatialSeatingGrid } from '../components/SpatialSeatingGrid'
import {
  OperationalStateBadge,
  ValidationStatusBadge,
  ZoneBadge,
} from '../components/ZoneBadge'
import { useSeating } from '../context/SeatingContext'
import type {
  ColdWaveProposal,
  ComfortRequirement,
  StoredSeatingPlan,
  Venue,
  VenueZone,
  ZoneOperationalState,
} from '../types/api'
import {
  compareColdWaveProposal,
  type ProposalGuestMovementRow,
  type ProposalGuestMoveStatus,
} from '../utils/coldWaveProposal'
import {
  OPERATIONAL_STATE_META,
  resolveVenueZones,
} from '../utils/physicalZones'

const OPERATIONAL_STATES: ZoneOperationalState[] = [
  'NORMAL',
  'REDUCED_HEATING',
  'HEATER_FAILURE',
  'UNAVAILABLE',
]

const COMFORT_LABELS: Record<ComfortRequirement, string> = {
  REQUIRES_WARM: 'Requires Warm',
  COLD_SENSITIVE: 'Cold Sensitive',
  PREFERS_SHELTERED: 'Prefers Sheltered',
  STANDARD: 'Standard',
}

const MOVE_STATUS_META: Record<
  ProposalGuestMoveStatus,
  { label: string; badgeClass: string }
> = {
  MOVED: {
    label: 'Moved',
    badgeClass: 'border-amber-300 bg-amber-50 text-amber-900',
  },
  UNCHANGED: {
    label: 'Unchanged',
    badgeClass: 'border-stone-300 bg-stone-100 text-stone-700',
  },
  ADDED: {
    label: 'Added',
    badgeClass: 'border-emerald-300 bg-emerald-50 text-emerald-900',
  },
  REMOVED: {
    label: 'Removed',
    badgeClass: 'border-red-300 bg-red-50 text-red-900',
  },
  UNASSIGNED: {
    label: 'Unassigned',
    badgeClass: 'border-red-300 bg-red-50 text-red-900',
  },
}

interface ResolvedProposalOutcome {
  type: 'approved' | 'rejected'
  planId: string
  proposalId: string
  targetZoneId: string
  targetState: ZoneOperationalState
  previousVersion: number
  newVersion: number
  previousRevision?: number
  newRevision?: number
  versionChanged: boolean
  movedCount: number
}

interface ConfirmDecisionState {
  action: 'approve' | 'reject'
  proposalId: string
  planId: string
  revision: number
}

function formatRevision(revision?: number): string {
  return revision !== undefined ? `r${revision}` : 'r—'
}

function formatSignedDelta(delta: number): string {
  if (delta > 0) return `+${delta}`
  return String(delta)
}

function buildProposedPreviewVenue(
  activeVenue: Venue,
  proposedZones: VenueZone[],
): Venue {
  return {
    ...activeVenue,
    tables: activeVenue.tables.map((t) => ({ ...t })),
    zones: proposedZones.map((z) => ({ ...z })),
  }
}

function renderCapacityDeltaCell(delta: number) {
  if (delta > 0) {
    return (
      <span className="font-mono text-xs font-semibold text-emerald-800">
        {formatSignedDelta(delta)}
      </span>
    )
  }
  if (delta < 0) {
    return (
      <span className="font-mono text-xs font-semibold text-red-800">
        {formatSignedDelta(delta)}
      </span>
    )
  }
  return <span className="font-mono text-xs text-[#7D706B]">0</span>
}

function getZoneDisplayName(
  zoneId: string | null,
  resolution: ReturnType<typeof resolveVenueZones> | null,
): string {
  if (!zoneId) return 'Unresolved zone'
  if (!resolution) return zoneId
  const found = resolution.zoneById.get(zoneId)
  return found ? `${found.name} (${zoneId})` : zoneId
}

export function ColdWavePage() {
  const {
    plan,
    pendingColdWaveProposal,
    lastColdWaveProposalResponse,
    clearColdWaveDiagnostics,
    busyAction,
    banner,
    proposeColdWave,
    refreshPendingColdWaveProposal,
    approveColdWaveProposal,
    rejectColdWaveProposal,
    loadPlanById,
    setActivePage,
  } = useSeating()

  const [zoneSelection, setZoneSelection] = useState<{
    planId: string
    zoneId: string
  } | null>(null)
  const [stateSelection, setStateSelection] = useState<{
    planId: string
    state: ZoneOperationalState
  } | null>(null)
  const [allowPinOverride, setAllowPinOverride] = useState(true)
  const [movementFilter, setMovementFilter] = useState<'moved' | 'all'>('moved')
  const [confirmDecision, setConfirmDecision] =
    useState<ConfirmDecisionState | null>(null)
  const [resolvedOutcome, setResolvedOutcome] =
    useState<ResolvedProposalOutcome | null>(null)

  const activeProposal: ColdWaveProposal | null = plan
    ? (pendingColdWaveProposal ?? plan.pending_cold_wave_proposal ?? null)
    : null

  const venueResolution = useMemo(
    () => (plan ? resolveVenueZones(plan.venue) : null),
    [plan],
  )

  const selectableGroups = useMemo(
    () => venueResolution?.groups ?? [],
    [venueResolution],
  )

  const selectedZoneId = useMemo(() => {
    if (!plan || selectableGroups.length === 0) return ''
    if (
      zoneSelection &&
      zoneSelection.planId === plan.plan_id &&
      selectableGroups.some((g) => g.zone.zone_id === zoneSelection.zoneId)
    ) {
      return zoneSelection.zoneId
    }
    return selectableGroups[0].zone.zone_id
  }, [plan, selectableGroups, zoneSelection])

  const selectedZoneGroup = useMemo(
    () =>
      selectableGroups.find((g) => g.zone.zone_id === selectedZoneId) ?? null,
    [selectableGroups, selectedZoneId],
  )

  const selectedOperationalState: ZoneOperationalState = useMemo(() => {
    if (plan && stateSelection && stateSelection.planId === plan.plan_id) {
      return stateSelection.state
    }
    return 'HEATER_FAILURE'
  }, [plan, stateSelection])

  const proposalComparison = useMemo(() => {
    if (!plan || !activeProposal) return null
    return compareColdWaveProposal(plan, activeProposal)
  }, [plan, activeProposal])

  const proposedPreviewVenue = useMemo(() => {
    if (!plan || !activeProposal) return null
    return buildProposedPreviewVenue(plan.venue, activeProposal.proposed_zones)
  }, [plan, activeProposal])

  const currentPlanRevision = plan?.revision ?? 1

  const activeConfirmDecision = useMemo(() => {
    if (!plan || !activeProposal || !confirmDecision) return null
    if (
      confirmDecision.planId !== plan.plan_id ||
      confirmDecision.proposalId !== activeProposal.proposal_id ||
      confirmDecision.revision !== currentPlanRevision
    ) {
      return null
    }
    return confirmDecision
  }, [plan, activeProposal, confirmDecision, currentPlanRevision])

  const visibleResolvedOutcome = useMemo(() => {
    if (!plan || !resolvedOutcome || activeProposal) return null
    if (resolvedOutcome.planId !== plan.plan_id) return null
    return resolvedOutcome
  }, [plan, resolvedOutcome, activeProposal])

  const failedGenerationResponse = useMemo(() => {
    if (!plan || !lastColdWaveProposalResponse || activeProposal) return null
    if (lastColdWaveProposalResponse.plan_id !== plan.plan_id) return null
    if (lastColdWaveProposalResponse.proposal_created) return null
    return lastColdWaveProposalResponse
  }, [plan, lastColdWaveProposalResponse, activeProposal])

  const isProposing = busyAction === 'cold-wave-propose'
  const isRefreshing = busyAction === 'cold-wave-refresh'
  const isApproving = busyAction === 'cold-wave-approve'
  const isRejecting = busyAction === 'cold-wave-reject'
  const isAnyBusy = busyAction !== null

  const hasConflictBanner =
    banner?.type === 'error' &&
    (banner.title.toLowerCase().includes('conflict') ||
      banner.message.includes('409'))

  const conflictSyncFailed =
    hasConflictBanner &&
    banner !== null &&
    (banner.message.toLowerCase().includes('automatic plan refresh failed') ||
      banner.message.toLowerCase().includes('synchronization failed') ||
      banner.message.toLowerCase().includes('lookup failed') ||
      banner.message.toLowerCase().includes('lookup returned 404'))

  if (!plan) {
    return (
      <div className="space-y-4 rounded-2xl border border-[#E2D7C5] bg-white p-6 sm:p-8">
        <div className="flex items-center gap-2.5">
          <Snowflake className="h-6 w-6 text-[#6B1D2F]" />
          <h2 className="font-serif text-2xl font-bold text-[#241E1C]">
            Cold Wave Mode
          </h2>
        </div>
        <p className="text-sm text-[#635854]">
          Cold Wave incident handling requires a saved seating plan. Load or
          generate a seating plan from the Organizer Dashboard first.
        </p>
        <div>
          <button
            type="button"
            onClick={() => setActivePage('dashboard')}
            className="rounded-xl bg-[#6B1D2F] px-4 py-2.5 text-sm font-semibold text-white hover:bg-[#4F1321]"
          >
            Back to Dashboard
          </button>
        </div>
      </div>
    )
  }

  const handleGenerateProposal = async () => {
    if (!selectedZoneId || isAnyBusy || activeProposal) return
    setResolvedOutcome(null)
    setConfirmDecision(null)
    await proposeColdWave({
      zone_id: selectedZoneId,
      operational_state: selectedOperationalState,
      allow_pin_override: allowPinOverride,
    })
  }

  const handleConfirmApprove = async () => {
    if (!activeProposal || isAnyBusy) return
    if (!activeProposal.proposed_validation_report.is_hard_valid) return

    const snapshot = {
      proposalId: activeProposal.proposal_id,
      targetZoneId: activeProposal.target_zone_id,
      targetState: activeProposal.target_operational_state,
      previousVersion: plan.version,
      previousRevision: plan.revision,
      movedCount: proposalComparison?.movements.movedCount ?? 0,
    }

    setConfirmDecision(null)
    const updated: StoredSeatingPlan | null = await approveColdWaveProposal()
    if (updated) {
      setResolvedOutcome({
        type: 'approved',
        planId: updated.plan_id,
        proposalId: snapshot.proposalId,
        targetZoneId: snapshot.targetZoneId,
        targetState: snapshot.targetState,
        previousVersion: snapshot.previousVersion,
        newVersion: updated.version,
        previousRevision: snapshot.previousRevision,
        newRevision: updated.revision,
        versionChanged: updated.version !== snapshot.previousVersion,
        movedCount: snapshot.movedCount,
      })
    }
  }

  const handleConfirmReject = async () => {
    if (!activeProposal || isAnyBusy) return

    const snapshot = {
      proposalId: activeProposal.proposal_id,
      targetZoneId: activeProposal.target_zone_id,
      targetState: activeProposal.target_operational_state,
      previousVersion: plan.version,
      previousRevision: plan.revision,
    }

    setConfirmDecision(null)
    const updated: StoredSeatingPlan | null = await rejectColdWaveProposal()
    if (updated) {
      setResolvedOutcome({
        type: 'rejected',
        planId: updated.plan_id,
        proposalId: snapshot.proposalId,
        targetZoneId: snapshot.targetZoneId,
        targetState: snapshot.targetState,
        previousVersion: snapshot.previousVersion,
        newVersion: updated.version,
        previousRevision: snapshot.previousRevision,
        newRevision: updated.revision,
        versionChanged: false,
        movedCount: 0,
      })
    }
  }

  const visibleMovementRows: ProposalGuestMovementRow[] = proposalComparison
    ? movementFilter === 'moved'
      ? proposalComparison.movements.rows.filter(
          (row) => row.status !== 'UNCHANGED',
        )
      : proposalComparison.movements.rows
    : []

  const canApproveProposal = Boolean(
    activeProposal &&
      activeProposal.proposed_validation_report.is_hard_valid &&
      !isAnyBusy,
  )

  return (
    <div className="space-y-6">
      {/* Page Header */}
      <div className="flex flex-wrap items-start justify-between gap-4 rounded-2xl border border-[#E2D7C5] bg-white p-6">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2.5">
            <Snowflake className="h-6 w-6 text-[#6B1D2F]" />
            <h2 className="font-serif text-2xl font-bold text-[#241E1C]">
              Cold Wave Mode
            </h2>
            <span className="rounded-full border border-[#E2D7C5] bg-[#FAF6EE] px-2.5 py-0.5 font-mono text-xs font-semibold text-[#6B1D2F]">
              v{plan.version} · {formatRevision(plan.revision)}
            </span>
          </div>
          <p className="text-sm text-[#635854]">
            Respond to heating failures or severe winter conditions per physical
            zone. Proposals are generated non-destructively and require explicit
            organizer approval before changing active seating.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={isAnyBusy}
            onClick={() => void refreshPendingColdWaveProposal()}
            className="inline-flex items-center gap-1.5 rounded-xl border border-[#D4C5AE] bg-white px-3.5 py-2 text-xs font-semibold text-[#241E1C] hover:bg-[#FAF6EE] disabled:cursor-not-allowed disabled:opacity-50"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${isRefreshing ? 'animate-spin' : ''}`}
            />
            {isRefreshing ? 'Refreshing...' : 'Refresh Status'}
          </button>
          <button
            type="button"
            disabled={isAnyBusy}
            onClick={() => void loadPlanById(plan.plan_id)}
            className="rounded-xl border border-[#D4C5AE] bg-white px-3.5 py-2 text-xs font-semibold text-[#241E1C] hover:bg-[#FAF6EE] disabled:cursor-not-allowed disabled:opacity-50"
          >
            Reload Latest Plan
          </button>
          <button
            type="button"
            onClick={() => setActivePage('dashboard')}
            className="rounded-xl bg-[#6B1D2F] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#4F1321]"
          >
            Back to Dashboard
          </button>
        </div>
      </div>

      {/* Stale Conflict / Error Recovery Notice */}
      {banner?.type === 'error' && (
        <div
          data-testid="cold-wave-error-notice"
          className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-red-300 bg-red-50/90 p-4 text-sm text-red-950"
        >
          <div className="space-y-1">
            <div className="font-semibold">{banner.title}</div>
            <div className="text-xs text-red-900">{banner.message}</div>
            {hasConflictBanner && (
              <div className="text-xs font-medium text-red-950">
                {conflictSyncFailed
                  ? 'Automatic plan synchronization failed. Click Sync Latest Plan to manually load the server state and review it before retrying.'
                  : 'The latest plan and pending proposal state are automatically synchronized from the server. Review the refreshed plan and proposal state below before retrying.'}
              </div>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={isAnyBusy}
              onClick={() => void loadPlanById(plan.plan_id)}
              className="rounded-lg border border-red-300 bg-white px-3 py-1.5 text-xs font-semibold text-red-900 hover:bg-red-100 disabled:opacity-50"
            >
              Sync Latest Plan
            </button>
          </div>
        </div>
      )}

      {/* Proposal Resolved Outcome Banner */}
      {visibleResolvedOutcome && (
        <div
          data-testid="cold-wave-resolved-banner"
          className={`flex flex-wrap items-start justify-between gap-4 rounded-2xl border p-5 ${
            visibleResolvedOutcome.type === 'approved'
              ? 'border-emerald-300 bg-emerald-50/80 text-emerald-950'
              : 'border-stone-300 bg-stone-50 text-stone-900'
          }`}
        >
          <div className="flex items-start gap-3">
            {visibleResolvedOutcome.type === 'approved' ? (
              <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-emerald-700" />
            ) : (
              <XCircle className="mt-0.5 h-5 w-5 shrink-0 text-stone-600" />
            )}
            <div className="space-y-1 text-sm">
              <div className="font-semibold">
                {visibleResolvedOutcome.type === 'approved'
                  ? `Proposal ${visibleResolvedOutcome.proposalId} Approved & Applied`
                  : `Proposal ${visibleResolvedOutcome.proposalId} Rejected`}
              </div>
              {visibleResolvedOutcome.type === 'approved' ? (
                visibleResolvedOutcome.versionChanged ? (
                  <p className="text-xs">
                    Active seating updated from v
                    {visibleResolvedOutcome.previousVersion} ·{' '}
                    {formatRevision(visibleResolvedOutcome.previousRevision)} to{' '}
                    <span className="font-mono font-semibold">
                      v{visibleResolvedOutcome.newVersion} ·{' '}
                      {formatRevision(visibleResolvedOutcome.newRevision)}
                    </span>{' '}
                    for zone{' '}
                    <span className="font-mono font-semibold">
                      {visibleResolvedOutcome.targetZoneId}
                    </span>{' '}
                    ({visibleResolvedOutcome.movedCount} guest move(s)).
                  </p>
                ) : (
                  <p className="text-xs">
                    Zone{' '}
                    <span className="font-mono font-semibold">
                      {visibleResolvedOutcome.targetZoneId}
                    </span>{' '}
                    operational state updated with 0 guest movements. Seating
                    version remained{' '}
                    <span className="font-mono font-semibold">
                      v{visibleResolvedOutcome.newVersion}
                    </span>{' '}
                    while storage revision changed from{' '}
                    <span className="font-mono font-semibold">
                      {formatRevision(visibleResolvedOutcome.previousRevision)}
                    </span>{' '}
                    to{' '}
                    <span className="font-mono font-semibold">
                      {formatRevision(visibleResolvedOutcome.newRevision)}
                    </span>
                    .
                  </p>
                )
              ) : (
                <p className="text-xs">
                  Pending proposal dismissed. Active seating plan{' '}
                  <span className="font-mono font-semibold">
                    v{visibleResolvedOutcome.newVersion} ·{' '}
                    {formatRevision(visibleResolvedOutcome.newRevision)}
                  </span>{' '}
                  remains unchanged.
                </p>
              )}
            </div>
          </div>

          <button
            type="button"
            onClick={() => setResolvedOutcome(null)}
            className="rounded-lg border border-current/25 bg-white px-3 py-1 text-xs font-semibold hover:bg-white/70"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* In-progress Operational Feedback */}
      {(isProposing || isApproving || isRejecting) && (
        <div
          data-testid="cold-wave-busy-indicator"
          className="flex items-center gap-3 rounded-2xl border border-amber-300 bg-amber-50/80 p-4 text-sm text-amber-950"
        >
          <Clock className="h-5 w-5 shrink-0 animate-pulse text-amber-700" />
          <div>
            <div className="font-semibold">
              {isProposing && 'Generating Cold Wave incident proposal...'}
              {isApproving &&
                'Applying approved Cold Wave proposal to the active seating plan...'}
              {isRejecting && 'Rejecting pending Cold Wave proposal...'}
            </div>
            <div className="text-xs text-amber-900">
              {isProposing &&
                `Evaluating physical-zone protection and minimal-perturbation reallocations against plan v${plan.version} · ${formatRevision(plan.revision)}. Active seating stays untouched.`}
              {isApproving &&
                'Persisting approved zone states and assignments with optimistic revision locking.'}
              {isRejecting &&
                'Clearing the pending proposal while preserving current guest assignments.'}
            </div>
          </div>
        </div>
      )}

      {/* Incident Configuration Panel */}
      <section
        data-testid="cold-wave-config-panel"
        className="rounded-2xl border border-[#E2D7C5] bg-white p-6 space-y-5"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h3 className="font-serif text-lg font-bold text-[#241E1C]">
              Configure Physical-Zone Incident
            </h3>
            <p className="text-xs text-[#635854]">
              Select a specific physical venue zone and its new operational
              state. Zones sharing a thermal classification remain independent.
            </p>
          </div>
          {!activeProposal && (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-300 bg-emerald-50 px-3 py-1 text-xs font-semibold text-emerald-900">
              <CheckCircle2 className="h-3.5 w-3.5 text-emerald-700" />
              No Pending Proposal
            </span>
          )}
        </div>

        {venueResolution && venueResolution.issues.length > 0 && (
          <div
            data-testid="cold-wave-zone-issues"
            className="rounded-xl border border-amber-300 bg-amber-50/80 p-4 text-xs text-amber-950 space-y-1.5"
          >
            <div className="flex items-center gap-1.5 font-semibold">
              <AlertTriangle className="h-4 w-4 text-amber-700" />
              Physical Zone Reference Warnings (Excluded From Incident Targets)
            </div>
            <ul className="list-disc pl-5 space-y-0.5">
              {venueResolution.issues.map((issue, idx) => (
                <li key={`${idx}-${issue}`}>{issue}</li>
              ))}
            </ul>
          </div>
        )}

        {selectableGroups.length === 0 ? (
          <div className="rounded-xl border border-red-300 bg-red-50/80 p-4 text-sm text-red-900">
            No valid resolved physical zones were found on this venue, so a Cold
            Wave proposal cannot be generated.
          </div>
        ) : (
          <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
            <div>
              <label
                htmlFor="cold-wave-zone-select"
                className="block text-xs font-semibold uppercase tracking-wide text-[#635854]"
              >
                Target Physical Zone
              </label>
              <select
                id="cold-wave-zone-select"
                value={selectedZoneId}
                disabled={isAnyBusy || activeProposal !== null}
                onChange={(e) =>
                  setZoneSelection({
                    planId: plan.plan_id,
                    zoneId: e.target.value,
                  })
                }
                className="mt-1.5 w-full rounded-xl border border-[#D4C5AE] bg-[#FAF6EE] px-3 py-2.5 text-sm text-[#241E1C] focus:border-[#6B1D2F] focus:outline-none disabled:cursor-not-allowed disabled:opacity-60"
              >
                {selectableGroups.map((group) => (
                  <option key={group.zone.zone_id} value={group.zone.zone_id}>
                    {group.zone.name} ({group.zone.zone_id}) —{' '}
                    {
                      OPERATIONAL_STATE_META[group.zone.operational_state]
                        .shortLabel
                    }{' '}
                    · {group.tables.length} table(s), {group.totalCapacity}{' '}
                    seats
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label
                htmlFor="cold-wave-state-select"
                className="block text-xs font-semibold uppercase tracking-wide text-[#635854]"
              >
                New Operational State
              </label>
              <select
                id="cold-wave-state-select"
                value={selectedOperationalState}
                disabled={isAnyBusy || activeProposal !== null}
                onChange={(e) =>
                  setStateSelection({
                    planId: plan.plan_id,
                    state: e.target.value as ZoneOperationalState,
                  })
                }
                className="mt-1.5 w-full rounded-xl border border-[#D4C5AE] bg-[#FAF6EE] px-3 py-2.5 text-sm text-[#241E1C] focus:border-[#6B1D2F] focus:outline-none disabled:cursor-not-allowed disabled:opacity-60"
              >
                {OPERATIONAL_STATES.map((state) => (
                  <option key={state} value={state}>
                    {OPERATIONAL_STATE_META[state].label} ({state})
                  </option>
                ))}
              </select>
            </div>

            <div className="flex flex-col justify-between rounded-xl border border-[#E2D7C5] bg-[#FAF6EE] p-3.5">
              <label className="flex items-start gap-2.5 text-sm text-[#241E1C] cursor-pointer">
                <input
                  id="cold-wave-allow-pin-override"
                  type="checkbox"
                  checked={allowPinOverride}
                  disabled={isAnyBusy || activeProposal !== null}
                  onChange={(e) => setAllowPinOverride(e.target.checked)}
                  className="mt-1 h-4 w-4 accent-[#6B1D2F]"
                />
                <span>
                  <span className="font-semibold">
                    Allow justified pin overrides
                  </span>
                  <span className="mt-0.5 block text-xs text-[#635854]">
                    Stage 2 only overrides a guest pin when needed to protect
                    vulnerable guests.
                  </span>
                </span>
              </label>
            </div>
          </div>
        )}

        {selectedZoneGroup && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#E2D7C5] bg-[#FAF6EE]/70 px-4 py-3 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-semibold text-[#241E1C]">
                {selectedZoneGroup.zone.name}
              </span>
              <span className="font-mono text-[#635854]">
                {selectedZoneGroup.zone.zone_id}
              </span>
              <ZoneBadge zone={selectedZoneGroup.zone.thermal_classification} />
              <span className="text-[#635854]">Current:</span>
              <OperationalStateBadge
                state={selectedZoneGroup.zone.operational_state}
                compact
              />
              {selectedZoneGroup.zone.operational_state !==
                selectedOperationalState && (
                <>
                  <ArrowRight className="h-3.5 w-3.5 text-[#635854]" />
                  <OperationalStateBadge
                    state={selectedOperationalState}
                    compact
                  />
                </>
              )}
            </div>

            <button
              type="button"
              disabled={
                !selectedZoneId ||
                isAnyBusy ||
                activeProposal !== null ||
                selectableGroups.length === 0
              }
              onClick={() => void handleGenerateProposal()}
              className="inline-flex items-center gap-2 rounded-xl bg-[#6B1D2F] px-4 py-2.5 text-sm font-semibold text-white hover:bg-[#4F1321] disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Snowflake className="h-4 w-4" />
              {isProposing ? 'Generating Proposal...' : 'Generate Incident Proposal'}
            </button>
          </div>
        )}

        {activeProposal && (
          <p className="text-xs text-amber-900">
            Proposal{' '}
            <span className="font-mono font-semibold">
              {activeProposal.proposal_id}
            </span>{' '}
            is currently pending review. Approve or reject it below before
            generating a new Cold Wave proposal.
          </p>
        )}
      </section>

      {/* Proposal Generation Failed / Infeasible Diagnostics */}
      {failedGenerationResponse && (
        <section
          data-testid="cold-wave-generation-failed"
          className="rounded-2xl border border-red-300 bg-red-50/80 p-6 space-y-4"
        >
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <ShieldAlert className="h-5 w-5 text-red-700" />
                <h3 className="font-serif text-lg font-bold text-red-950">
                  Cold Wave Proposal Could Not Be Created
                </h3>
                <ValidationStatusBadge
                  status={failedGenerationResponse.validation_status}
                  compact
                />
              </div>
              <p className="text-xs text-red-900">
                Active seating plan{' '}
                <span className="font-mono font-semibold">
                  v{failedGenerationResponse.current_version} · r
                  {failedGenerationResponse.current_revision}
                </span>{' '}
                remains completely unchanged.
              </p>
            </div>
            <button
              type="button"
              onClick={clearColdWaveDiagnostics}
              className="rounded-lg border border-red-300 bg-white px-3 py-1.5 text-xs font-semibold text-red-900 hover:bg-red-100"
            >
              Dismiss Diagnostics
            </button>
          </div>

          <div className="grid gap-3 sm:grid-cols-3 text-xs">
            <div className="rounded-xl border border-red-200 bg-white p-3">
              <div className="text-[#635854]">Solver Status</div>
              <div className="mt-1 font-mono font-semibold text-[#241E1C]">
                {failedGenerationResponse.solver_status}
              </div>
            </div>
            <div className="rounded-xl border border-red-200 bg-white p-3">
              <div className="text-[#635854]">Optimality Status</div>
              <div className="mt-1 font-semibold text-[#241E1C]">
                {failedGenerationResponse.is_optimal_proven
                  ? 'Proven Lexicographic Optimum'
                  : 'Optimality Not Proven'}
              </div>
            </div>
            <div className="rounded-xl border border-red-200 bg-white p-3">
              <div className="text-[#635854]">Stage Statuses</div>
              <div className="mt-1 font-mono text-[#241E1C]">
                {Object.entries(failedGenerationResponse.stage_statuses)
                  .map(([k, v]) => `${k}: ${v}`)
                  .join(' · ') || 'None reported'}
              </div>
            </div>
          </div>

          {failedGenerationResponse.diagnostics.length > 0 && (
            <div className="rounded-xl border border-red-200 bg-white p-4 text-xs text-red-950 space-y-1">
              <div className="font-semibold">Backend Optimizer Diagnostics</div>
              <ul className="list-disc pl-5 space-y-0.5">
                {failedGenerationResponse.diagnostics.map((line, idx) => (
                  <li key={`${idx}-${line}`}>{line}</li>
                ))}
              </ul>
            </div>
          )}
        </section>
      )}

      {/* Pending Proposal Review Workspace */}
      {activeProposal && proposalComparison && proposedPreviewVenue && (
        <section
          data-testid="cold-wave-pending-workspace"
          className="space-y-6"
        >
          {/* Proposal Summary & Proven Optimality / Unapproved Warning */}
          <div className="rounded-2xl border-2 border-amber-400 bg-white p-6 space-y-5">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="space-y-1.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="rounded-full bg-amber-100 px-2.5 py-0.5 text-xs font-bold uppercase tracking-wide text-amber-950">
                    Unapproved Proposal — Active Seating Unchanged
                  </span>
                  <ValidationStatusBadge
                    status={activeProposal.proposed_validation_report.status}
                    compact
                  />
                  <OperationalStateBadge
                    state={activeProposal.target_operational_state}
                    compact
                  />
                </div>
                <h3 className="font-serif text-xl font-bold text-[#241E1C]">
                  Pending Proposal {activeProposal.proposal_id}
                </h3>
                <p className="text-xs text-[#635854]">
                  Target physical zone:{' '}
                  <span className="font-semibold text-[#241E1C]">
                    {getZoneDisplayName(
                      activeProposal.target_zone_id,
                      proposalComparison.zones.proposedResolution,
                    )}
                  </span>{' '}
                  · Generated against base{' '}
                  <span className="font-mono font-semibold text-[#241E1C]">
                    v{activeProposal.base_version} · r
                    {activeProposal.base_revision}
                  </span>{' '}
                  · Current active{' '}
                  <span className="font-mono font-semibold text-[#241E1C]">
                    v{plan.version} · {formatRevision(plan.revision)}
                  </span>{' '}
                  · Created {activeProposal.created_at}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={!canApproveProposal}
                  onClick={() =>
                    setConfirmDecision({
                      action: 'approve',
                      proposalId: activeProposal.proposal_id,
                      planId: plan.plan_id,
                      revision: currentPlanRevision,
                    })
                  }
                  className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-800 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <ShieldCheck className="h-4 w-4" />
                  Approve Proposal
                </button>
                <button
                  type="button"
                  disabled={isAnyBusy}
                  onClick={() =>
                    setConfirmDecision({
                      action: 'reject',
                      proposalId: activeProposal.proposal_id,
                      planId: plan.plan_id,
                      revision: currentPlanRevision,
                    })
                  }
                  className="inline-flex items-center gap-1.5 rounded-xl border border-red-300 bg-white px-4 py-2.5 text-sm font-semibold text-red-900 hover:bg-red-50 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <XCircle className="h-4 w-4" />
                  Reject Proposal
                </button>
              </div>
            </div>

            {!activeProposal.proposed_validation_report.is_hard_valid && (
              <div
                data-testid="cold-wave-approval-blocked"
                className="rounded-xl border border-red-300 bg-red-50 p-4 text-xs text-red-950 space-y-1"
              >
                <div className="font-semibold">
                  Approval Blocked — Proposed Plan Fails Hard Validation
                </div>
                <p>
                  This proposal has hard validation violations and cannot be
                  applied. Reject the proposal or review the diagnostics below.
                </p>
                {activeProposal.proposed_validation_report.hard_violations
                  .length > 0 && (
                  <ul className="list-disc pl-5">
                    {activeProposal.proposed_validation_report.hard_violations.map(
                      (v, i) => (
                        <li key={`${v.code}-${i}`}>{v.message}</li>
                      ),
                    )}
                  </ul>
                )}
              </div>
            )}

            {/* Confirmation Step */}
            {activeConfirmDecision && (
              <div
                data-testid="cold-wave-confirm-dialog"
                className={`rounded-xl border p-4 space-y-3 ${
                  activeConfirmDecision.action === 'approve'
                    ? 'border-emerald-300 bg-emerald-50/70'
                    : 'border-red-300 bg-red-50/70'
                }`}
              >
                {activeConfirmDecision.action === 'approve' ? (
                  <>
                    <div className="text-sm font-semibold text-emerald-950">
                      Confirm Approval of Proposal {activeProposal.proposal_id}
                    </div>
                    <p className="text-xs text-emerald-900">
                      Applying this proposal updates zone{' '}
                      <span className="font-mono font-semibold">
                        {activeProposal.target_zone_id}
                      </span>{' '}
                      to{' '}
                      <span className="font-mono font-semibold">
                        {activeProposal.target_operational_state}
                      </span>
                      , relocates{' '}
                      <span className="font-semibold">
                        {proposalComparison.movements.movedCount}
                      </span>{' '}
                      guest(s), applies{' '}
                      <span className="font-semibold">
                        {activeProposal.pin_override_count}
                      </span>{' '}
                      pin override(s), and leaves{' '}
                      <span className="font-semibold">
                        {activeProposal.unprotected_count}
                      </span>{' '}
                      guest(s) unprotected under validation status{' '}
                      <span className="font-mono font-semibold">
                        {activeProposal.proposed_validation_report.status}
                      </span>
                      .
                    </p>
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        disabled={!canApproveProposal}
                        onClick={() => void handleConfirmApprove()}
                        className="rounded-lg bg-emerald-700 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-800 disabled:opacity-50"
                      >
                        Confirm &amp; Apply Changes
                      </button>
                      <button
                        type="button"
                        disabled={isAnyBusy}
                        onClick={() => setConfirmDecision(null)}
                        className="rounded-lg border border-stone-300 bg-white px-3.5 py-2 text-xs font-semibold text-[#241E1C] hover:bg-stone-50"
                      >
                        Cancel
                      </button>
                    </div>
                  </>
                ) : (
                  <>
                    <div className="text-sm font-semibold text-red-950">
                      Confirm Rejection of Proposal {activeProposal.proposal_id}
                    </div>
                    <p className="text-xs text-red-900">
                      Rejecting clears this pending proposal without modifying
                      any active guest assignments or venue zone states on plan{' '}
                      <span className="font-mono font-semibold">
                        v{plan.version} · {formatRevision(plan.revision)}
                      </span>
                      .
                    </p>
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        disabled={isAnyBusy}
                        onClick={() => void handleConfirmReject()}
                        className="rounded-lg bg-red-700 px-3.5 py-2 text-xs font-semibold text-white hover:bg-red-800 disabled:opacity-50"
                      >
                        Confirm Rejection
                      </button>
                      <button
                        type="button"
                        disabled={isAnyBusy}
                        onClick={() => setConfirmDecision(null)}
                        className="rounded-lg border border-stone-300 bg-white px-3.5 py-2 text-xs font-semibold text-[#241E1C] hover:bg-stone-50"
                      >
                        Cancel
                      </button>
                    </div>
                  </>
                )}
              </div>
            )}

            {/* Solver, Optimality, Protection & Timing Metrics */}
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
              <div className="rounded-xl border border-[#E2D7C5] bg-[#FAF6EE] p-3.5">
                <div className="text-[11px] font-semibold uppercase tracking-wide text-[#635854]">
                  Solver &amp; Optimality
                </div>
                <div className="mt-1 font-mono text-sm font-bold text-[#241E1C]">
                  {activeProposal.solver_status}
                </div>
                <div className="mt-0.5 text-xs text-[#635854]">
                  {activeProposal.is_optimal_proven
                    ? 'Proven Lexicographic Optimum'
                    : 'Best-Known Valid Plan (Optimality Unproven)'}
                </div>
              </div>

              <div className="rounded-xl border border-[#E2D7C5] bg-[#FAF6EE] p-3.5">
                <div className="text-[11px] font-semibold uppercase tracking-wide text-[#635854]">
                  Guests Relocated
                </div>
                <div className="mt-1 text-xl font-bold text-[#241E1C]">
                  {proposalComparison.movements.movedCount}
                </div>
                <div className="mt-0.5 text-xs text-[#635854]">
                  {proposalComparison.movements.affectedTableIds.length}{' '}
                  affected table(s)
                </div>
              </div>

              <div className="rounded-xl border border-[#E2D7C5] bg-[#FAF6EE] p-3.5">
                <div className="text-[11px] font-semibold uppercase tracking-wide text-[#635854]">
                  Unprotected Guests
                </div>
                <div className="mt-1 text-xl font-bold text-[#241E1C]">
                  {activeProposal.unprotected_count}
                </div>
                <div className="mt-0.5 text-xs text-[#635854]">
                  {activeProposal.requires_warm_unprotected_count} warm ·{' '}
                  {activeProposal.cold_sensitive_unprotected_count}{' '}
                  cold-sensitive
                </div>
              </div>

              <div className="rounded-xl border border-[#E2D7C5] bg-[#FAF6EE] p-3.5">
                <div className="text-[11px] font-semibold uppercase tracking-wide text-[#635854]">
                  Pin Overrides
                </div>
                <div className="mt-1 text-xl font-bold text-[#241E1C]">
                  {activeProposal.pin_override_count}
                </div>
                <div className="mt-0.5 text-xs text-[#635854]">
                  {activeProposal.allow_pin_override
                    ? 'Overrides permitted'
                    : 'Overrides locked'}
                </div>
              </div>

              <div className="rounded-xl border border-[#E2D7C5] bg-[#FAF6EE] p-3.5">
                <div className="text-[11px] font-semibold uppercase tracking-wide text-[#635854]">
                  Solve Duration
                </div>
                <div className="mt-1 text-xl font-bold text-[#241E1C]">
                  {activeProposal.solve_duration_ms} ms
                </div>
                <div className="mt-0.5 text-xs text-[#635854]">
                  Weighted move cost:{' '}
                  {activeProposal.weighted_movement_cost ?? '—'}
                </div>
              </div>
            </div>

            {/* Stage Statuses & Diagnostics */}
            <div className="grid gap-4 lg:grid-cols-2">
              <div className="rounded-xl border border-[#E2D7C5] bg-[#FAF6EE]/60 p-4 space-y-2">
                <div className="text-xs font-semibold uppercase tracking-wide text-[#635854]">
                  4-Stage Solver Statuses
                </div>
                <div className="flex flex-wrap gap-2">
                  {Object.entries(activeProposal.stage_statuses).map(
                    ([stage, status]) => (
                      <span
                        key={stage}
                        className="rounded-lg border border-[#D4C5AE] bg-white px-2.5 py-1 font-mono text-xs text-[#241E1C]"
                      >
                        {stage}: {status}
                      </span>
                    ),
                  )}
                </div>
              </div>

              <div className="rounded-xl border border-[#E2D7C5] bg-[#FAF6EE]/60 p-4 space-y-2">
                <div className="text-xs font-semibold uppercase tracking-wide text-[#635854]">
                  Optimizer Diagnostics
                </div>
                {activeProposal.diagnostics.length === 0 ? (
                  <p className="text-xs text-[#635854]">
                    No shortage or fallback diagnostics reported.
                  </p>
                ) : (
                  <ul className="list-disc pl-4 space-y-0.5 text-xs text-[#241E1C]">
                    {activeProposal.diagnostics.map((diag, i) => (
                      <li key={`${i}-${diag}`}>{diag}</li>
                    ))}
                  </ul>
                )}
              </div>
            </div>

            {/* Unprotected Guests & Overridden Pins Details */}
            {(activeProposal.unprotected_guests.length > 0 ||
              activeProposal.overridden_pins.length > 0) && (
              <div className="grid gap-4 lg:grid-cols-2">
                <div className="rounded-xl border border-[#E2D7C5] p-4 space-y-2">
                  <div className="text-xs font-semibold uppercase tracking-wide text-[#635854]">
                    Unprotected Vulnerable Guests (
                    {activeProposal.unprotected_guests.length})
                  </div>
                  {activeProposal.unprotected_guests.length === 0 ? (
                    <p className="text-xs text-[#635854]">
                      All vulnerable guests are protected under the proposed
                      arrangement.
                    </p>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full text-left text-xs">
                        <thead>
                          <tr className="border-b border-[#E2D7C5] text-[#635854]">
                            <th className="py-1.5 pr-2 font-semibold">Guest</th>
                            <th className="py-1.5 pr-2 font-semibold">
                              Requirement
                            </th>
                            <th className="py-1.5 pr-2 font-semibold">Table</th>
                            <th className="py-1.5 font-semibold">Zone State</th>
                          </tr>
                        </thead>
                        <tbody>
                          {activeProposal.unprotected_guests.map((ug) => (
                            <tr
                              key={ug.guest_id}
                              className="border-b border-[#F2ECE0] last:border-none"
                            >
                              <td className="py-1.5 pr-2 font-medium text-[#241E1C]">
                                {ug.guest_name} ({ug.guest_id})
                              </td>
                              <td className="py-1.5 pr-2 text-[#635854]">
                                {COMFORT_LABELS[ug.comfort_requirement]}
                              </td>
                              <td className="py-1.5 pr-2 font-mono text-[#241E1C]">
                                {ug.assigned_table_id} · {ug.assigned_zone_id}
                              </td>
                              <td className="py-1.5">
                                <OperationalStateBadge
                                  state={ug.zone_operational_state}
                                  compact
                                />
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>

                <div className="rounded-xl border border-[#E2D7C5] p-4 space-y-2">
                  <div className="text-xs font-semibold uppercase tracking-wide text-[#635854]">
                    Overridden Guest Pins (
                    {activeProposal.overridden_pins.length})
                  </div>
                  {activeProposal.overridden_pins.length === 0 ? (
                    <p className="text-xs text-[#635854]">
                      No fixed table pins were overridden.
                    </p>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full text-left text-xs">
                        <thead>
                          <tr className="border-b border-[#E2D7C5] text-[#635854]">
                            <th className="py-1.5 pr-2 font-semibold">Guest</th>
                            <th className="py-1.5 pr-2 font-semibold">
                              Pinned -&gt; Proposed
                            </th>
                            <th className="py-1.5 font-semibold">Reason</th>
                          </tr>
                        </thead>
                        <tbody>
                          {activeProposal.overridden_pins.map((ov) => (
                            <tr
                              key={ov.guest_id}
                              className="border-b border-[#F2ECE0] last:border-none"
                            >
                              <td className="py-1.5 pr-2 font-medium text-[#241E1C]">
                                {ov.guest_name} ({ov.guest_id})
                              </td>
                              <td className="py-1.5 pr-2 font-mono text-[#241E1C]">
                                {ov.pinned_table_id} -&gt; {ov.assigned_table_id}
                              </td>
                              <td className="py-1.5 text-[#635854]">
                                {ov.reason}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Guest Movement Comparison */}
          <div
            data-testid="cold-wave-movements-section"
            className="rounded-2xl border border-[#E2D7C5] bg-white p-6 space-y-4"
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="flex items-center gap-2">
                  <Users className="h-5 w-5 text-[#6B1D2F]" />
                  <h3 className="font-serif text-lg font-bold text-[#241E1C]">
                    Guest Movement Comparison
                  </h3>
                </div>
                <p className="text-xs text-[#635854]">
                  {proposalComparison.movements.movedCount} moved ·{' '}
                  {proposalComparison.movements.unchangedCount} unchanged ·{' '}
                  {proposalComparison.movements.addedCount} added ·{' '}
                  {proposalComparison.movements.removedCount} removed ·{' '}
                  {proposalComparison.movements.unassignedCount} unassigned
                </p>
              </div>

              <div className="inline-flex rounded-xl border border-[#D4C5AE] bg-[#FAF6EE] p-1 text-xs font-semibold">
                <button
                  type="button"
                  onClick={() => setMovementFilter('moved')}
                  className={`rounded-lg px-3 py-1.5 ${
                    movementFilter === 'moved'
                      ? 'bg-[#6B1D2F] text-white'
                      : 'text-[#635854] hover:text-[#241E1C]'
                  }`}
                >
                  Changed Only (
                  {proposalComparison.movements.totalGuests -
                    proposalComparison.movements.unchangedCount}
                  )
                </button>
                <button
                  type="button"
                  onClick={() => setMovementFilter('all')}
                  className={`rounded-lg px-3 py-1.5 ${
                    movementFilter === 'all'
                      ? 'bg-[#6B1D2F] text-white'
                      : 'text-[#635854] hover:text-[#241E1C]'
                  }`}
                >
                  All Guests ({proposalComparison.movements.totalGuests})
                </button>
              </div>
            </div>

            {visibleMovementRows.length === 0 ? (
              <div className="rounded-xl border border-[#E2D7C5] bg-[#FAF6EE]/60 p-4 text-xs text-[#635854]">
                No guest table movements were required by this Cold Wave
                proposal. Switch to &ldquo;All Guests&rdquo; to inspect
                unchanged assignments.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-[#E2D7C5] text-[#635854]">
                      <th className="py-2 pr-3 font-semibold">Guest</th>
                      <th className="py-2 pr-3 font-semibold">Status</th>
                      <th className="py-2 pr-3 font-semibold">
                        Comfort / Group
                      </th>
                      <th className="py-2 pr-3 font-semibold">
                        Previous Table &amp; Zone
                      </th>
                      <th className="py-2 pr-3 font-semibold">
                        Proposed Table &amp; Zone
                      </th>
                      <th className="py-2 font-semibold">Reason / Notes</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleMovementRows.map((row) => {
                      const statusMeta = MOVE_STATUS_META[row.status]
                      return (
                        <tr
                          key={row.guestId}
                          className="border-b border-[#F2ECE0] last:border-none"
                        >
                          <td className="py-2 pr-3 font-medium text-[#241E1C]">
                            <div>{row.guestName}</div>
                            <div className="font-mono text-[11px] text-[#7D706B]">
                              {row.guestId}
                            </div>
                          </td>
                          <td className="py-2 pr-3">
                            <span
                              className={`inline-flex rounded-full border px-2 py-0.5 text-[11px] font-semibold ${statusMeta.badgeClass}`}
                            >
                              {statusMeta.label}
                            </span>
                          </td>
                          <td className="py-2 pr-3 text-[#635854]">
                            <div>{COMFORT_LABELS[row.comfortRequirement]}</div>
                            {row.companionGroupId && (
                              <div className="font-mono text-[11px]">
                                Companion: {row.companionGroupId}
                              </div>
                            )}
                          </td>
                          <td className="py-2 pr-3">
                            <div className="font-mono text-[#241E1C]">
                              {row.previousTableId ?? '—'} ·{' '}
                              {row.previousZoneId ?? 'Unresolved'}
                            </div>
                            {row.previousZoneState && (
                              <div className="mt-0.5">
                                <OperationalStateBadge
                                  state={row.previousZoneState}
                                  compact
                                />
                              </div>
                            )}
                          </td>
                          <td className="py-2 pr-3">
                            <div className="font-mono text-[#241E1C]">
                              {row.proposedTableId ?? '—'} ·{' '}
                              {row.proposedZoneId ?? 'Unresolved'}
                            </div>
                            {row.proposedZoneState && (
                              <div className="mt-0.5">
                                <OperationalStateBadge
                                  state={row.proposedZoneState}
                                  compact
                                />
                              </div>
                            )}
                          </td>
                          <td className="py-2 text-[#635854]">
                            {row.reason ?? '—'}
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Physical-Zone State & Capacity Impact */}
          <div
            data-testid="cold-wave-zones-section"
            className="rounded-2xl border border-[#E2D7C5] bg-white p-6 space-y-5"
          >
            <div className="flex items-center gap-2">
              <Layers className="h-5 w-5 text-[#6B1D2F]" />
              <h3 className="font-serif text-lg font-bold text-[#241E1C]">
                Physical-Zone State &amp; Capacity Impact
              </h3>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-[#E2D7C5] text-[#635854]">
                    <th className="py-2 pr-3 font-semibold">Physical Zone</th>
                    <th className="py-2 pr-3 font-semibold">Thermal Class</th>
                    <th className="py-2 pr-3 font-semibold">Previous State</th>
                    <th className="py-2 pr-3 font-semibold">Proposed State</th>
                    <th className="py-2 pr-3 font-semibold">Tables</th>
                    <th className="py-2 font-semibold">Seats</th>
                  </tr>
                </thead>
                <tbody>
                  {proposalComparison.zones.zoneDeltas.map((zd) => (
                    <tr
                      key={zd.zoneId}
                      className={`border-b border-[#F2ECE0] last:border-none ${
                        zd.stateChanged ? 'bg-amber-50/40' : ''
                      }`}
                    >
                      <td className="py-2 pr-3">
                        <div className="font-semibold text-[#241E1C]">
                          {zd.zoneName}
                          {zd.isTargetZone && (
                            <span className="ml-1.5 rounded bg-[#6B1D2F] px-1.5 py-0.5 text-[10px] font-semibold uppercase text-white">
                              Target
                            </span>
                          )}
                        </div>
                        <div className="font-mono text-[11px] text-[#7D706B]">
                          {zd.zoneId}
                        </div>
                      </td>
                      <td className="py-2 pr-3">
                        {zd.thermalClassification ? (
                          <ZoneBadge zone={zd.thermalClassification} />
                        ) : (
                          '—'
                        )}
                      </td>
                      <td className="py-2 pr-3">
                        {zd.previousState ? (
                          <OperationalStateBadge state={zd.previousState} compact />
                        ) : (
                          '—'
                        )}
                      </td>
                      <td className="py-2 pr-3">
                        {zd.proposedState ? (
                          <OperationalStateBadge state={zd.proposedState} compact />
                        ) : (
                          '—'
                        )}
                      </td>
                      <td className="py-2 pr-3 font-mono text-[#241E1C]">
                        {zd.proposedTableCount}
                      </td>
                      <td className="py-2 font-mono text-[#241E1C]">
                        {zd.proposedCapacity}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-[#E2D7C5] text-[#635854]">
                    <th className="py-2 pr-3 font-semibold">
                      Capacity Category
                    </th>
                    <th className="py-2 pr-3 font-semibold">Active</th>
                    <th className="py-2 pr-3 font-semibold">Proposed</th>
                    <th className="py-2 font-semibold">Delta</th>
                  </tr>
                </thead>
                <tbody>
                  <tr className="border-b border-[#F2ECE0]">
                    <td className="py-2 pr-3 font-medium text-[#241E1C]">
                      Structural Warm / Sheltered Capacity
                    </td>
                    <td className="py-2 pr-3 font-mono">
                      {
                        proposalComparison.zones.previousCapacitySummary
                          .structuralWarmCapacity
                      }
                    </td>
                    <td className="py-2 pr-3 font-mono">
                      {
                        proposalComparison.zones.proposedCapacitySummary
                          .structuralWarmCapacity
                      }
                    </td>
                    <td className="py-2">
                      {renderCapacityDeltaCell(
                        proposalComparison.zones.capacityDeltas
                          .structuralWarmCapacityDelta,
                      )}
                    </td>
                  </tr>
                  <tr className="border-b border-[#F2ECE0]">
                    <td className="py-2 pr-3 font-medium text-[#241E1C]">
                      Fully Protective Warm Capacity (Normal State)
                    </td>
                    <td className="py-2 pr-3 font-mono">
                      {
                        proposalComparison.zones.previousCapacitySummary
                          .fullyProtectiveWarmCapacity
                      }
                    </td>
                    <td className="py-2 pr-3 font-mono">
                      {
                        proposalComparison.zones.proposedCapacitySummary
                          .fullyProtectiveWarmCapacity
                      }
                    </td>
                    <td className="py-2">
                      {renderCapacityDeltaCell(
                        proposalComparison.zones.capacityDeltas
                          .fullyProtectiveWarmCapacityDelta,
                      )}
                    </td>
                  </tr>
                  <tr className="border-b border-[#F2ECE0]">
                    <td className="py-2 pr-3 font-medium text-[#241E1C]">
                      Reduced-Heating Capacity (Not Fully Protective)
                    </td>
                    <td className="py-2 pr-3 font-mono">
                      {
                        proposalComparison.zones.previousCapacitySummary
                          .reducedHeatingTotalCapacity
                      }
                    </td>
                    <td className="py-2 pr-3 font-mono">
                      {
                        proposalComparison.zones.proposedCapacitySummary
                          .reducedHeatingTotalCapacity
                      }
                    </td>
                    <td className="py-2">
                      {renderCapacityDeltaCell(
                        proposalComparison.zones.capacityDeltas
                          .reducedHeatingTotalCapacityDelta,
                      )}
                    </td>
                  </tr>
                  <tr className="border-b border-[#F2ECE0]">
                    <td className="py-2 pr-3 font-medium text-[#241E1C]">
                      Heater-Failure Capacity
                    </td>
                    <td className="py-2 pr-3 font-mono">
                      {
                        proposalComparison.zones.previousCapacitySummary
                          .heaterFailureTotalCapacity
                      }
                    </td>
                    <td className="py-2 pr-3 font-mono">
                      {
                        proposalComparison.zones.proposedCapacitySummary
                          .heaterFailureTotalCapacity
                      }
                    </td>
                    <td className="py-2">
                      {renderCapacityDeltaCell(
                        proposalComparison.zones.capacityDeltas
                          .heaterFailureTotalCapacityDelta,
                      )}
                    </td>
                  </tr>
                  <tr className="border-b border-[#F2ECE0]">
                    <td className="py-2 pr-3 font-medium text-[#241E1C]">
                      Unavailable Capacity
                    </td>
                    <td className="py-2 pr-3 font-mono">
                      {
                        proposalComparison.zones.previousCapacitySummary
                          .unavailableTotalCapacity
                      }
                    </td>
                    <td className="py-2 pr-3 font-mono">
                      {
                        proposalComparison.zones.proposedCapacitySummary
                          .unavailableTotalCapacity
                      }
                    </td>
                    <td className="py-2">
                      {renderCapacityDeltaCell(
                        proposalComparison.zones.capacityDeltas
                          .unavailableTotalCapacityDelta,
                      )}
                    </td>
                  </tr>
                  <tr className="border-b border-[#F2ECE0] last:border-none">
                    <td className="py-2 pr-3 font-medium text-[#241E1C]">
                      Operationally Usable Capacity
                    </td>
                    <td className="py-2 pr-3 font-mono">
                      {
                        proposalComparison.zones.previousCapacitySummary
                          .operationalUsableCapacity
                      }
                    </td>
                    <td className="py-2 pr-3 font-mono">
                      {
                        proposalComparison.zones.proposedCapacitySummary
                          .operationalUsableCapacity
                      }
                    </td>
                    <td className="py-2">
                      {renderCapacityDeltaCell(
                        proposalComparison.zones.capacityDeltas
                          .operationalUsableCapacityDelta,
                      )}
                    </td>
                  </tr>
                  {(proposalComparison.zones.previousCapacitySummary
                    .unresolvedCapacity > 0 ||
                    proposalComparison.zones.proposedCapacitySummary
                      .unresolvedCapacity > 0) && (
                    <tr>
                      <td className="py-2 pr-3 font-medium text-amber-900">
                        Unresolved Table Capacity
                      </td>
                      <td className="py-2 pr-3 font-mono">
                        {
                          proposalComparison.zones.previousCapacitySummary
                            .unresolvedCapacity
                        }
                      </td>
                      <td className="py-2 pr-3 font-mono">
                        {
                          proposalComparison.zones.proposedCapacitySummary
                            .unresolvedCapacity
                        }
                      </td>
                      <td className="py-2">
                        {renderCapacityDeltaCell(
                          proposalComparison.zones.capacityDeltas
                            .unresolvedCapacityDelta,
                        )}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* Active vs Proposed Spatial Seating Comparison */}
          <div className="space-y-6">
            <div
              data-testid="cold-wave-active-preview"
              className="rounded-2xl border border-[#E2D7C5] bg-white p-6 space-y-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <span className="rounded-full border border-stone-300 bg-stone-100 px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-wide text-stone-800">
                    Active Plan (Live)
                  </span>
                  <h4 className="mt-1 font-serif text-lg font-bold text-[#241E1C]">
                    Current Active Seating — v{plan.version} ·{' '}
                    {formatRevision(plan.revision)}
                  </h4>
                </div>
                <ValidationStatusBadge
                  status={plan.validation_report.status}
                  compact
                />
              </div>
              <SpatialSeatingGrid
                venue={plan.venue}
                guests={plan.active_guests}
                assignments={plan.assignments}
                tableSummaries={plan.table_summaries}
              />
            </div>

            <div
              data-testid="cold-wave-proposed-preview"
              className="rounded-2xl border-2 border-amber-300 bg-white p-6 space-y-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <span className="rounded-full border border-amber-300 bg-amber-100 px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-wide text-amber-950">
                    Proposed — Not Yet Approved
                  </span>
                  <h4 className="mt-1 font-serif text-lg font-bold text-[#241E1C]">
                    Proposed Incident Seating — Proposal{' '}
                    {activeProposal.proposal_id}
                  </h4>
                </div>
                <ValidationStatusBadge
                  status={activeProposal.proposed_validation_report.status}
                  compact
                />
              </div>
              {activeProposal.proposed_assignments.length === 0 &&
              plan.active_guests.length > 0 ? (
                <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-xs text-amber-900">
                  No proposed guest assignments are present in this proposal
                  snapshot.
                </div>
              ) : (
                <SpatialSeatingGrid
                  venue={proposedPreviewVenue}
                  guests={plan.active_guests}
                  assignments={activeProposal.proposed_assignments}
                  tableSummaries={activeProposal.proposed_table_summaries}
                />
              )}
            </div>
          </div>
        </section>
      )}
    </div>
  )
}
