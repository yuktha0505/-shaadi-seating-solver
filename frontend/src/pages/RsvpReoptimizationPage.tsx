import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  GitCompareArrows,
  Layers,
  Lock,
  PlusCircle,
  Snowflake,
  Sparkles,
  Trash2,
  UserMinus,
  UserPlus,
  XCircle,
} from 'lucide-react'
import { useMemo, useState } from 'react'
import { SpatialSeatingGrid } from '../components/SpatialSeatingGrid'
import { ValidationStatusBadge } from '../components/ZoneBadge'
import { useSeating } from '../context/SeatingContext'
import type {
  ComfortRequirement,
  Guest,
  RsvpChangeRequest,
} from '../types/api'

const COMFORT_OPTIONS: { value: ComfortRequirement; label: string }[] = [
  { value: 'STANDARD', label: 'Standard Comfort' },
  { value: 'PREFERS_SHELTERED', label: 'Prefers Sheltered' },
  { value: 'COLD_SENSITIVE', label: 'Cold Sensitive' },
  { value: 'REQUIRES_WARM', label: 'Requires Warm' },
]

function buildDemoBurstScenario(
  activeGuests: Guest[],
  comfortRequirement: ComfortRequirement = 'STANDARD',
  existingPending?: RsvpChangeRequest | null,
): RsvpChangeRequest {
  const alreadyCancelledIds = new Set(existingPending?.cancel_guest_ids ?? [])
  const alreadyUpdatedIds = new Set(
    (existingPending?.update_guests ?? []).map((u) => u.guest_id),
  )

  const referencedIncompat = new Set<string>()
  for (const g of activeGuests) {
    for (const id of g.incompatible_guest_ids) referencedIncompat.add(id)
  }

  // Only pick new cancellations from active guests not already cancelled or edited in the staged queue.
  const eligibleForCancel = activeGuests.filter(
    (g) => !alreadyCancelledIds.has(g.guest_id) && !alreadyUpdatedIds.has(g.guest_id),
  )

  // Prefer cancelling guests that aren't cited in another guest's incompatibility list
  const candidates = [
    ...eligibleForCancel.filter((g) => !referencedIncompat.has(g.guest_id)),
    ...eligibleForCancel.filter((g) => referencedIncompat.has(g.guest_id)),
  ]
  const remainingContinuable = activeGuests.filter(
    (g) => !alreadyCancelledIds.has(g.guest_id),
  ).length
  const cancelTargetCount = Math.min(
    5,
    Math.max(0, remainingContinuable - 1),
    candidates.length,
  )
  const cancelIds = candidates
    .slice(0, cancelTargetCount)
    .map((g) => g.guest_id)

  const existingIds = new Set([
    ...activeGuests.map((g) => g.guest_id),
    ...(existingPending?.add_guests ?? []).map((g) => g.guest_id),
  ])
  let seq = 1
  const nextId = () => {
    while (existingIds.has(`LATE-${String(seq).padStart(2, '0')}`)) {
      seq += 1
    }
    const id = `LATE-${String(seq).padStart(2, '0')}`
    existingIds.add(id)
    seq += 1
    return id
  }

  const templates: Array<{
    name: string
    elderly: boolean
    wheelchair_required: boolean
    vip: boolean
    family_group_id: string | null
    prefer_warm_seating: boolean
    prefer_quiet_zone: boolean
  }> = [
    {
      name: 'Nani Kusum Verma',
      elderly: true,
      wheelchair_required: true,
      vip: false,
      family_group_id: 'fam_verma_late',
      prefer_warm_seating: true,
      prefer_quiet_zone: true,
    },
    {
      name: 'Harish Verma',
      elderly: false,
      wheelchair_required: false,
      vip: false,
      family_group_id: 'fam_verma_late',
      prefer_warm_seating: false,
      prefer_quiet_zone: false,
    },
    {
      name: 'Priyanka Deshmukh',
      elderly: false,
      wheelchair_required: false,
      vip: true,
      family_group_id: 'fam_deshmukh_late',
      prefer_warm_seating: true,
      prefer_quiet_zone: false,
    },
    {
      name: 'Siddharth Deshmukh',
      elderly: false,
      wheelchair_required: false,
      vip: false,
      family_group_id: 'fam_deshmukh_late',
      prefer_warm_seating: false,
      prefer_quiet_zone: false,
    },
    {
      name: 'Dada Mohan Kulkarni',
      elderly: true,
      wheelchair_required: false,
      vip: false,
      family_group_id: null,
      prefer_warm_seating: true,
      prefer_quiet_zone: true,
    },
    {
      name: 'Rhea Chatterjee',
      elderly: false,
      wheelchair_required: false,
      vip: false,
      family_group_id: 'fam_friends_late',
      prefer_warm_seating: false,
      prefer_quiet_zone: false,
    },
    {
      name: 'Kabir Chatterjee',
      elderly: false,
      wheelchair_required: false,
      vip: false,
      family_group_id: 'fam_friends_late',
      prefer_warm_seating: false,
      prefer_quiet_zone: false,
    },
    {
      name: 'Asha Menon',
      elderly: true,
      wheelchair_required: false,
      vip: false,
      family_group_id: null,
      prefer_warm_seating: true,
      prefer_quiet_zone: false,
    },
    {
      name: 'Vikramjit Gill',
      elderly: false,
      wheelchair_required: false,
      vip: false,
      family_group_id: null,
      prefer_warm_seating: false,
      prefer_quiet_zone: false,
    },
    {
      name: 'Neha Gill',
      elderly: false,
      wheelchair_required: false,
      vip: false,
      family_group_id: null,
      prefer_warm_seating: false,
      prefer_quiet_zone: false,
    },
  ]

  const addGuests: Guest[] = templates.map((tpl) => ({
    guest_id: nextId(),
    name: tpl.name,
    elderly: tpl.elderly,
    wheelchair_required: tpl.wheelchair_required,
    family_group_id: tpl.family_group_id,
    companion_group_id: null,
    comfort_requirement: comfortRequirement,
    incompatible_guest_ids: [],
    vip: tpl.vip,
    preferences: {
      preferred_zones: tpl.prefer_warm_seating ? ['warm_heated'] : [],
      prefer_warm_seating: tpl.prefer_warm_seating,
      prefer_quiet_zone: tpl.prefer_quiet_zone,
      prefer_with_family: Boolean(tpl.family_group_id),
      pinned_table_id: null,
    },
  }))

  return {
    add_guests: addGuests,
    cancel_guest_ids: cancelIds,
    update_guests: [],
  }
}

export function RsvpReoptimizationPage() {
  const {
    plan,
    pendingColdWaveProposal,
    lastReoptimizationResult,
    baselineComparison,
    busyAction,
    isPlanTransitioning,
    banner,
    stageRsvpChanges,
    clearStagedRsvpChanges,
    runReoptimization,
    loadSampleDemo,
    setActivePage,
  } = useSeating()

  const activePendingProposal = plan
    ? (pendingColdWaveProposal ?? plan.pending_cold_wave_proposal ?? null)
    : null
  const isMutationLocked =
    activePendingProposal !== null || busyAction !== null || isPlanTransitioning

  const [compareBaseline, setCompareBaseline] = useState(true)
  const [movementFilter, setMovementFilter] = useState<
    'all' | 'moved' | 'changes' | 'stayed'
  >('all')
  const [quickAddName, setQuickAddName] = useState('')
  const [quickAddElderly, setQuickAddElderly] = useState(false)
  const [quickAddComfort, setQuickAddComfort] =
    useState<ComfortRequirement>('STANDARD')
  const [demoBurstComfort, setDemoBurstComfort] =
    useState<ComfortRequirement>('STANDARD')
  const [quickCancelId, setQuickCancelId] = useState('')

  const pending = plan?.pending_rsvp_changes
  const pendingAddCount = pending?.add_guests.length ?? 0
  const pendingCancelCount = pending?.cancel_guest_ids.length ?? 0
  const pendingUpdateCount = pending?.update_guests.length ?? 0
  const hasPending = pendingAddCount + pendingCancelCount + pendingUpdateCount > 0

  const movementReport = lastReoptimizationResult?.movement_report ?? null

  const filteredMovements = useMemo(() => {
    const list = movementReport?.guest_movements ?? []
    return list.filter((m) => {
      if (movementFilter === 'moved') {
        return m.moved && !m.is_newly_added && !m.is_cancelled
      }
      if (movementFilter === 'changes') {
        return m.moved || m.is_newly_added || m.is_cancelled
      }
      if (movementFilter === 'stayed') {
        return !m.moved && !m.is_newly_added && !m.is_cancelled
      }
      return true
    })
  }, [movementReport, movementFilter])

  if (!plan) {
    return (
      <div className="rounded-2xl border border-[#E2D7C5] bg-white p-8 text-center space-y-4">
        <GitCompareArrows className="h-10 w-10 text-[#6B1D2F] mx-auto" />
        <h2 className="font-serif text-2xl font-bold text-[#241E1C]">
          RSVP Reoptimization Requires an Active Saved Plan
        </h2>
        <p className="max-w-xl mx-auto text-sm text-[#635854]">
          Create or optimize a seating plan first, then demonstrate how
          minimal-perturbation CP-SAT absorbs late arrivals and cancellations
          without reshuffling existing guests.
        </p>
        <div className="flex flex-wrap justify-center gap-3 pt-1">
          <button
            type="button"
            disabled={busyAction !== null}
            onClick={() => void loadSampleDemo({ createPlanImmediately: true })}
            className="inline-flex items-center gap-2 rounded-xl bg-[#6B1D2F] px-5 py-2.5 text-sm font-semibold text-white hover:bg-[#4F1321] disabled:opacity-60"
          >
            <Sparkles className="h-4 w-4" />
            Load &amp; Optimize Sample Wedding (v1)
          </button>
          <button
            type="button"
            onClick={() => setActivePage('dashboard')}
            className="rounded-xl border border-[#E2D7C5] px-4 py-2.5 text-sm font-semibold text-[#241E1C] hover:bg-[#F3EDE2]"
          >
            Back to Dashboard
          </button>
        </div>
      </div>
    )
  }

  const handleStageBurst = async () => {
    if (isMutationLocked) return
    const burst = buildDemoBurstScenario(
      plan.active_guests,
      demoBurstComfort,
      plan.pending_rsvp_changes,
    )
    await stageRsvpChanges(burst, 'merge')
  }

  const handleQuickAdd = async () => {
    if (isMutationLocked) return
    const name = quickAddName.trim()
    if (!name) return
    const existingIds = new Set([
      ...plan.active_guests.map((g) => g.guest_id),
      ...(pending?.add_guests.map((g) => g.guest_id) ?? []),
    ])
    let n = 1
    while (existingIds.has(`RSVP-${n}`)) n += 1
    const ok = await stageRsvpChanges(
      {
        add_guests: [
          {
            guest_id: `RSVP-${n}`,
            name,
            elderly: quickAddElderly,
            wheelchair_required: false,
            family_group_id: null,
            companion_group_id: null,
            comfort_requirement: quickAddComfort,
            incompatible_guest_ids: [],
            vip: false,
            preferences: {
              preferred_zones: quickAddElderly ? ['warm_heated'] : [],
              prefer_warm_seating: quickAddElderly,
              prefer_quiet_zone: false,
              prefer_with_family: true,
              pinned_table_id: null,
            },
          },
        ],
        cancel_guest_ids: [],
        update_guests: [],
      },
      'merge',
    )
    if (ok) {
      setQuickAddName('')
      setQuickAddElderly(false)
      setQuickAddComfort('STANDARD')
    }
  }

  const handleQuickCancel = async () => {
    if (isMutationLocked || !quickCancelId) return
    const ok = await stageRsvpChanges(
      {
        add_guests: [],
        cancel_guest_ids: [quickCancelId],
        update_guests: [],
      },
      'merge',
    )
    if (ok) setQuickCancelId('')
  }

  const cancelableGuests = plan.active_guests.filter(
    (g) => !(pending?.cancel_guest_ids ?? []).includes(g.guest_id),
  )

  return (
    <div className="space-y-6">
      {/* Header */}
      <section className="rounded-2xl border border-[#E2D7C5] bg-white p-6 shadow-xs flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="rounded-full border border-[#E6D1A5] bg-[#FBF5E8] px-2.5 py-0.5 text-xs font-semibold text-[#8A6620]">
              Minimal-Perturbation Engine
            </span>
            <span
              data-testid="rsvp-plan-status-badge"
              className="rounded-full border border-[#E2D7C5] bg-[#FAF7F2] px-2.5 py-0.5 text-xs font-mono font-bold text-[#6B1D2F]"
            >
              Current Plan: {plan.plan_id} · v{plan.version} ·{' '}
              {plan.revision !== undefined ? `r${plan.revision}` : 'r—'}
            </span>
            {activePendingProposal && (
              <span
                data-testid="rsvp-cold-wave-status-pill"
                className="inline-flex items-center gap-1 rounded-full border border-amber-300 bg-amber-100 px-2.5 py-0.5 text-xs font-semibold text-amber-950"
              >
                <Snowflake className="h-3 w-3 text-amber-800" />
                Cold Wave Pending ({activePendingProposal.proposal_id})
              </span>
            )}
            <ValidationStatusBadge status={plan.validation_report.status} compact />
          </div>
          <h2 className="mt-2 font-serif text-2xl font-bold text-[#241E1C]">
            RSVP Delta Reoptimization Demonstration
          </h2>
          <p className="mt-1 text-sm text-[#635854]">
            Stage late guest additions, cancellations, or preference edits, then
            reoptimize while preserving existing table assignments wherever
            feasible.
          </p>
        </div>

        <div className="text-left lg:text-right text-xs text-[#635854] shrink-0">
          <p className="font-semibold text-[#241E1C]">
            {plan.active_guests.length} active guests seated
          </p>
          <p>
            Updated {new Date(plan.updated_at).toLocaleTimeString()}
          </p>
        </div>
      </section>

      {activePendingProposal && (
        <section
          data-testid="rsvp-pending-cold-wave-notice"
          className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-300 bg-amber-50/90 px-5 py-4 text-xs text-amber-950"
        >
          <div className="flex items-start gap-2.5">
            <Lock className="mt-0.5 h-4 w-4 shrink-0 text-amber-800" />
            <div className="space-y-1">
              <p className="text-sm font-semibold">
                RSVP staging and reoptimization locked while Cold Wave proposal{' '}
                <span className="font-mono">
                  {activePendingProposal.proposal_id}
                </span>{' '}
                is pending
              </p>
              <p>
                Approve or reject the pending Cold Wave proposal before staging,
                clearing, or reoptimizing RSVP changes. Read-only inspection of
                staged changes and movement results remains available.
              </p>
              {hasPending && (
                <p
                  data-testid="rsvp-preserved-queue-note"
                  className="font-semibold text-amber-900"
                >
                  Your previously staged RSVP queue (+{pendingAddCount} added, -
                  {pendingCancelCount} cancelled, {pendingUpdateCount} updated)
                  is preserved safely and will be ready once the Cold Wave
                  proposal is resolved.
                </p>
              )}
            </div>
          </div>
          <button
            type="button"
            onClick={() => setActivePage('cold-wave')}
            className="inline-flex items-center gap-1.5 rounded-xl border border-amber-400 bg-white px-3.5 py-2 font-semibold text-amber-950 hover:bg-amber-100"
          >
            <Snowflake className="h-3.5 w-3.5" />
            Open Cold Wave Mode
          </button>
        </section>
      )}

      {banner &&
        (banner.type === 'error' ||
          (banner.type === 'warning' &&
            banner.title.toLowerCase().includes('rsvp'))) && (
          <section
            data-testid="rsvp-error-notice"
            className={`rounded-2xl border p-4 text-xs ${
              banner.type === 'error'
                ? 'border-red-300 bg-red-50 text-red-950'
                : 'border-amber-300 bg-amber-50 text-amber-950'
            }`}
          >
            <div className="font-semibold">{banner.title}</div>
            <div className="mt-0.5">{banner.message}</div>
          </section>
        )}

      {/* Step 1 & 2: Stage Changes + Trigger Reoptimization */}
      <div className="grid gap-6 lg:grid-cols-2">
        {/* Stage RSVP Changes */}
        <section className="rounded-2xl border border-[#E2D7C5] bg-white p-6 space-y-5">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h3 className="font-serif text-lg font-bold text-[#241E1C]">
                1. Stage RSVP Changes
              </h3>
              <p className="text-xs text-[#635854]">
                Load the realistic +10 additions / -5 cancellations wedding
                burst or queue individual updates.
              </p>
            </div>
            {hasPending && (
              <button
                type="button"
                disabled={isMutationLocked}
                onClick={() => void clearStagedRsvpChanges()}
                className="inline-flex items-center gap-1 rounded-lg border border-red-200 px-2.5 py-1 text-xs font-semibold text-red-700 hover:bg-red-50 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <Trash2 className="h-3.5 w-3.5" />
                Clear Staged
              </button>
            )}
          </div>

          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <label
                htmlFor="rsvp-demo-burst-comfort"
                className="font-semibold text-[#635854]"
              >
                Demo Burst Comfort:
              </label>
              <select
                id="rsvp-demo-burst-comfort"
                aria-label="Demo burst comfort requirement"
                value={demoBurstComfort}
                disabled={isMutationLocked}
                onChange={(e) =>
                  setDemoBurstComfort(e.target.value as ComfortRequirement)
                }
                className="rounded-xl border border-[#E2D7C5] bg-[#FAF7F2] px-2.5 py-1.5 text-xs text-[#241E1C] disabled:opacity-50"
              >
                {COMFORT_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
            <button
              type="button"
              disabled={isMutationLocked}
              onClick={() => void handleStageBurst()}
              className="w-full inline-flex items-center justify-center gap-2 rounded-xl border border-[#D8B4BC] bg-[#F7ECEE] px-4 py-3 text-sm font-semibold text-[#6B1D2F] hover:bg-[#efdce0] disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Layers className="h-4 w-4" />
              Stage Demo RSVP Burst (+10 New Guests, -5 Cancellations)
            </button>
          </div>

          {/* Custom Single Add & Cancel */}
          <div className="grid gap-3 pt-2 border-t border-[#E2D7C5]">
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="text"
                disabled={isMutationLocked}
                value={quickAddName}
                onChange={(e) => setQuickAddName(e.target.value)}
                placeholder="Add single late RSVP guest name"
                className="flex-1 min-w-[180px] rounded-xl border border-[#E2D7C5] bg-[#FAF7F2] px-3 py-2 text-xs focus:border-[#6B1D2F] focus:outline-none disabled:opacity-50"
              />
              <select
                aria-label="Quick Add comfort requirement"
                value={quickAddComfort}
                disabled={isMutationLocked}
                onChange={(e) =>
                  setQuickAddComfort(e.target.value as ComfortRequirement)
                }
                className="rounded-xl border border-[#E2D7C5] bg-[#FAF7F2] px-2.5 py-2 text-xs text-[#241E1C] disabled:opacity-50"
              >
                {COMFORT_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
              <label className="inline-flex items-center gap-1.5 text-xs text-[#635854] cursor-pointer">
                <input
                  type="checkbox"
                  disabled={isMutationLocked}
                  checked={quickAddElderly}
                  onChange={(e) => setQuickAddElderly(e.target.checked)}
                />
                Elderly
              </label>
              <button
                type="button"
                disabled={!quickAddName.trim() || isMutationLocked}
                onClick={() => void handleQuickAdd()}
                className="inline-flex items-center gap-1 rounded-xl border border-[#E2D7C5] bg-white px-3 py-2 text-xs font-semibold text-[#241E1C] hover:bg-[#F3EDE2] disabled:cursor-not-allowed disabled:opacity-50"
              >
                <PlusCircle className="h-3.5 w-3.5 text-emerald-700" />
                Stage +Add
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <select
                value={quickCancelId}
                disabled={isMutationLocked}
                onChange={(e) => setQuickCancelId(e.target.value)}
                aria-label="Select guest to cancel RSVP"
                className="flex-1 min-w-[180px] rounded-xl border border-[#E2D7C5] bg-[#FAF7F2] px-3 py-2 text-xs disabled:opacity-50"
              >
                <option value="">Select active guest to cancel...</option>
                {cancelableGuests.map((g) => (
                  <option key={g.guest_id} value={g.guest_id}>
                    {g.name} ({g.guest_id})
                  </option>
                ))}
              </select>
              <button
                type="button"
                disabled={!quickCancelId || isMutationLocked}
                onClick={() => void handleQuickCancel()}
                className="inline-flex items-center gap-1 rounded-xl border border-[#E2D7C5] bg-white px-3 py-2 text-xs font-semibold text-red-700 hover:bg-red-50 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <UserMinus className="h-3.5 w-3.5" />
                Stage -Cancel
              </button>
            </div>
          </div>

          {/* Pending Summary Box */}
          <div className="rounded-xl border border-[#E2D7C5] bg-[#FAF7F2] p-4 text-xs space-y-2">
            <div className="flex items-center justify-between font-semibold text-[#241E1C]">
              <span>Currently Staged Queue</span>
              <span>
                +{pendingAddCount} Added · -{pendingCancelCount} Cancelled ·{' '}
                {pendingUpdateCount} Updated
              </span>
            </div>
            {hasPending ? (
              <div className="space-y-1 text-[#635854]">
                {pendingAddCount > 0 && (
                  <p>
                    <strong className="text-emerald-800">Additions:</strong>{' '}
                    {pending!.add_guests
                      .map((g) =>
                        g.comfort_requirement &&
                        g.comfort_requirement !== 'STANDARD'
                          ? `${g.name} (${g.comfort_requirement})`
                          : g.name,
                      )
                      .join(', ')}
                  </p>
                )}
                {pendingCancelCount > 0 && (
                  <p>
                    <strong className="text-red-800">Cancellations:</strong>{' '}
                    {pending!.cancel_guest_ids.join(', ')}
                  </p>
                )}
                {pendingUpdateCount > 0 && (
                  <p>
                    <strong className="text-amber-800">Preference Edits:</strong>{' '}
                    {pending!.update_guests.map((u) => u.guest_id).join(', ')}
                  </p>
                )}
              </div>
            ) : (
              <p className="text-[#635854]">
                No RSVP changes staged yet. Click the +10 / -5 button above or
                stage individual changes.
              </p>
            )}
          </div>
        </section>

        {/* Trigger Reoptimization */}
        <section className="rounded-2xl border border-[#E2D7C5] bg-white p-6 flex flex-col justify-between space-y-5">
          <div className="space-y-3">
            <h3 className="font-serif text-lg font-bold text-[#241E1C]">
              2. Execute Minimal-Perturbation Reoptimization
            </h3>
            <p className="text-xs text-[#635854] leading-relaxed">
              The CP-SAT solver keeps hard constraints strict, treats every
              existing guest&apos;s current table as an explicit movement-penalty
              variable, and bumps the plan version only if independent
              validation passes.
            </p>

            <label className="flex items-start gap-2.5 rounded-xl border border-[#E2D7C5] bg-[#FAF7F2] p-3 text-xs cursor-pointer">
              <input
                type="checkbox"
                checked={compareBaseline}
                onChange={(e) => setCompareBaseline(e.target.checked)}
                className="mt-0.5"
              />
              <span>
                <strong className="text-[#241E1C]">
                  Compute real full-reoptimization baseline comparison
                </strong>
                <br />
                Runs a stateless full{' '}
                <code className="font-mono">/seating/optimize</code> solve on
                the updated guest set so movement reduction % is measured
                directly from live solver outputs.
              </span>
            </label>
          </div>

          <div className="space-y-2.5">
            <button
              type="button"
              disabled={isMutationLocked}
              onClick={() =>
                void runReoptimization({
                  minimizeMovement: true,
                  compareWithFullReopt: compareBaseline,
                })
              }
              className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-[#6B1D2F] px-5 py-3 text-sm font-semibold text-white shadow-xs hover:bg-[#4F1321] disabled:cursor-not-allowed disabled:opacity-50"
            >
              <GitCompareArrows className="h-4 w-4" />
              Reoptimize Plan (Minimize Guest Movement)
            </button>

            <button
              type="button"
              disabled={isMutationLocked}
              onClick={() =>
                void runReoptimization({
                  minimizeMovement: false,
                  compareWithFullReopt: false,
                })
              }
              className="w-full inline-flex items-center justify-center gap-2 rounded-xl border border-[#E2D7C5] bg-white px-4 py-2 text-xs font-semibold text-[#635854] hover:bg-[#F3EDE2] disabled:cursor-not-allowed disabled:opacity-50"
            >
              Run Unconstrained Reoptimize (minimize_movement = false)
            </button>
          </div>
        </section>
      </div>

      {/* Reoptimization Results Section */}
      {lastReoptimizationResult && (
        <>
          {/* Failure Banner if Infeasible / Timeout */}
          {(!lastReoptimizationResult.plan ||
            !lastReoptimizationResult.validation_report?.is_hard_valid) && (
            <section className="rounded-2xl border border-red-300 bg-red-50 p-6 space-y-2">
              <div className="flex items-center gap-2.5 text-red-900 font-bold">
                <XCircle className="h-5 w-5" />
                Reoptimization Failed ({lastReoptimizationResult.validation_status})
              </div>
              <p className="text-sm text-red-900">
                {lastReoptimizationResult.previous_plan_preserved
                  ? `Safety guarantee active: Previous valid plan v${lastReoptimizationResult.previous_version} was preserved without corruption.`
                  : 'Reoptimization did not produce a valid plan.'}
              </p>
              {lastReoptimizationResult.diagnostics.length > 0 && (
                <ul className="list-disc list-inside text-xs text-red-900 pt-1">
                  {lastReoptimizationResult.diagnostics.map((d, i) => (
                    <li key={i}>{d}</li>
                  ))}
                </ul>
              )}
            </section>
          )}

          {movementReport && (
            <>
              {/* Before / After Comparison Summary Cards */}
              <section className="rounded-2xl border border-[#E2D7C5] bg-white p-6 space-y-5 shadow-xs">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h3 className="font-serif text-xl font-bold text-[#241E1C]">
                      Before / After Reoptimization Comparison (v
                      {lastReoptimizationResult.previous_version} → v
                      {lastReoptimizationResult.new_version})
                    </h3>
                    <p className="text-xs text-[#635854]">
                      Solver:{' '}
                      <span className="font-mono font-semibold">
                        {lastReoptimizationResult.solver_status}
                      </span>{' '}
                      · Duration:{' '}
                      <span className="font-semibold tabular-nums">
                        {lastReoptimizationResult.solve_duration_ms} ms
                      </span>{' '}
                      · Active guests:{' '}
                      {movementReport.active_guests_before} →{' '}
                      {movementReport.active_guests_after}
                    </p>
                  </div>

                  <ValidationStatusBadge
                    status={lastReoptimizationResult.validation_status}
                  />
                </div>

                {/* Comparison Metrics Grid */}
                <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                  <div className="rounded-xl border border-[#E2D7C5] bg-[#FAF7F2] p-4">
                    <p className="text-xs font-semibold uppercase tracking-wide text-[#635854]">
                      Existing Guests Moved
                    </p>
                    <p className="mt-1 text-3xl font-bold tabular-nums text-[#6B1D2F]">
                      {movementReport.existing_guests_moved}
                    </p>
                    <p className="mt-1 text-xs text-[#635854]">
                      Out of{' '}
                      {movementReport.active_guests_before -
                        movementReport.cancelled_count}{' '}
                      continuing guests
                    </p>
                  </div>

                  <div className="rounded-xl border border-[#E2D7C5] bg-[#FAF7F2] p-4">
                    <p className="text-xs font-semibold uppercase tracking-wide text-[#635854]">
                      RSVP Delta Applied
                    </p>
                    <p className="mt-1 text-2xl font-bold tabular-nums text-[#241E1C]">
                      +{movementReport.added_count} / -
                      {movementReport.cancelled_count}
                    </p>
                    <p className="mt-1 text-xs text-[#635854]">
                      {movementReport.added_count} added ·{' '}
                      {movementReport.cancelled_count} removed ·{' '}
                      {movementReport.updated_count} edited
                    </p>
                  </div>

                  <div className="rounded-xl border border-[#E2D7C5] bg-[#FAF7F2] p-4">
                    <p className="text-xs font-semibold uppercase tracking-wide text-[#635854]">
                      Tables Affected
                    </p>
                    <p className="mt-1 text-3xl font-bold tabular-nums text-[#241E1C]">
                      {movementReport.tables_affected_count}
                    </p>
                    <p className="mt-1 text-xs font-mono text-[#635854] truncate">
                      {movementReport.affected_table_ids.join(', ') || 'None'}
                    </p>
                  </div>

                  <div className="rounded-xl border border-[#E6D1A5] bg-[#FBF5E8] p-4">
                    <p className="text-xs font-semibold uppercase tracking-wide text-[#8A6620]">
                      Calculated Movement Reduction
                    </p>
                    {baselineComparison ? (
                      <>
                        <p className="mt-1 text-3xl font-bold tabular-nums text-[#241E1C]">
                          {baselineComparison.reductionPercent !== null
                            ? `${baselineComparison.reductionPercent}%`
                            : '0%'}
                        </p>
                        <p className="mt-1 text-xs text-[#635854]">
                          {baselineComparison.minimalMoved} moved vs{' '}
                          {baselineComparison.fullMoved} in unconstrained
                          re-solve ({baselineComparison.guestsMovedSaved} moves
                          prevented)
                        </p>
                      </>
                    ) : (
                      <>
                        <p className="mt-1 text-lg font-bold text-[#241E1C]">
                          Not Measured
                        </p>
                        <p className="mt-1 text-xs text-[#635854]">
                          Enable baseline comparison above to compute live
                          savings against full reoptimization.
                        </p>
                      </>
                    )}
                  </div>
                </div>

                {/* Hard & Soft Validation Callouts */}
                <div className="grid gap-4 md:grid-cols-2">
                  <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-4 text-xs flex items-start gap-2.5">
                    <CheckCircle2 className="h-4 w-4 text-emerald-700 shrink-0 mt-0.5" />
                    <div>
                      <p className="font-bold text-emerald-950">
                        Hard Constraints:{' '}
                        {lastReoptimizationResult.validation_report?.is_hard_valid
                          ? '0 Violations Verified'
                          : 'Violation Detected'}
                      </p>
                      <p className="mt-0.5 text-emerald-900">
                        Checked{' '}
                        {
                          lastReoptimizationResult.validation_report
                            ?.total_guests_checked
                        }{' '}
                        guests across{' '}
                        {
                          lastReoptimizationResult.validation_report
                            ?.total_tables_used
                        }{' '}
                        tables. Cancelled guests removed, capacities &amp;
                        wheelchairs enforced.
                      </p>
                    </div>
                  </div>

                  <div className="rounded-xl border border-[#E2D7C5] bg-[#FAF7F2] p-4 text-xs flex items-start gap-2.5">
                    <AlertTriangle className="h-4 w-4 text-[#B68D40] shrink-0 mt-0.5" />
                    <div>
                      <p className="font-bold text-[#241E1C]">
                        Soft Preference Violations:{' '}
                        {lastReoptimizationResult.preference_violations.length}
                      </p>
                      <p className="mt-0.5 text-[#635854]">
                        {lastReoptimizationResult.preference_violations.length ===
                        0
                          ? 'All elderly warm-seating, family grouping, and VIP preferences preserved.'
                          : lastReoptimizationResult.preference_violations
                              .slice(0, 2)
                              .map((v) => v.message)
                              .join(' · ')}
                      </p>
                    </div>
                  </div>
                </div>
              </section>

              {/* Individual Guest Movement Records */}
              <section className="rounded-2xl border border-[#E2D7C5] bg-white overflow-hidden shadow-xs">
                <div className="border-b border-[#E2D7C5] px-5 py-4 flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h3 className="font-serif text-lg font-bold text-[#241E1C]">
                      Individual Guest Movement Records
                    </h3>
                    <p className="text-xs text-[#635854]">
                      Showing verified table transitions and constraint-backed
                      explanations.
                    </p>
                  </div>

                  <div className="flex flex-wrap gap-1.5">
                    {(
                      [
                        ['all', 'All'],
                        ['moved', 'Moved Existing'],
                        ['changes', 'All Changes'],
                        ['stayed', 'Unchanged'],
                      ] as const
                    ).map(([id, label]) => (
                      <button
                        key={id}
                        type="button"
                        onClick={() => setMovementFilter(id)}
                        className={`rounded-lg px-3 py-1.5 text-xs font-semibold ${
                          movementFilter === id
                            ? 'bg-[#6B1D2F] text-white'
                            : 'bg-[#FAF7F2] text-[#635854] hover:bg-[#F3EDE2]'
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="overflow-x-auto max-h-[420px]">
                  <table className="w-full text-left text-sm">
                    <thead className="sticky top-0 bg-[#FAF7F2] text-xs font-semibold uppercase tracking-wide text-[#635854] border-b border-[#E2D7C5]">
                      <tr>
                        <th className="px-5 py-3">Guest</th>
                        <th className="px-4 py-3">Status</th>
                        <th className="px-4 py-3">Previous → New Table</th>
                        <th className="px-5 py-3">Explanation</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#E2D7C5]/70">
                      {filteredMovements.map((m) => (
                        <tr
                          key={m.guest_id}
                          className={
                            m.moved && !m.is_newly_added && !m.is_cancelled
                              ? 'bg-amber-50/50'
                              : m.is_newly_added
                                ? 'bg-emerald-50/40'
                                : m.is_cancelled
                                  ? 'bg-red-50/40'
                                  : ''
                          }
                        >
                          <td className="px-5 py-3">
                            <p className="font-semibold text-[#241E1C]">
                              {m.guest_name}
                            </p>
                            <p className="font-mono text-xs text-[#635854]">
                              {m.guest_id}
                            </p>
                          </td>
                          <td className="px-4 py-3">
                            {m.is_newly_added ? (
                              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2.5 py-0.5 text-xs font-semibold text-emerald-900">
                                <UserPlus className="h-3 w-3" />
                                Added
                              </span>
                            ) : m.is_cancelled ? (
                              <span className="inline-flex items-center gap-1 rounded-full bg-red-100 px-2.5 py-0.5 text-xs font-semibold text-red-900">
                                <UserMinus className="h-3 w-3" />
                                Cancelled
                              </span>
                            ) : m.moved ? (
                              <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2.5 py-0.5 text-xs font-semibold text-amber-900">
                                Moved
                              </span>
                            ) : (
                              <span className="rounded-full bg-stone-100 px-2.5 py-0.5 text-xs font-medium text-stone-700">
                                Stayed
                              </span>
                            )}
                          </td>
                          <td className="px-4 py-3 font-mono text-xs">
                            <span className="inline-flex items-center gap-1.5">
                              <span>{m.previous_table_id ?? '—'}</span>
                              <ArrowRight className="h-3 w-3 text-[#635854]" />
                              <span className="font-bold text-[#241E1C]">
                                {m.new_table_id ?? 'Removed'}
                              </span>
                            </span>
                          </td>
                          <td className="px-5 py-3 text-xs text-[#635854]">
                            {m.reason}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>

              {/* Highlighted Visual Seating Chart */}
              <section className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="font-serif text-xl font-bold text-[#241E1C]">
                      Highlighted Seating Chart After Reoptimization
                    </h3>
                    <p className="text-xs text-[#635854]">
                      Affected tables, moved guests, and newly added guests are
                      highlighted below.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setActivePage('chart')}
                    className="rounded-xl border border-[#E2D7C5] bg-white px-3.5 py-2 text-xs font-semibold text-[#6B1D2F] hover:bg-[#F3EDE2]"
                  >
                    Open Full Seating Chart View
                  </button>
                </div>

                <SpatialSeatingGrid
                  venue={plan.venue}
                  guests={plan.active_guests}
                  assignments={plan.assignments}
                  tableSummaries={plan.table_summaries}
                  movementReport={movementReport}
                  highlightChanges
                />
              </section>
            </>
          )}
        </>
      )}
    </div>
  )
}
