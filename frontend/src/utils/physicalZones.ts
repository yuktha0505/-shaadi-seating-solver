import type {
  Table,
  Venue,
  VenueZone,
  ZoneOperationalState,
  ZoneType,
} from '../types/api'

export const THERMAL_ZONE_ORDER: ZoneType[] = [
  'vip_stage',
  'warm_heated',
  'sheltered_neutral',
  'cold_draught',
]

export const DEFAULT_LEGACY_ZONE_NAMES: Record<ZoneType, string> = {
  vip_stage: 'VIP Stage Pavilion',
  warm_heated: 'Warm Heated Area',
  sheltered_neutral: 'Sheltered Neutral Hall',
  cold_draught: 'Cold Draught Perimeter',
}

export interface OperationalStateMeta {
  label: string
  shortLabel: string
  description: string
  badgeClass: string
  cardBorderClass: string
  headerBgClass: string
}

export const OPERATIONAL_STATE_META: Record<
  ZoneOperationalState,
  OperationalStateMeta
> = {
  NORMAL: {
    label: 'Normal Operation',
    shortLabel: 'Normal',
    description: 'Zone heating and shelter are operating normally.',
    badgeClass: 'bg-emerald-50 text-emerald-900 border border-emerald-300',
    cardBorderClass: 'border-[#E2D7C5]',
    headerBgClass: 'bg-white',
  },
  REDUCED_HEATING: {
    label: 'Reduced Heating',
    shortLabel: 'Reduced Heating',
    description:
      'Heating output is partially reduced (not offline); cold-sensitive protection is weakened.',
    badgeClass: 'bg-amber-50 text-amber-900 border border-amber-300',
    cardBorderClass: 'border-amber-300',
    headerBgClass: 'bg-amber-50/40',
  },
  HEATER_FAILURE: {
    label: 'Heater Failure',
    shortLabel: 'Heater Failure',
    description:
      'Zone heating has failed; tables remain physically usable for standard guests without warm protection.',
    badgeClass: 'bg-orange-50 text-orange-950 border border-orange-400',
    cardBorderClass: 'border-orange-300',
    headerBgClass: 'bg-orange-50/45',
  },
  UNAVAILABLE: {
    label: 'Unavailable',
    shortLabel: 'Unavailable',
    description:
      'Zone is closed or unusable; no guests may be seated in this physical zone.',
    badgeClass: 'bg-red-50 text-red-900 border border-red-300',
    cardBorderClass: 'border-red-300',
    headerBgClass: 'bg-red-50/40',
  },
}

export interface PhysicalZoneGroup {
  zone: VenueZone
  tables: Table[]
  totalCapacity: number
  accessibleTables: number
  accessibleSlots: number
}

export interface VenueZoneCapacitySummary {
  structuralTotalCapacity: number
  structuralWarmCapacity: number
  fullyProtectiveWarmCapacity: number
  reducedHeatingTotalCapacity: number
  reducedHeatingWarmCapacity: number
  heaterFailureTotalCapacity: number
  heaterFailureWarmCapacity: number
  unavailableTotalCapacity: number
  unavailableWarmCapacity: number
  operationalUsableCapacity: number
  unresolvedCapacity: number
}

export interface VenueZoneResolution {
  zones: VenueZone[]
  groups: PhysicalZoneGroup[]
  zoneById: Map<string, VenueZone>
  zoneByTableId: Map<string, VenueZone>
  unresolvedTables: Table[]
  unresolvedReasonsByTableId: Map<string, string>
  issues: string[]
  isLegacySynthesized: boolean
  capacitySummary: VenueZoneCapacitySummary
}

export function normalizeZoneId(
  zoneId: string | null | undefined,
): string | null {
  if (typeof zoneId !== 'string') return null
  const trimmed = zoneId.trim()
  return trimmed.length > 0 ? trimmed : null
}

export function isTableWarmSheltered(table: Table): boolean {
  if (table.draught_exposed || table.zone === 'cold_draught') {
    return false
  }
  return (
    table.has_heating_shelter ||
    table.zone === 'warm_heated' ||
    table.zone === 'vip_stage'
  )
}

export function getTableEffectiveMaxWheelchairs(
  table: Table,
  venueDefault: number,
): number {
  if (!table.wheelchair_accessible) return 0
  const limit = table.max_wheelchairs ?? venueDefault
  return Math.min(limit, table.capacity)
}

function emptyCapacitySummary(): VenueZoneCapacitySummary {
  return {
    structuralTotalCapacity: 0,
    structuralWarmCapacity: 0,
    fullyProtectiveWarmCapacity: 0,
    reducedHeatingTotalCapacity: 0,
    reducedHeatingWarmCapacity: 0,
    heaterFailureTotalCapacity: 0,
    heaterFailureWarmCapacity: 0,
    unavailableTotalCapacity: 0,
    unavailableWarmCapacity: 0,
    operationalUsableCapacity: 0,
    unresolvedCapacity: 0,
  }
}

function sortZoneGroups(groups: PhysicalZoneGroup[]): PhysicalZoneGroup[] {
  const orderMap = new Map<ZoneType, number>(
    THERMAL_ZONE_ORDER.map((z, idx) => [z, idx]),
  )
  return [...groups].sort((a, b) => {
    const aOrder = orderMap.get(a.zone.thermal_classification) ?? 999
    const bOrder = orderMap.get(b.zone.thermal_classification) ?? 999
    return aOrder - bOrder
  })
}

export function resolveVenueZones(venue: Venue): VenueZoneResolution {
  const issues: string[] = []
  const unresolvedTables: Table[] = []
  const unresolvedReasonsByTableId = new Map<string, string>()
  const zoneById = new Map<string, VenueZone>()
  const zoneByTableId = new Map<string, VenueZone>()
  const tablesByZoneId = new Map<string, Table[]>()
  const orderedZones: VenueZone[] = []
  let isLegacySynthesized = false

  const explicitZones = venue.zones ?? []

  if (explicitZones.length === 0) {
    const tablesWithExplicitZoneId = venue.tables.filter(
      (t) => t.zone_id !== undefined && t.zone_id !== null,
    )

    if (tablesWithExplicitZoneId.length > 0) {
      const ids = tablesWithExplicitZoneId.map((t) => t.table_id).join(', ')
      issues.push(
        `Venue '${venue.venue_id}' defines no physical zones in 'zones', but table(s) [${ids}] specify an explicit zone_id.`,
      )
      for (const tbl of venue.tables) {
        unresolvedTables.push(tbl)
        unresolvedReasonsByTableId.set(
          tbl.table_id,
          tbl.zone_id !== undefined && tbl.zone_id !== null
            ? `Explicit zone_id '${tbl.zone_id}' cannot resolve because venue defines no physical zones.`
            : 'Venue has mixed explicit zone_id references with no physical zones defined.',
        )
      }
    } else {
      // Legacy compatibility: synthesize one physical VenueZone per distinct thermal class
      isLegacySynthesized = true
      const seenTypes = new Set<ZoneType>()
      for (const tbl of venue.tables) {
        const synthId = `zone_${tbl.zone}`
        if (!seenTypes.has(tbl.zone)) {
          seenTypes.add(tbl.zone)
          const synthZone: VenueZone = {
            zone_id: synthId,
            name: DEFAULT_LEGACY_ZONE_NAMES[tbl.zone] ?? tbl.zone,
            thermal_classification: tbl.zone,
            operational_state: 'NORMAL',
          }
          orderedZones.push(synthZone)
          zoneById.set(synthId, synthZone)
          tablesByZoneId.set(synthId, [])
        }
        const physZone = zoneById.get(synthId)!
        zoneByTableId.set(tbl.table_id, physZone)
        tablesByZoneId.get(synthId)!.push(tbl)
      }
    }
  } else {
    const duplicateIds = new Set<string>()
    for (const rawZone of explicitZones) {
      const normalizedId = normalizeZoneId(rawZone.zone_id)
      if (!normalizedId) {
        issues.push(
          `Venue '${venue.venue_id}' contains a physical zone with an empty zone_id.`,
        )
        continue
      }
      if (zoneById.has(normalizedId)) {
        duplicateIds.add(normalizedId)
        continue
      }
      const zoneCopy: VenueZone = { ...rawZone, zone_id: normalizedId }
      orderedZones.push(zoneCopy)
      zoneById.set(normalizedId, zoneCopy)
      tablesByZoneId.set(normalizedId, [])
    }

    if (duplicateIds.size > 0) {
      issues.push(
        `Duplicate zone_id values found in venue '${venue.venue_id}': ${Array.from(duplicateIds).sort().join(', ')}.`,
      )
    }

    for (const tbl of venue.tables) {
      const normalizedTableZoneId = normalizeZoneId(tbl.zone_id)
      if (!normalizedTableZoneId) {
        const reason = `Table '${tbl.table_id}' is missing zone_id while venue '${venue.venue_id}' defines explicit zones.`
        issues.push(reason)
        unresolvedTables.push(tbl)
        unresolvedReasonsByTableId.set(tbl.table_id, reason)
        continue
      }

      const physZone = zoneById.get(normalizedTableZoneId)
      if (!physZone) {
        const reason = `Table '${tbl.table_id}' references unknown zone_id '${normalizedTableZoneId}' in venue '${venue.venue_id}'.`
        issues.push(reason)
        unresolvedTables.push(tbl)
        unresolvedReasonsByTableId.set(tbl.table_id, reason)
        continue
      }

      if (physZone.thermal_classification !== tbl.zone) {
        const reason = `Table '${tbl.table_id}' zone '${tbl.zone}' does not match physical zone '${normalizedTableZoneId}' thermal_classification '${physZone.thermal_classification}'.`
        issues.push(reason)
        unresolvedTables.push(tbl)
        unresolvedReasonsByTableId.set(tbl.table_id, reason)
        continue
      }

      zoneByTableId.set(tbl.table_id, physZone)
      tablesByZoneId.get(physZone.zone_id)!.push(tbl)
    }
  }

  const rawGroups: PhysicalZoneGroup[] = orderedZones.map((zone) => {
    const tables = tablesByZoneId.get(zone.zone_id) ?? []
    let totalCapacity = 0
    let accessibleTables = 0
    let accessibleSlots = 0
    for (const tbl of tables) {
      totalCapacity += tbl.capacity
      if (tbl.wheelchair_accessible) {
        accessibleTables += 1
        accessibleSlots += getTableEffectiveMaxWheelchairs(
          tbl,
          venue.default_max_wheelchairs_per_accessible_table,
        )
      }
    }
    return {
      zone,
      tables,
      totalCapacity,
      accessibleTables,
      accessibleSlots,
    }
  })

  const groups = sortZoneGroups(rawGroups)
  const capacitySummary = emptyCapacitySummary()

  for (const tbl of venue.tables) {
    const isWarm = isTableWarmSheltered(tbl)
    capacitySummary.structuralTotalCapacity += tbl.capacity
    if (isWarm) {
      capacitySummary.structuralWarmCapacity += tbl.capacity
    }

    const physZone = zoneByTableId.get(tbl.table_id)
    if (!physZone) {
      capacitySummary.unresolvedCapacity += tbl.capacity
      continue
    }

    switch (physZone.operational_state) {
      case 'NORMAL':
        capacitySummary.operationalUsableCapacity += tbl.capacity
        if (isWarm) {
          capacitySummary.fullyProtectiveWarmCapacity += tbl.capacity
        }
        break
      case 'REDUCED_HEATING':
        capacitySummary.operationalUsableCapacity += tbl.capacity
        capacitySummary.reducedHeatingTotalCapacity += tbl.capacity
        if (isWarm) {
          capacitySummary.reducedHeatingWarmCapacity += tbl.capacity
        }
        break
      case 'HEATER_FAILURE':
        capacitySummary.operationalUsableCapacity += tbl.capacity
        capacitySummary.heaterFailureTotalCapacity += tbl.capacity
        if (isWarm) {
          capacitySummary.heaterFailureWarmCapacity += tbl.capacity
        }
        break
      case 'UNAVAILABLE':
        capacitySummary.unavailableTotalCapacity += tbl.capacity
        if (isWarm) {
          capacitySummary.unavailableWarmCapacity += tbl.capacity
        }
        break
    }
  }

  return {
    zones: groups.map((g) => g.zone),
    groups,
    zoneById,
    zoneByTableId,
    unresolvedTables,
    unresolvedReasonsByTableId,
    issues,
    isLegacySynthesized,
    capacitySummary,
  }
}
