import {
  Accessibility,
  AlertCircle,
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
  ZoneType,
} from '../types/api'
import { AccessibilityChip, ZONE_META, ZoneBadge } from './ZoneBadge'

const ZONE_ORDER: ZoneType[] = [
  'vip_stage',
  'warm_heated',
  'sheltered_neutral',
  'cold_draught',
]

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

  const groupedTables = useMemo(() => {
    const groups = new Map<ZoneType, Table[]>()
    for (const z of ZONE_ORDER) groups.set(z, [])
    for (const t of venue.tables) {
      const arr = groups.get(t.zone) ?? []
      arr.push(t)
      groups.set(t.zone, arr)
    }
    return groups
  }, [venue])

  const selectedTable =
    venue.tables.find((t) => t.table_id === selectedTableId) ?? null
  const selectedSummary = selectedTable
    ? summaryById.get(selectedTable.table_id) ?? null
    : null
  const selectedAssignments = selectedTable
    ? assignmentsByTable.get(selectedTable.table_id) ?? []
    : []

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
            Tables are arranged into thermal &amp; accessibility zone clusters
            to illustrate solver placement and is not a scaled architectural
            floor plan. Click any table card to inspect seated guests and solver
            rationales.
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

      {/* Main Split: Spatial Zones + Inspector */}
      <div className="grid gap-6 xl:grid-cols-3">
        <div
          className={`space-y-6 ${
            selectedTable ? 'xl:col-span-2' : 'xl:col-span-3'
          }`}
        >
          {ZONE_ORDER.map((zoneKey) => {
            const zoneTables = groupedTables.get(zoneKey) ?? []
            if (zoneTables.length === 0) return null
            const meta = ZONE_META[zoneKey]
            return (
              <div
                key={zoneKey}
                className="rounded-2xl border border-[#E2D7C5] bg-white p-5 shadow-xs"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 pb-3 mb-4 border-b border-[#E2D7C5]/80">
                  <div className="flex items-center gap-2.5">
                    <ZoneBadge zone={zoneKey} />
                    <span className="text-xs text-[#635854]">
                      {meta.description}
                    </span>
                  </div>
                  <span className="text-xs font-semibold text-[#635854]">
                    {zoneTables.length} table{zoneTables.length === 1 ? '' : 's'}
                  </span>
                </div>

                <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                  {zoneTables.map((t) => {
                    const summary = summaryById.get(t.table_id)
                    const tableAssignments =
                      assignmentsByTable.get(t.table_id) ?? []
                    const occupied =
                      summary?.assigned_count ?? tableAssignments.length
                    const isFull = occupied >= t.capacity
                    const pct = Math.min(
                      100,
                      Math.round((occupied / t.capacity) * 100),
                    )
                    const isSelected = selectedTableId === t.table_id
                    const isAffected = affectedTableIds.has(t.table_id)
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
                              : 'border-[#E2D7C5] bg-[#FAF7F2]/60 hover:bg-white hover:shadow-xs'
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div>
                            <div className="flex items-center gap-1.5">
                              <span className="font-mono text-sm font-bold text-[#241E1C]">
                                {t.table_id}
                              </span>
                              {isAffected && (
                                <span className="rounded bg-[#FBF5E8] border border-[#B68D40] px-1.5 py-0.5 text-[10px] font-bold text-[#8A6620]">
                                  Affected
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
                                  {g?.vip && (
                                    <Crown className="h-2.5 w-2.5 text-[#6B1D2F]" />
                                  )}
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
                  })}
                </div>
              </div>
            )
          })}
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
