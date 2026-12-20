import {
  Accessibility,
  AlertTriangle,
  Armchair,
  Building2,
  FileSpreadsheet,
  Flame,
  FolderOpen,
  GitCompareArrows,
  Layers,
  RotateCcw,
  Snowflake,
  Sparkles,
  Users,
} from 'lucide-react'
import { useMemo, useState, type FormEvent } from 'react'
import {
  OperationalStateBadge,
  ValidationStatusBadge,
  ZoneBadge,
} from '../components/ZoneBadge'
import { useOptionalAuth } from '../context/AuthContext'
import { useSeating } from '../context/SeatingContext'
import { normalizeZoneId, resolveVenueZones } from '../utils/physicalZones'

export function DashboardPage() {
  const { authEnabled } = useOptionalAuth()
  const {
    venue,
    guests,
    plan,
    venueValidation,
    pendingColdWaveProposal,
    isDemoEvent,
    busyAction,
    loadSampleDemo,
    loadPlanById,
    generateSeatingPlan,
    resetWorkspace,
    setActivePage,
  } = useSeating()

  const activePendingProposal = plan
    ? (pendingColdWaveProposal ?? plan.pending_cold_wave_proposal ?? null)
    : null

  const [planIdInput, setPlanIdInput] = useState('')
  const [customPlanId, setCustomPlanId] = useState('')

  const handleLoadPlan = (e: FormEvent) => {
    e.preventDefault()
    if (!planIdInput.trim()) return
    void loadPlanById(planIdInput)
  }

  const elderlyCount = guests.filter((g) => g.elderly).length
  const wheelchairCount = guests.filter((g) => g.wheelchair_required).length
  const vipCount = guests.filter((g) => g.vip).length

  const zoneResolution = useMemo(
    () => (venue ? resolveVenueZones(venue) : null),
    [venue],
  )
  const capacitySummary = zoneResolution?.capacitySummary

  const totalTables =
    venueValidation?.metrics.table_count ?? venue?.tables.length ?? 0
  const totalCapacity =
    venueValidation?.metrics.total_capacity ??
    capacitySummary?.structuralTotalCapacity ??
    0
  const structuralWarmShelteredSeats =
    venueValidation?.metrics.warm_sheltered_seats ??
    capacitySummary?.structuralWarmCapacity ??
    0
  const fullyProtectiveWarmSeats =
    capacitySummary?.fullyProtectiveWarmCapacity ?? structuralWarmShelteredSeats
  const accessibleSlots =
    venueValidation?.metrics.accessible_wheelchair_slots ?? 0

  const pending = plan?.pending_rsvp_changes
  const pendingAdd = pending?.add_guests.length ?? 0
  const pendingCancel = pending?.cancel_guest_ids.length ?? 0
  const pendingUpdate = pending?.update_guests.length ?? 0
  const totalPending = pendingAdd + pendingCancel + pendingUpdate

  if (!venue) {
    return (
      <div className="space-y-8">
        {/* Hero Onboarding */}
        <section className="rounded-2xl border border-[#E2D7C5] bg-white p-6 sm:p-10 shadow-xs">
          <div className="max-w-3xl">
            <span className="inline-flex items-center gap-1.5 rounded-full border border-[#E6D1A5] bg-[#FBF5E8] px-3 py-1 text-xs font-semibold text-[#8A6620]">
              Winter Wedding Operations Suite
            </span>
            <h2 className="mt-4 font-serif text-3xl sm:text-4xl font-bold tracking-tight text-[#241E1C]">
              Winter-aware seating optimization with minimal-perturbation RSVP updates.
            </h2>
            <p className="mt-3 text-base text-[#635854] leading-relaxed">
              Seat elderly elders away from winter draughts, guarantee wheelchair
              table slots, honor family clusters and incompatibilities, and
              absorb last-minute RSVP bursts without reshuffling the entire
              hall.
            </p>

            <div className="mt-7 flex flex-wrap gap-3">
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() =>
                  void loadSampleDemo({ createPlanImmediately: true })
                }
                className="inline-flex items-center gap-2 rounded-xl bg-[#6B1D2F] px-5 py-3 text-sm font-semibold text-white shadow-xs hover:bg-[#4F1321] disabled:opacity-60 transition-colors"
              >
                <Sparkles className="h-4 w-4" />
                Load &amp; Optimize Sample Wedding
              </button>
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() =>
                  void loadSampleDemo({ createPlanImmediately: false })
                }
                className="inline-flex items-center gap-2 rounded-xl border border-[#D8B4BC] bg-[#F7ECEE] px-5 py-3 text-sm font-semibold text-[#6B1D2F] hover:bg-[#efdce0] disabled:opacity-60 transition-colors"
              >
                Load Sample Event as Editable Draft
              </button>
            </div>
          </div>

          {/* Load Existing Plan ID */}
          <form
            onSubmit={handleLoadPlan}
            className="mt-8 border-t border-[#E2D7C5] pt-6 flex flex-col sm:flex-row sm:items-end gap-3 max-w-xl"
          >
            <div className="flex-1">
              <label
                htmlFor="existing-plan-id"
                className="block text-xs font-semibold uppercase tracking-wide text-[#635854]"
              >
                Restore Saved Seating Plan by ID
              </label>
              <input
                id="existing-plan-id"
                type="text"
                value={planIdInput}
                onChange={(e) => setPlanIdInput(e.target.value)}
                placeholder="e.g. plan-ab12cd34"
                className="mt-1.5 w-full rounded-xl border border-[#E2D7C5] bg-[#FAF7F2] px-3.5 py-2.5 text-sm text-[#241E1C] focus:border-[#6B1D2F] focus:outline-none"
              />
            </div>
            <button
              type="submit"
              disabled={!planIdInput.trim() || busyAction !== null}
              className="inline-flex items-center justify-center gap-2 rounded-xl border border-[#E2D7C5] bg-white px-4 py-2.5 text-sm font-semibold text-[#241E1C] hover:bg-[#F3EDE2] disabled:opacity-50"
            >
              <FolderOpen className="h-4 w-4 text-[#6B1D2F]" />
              Load Plan
            </button>
          </form>
        </section>

        {/* Highlights */}
        <div className="grid gap-4 md:grid-cols-3">
          <div className="rounded-2xl border border-[#E2D7C5] bg-white p-5">
            <Flame className="h-6 w-6 text-amber-700" />
            <h3 className="mt-3 font-serif text-lg font-semibold">
              Winter Micro-Climate Zones
            </h3>
            <p className="mt-1.5 text-sm text-[#635854]">
              Models heated pavilions, sheltered neutral tables, and open-air
              draught zones so elderly guests stay comfortable.
            </p>
          </div>
          <div className="rounded-2xl border border-[#E2D7C5] bg-white p-5">
            <Accessibility className="h-6 w-6 text-teal-700" />
            <h3 className="mt-3 font-serif text-lg font-semibold">
              Verified Hard Constraints
            </h3>
            <p className="mt-1.5 text-sm text-[#635854]">
              Independent validator verifies capacity, wheelchair access, and
              incompatible pairs independently of the CP-SAT solver.
            </p>
          </div>
          <div className="rounded-2xl border border-[#E2D7C5] bg-white p-5">
            <GitCompareArrows className="h-6 w-6 text-[#6B1D2F]" />
            <h3 className="mt-3 font-serif text-lg font-semibold">
              Minimal-Perturbation RSVP Delta
            </h3>
            <p className="mt-1.5 text-sm text-[#635854]">
              Add late guests and absorb cancellations while explicitly
              minimizing disruption to already-seated families.
            </p>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="space-y-6">
      {/* Event Header Card */}
      <section className="rounded-2xl border border-[#E2D7C5] bg-white p-6 shadow-xs">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              {isDemoEvent && (
                <span className="rounded-full border border-[#E6D1A5] bg-[#FBF5E8] px-2.5 py-0.5 text-xs font-semibold text-[#8A6620]">
                  Sample Demo Event
                </span>
              )}
              <ValidationStatusBadge
                status={plan ? plan.validation_report.status : 'DRAFT'}
              />
              {plan && (
                <span className="rounded-full border border-[#E2D7C5] bg-[#FAF7F2] px-2.5 py-0.5 text-xs font-mono text-[#635854]">
                  Plan {plan.plan_id} · v{plan.version} ·{' '}
                  {plan.revision !== undefined ? `r${plan.revision}` : 'r—'}
                </span>
              )}
            </div>
            <h2 className="mt-2.5 font-serif text-2xl sm:text-3xl font-bold text-[#241E1C]">
              {venue.name}
            </h2>
            <p className="mt-1 text-sm text-[#635854]">
              Venue ID: <span className="font-mono">{venue.venue_id}</span>
              {venue.notes ? ` · ${venue.notes}` : ''}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {!plan && (
              <div className="flex items-center gap-2">
                {!authEnabled && (
                  <input
                    type="text"
                    value={customPlanId}
                    onChange={(e) => setCustomPlanId(e.target.value)}
                    placeholder="Optional plan ID"
                    aria-label="Optional plan ID"
                    className="w-36 rounded-xl border border-[#E2D7C5] bg-[#FAF7F2] px-3 py-2 text-xs focus:border-[#6B1D2F] focus:outline-none"
                  />
                )}
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() =>
                    void generateSeatingPlan(authEnabled ? undefined : customPlanId)
                  }
                  className="inline-flex items-center gap-2 rounded-xl bg-[#6B1D2F] px-4 py-2.5 text-sm font-semibold text-white hover:bg-[#4F1321] disabled:opacity-60"
                >
                  <Sparkles className="h-4 w-4" />
                  Generate Seating
                </button>
              </div>
            )}

            {plan && (
              <button
                type="button"
                onClick={() => setActivePage('chart')}
                className="inline-flex items-center gap-2 rounded-xl bg-[#6B1D2F] px-4 py-2.5 text-sm font-semibold text-white hover:bg-[#4F1321]"
              >
                <Armchair className="h-4 w-4" />
                View Seating Chart
              </button>
            )}

            <button
              type="button"
              onClick={resetWorkspace}
              className="inline-flex items-center gap-1.5 rounded-xl border border-[#E2D7C5] bg-white px-3.5 py-2.5 text-sm font-medium text-[#635854] hover:bg-[#F3EDE2]"
            >
              <RotateCcw className="h-4 w-4" />
              Switch / Reset
            </button>
          </div>
        </div>
      </section>

      {/* Pending Cold Wave Proposal Summary */}
      {plan && activePendingProposal && (
        <section
          data-testid="dashboard-pending-cold-wave-card"
          className="rounded-2xl border border-amber-300 bg-amber-50/70 p-5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4"
        >
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <Snowflake className="h-4 w-4 text-amber-800" />
              <p className="text-sm font-bold text-[#241E1C]">
                Pending Cold Wave Proposal (Awaiting Review)
              </p>
              <OperationalStateBadge
                state={activePendingProposal.target_operational_state}
                compact
              />
            </div>
            <p className="text-xs text-[#635854]">
              Target zone:{' '}
              <span className="font-semibold text-[#241E1C]">
                {zoneResolution?.zoneById.get(
                  normalizeZoneId(activePendingProposal.target_zone_id) ?? '',
                )?.name ?? activePendingProposal.target_zone_id}
              </span>{' '}
              (<span className="font-mono">{activePendingProposal.target_zone_id}</span>) · Proposal{' '}
              <span className="font-mono">{activePendingProposal.proposal_id}</span>{' '}
              · Created {activePendingProposal.created_at}
            </p>
            <p className="text-xs text-amber-950">
              Solver: {activePendingProposal.solver_status} · Unprotected:{' '}
              {activePendingProposal.unprotected_count} (REQUIRES_WARM:{' '}
              {activePendingProposal.requires_warm_unprotected_count},
              COLD_SENSITIVE:{' '}
              {activePendingProposal.cold_sensitive_unprotected_count}) · Pin
              overrides: {activePendingProposal.pin_override_count}. Active
              seating v{plan.version} ·{' '}
              {plan.revision !== undefined ? `r${plan.revision}` : 'r—'} remains
              unchanged until approved.
            </p>
          </div>
          <button
            type="button"
            onClick={() => setActivePage('cold-wave')}
            className="inline-flex items-center gap-2 rounded-xl bg-[#6B1D2F] px-4 py-2.5 text-sm font-semibold text-white hover:bg-[#4F1321] shrink-0"
          >
            <Snowflake className="h-4 w-4" />
            Review Cold Wave Proposal
          </button>
        </section>
      )}

      {/* Pending RSVP Banner */}
      {plan && totalPending > 0 && (
        <section className="rounded-2xl border border-[#D8B4BC] bg-[#F7ECEE] p-5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div>
            <p className="text-sm font-bold text-[#4F1321]">
              {totalPending} Staged RSVP Change{totalPending === 1 ? '' : 's'}{' '}
              Awaiting Reoptimization
            </p>
            <p className="mt-0.5 text-xs text-[#6B1D2F]">
              +{pendingAdd} guest additions · -{pendingCancel} cancellations ·{' '}
              {pendingUpdate} preference updates on plan v{plan.version}
            </p>
          </div>
          <button
            type="button"
            onClick={() => setActivePage('rsvp')}
            className="inline-flex items-center gap-2 rounded-xl bg-[#6B1D2F] px-4 py-2.5 text-sm font-semibold text-white hover:bg-[#4F1321] shrink-0"
          >
            <GitCompareArrows className="h-4 w-4" />
            Review &amp; Reoptimize
          </button>
        </section>
      )}

      {/* Primary KPI Grid */}
      <section className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <div className="rounded-2xl border border-[#E2D7C5] bg-white p-5">
          <div className="flex items-center justify-between text-xs font-semibold uppercase tracking-wide text-[#635854]">
            <span>Active Guests</span>
            <Users className="h-4 w-4 text-[#6B1D2F]" />
          </div>
          <p className="mt-2 text-3xl font-bold tabular-nums text-[#241E1C]">
            {guests.length}
          </p>
          <p className="mt-1 text-xs text-[#635854]">
            {vipCount} VIP · {totalCapacity - guests.length} spare venue seats
          </p>
        </div>

        <div className="rounded-2xl border border-[#E2D7C5] bg-white p-5">
          <div className="flex items-center justify-between text-xs font-semibold uppercase tracking-wide text-[#635854]">
            <span>Tables &amp; Capacity</span>
            <Building2 className="h-4 w-4 text-[#B68D40]" />
          </div>
          <p className="mt-2 text-3xl font-bold tabular-nums text-[#241E1C]">
            {totalCapacity}{' '}
            <span className="text-base font-normal text-[#635854]">
              seats
            </span>
          </p>
          <p className="mt-1 text-xs text-[#635854]">
            Across {totalTables} tables ·{' '}
            {zoneResolution?.groups.length ?? 0} physical zones (
            {totalCapacity > 0
              ? `${Math.round((guests.length / totalCapacity) * 100)}%`
              : '0%'}{' '}
            utilized)
          </p>
          {capacitySummary && capacitySummary.unavailableTotalCapacity > 0 && (
            <p className="mt-1 text-[11px] font-medium text-red-800">
              Unavailable capacity: {capacitySummary.unavailableTotalCapacity}{' '}
              seats ({capacitySummary.operationalUsableCapacity} usable)
            </p>
          )}
        </div>

        <div className="rounded-2xl border border-[#E2D7C5] bg-white p-5">
          <div className="flex items-center justify-between text-xs font-semibold uppercase tracking-wide text-[#635854]">
            <span>Warm Capacity Status</span>
            <Flame className="h-4 w-4 text-amber-700" />
          </div>
          <p className="mt-2 text-3xl font-bold tabular-nums text-[#241E1C]">
            {fullyProtectiveWarmSeats}{' '}
            <span className="text-base font-normal text-[#635854]">
              NORMAL warm seats
            </span>
          </p>
          <p className="mt-1 text-xs text-[#635854]">
            Structural warm/sheltered capacity: {structuralWarmShelteredSeats}{' '}
            seats · Elderly guests: {elderlyCount}
          </p>
          {capacitySummary &&
            (capacitySummary.reducedHeatingTotalCapacity > 0 ||
              capacitySummary.heaterFailureTotalCapacity > 0 ||
              capacitySummary.unavailableWarmCapacity > 0) && (
              <p className="mt-1 text-[11px] text-amber-900">
                {capacitySummary.reducedHeatingTotalCapacity > 0
                  ? `Reduced heating: ${capacitySummary.reducedHeatingTotalCapacity} seats. `
                  : ''}
                {capacitySummary.heaterFailureTotalCapacity > 0
                  ? `Heater failure: ${capacitySummary.heaterFailureTotalCapacity} seats. `
                  : ''}
                {capacitySummary.unavailableWarmCapacity > 0
                  ? `Unavailable warm: ${capacitySummary.unavailableWarmCapacity} seats.`
                  : ''}
              </p>
            )}
          {capacitySummary && capacitySummary.unresolvedCapacity > 0 && (
            <p className="mt-1 text-[11px] font-medium text-red-800">
              Unresolved capacity: {capacitySummary.unresolvedCapacity} seats.
            </p>
          )}
        </div>

        <div className="rounded-2xl border border-[#E2D7C5] bg-white p-5">
          <div className="flex items-center justify-between text-xs font-semibold uppercase tracking-wide text-[#635854]">
            <span>Wheelchair Accessibility</span>
            <Accessibility className="h-4 w-4 text-teal-700" />
          </div>
          <p className="mt-2 text-3xl font-bold tabular-nums text-[#241E1C]">
            {wheelchairCount}{' '}
            <span className="text-base font-normal text-[#635854]">
              / {accessibleSlots} slots
            </span>
          </p>
          <p className="mt-1 text-xs text-[#635854]">
            {venueValidation?.metrics.accessible_table_count ?? 0} accessible
            tables configured
          </p>
        </div>
      </section>

      {/* Physical Zone Status Summary */}
      {zoneResolution && (
        <section className="rounded-2xl border border-[#E2D7C5] bg-white p-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Layers className="h-4 w-4 text-[#6B1D2F]" />
              <h3 className="font-serif text-base font-bold text-[#241E1C]">
                Physical Venue Zones ({zoneResolution.groups.length})
              </h3>
              {zoneResolution.isLegacySynthesized && (
                <span className="rounded-full border border-stone-300 bg-stone-100 px-2 py-0.5 text-[10px] font-medium text-stone-700">
                  Legacy Synthesized
                </span>
              )}
            </div>
            <button
              type="button"
              onClick={() => setActivePage('venue')}
              className="text-xs font-semibold text-[#6B1D2F] hover:underline"
            >
              Inspect Zone Configuration →
            </button>
          </div>

          {zoneResolution.issues.length > 0 && (
            <div className="rounded-xl border border-red-300 bg-red-50 px-3 py-2 text-xs text-red-900 flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 text-red-700 shrink-0" />
              <span>
                {zoneResolution.issues.length} physical zone reference issue
                {zoneResolution.issues.length === 1 ? '' : 's'} detected (
                {zoneResolution.unresolvedTables.length} unresolved table
                {zoneResolution.unresolvedTables.length === 1 ? '' : 's'}).
              </span>
            </div>
          )}

          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {zoneResolution.groups.map(({ zone, tables, totalCapacity: cap }) => (
              <div
                key={zone.zone_id}
                className="rounded-xl border border-[#E2D7C5] bg-[#FAF7F2]/60 p-3.5 space-y-2"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-semibold text-[#241E1C]">
                    {zone.name}
                  </span>
                  <span className="font-mono text-[11px] text-[#635854]">
                    {zone.zone_id}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <ZoneBadge zone={zone.thermal_classification} />
                  <OperationalStateBadge state={zone.operational_state} compact />
                </div>
                <p className="text-xs text-[#635854] tabular-nums">
                  {tables.length} table{tables.length === 1 ? '' : 's'} · {cap}{' '}
                  seats
                </p>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Quick Organizer Actions + Load Another Plan */}
      <div className="grid gap-6 lg:grid-cols-3">
        <section className="lg:col-span-2 rounded-2xl border border-[#E2D7C5] bg-white p-6">
          <h3 className="font-serif text-lg font-bold text-[#241E1C]">
            Organizer Workflow Actions
          </h3>
          <p className="mt-1 text-xs text-[#635854]">
            Jump directly to any stage of your winter event seating workflow.
          </p>
          <div className="mt-4 grid gap-3 sm:grid-cols-2">
            <button
              type="button"
              onClick={() => setActivePage('guests')}
              className="flex items-start gap-3 rounded-xl border border-[#E2D7C5] bg-[#FAF7F2] p-4 text-left hover:border-[#6B1D2F] transition-colors"
            >
              <Users className="h-5 w-5 text-[#6B1D2F] shrink-0 mt-0.5" />
              <div>
                <p className="text-sm font-semibold text-[#241E1C]">
                  Manage Guests &amp; Preferences
                </p>
                <p className="mt-0.5 text-xs text-[#635854]">
                  Add guests, mark elderly/wheelchair/VIP, set incompatibilities
                  or cancel RSVPs.
                </p>
              </div>
            </button>

            <button
              type="button"
              onClick={() => setActivePage('guests')}
              className="flex items-start gap-3 rounded-xl border border-[#E2D7C5] bg-[#FAF7F2] p-4 text-left hover:border-[#6B1D2F] transition-colors"
            >
              <FileSpreadsheet className="h-5 w-5 text-[#B68D40] shrink-0 mt-0.5" />
              <div>
                <p className="text-sm font-semibold text-[#241E1C]">
                  Import Guest CSV
                </p>
                <p className="mt-0.5 text-xs text-[#635854]">
                  Upload validated guest rosters via S3/object storage &amp;
                  import into your event.
                </p>
              </div>
            </button>

            <button
              type="button"
              onClick={() => setActivePage('venue')}
              className="flex items-start gap-3 rounded-xl border border-[#E2D7C5] bg-[#FAF7F2] p-4 text-left hover:border-[#6B1D2F] transition-colors"
            >
              <Building2 className="h-5 w-5 text-amber-700 shrink-0 mt-0.5" />
              <div>
                <p className="text-sm font-semibold text-[#241E1C]">
                  Inspect Venue &amp; Winter Zones
                </p>
                <p className="mt-0.5 text-xs text-[#635854]">
                  Verify heated, sheltered, draught-exposed &amp; accessible
                  tables.
                </p>
              </div>
            </button>

            <button
              type="button"
              onClick={() => setActivePage(plan ? 'rsvp' : 'results')}
              className="flex items-start gap-3 rounded-xl border border-[#E2D7C5] bg-[#FAF7F2] p-4 text-left hover:border-[#6B1D2F] transition-colors"
            >
              <GitCompareArrows className="h-5 w-5 text-[#6B1D2F] shrink-0 mt-0.5" />
              <div>
                <p className="text-sm font-semibold text-[#241E1C]">
                  {plan
                    ? 'RSVP Reoptimization Demo'
                    : 'Optimization Diagnostics'}
                </p>
                <p className="mt-0.5 text-xs text-[#635854]">
                  {plan
                    ? 'Simulate +10/-5 late RSVP changes with minimal table disruption.'
                    : 'Inspect solver status and constraint validation reports.'}
                </p>
              </div>
            </button>
          </div>
        </section>

        <section className="rounded-2xl border border-[#E2D7C5] bg-white p-6 flex flex-col justify-between">
          <div>
            <h3 className="font-serif text-lg font-bold text-[#241E1C]">
              Load or Switch Plan
            </h3>
            <p className="mt-1 text-xs text-[#635854]">
              Retrieve an existing plan stored in DynamoDB / backend state by
              its plan ID, or reload the demo wedding.
            </p>
            <form onSubmit={handleLoadPlan} className="mt-4 space-y-2.5">
              <input
                type="text"
                value={planIdInput}
                onChange={(e) => setPlanIdInput(e.target.value)}
                placeholder="Enter plan ID (e.g. plan-...)"
                className="w-full rounded-xl border border-[#E2D7C5] bg-[#FAF7F2] px-3 py-2 text-sm focus:border-[#6B1D2F] focus:outline-none"
              />
              <button
                type="submit"
                disabled={!planIdInput.trim() || busyAction !== null}
                className="w-full inline-flex items-center justify-center gap-2 rounded-xl border border-[#E2D7C5] bg-[#FAF7F2] px-3.5 py-2 text-sm font-semibold text-[#241E1C] hover:bg-[#F3EDE2] disabled:opacity-50"
              >
                <FolderOpen className="h-4 w-4 text-[#6B1D2F]" />
                Load Plan by ID
              </button>
            </form>
          </div>

          <div className="mt-5 border-t border-[#E2D7C5] pt-4">
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() =>
                void loadSampleDemo({ createPlanImmediately: true })
              }
              className="w-full inline-flex items-center justify-center gap-2 rounded-xl border border-[#D8B4BC] bg-[#F7ECEE] px-3.5 py-2 text-xs font-semibold text-[#6B1D2F] hover:bg-[#efdce0] disabled:opacity-50"
            >
              <Sparkles className="h-3.5 w-3.5" />
              Reload Fresh Demo Wedding (v1)
            </button>
          </div>
        </section>
      </div>
    </div>
  )
}
