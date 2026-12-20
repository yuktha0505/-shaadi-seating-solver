import {
  Accessibility,
  AlertCircle,
  AlertTriangle,
  Crown,
  Flame,
  Info,
  ShieldCheck,
  Users,
  Wind,
  X,
} from 'lucide-react'
import { useMemo, useState } from 'react'
import type {
  Guest,
  MovementReport,
  SeatingAssignment,
  Table,
  TableSummary,
  Venue,
  VenueZone,
} from '../types/api'
import {
  OPERATIONAL_STATE_META,
  resolveVenueZones,
} from '../utils/physicalZones'
import {
  AccessibilityChip,
  OperationalStateBadge,
  ZONE_META,
  ZoneBadge,
} from './ZoneBadge'

interface SpatialSeatingGridProps {
  venue: Venue
  guests: Guest[]
  assignments: SeatingAssignment[]
  tableSummaries: TableSummary[]
  movementReport?: MovementReport | null
  highlightChanges?: boolean
}

export function SpatialSeatingGrid({
  venue,
  guests,
  assignments,
  tableSummaries,
  movementReport,
  highlightChanges = false,
}: SpatialSeatingGridProps) {
  const [selectedTableId, setSelectedTableId] = useState<string | null>(null)

  const guestById = useMemo(
    () => new Map(guests.map((g) => [g.guest_id, g])),
    [guests],
  )
  const summaryById = useMemo(
    () => new Map(tableSummaries.map((s) => [s.table_id, s])),
    [tableSummaries],
  )
  const assignmentsByTable = useMemo(() => {
    const map = new Map<string, SeatingAssignment[]>()
    for (const a of assignments) {
      const list = map.get(a.table_id) ?? []
      list.push(a)
      map.set(a.table_id, list)
    }
    return map
  }, [assignments])

  const movedGuestIds = useMemo(() => {
    if (!highlightChanges || !movementReport) return new Set<string>()
    return new Set(
      movementReport.guest_movements
        .filter((m) => m.moved && !m.is_newly_added && !m.is_cancelled)
        .map((m) => m.guest_id),
    )
  }, [highlightChanges, movementReport])

  const addedGuestIds = useMemo(() => {
    if (!highlightChanges || !movementReport) return new Set<string>()
    return new Set(
      movementReport.guest_movements
        .filter((m) => m.is_newly_added)
        .map((m) => m.guest_id),
    )
  }, [highlightChanges, movementReport])

  const affectedTableIds = useMemo(() => {
    if (!highlightChanges || !movementReport) return new Set<string>()
    return new Set(movementReport.affected_table_ids)
  }, [highlightChanges, movementReport])

  const movementByGuest = useMemo(() => {
    const map = new Map<string, MovementReport['guest_movements'][number]>()
    for (const m of movementReport?.guest_movements ?? []) {
      map.set(m.guest_id, m)
    }
    return map
  }, [movementReport])

  const zoneResolution = useMemo(() => resolveVenueZones(venue), [venue])

  const selectedTable =
    venue.tables.find((t) => t.table_id === selectedTableId) ?? null
  const selectedZone = selectedTable
    ? zoneResolution.zoneByTableId.get(selectedTable.table_id) ?? null
    : null
  const selectedUnresolvedReason = selectedTable
    ? zoneResolution.unresolvedReasonsByTableId.get(selectedTable.table_id) ??
      null
    : null
  const selectedSummary = selectedTable
    ? summaryById.get(selectedTable.table_id) ?? null
    : null
  const selectedAssignments = selectedTable
    ? assignmentsByTable.get(selectedTable.table_id) ?? []
    : []

  const renderTableCard = (
    t: Table,
    physZone: VenueZone | null,
    unresolvedReason?: string,
  ) => {
    const meta = ZONE_META[t.zone]
    const summary = summaryById.get(t.table_id)
    const tableAssignments = assignmentsByTable.get(t.table_id) ?? []
    const occupied = summary?.assigned_count ?? tableAssignments.length
    const isFull = occupied >= t.capacity
    const pct = Math.min(100, Math.round((occupied / t.capacity) * 100))
    const isSelected = selectedTableId === t.table_id
    const isAffected = affectedTableIds.has(t.table_id)
    const isUnavailable = physZone?.operational_state === 'UNAVAILABLE'
    const maxWc =
      summary?.max_wheelchairs ??
      (t.wheelchair_accessible
        ? (t.max_wheelchairs ??
          venue.default_max_wheelchairs_per_accessible_table)
        : 0)

    return (
      <button
        key={t.table_id}
        type="button"
        onClick={() => setSelectedTableId(t.table_id)}
        className={`text-left rounded-xl border p-4 transition-all ${
          meta.cardAccentClass
        } ${
          isSelected
            ? 'ring-2 ring-[#6B1D2F] border-[#6B1D2F] bg-[#F7ECEE]/40 shadow-sm'
            : isAffected
              ? 'border-2 border-[#B68D40] bg-[#FBF5E8]/45 hover:shadow-sm'
              : unresolvedReason
                ? 'border-red-300 bg-red-50/40 hover:bg-red-50/60'
                : isUnavailable
                  ? 'border-dashed border-red-300 bg-stone-100/75 opacity-85 hover:opacity-100'
                  : 'border-[#E2D7C5] bg-[#FAF7F2]/60 hover:bg-white hover:shadow-xs'
        }`}
      >
        <div className="flex items-start justify-between gap-2">
          <div>
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="font-mono text-sm font-bold text-[#241E1C]">
                {t.table_id}
              </span>
              {isAffected && (
                <span className="rounded bg-[#FBF5E8] border border-[#B68D40] px-1.5 py-0.5 text-[10px] font-bold text-[#8A6620]">
                  Affected
                </span>
              )}
              {unresolvedReason && (
                <span className="rounded bg-red-100 border border-red-300 px-1.5 py-0.5 text-[10px] font-bold text-red-900">
                  Unresolved Zone
                </span>
              )}
            </div>
            {t.label && (
              <p className="text-xs text-[#635854] truncate max-w-[180px]">
                {t.label}
              </p>
            )}
          </div>

          <span
            className={`rounded-full px-2 py-0.5 text-xs font-bold tabular-nums ${
              isFull
                ? 'bg-[#6B1D2F] text-white'
                : 'bg-white border border-[#E2D7C5] text-[#241E1C]'
            }`}
          >
            {occupied} / {t.capacity}
          </span>
        </div>

        {/* Occupancy Bar */}
        <div className="mt-2.5 h-1.5 w-full rounded-full bg-[#E2D7C5]/70 overflow-hidden">
          <div
            className={`h-full rounded-full ${
              isFull ? 'bg-[#6B1D2F]' : 'bg-[#B68D40]'
            }`}
            style={{ width: `${pct}%` }}
          />
        </div>

        {/* Indicators */}
        <div className="mt-2.5 flex flex-wrap gap-1.5">
          {t.has_heating_shelter && !t.draught_exposed && (
            <span className="inline-flex items-center gap-1 rounded bg-amber-50 border border-amber-200 px-1.5 py-0.5 text-[10px] font-medium text-amber-900">
              <Flame className="h-2.5 w-2.5" />
              Heated
            </span>
          )}
          {t.draught_exposed && (
            <span className="inline-flex items-center gap-1 rounded bg-sky-50 border border-sky-200 px-1.5 py-0.5 text-[10px] font-medium text-sky-900">
              <Wind className="h-2.5 w-2.5" />
              Draught
            </span>
          )}
          {t.wheelchair_accessible && (
            <span className="inline-flex items-center gap-1 rounded bg-teal-50 border border-teal-200 px-1.5 py-0.5 text-[10px] font-medium text-teal-900">
              <Accessibility className="h-2.5 w-2.5" />
              {summary?.wheelchair_count ?? 0}/{maxWc}
            </span>
          )}
          {physZone && physZone.operational_state !== 'NORMAL' && (
            <OperationalStateBadge state={physZone.operational_state} compact />
          )}
        </div>

        {/* Assigned Guest Names */}
        <div className="mt-3 flex flex-wrap gap-1">
          {tableAssignments.length === 0 ? (
            <span className="text-[11px] italic text-[#635854]">
              No guests assigned
            </span>
          ) : (
            tableAssignments.map((a) => {
              const g = guestById.get(a.guest_id)
              const isMoved = movedGuestIds.has(a.guest_id)
              const isAdded = addedGuestIds.has(a.guest_id)
              return (
                <span
                  key={a.guest_id}
                  className={`inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium ${
                    isAdded
                      ? 'bg-emerald-100 border border-emerald-400 text-emerald-950 font-semibold'
                      : isMoved
                        ? 'bg-amber-100 border border-amber-400 text-amber-950 font-semibold'
                        : 'bg-white border border-[#E2D7C5] text-[#241E1C]'
                  }`}
                >
                  {g?.vip && <Crown className="h-2.5 w-2.5 text-[#6B1D2F]" />}
                  {g?.wheelchair_required && (
                    <Accessibility className="h-2.5 w-2.5 text-teal-700" />
                  )}
                  {a.guest_name}
                </span>
              )
            })
          )}
        </div>
      </button>
    )
  }

  return (
    <div className="space-y-5">
      {/* Illustrative Layout Disclaimer + Legend */}
      <div className="rounded-2xl border border-[#E2D7C5] bg-white p-4 space-y-3">
        <div className="flex items-start gap-2.5 text-xs text-[#635854]">
          <Info className="h-4 w-4 shrink-0 text-[#6B1D2F] mt-0.5" />
          <p>
            <strong className="text-[#241E1C]">
              Illustrative Seating Layout:
            </strong>{' '}
            Tables are grouped by physical venue zone to reflect independent
            heating and availability states alongside thermal &amp; accessibility
            attributes (not a scaled architectural floor plan). Click any table
            card to inspect seated guests and solver rationales.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 pt-1 border-t border-[#E2D7C5]/70 text-xs">
          <span className="font-semibold text-[#635854] mr-1">Legend:</span>
          <span className="inline-flex items-center gap-1 rounded-full border border-amber-300 bg-amber-50 px-2.5 py-0.5 font-medium text-amber-900">
            <Flame className="h-3 w-3 text-amber-700" />
            Warm / Sheltered
          </span>
          <span className="inline-flex items-center gap-1 rounded-full border border-[#D8B4BC] bg-[#F7ECEE] px-2.5 py-0.5 font-medium text-[#6B1D2F]">
            <Crown className="h-3 w-3 text-[#6B1D2F]" />
            VIP Stage
          </span>
          <span className="inline-flex items-center gap-1 rounded-full border border-stone-300 bg-stone-100 px-2.5 py-0.5 font-medium text-stone-800">
            <ShieldCheck className="h-3 w-3 text-stone-600" />
            Neutral
          </span>
          <span className="inline-flex items-center gap-1 rounded-full border border-sky-300 bg-sky-50 px-2.5 py-0.5 font-medium text-sky-900">
            <Wind className="h-3 w-3 text-sky-700" />
            Cold / Draught
          </span>
          <span className="inline-flex items-center gap-1 rounded-full border border-teal-300 bg-teal-50 px-2.5 py-0.5 font-medium text-teal-900">
            <Accessibility className="h-3 w-3 text-teal-700" />
            Wheelchair Accessible
          </span>
          <span className="inline-flex items-center gap-1 rounded-full border border-[#6B1D2F] bg-[#6B1D2F] px-2.5 py-0.5 font-medium text-white">
            Capacity Full
          </span>
          <OperationalStateBadge state="NORMAL" compact />
          <OperationalStateBadge state="REDUCED_HEATING" compact />
          <OperationalStateBadge state="HEATER_FAILURE" compact />
          <OperationalStateBadge state="UNAVAILABLE" compact />
          {highlightChanges && movementReport && (
            <>
              <span className="inline-flex items-center gap-1 rounded-full border-2 border-[#B68D40] bg-[#FBF5E8] px-2.5 py-0.5 font-semibold text-[#8A6620]">
                Affected Table
              </span>
              <span className="inline-flex items-center gap-1 rounded-full border border-amber-400 bg-amber-100 px-2.5 py-0.5 font-semibold text-amber-950">
                Moved Guest
              </span>
              <span className="inline-flex items-center gap-1 rounded-full border border-emerald-400 bg-emerald-100 px-2.5 py-0.5 font-semibold text-emerald-950">
                New Guest
              </span>
            </>
          )}
        </div>
      </div>

      {zoneResolution.issues.length > 0 && (
        <div className="rounded-2xl border border-red-300 bg-red-50 p-4 space-y-1.5">
          <div className="flex items-center gap-2 text-xs font-bold text-red-900">
            <AlertTriangle className="h-4 w-4 text-red-700 shrink-0" />
            Physical Zone Reference Warnings ({zoneResolution.issues.length})
          </div>
          <ul className="list-disc list-inside text-xs text-red-900 space-y-0.5">
            {zoneResolution.issues.map((issue, idx) => (
              <li key={idx}>{issue}</li>
            ))}
          </ul>
        </div>
      )}

      {/* Main Split: Spatial Zones + Inspector */}
      <div className="grid gap-6 xl:grid-cols-3">
        <div
          className={`space-y-6 ${
            selectedTable ? 'xl:col-span-2' : 'xl:col-span-3'
          }`}
        >
          {zoneResolution.groups.map((group) => {
            const { zone, tables: zoneTables, totalCapacity } = group
            const meta = ZONE_META[zone.thermal_classification]
            const opMeta = OPERATIONAL_STATE_META[zone.operational_state]
            const zoneOccupied = zoneTables.reduce((sum, tbl) => {
              const summary = summaryById.get(tbl.table_id)
              return (
                sum +
                (summary?.assigned_count ??
                  assignmentsByTable.get(tbl.table_id)?.length ??
                  0)
              )
            }, 0)

            return (
              <div
                key={zone.zone_id}
                data-testid={`physical-zone-group-${zone.zone_id}`}
                className={`rounded-2xl border ${opMeta.cardBorderClass} bg-white p-5 shadow-xs`}
              >
                <div
                  className={`flex flex-wrap items-center justify-between gap-2 pb-3 mb-4 border-b border-[#E2D7C5]/80 rounded-t-xl ${opMeta.headerBgClass}`}
                >
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="font-serif text-base font-bold text-[#241E1C]">
                        {zone.name}
                      </h3>
                      <span className="rounded-md border border-[#E2D7C5] bg-[#FAF7F2] px-2 py-0.5 font-mono text-[11px] font-semibold text-[#635854]">
                        {zone.zone_id}
                      </span>
                      <ZoneBadge zone={zone.thermal_classification} />
                      <OperationalStateBadge state={zone.operational_state} />
                      {zoneResolution.isLegacySynthesized && (
                        <span className="rounded-full border border-stone-300 bg-stone-100 px-2 py-0.5 text-[10px] font-medium text-stone-700">
                          Legacy Synthesized
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-[#635854]">
                      {meta.description} · {opMeta.description}
                    </p>
                  </div>
                  <span className="text-xs font-semibold text-[#635854] tabular-nums">
                    {zoneTables.length} table
                    {zoneTables.length === 1 ? '' : 's'} · {zoneOccupied} /{' '}
                    {totalCapacity} seats
                  </span>
                </div>

                {zoneTables.length === 0 ? (
                  <p className="rounded-xl border border-dashed border-[#E2D7C5] bg-[#FAF7F2]/60 px-4 py-3 text-xs text-[#635854]">
                    No tables are currently assigned to physical zone{' '}
                    <span className="font-mono">{zone.zone_id}</span>.
                  </p>
                ) : (
                  <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                    {zoneTables.map((t) => renderTableCard(t, zone))}
                  </div>
                )}
              </div>
            )
          })}

          {zoneResolution.unresolvedTables.length > 0 && (
            <div
              data-testid="physical-zone-group-unresolved"
              className="rounded-2xl border border-red-300 bg-white p-5 shadow-xs"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 pb-3 mb-4 border-b border-red-200">
                <div className="flex flex-wrap items-center gap-2">
                  <AlertTriangle className="h-4 w-4 text-red-700" />
                  <h3 className="font-serif text-base font-bold text-red-950">
                    Unresolved Zone References
                  </h3>
                </div>
                <span className="text-xs font-semibold text-red-900">
                  {zoneResolution.unresolvedTables.length} table
                  {zoneResolution.unresolvedTables.length === 1 ? '' : 's'}
                </span>
              </div>
              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                {zoneResolution.unresolvedTables.map((t) =>
                  renderTableCard(
                    t,
                    null,
                    zoneResolution.unresolvedReasonsByTableId.get(t.table_id) ??
                      'Invalid zone reference',
                  ),
                )}
              </div>
            </div>
          )}
        </div>

        {/* Table Inspector Drawer/Card */}
        {selectedTable && (
          <aside className="rounded-2xl border border-[#D8B4BC] bg-white p-5 shadow-sm h-fit xl:sticky xl:top-6 space-y-4">
            <div className="flex items-start justify-between gap-2 border-b border-[#E2D7C5] pb-3">
              <div>
                <p className="text-xs font-semibold uppercase tracking-wide text-[#B68D40]">
                  Table Inspector
                </p>
                <h3 className="font-serif text-xl font-bold text-[#241E1C]">
                  {selectedTable.table_id}{' '}
                  {selectedTable.label ? `· ${selectedTable.label}` : ''}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setSelectedTableId(null)}
                aria-label="Close table inspector"
                className="rounded-lg p-1 text-[#635854] hover:bg-[#F3EDE2]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex flex-wrap gap-2">
              <ZoneBadge zone={selectedTable.zone} />
              {selectedZone && (
                <OperationalStateBadge state={selectedZone.operational_state} />
              )}
              {selectedTable.wheelchair_accessible && (
                <AccessibilityChip
                  slots={
                    selectedSummary?.max_wheelchairs ??
                    selectedTable.max_wheelchairs ??
                    venue.default_max_wheelchairs_per_accessible_table
                  }
                />
              )}
            </div>

            {selectedZone ? (
              <div className="rounded-xl border border-[#E2D7C5] bg-[#FAF7F2] px-3 py-2 text-xs">
                <p className="font-semibold text-[#241E1C]">
                  {selectedZone.name}{' '}
                  <span className="font-mono text-[11px] text-[#635854]">
                    ({selectedZone.zone_id})
                  </span>
                </p>
                <p className="mt-0.5 text-[11px] text-[#635854]">
                  {
                    OPERATIONAL_STATE_META[selectedZone.operational_state]
                      .description
                  }
                </p>
              </div>
            ) : selectedUnresolvedReason ? (
              <div className="rounded-xl border border-red-300 bg-red-50 px-3 py-2 text-xs text-red-900">
                {selectedUnresolvedReason}
              </div>
            ) : null}

            <div className="grid grid-cols-2 gap-2 text-xs">
              <div className="rounded-xl bg-[#FAF7F2] border border-[#E2D7C5] p-2.5">
                <span className="text-[#635854]">Seats Occupied</span>
                <p className="mt-0.5 text-base font-bold tabular-nums">
                  {selectedSummary?.assigned_count ?? selectedAssignments.length}{' '}
                  / {selectedTable.capacity}
                </p>
              </div>
              <div className="rounded-xl bg-[#FAF7F2] border border-[#E2D7C5] p-2.5">
                <span className="text-[#635854]">Elderly / VIP</span>
                <p className="mt-0.5 text-base font-bold tabular-nums">
                  {selectedSummary?.elderly_count ?? 0} /{' '}
                  {selectedSummary?.vip_count ?? 0}
                </p>
              </div>
            </div>

            <div className="space-y-2.5">
              <p className="text-xs font-semibold uppercase tracking-wide text-[#635854] flex items-center gap-1.5">
                <Users className="h-3.5 w-3.5 text-[#6B1D2F]" />
                Seated Guests ({selectedAssignments.length})
              </p>

              {selectedAssignments.length === 0 ? (
                <div className="rounded-xl border border-[#E2D7C5] bg-[#FAF7F2] p-4 text-xs text-[#635854] flex items-center gap-2">
                  <AlertCircle className="h-4 w-4 text-[#B68D40]" />
                  No guests are currently assigned to this table.
                </div>
              ) : (
                <ul className="space-y-2 max-h-[420px] overflow-y-auto pr-1">
                  {selectedAssignments.map((a) => {
                    const g = guestById.get(a.guest_id)
                    const mov = movementByGuest.get(a.guest_id)
                    return (
                      <li
                        key={a.guest_id}
                        className="rounded-xl border border-[#E2D7C5] bg-[#FAF7F2]/80 p-3 text-xs space-y-1.5"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold text-[#241E1C]">
                            {a.guest_name}
                          </span>
                          <span className="font-mono text-[11px] text-[#635854]">
                            {a.guest_id}
                          </span>
                        </div>

                        <div className="flex flex-wrap gap-1">
                          {g?.elderly && (
                            <span className="rounded bg-amber-50 border border-amber-200 px-1.5 py-0.5 text-[10px] font-medium text-amber-900">
                              Elderly
                            </span>
                          )}
                          {g?.wheelchair_required && (
                            <span className="rounded bg-teal-50 border border-teal-200 px-1.5 py-0.5 text-[10px] font-medium text-teal-900">
                              Wheelchair
                            </span>
                          )}
                          {g?.vip && (
                            <span className="rounded bg-[#F7ECEE] border border-[#D8B4BC] px-1.5 py-0.5 text-[10px] font-medium text-[#6B1D2F]">
                              VIP
                            </span>
                          )}
                          {g?.family_group_id && (
                            <span className="rounded bg-white border border-[#E2D7C5] px-1.5 py-0.5 text-[10px] text-[#635854]">
                              Family: {g.family_group_id}
                            </span>
                          )}
                          {highlightChanges && mov?.is_newly_added && (
                            <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-bold text-emerald-900">
                              Newly Added
                            </span>
                          )}
                          {highlightChanges &&
                            mov?.moved &&
                            !mov.is_newly_added && (
                              <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold text-amber-900">
                                Moved from {mov.previous_table_id}
                              </span>
                            )}
                        </div>

                        {a.rationale.length > 0 && (
                          <p className="text-[11px] text-[#635854]">
                            Solver rationale: {a.rationale.join(' · ')}
                          </p>
                        )}
                      </li>
                    )
                  })}
                </ul>
              )}
            </div>
          </aside>
        )}
      </div>
    </div>
  )
}
