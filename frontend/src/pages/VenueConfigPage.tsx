import {
  Accessibility,
  AlertTriangle,
  CheckCircle2,
  Flame,
  RefreshCw,
  ShieldCheck,
  Wind,
  XCircle,
} from 'lucide-react'
import { useEffect, useState } from 'react'
import { AccessibilityChip, ZONE_META, ZoneBadge } from '../components/ZoneBadge'
import { useSeating } from '../context/SeatingContext'
import type { ZoneType } from '../types/api'

export function VenueConfigPage() {
  const {
    venue,
    guests,
    venueValidation,
    validateCurrentVenue,
    setActivePage,
  } = useSeating()
  const [zoneFilter, setZoneFilter] = useState<'all' | ZoneType>('all')
  const [onlyAccessible, setOnlyAccessible] = useState(false)
  const [validating, setValidating] = useState(false)

  useEffect(() => {
    if (venue && !venueValidation) {
      void validateCurrentVenue()
    }
  }, [venue, venueValidation, validateCurrentVenue])

  if (!venue) {
    return (
      <div className="rounded-2xl border border-[#E2D7C5] bg-white p-8 text-center">
        <p className="font-serif text-xl font-bold text-[#241E1C]">
          No Venue Loaded
        </p>
        <p className="mt-2 text-sm text-[#635854]">
          Load the sample demo event or an existing plan from the Organizer
          Dashboard to inspect tables and winter zone configurations.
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

  const handleRevalidate = async () => {
    setValidating(true)
    await validateCurrentVenue()
    setValidating(false)
  }

  const filteredTables = venue.tables.filter((t) => {
    if (zoneFilter !== 'all' && t.zone !== zoneFilter) return false
    if (onlyAccessible && !t.wheelchair_accessible) return false
    return true
  })

  return (
    <div className="space-y-6">
      {/* Header & Validate Trigger */}
      <section className="rounded-2xl border border-[#E2D7C5] bg-white p-6 shadow-xs flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h2 className="font-serif text-2xl font-bold text-[#241E1C]">
            Venue &amp; Table Configuration
          </h2>
          <p className="mt-1 text-sm text-[#635854]">
            {venue.name} · Default wheelchair slots per accessible table:{' '}
            <span className="font-semibold text-[#241E1C]">
              {venue.default_max_wheelchairs_per_accessible_table}
            </span>
          </p>
        </div>
        <button
          type="button"
          disabled={validating}
          onClick={() => void handleRevalidate()}
          className="inline-flex items-center gap-2 rounded-xl bg-[#6B1D2F] px-4 py-2.5 text-sm font-semibold text-white hover:bg-[#4F1321] disabled:opacity-60 self-start sm:self-auto"
        >
          <RefreshCw className={`h-4 w-4 ${validating ? 'animate-spin' : ''}`} />
          Validate Venue &amp; Capacity
        </button>
      </section>

      {/* Live Validation Summary */}
      {venueValidation && (
        <section
          className={`rounded-2xl border p-5 ${
            venueValidation.valid
              ? 'border-emerald-300 bg-emerald-50/70'
              : 'border-red-300 bg-red-50'
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              {venueValidation.valid ? (
                <CheckCircle2 className="h-5 w-5 text-emerald-700" />
              ) : (
                <XCircle className="h-5 w-5 text-red-700" />
              )}
              <div>
                <h3 className="text-sm font-bold text-[#241E1C]">
                  {venueValidation.valid
                    ? 'Venue passes capacity, winter-zone & accessibility validation'
                    : 'Venue validation reported feasibility blockers'}
                </h3>
                <p className="text-xs text-[#635854]">
                  Checked {venueValidation.metrics.table_count} tables (
                  {venueValidation.metrics.total_capacity} total seats) against{' '}
                  {guests.length} guest(s).
                </p>
              </div>
            </div>
            <div className="flex flex-wrap gap-2 text-xs font-medium">
              <span className="rounded-lg bg-white px-2.5 py-1 border border-[#E2D7C5]">
                Warm/Sheltered: {venueValidation.metrics.warm_sheltered_seats} seats
              </span>
              <span className="rounded-lg bg-white px-2.5 py-1 border border-[#E2D7C5]">
                VIP Stage: {venueValidation.metrics.vip_stage_seats} seats
              </span>
              <span className="rounded-lg bg-white px-2.5 py-1 border border-[#E2D7C5]">
                Cold/Draught: {venueValidation.metrics.cold_draught_seats} seats
              </span>
              <span className="rounded-lg bg-white px-2.5 py-1 border border-[#E2D7C5]">
                Wheelchair Slots:{' '}
                {venueValidation.metrics.accessible_wheelchair_slots} across{' '}
                {venueValidation.metrics.accessible_table_count} tables
              </span>
            </div>
          </div>

          {venueValidation.errors.length > 0 && (
            <ul className="mt-3 space-y-1 text-xs text-red-900 list-disc list-inside">
              {venueValidation.errors.map((err, i) => (
                <li key={i}>{err}</li>
              ))}
            </ul>
          )}

          {venueValidation.warnings.length > 0 && (
            <div className="mt-3 rounded-xl border border-amber-300 bg-amber-50 p-3 space-y-1">
              {venueValidation.warnings.map((w, i) => (
                <p
                  key={i}
                  className="flex items-start gap-2 text-xs text-amber-950"
                >
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-700 mt-0.5" />
                  {w}
                </p>
              ))}
            </div>
          )}
        </section>
      )}

      {/* Organizer Plain-Language Zone Guide */}
      <section className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {(Object.keys(ZONE_META) as ZoneType[]).map((zoneKey) => {
          const meta = ZONE_META[zoneKey]
          return (
            <div
              key={zoneKey}
              className="rounded-xl border border-[#E2D7C5] bg-white p-4"
            >
              <ZoneBadge zone={zoneKey} />
              <p className="mt-2 text-xs text-[#635854] leading-relaxed">
                {meta.description}
              </p>
            </div>
          )
        })}
      </section>

      {/* Filters & Table Inventory */}
      <section className="rounded-2xl border border-[#E2D7C5] bg-white overflow-hidden shadow-xs">
        <div className="border-b border-[#E2D7C5] px-5 py-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            {(
              [
                ['all', 'All Zones'],
                ['warm_heated', 'Warm / Heated'],
                ['vip_stage', 'VIP Stage'],
                ['sheltered_neutral', 'Sheltered Neutral'],
                ['cold_draught', 'Cold / Draught'],
              ] as const
            ).map(([val, label]) => (
              <button
                key={val}
                type="button"
                onClick={() => setZoneFilter(val)}
                className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${
                  zoneFilter === val
                    ? 'bg-[#6B1D2F] text-white'
                    : 'bg-[#FAF7F2] text-[#635854] hover:bg-[#F3EDE2]'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <label className="inline-flex items-center gap-2 text-xs font-medium text-[#241E1C] cursor-pointer">
            <input
              type="checkbox"
              checked={onlyAccessible}
              onChange={(e) => setOnlyAccessible(e.target.checked)}
              className="rounded border-[#E2D7C5] text-[#6B1D2F] focus:ring-[#6B1D2F]"
            />
            Wheelchair-accessible tables only
          </label>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="bg-[#FAF7F2] text-xs font-semibold uppercase tracking-wide text-[#635854] border-b border-[#E2D7C5]">
              <tr>
                <th className="px-5 py-3">Table ID &amp; Label</th>
                <th className="px-4 py-3">Zone</th>
                <th className="px-4 py-3">Capacity</th>
                <th className="px-4 py-3">Heating / Shelter</th>
                <th className="px-4 py-3">Draught Exposure</th>
                <th className="px-4 py-3">Wheelchair Access</th>
                <th className="px-5 py-3">Wheelchair Slots</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E2D7C5]/70">
              {filteredTables.map((t) => {
                const slots = t.wheelchair_accessible
                  ? (t.max_wheelchairs ??
                    venue.default_max_wheelchairs_per_accessible_table)
                  : 0
                return (
                  <tr key={t.table_id} className="hover:bg-[#FAF7F2]/60">
                    <td className="px-5 py-3.5">
                      <p className="font-mono text-xs font-bold text-[#241E1C]">
                        {t.table_id}
                      </p>
                      {t.label && (
                        <p className="text-xs text-[#635854]">{t.label}</p>
                      )}
                    </td>
                    <td className="px-4 py-3.5">
                      <ZoneBadge zone={t.zone} />
                    </td>
                    <td className="px-4 py-3.5 font-semibold tabular-nums">
                      {t.capacity} seats
                    </td>
                    <td className="px-4 py-3.5">
                      {t.has_heating_shelter ? (
                        <span className="inline-flex items-center gap-1 text-xs font-medium text-amber-800">
                          <Flame className="h-3.5 w-3.5 text-amber-600" />
                          Heated / Sheltered
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-xs text-[#635854]">
                          <ShieldCheck className="h-3.5 w-3.5 text-stone-400" />
                          Unheated
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-3.5">
                      {t.draught_exposed ? (
                        <span className="inline-flex items-center gap-1 rounded-md bg-sky-50 border border-sky-200 px-2 py-0.5 text-xs font-medium text-sky-900">
                          <Wind className="h-3.5 w-3.5 text-sky-600" />
                          Draught-Exposed
                        </span>
                      ) : (
                        <span className="text-xs text-emerald-800 font-medium">
                          Protected
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-3.5">
                      {t.wheelchair_accessible ? (
                        <AccessibilityChip />
                      ) : (
                        <span className="text-xs text-[#635854]">Standard</span>
                      )}
                    </td>
                    <td className="px-5 py-3.5 tabular-nums text-xs font-semibold">
                      {t.wheelchair_accessible ? (
                        <span className="inline-flex items-center gap-1 text-teal-800">
                          <Accessibility className="h-3.5 w-3.5" />
                          {slots} max
                        </span>
                      ) : (
                        <span className="text-[#635854]">0</span>
                      )}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  )
}
