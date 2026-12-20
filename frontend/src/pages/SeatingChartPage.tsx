import { GitCompareArrows, Sparkles } from 'lucide-react'
import { useMemo, useState } from 'react'
import { SpatialSeatingGrid } from '../components/SpatialSeatingGrid'
import { OperationalStateBadge } from '../components/ZoneBadge'
import { useSeating } from '../context/SeatingContext'
import { resolveVenueZones } from '../utils/physicalZones'

export function SeatingChartPage() {
  const {
    venue,
    guests,
    plan,
    lastOptimizationResult,
    lastReoptimizationResult,
    busyAction,
    generateSeatingPlan,
    setActivePage,
  } = useSeating()

  const movementReport = lastReoptimizationResult?.movement_report ?? null
  const [highlightChanges, setHighlightChanges] = useState(true)
  const zoneResolution = useMemo(
    () => (venue ? resolveVenueZones(venue) : null),
    [venue],
  )

  if (!venue) {
    return (
      <div className="rounded-2xl border border-[#E2D7C5] bg-white p-8 text-center">
        <p className="font-serif text-xl font-bold text-[#241E1C]">
          No Seating Chart Available Yet
        </p>
        <p className="mt-2 text-sm text-[#635854]">
          Load the sample demo event or create a seating plan from the
          Dashboard first.
        </p>
        <button
          type="button"
          onClick={() => setActivePage('dashboard')}
          className="mt-5 rounded-xl bg-[#6B1D2F] px-4 py-2.5 text-sm font-semibold text-white hover:bg-[#4F1321]"
        >
          Go to Dashboard
        </button>
      </div>
    )
  }

  const assignments =
    plan?.assignments ?? lastOptimizationResult?.plan?.assignments ?? []
  const tableSummaries =
    plan?.table_summaries ?? lastOptimizationResult?.plan?.table_summaries ?? []

  if (assignments.length === 0) {
    return (
      <div className="rounded-2xl border border-[#E2D7C5] bg-white p-8 text-center space-y-4">
        <p className="font-serif text-xl font-bold text-[#241E1C]">
          {venue.name} has {guests.length} draft guest(s), not optimized yet
        </p>
        <p className="text-sm text-[#635854]">
          Run the CP-SAT seating optimizer to assign guests to tables and inspect
          the interactive seating chart.
        </p>
        <button
          type="button"
          disabled={busyAction !== null || guests.length === 0}
          onClick={() => void generateSeatingPlan()}
          className="inline-flex items-center gap-2 rounded-xl bg-[#6B1D2F] px-5 py-2.5 text-sm font-semibold text-white hover:bg-[#4F1321] disabled:opacity-60"
        >
          <Sparkles className="h-4 w-4" />
          Generate Seating Plan
        </button>
      </div>
    )
  }

  return (
    <div className="space-y-5">
      <section className="rounded-2xl border border-[#E2D7C5] bg-white p-5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h2 className="font-serif text-2xl font-bold text-[#241E1C]">
            Interactive Seating Chart
          </h2>
          <p className="text-sm text-[#635854]">
            {venue.name} · {assignments.length} assigned guests across{' '}
            {venue.tables.length} tables in{' '}
            {zoneResolution?.groups.length ?? 0} physical zone
            {zoneResolution?.groups.length === 1 ? '' : 's'}
          </p>
          {zoneResolution &&
            zoneResolution.groups.some(
              (g) => g.zone.operational_state !== 'NORMAL',
            ) && (
              <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
                <span className="font-semibold text-[#635854]">
                  Non-normal zones:
                </span>
                {zoneResolution.groups
                  .filter((g) => g.zone.operational_state !== 'NORMAL')
                  .map(({ zone }) => (
                    <span
                      key={zone.zone_id}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-[#E2D7C5] bg-[#FAF7F2] px-2 py-0.5"
                    >
                      <span className="font-medium text-[#241E1C]">
                        {zone.name}
                      </span>
                      <span className="font-mono text-[11px] text-[#635854]">
                        ({zone.zone_id})
                      </span>
                      <OperationalStateBadge
                        state={zone.operational_state}
                        compact
                      />
                    </span>
                  ))}
              </div>
            )}
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {movementReport && (
            <label className="inline-flex items-center gap-2 rounded-xl border border-[#E6D1A5] bg-[#FBF5E8] px-3 py-2 text-xs font-semibold text-[#8A6620] cursor-pointer">
              <input
                type="checkbox"
                checked={highlightChanges}
                onChange={(e) => setHighlightChanges(e.target.checked)}
              />
              Highlight Last RSVP Moves ({movementReport.existing_guests_moved}{' '}
              moved, {movementReport.tables_affected_count} tables)
            </label>
          )}
          {plan && (
            <button
              type="button"
              onClick={() => setActivePage('rsvp')}
              className="inline-flex items-center gap-2 rounded-xl border border-[#D8B4BC] bg-[#F7ECEE] px-3.5 py-2 text-xs font-semibold text-[#6B1D2F] hover:bg-[#efdce0]"
            >
              <GitCompareArrows className="h-3.5 w-3.5" />
              RSVP Reoptimization Demo
            </button>
          )}
        </div>
      </section>

      <SpatialSeatingGrid
        venue={venue}
        guests={guests}
        assignments={assignments}
        tableSummaries={tableSummaries}
        movementReport={movementReport}
        highlightChanges={Boolean(movementReport && highlightChanges)}
      />
    </div>
  )
}
