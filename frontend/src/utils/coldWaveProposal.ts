import type {
  ColdWaveProposal,
  ComfortRequirement,
  Guest,
  PinOverrideRecord,
  SeatingAssignment,
  StoredSeatingPlan,
  Venue,
  VenueZone,
  ZoneOperationalState,
  ZoneType,
} from '../types/api'
import {
  normalizeZoneId,
  resolveVenueZones,
  THERMAL_ZONE_ORDER,
  type VenueZoneCapacitySummary,
  type VenueZoneResolution,
} from './physicalZones'

export const NEUTRAL_COLD_WAVE_MOVE_REASON =
  'Relocated under 4-stage incident optimization.'

export type ProposalGuestMoveStatus =
  | 'MOVED'
  | 'UNCHANGED'
  | 'ADDED'
  | 'REMOVED'
  | 'UNASSIGNED'

export interface ProposalGuestMovementRow {
  guestId: string
  guestName: string
  comfortRequirement: ComfortRequirement
  companionGroupId: string | null
  status: ProposalGuestMoveStatus
  moved: boolean
  previousTableId: string | null
  proposedTableId: string | null
  previousZoneId: string | null
  proposedZoneId: string | null
  previousZoneState: ZoneOperationalState | null
  proposedZoneState: ZoneOperationalState | null
  overriddenPin: PinOverrideRecord | null
  reason: string | null
}

export interface ProposalGuestMovementSummary {
  rows: ProposalGuestMovementRow[]
  movedRows: ProposalGuestMovementRow[]
  totalGuests: number
  movedCount: number
  unchangedCount: number
  addedCount: number
  removedCount: number
  unassignedCount: number
  affectedTableIds: string[]
}

export interface ProposalPhysicalZoneDelta {
  zoneId: string
  zoneName: string
  thermalClassification: ZoneType | null
  isTargetZone: boolean
  previousState: ZoneOperationalState | null
  proposedState: ZoneOperationalState | null
  stateChanged: boolean
  previousTableCount: number
  proposedTableCount: number
  previousCapacity: number
  proposedCapacity: number
}

export interface ProposalCapacityDeltas {
  structuralTotalCapacityDelta: number
  structuralWarmCapacityDelta: number
  fullyProtectiveWarmCapacityDelta: number
  reducedHeatingTotalCapacityDelta: number
  reducedHeatingWarmCapacityDelta: number
  heaterFailureTotalCapacityDelta: number
  heaterFailureWarmCapacityDelta: number
  unavailableTotalCapacityDelta: number
  unavailableWarmCapacityDelta: number
  operationalUsableCapacityDelta: number
  unresolvedCapacityDelta: number
}

export interface ProposalPhysicalZoneComparison {
  zoneDeltas: ProposalPhysicalZoneDelta[]
  changedZoneCount: number
  previousResolution: VenueZoneResolution
  proposedResolution: VenueZoneResolution
  previousCapacitySummary: VenueZoneCapacitySummary
  proposedCapacitySummary: VenueZoneCapacitySummary
  capacityDeltas: ProposalCapacityDeltas
}

export interface ColdWaveProposalComparison {
  movements: ProposalGuestMovementSummary
  zones: ProposalPhysicalZoneComparison
}

function cleanString(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : null
}

function indexAssignments(
  assignments: readonly SeatingAssignment[] | null | undefined,
): Map<string, SeatingAssignment> {
  const map = new Map<string, SeatingAssignment>()
  if (!Array.isArray(assignments)) return map
  for (const item of assignments) {
    if (!item || typeof item !== 'object') continue
    const guestId = cleanString(item.guest_id)
    if (!guestId || map.has(guestId)) continue
    map.set(guestId, item)
  }
  return map
}

function indexGuests(
  guests: readonly Guest[] | null | undefined,
): Map<string, Guest> {
  const map = new Map<string, Guest>()
  if (!Array.isArray(guests)) return map
  for (const guest of guests) {
    if (!guest || typeof guest !== 'object') continue
    const guestId = cleanString(guest.guest_id)
    if (!guestId || map.has(guestId)) continue
    map.set(guestId, guest)
  }
  return map
}

function indexOverrides(
  overrides: readonly PinOverrideRecord[] | null | undefined,
): Map<string, PinOverrideRecord> {
  const map = new Map<string, PinOverrideRecord>()
  if (!Array.isArray(overrides)) return map
  for (const rec of overrides) {
    if (!rec || typeof rec !== 'object') continue
    const guestId = cleanString(rec.guest_id)
    if (!guestId || map.has(guestId)) continue
    map.set(guestId, rec)
  }
  return map
}

export interface CompareGuestMovementsInput {
  activeGuests?: readonly Guest[] | null
  previousAssignments?: readonly SeatingAssignment[] | null
  proposedAssignments?: readonly SeatingAssignment[] | null
  overriddenPins?: readonly PinOverrideRecord[] | null
  previousZoneResolution?: VenueZoneResolution | null
  proposedZoneResolution?: VenueZoneResolution | null
}

export function compareProposalGuestMovements(
  input: CompareGuestMovementsInput,
): ProposalGuestMovementSummary {
  const guestById = indexGuests(input.activeGuests)
  const prevMap = indexAssignments(input.previousAssignments)
  const nextMap = indexAssignments(input.proposedAssignments)
  const overrideByGuestId = indexOverrides(input.overriddenPins)

  const allGuestIds = new Set<string>([
    ...guestById.keys(),
    ...prevMap.keys(),
    ...nextMap.keys(),
  ])
  const sortedGuestIds = Array.from(allGuestIds).sort((a, b) =>
    a.localeCompare(b),
  )

  const rows: ProposalGuestMovementRow[] = []
  const movedRows: ProposalGuestMovementRow[] = []
  const affectedTableSet = new Set<string>()
  let movedCount = 0
  let unchangedCount = 0
  let addedCount = 0
  let removedCount = 0
  let unassignedCount = 0

  for (const guestId of sortedGuestIds) {
    const guest = guestById.get(guestId) ?? null
    const prevAssignment = prevMap.get(guestId) ?? null
    const nextAssignment = nextMap.get(guestId) ?? null
    const previousTableId = cleanString(prevAssignment?.table_id)
    const proposedTableId = cleanString(nextAssignment?.table_id)

    let status: ProposalGuestMoveStatus
    if (previousTableId !== null && proposedTableId !== null) {
      status = previousTableId === proposedTableId ? 'UNCHANGED' : 'MOVED'
    } else if (previousTableId === null && proposedTableId !== null) {
      status = 'ADDED'
    } else if (previousTableId !== null && proposedTableId === null) {
      status = 'REMOVED'
    } else {
      status = 'UNASSIGNED'
    }

    const moved = status === 'MOVED'
    if (status === 'MOVED') {
      movedCount += 1
      if (previousTableId) affectedTableSet.add(previousTableId)
      if (proposedTableId) affectedTableSet.add(proposedTableId)
    } else if (status === 'UNCHANGED') {
      unchangedCount += 1
    } else if (status === 'ADDED') {
      addedCount += 1
      if (proposedTableId) affectedTableSet.add(proposedTableId)
    } else if (status === 'REMOVED') {
      removedCount += 1
      if (previousTableId) affectedTableSet.add(previousTableId)
    } else {
      unassignedCount += 1
    }

    const overriddenPin = overrideByGuestId.get(guestId) ?? null
    let reason: string | null = null
    if (overriddenPin && moved) {
      reason = cleanString(overriddenPin.reason) ?? NEUTRAL_COLD_WAVE_MOVE_REASON
    } else if (moved) {
      reason = NEUTRAL_COLD_WAVE_MOVE_REASON
    }

    const previousZone =
      previousTableId && input.previousZoneResolution
        ? (input.previousZoneResolution.zoneByTableId.get(previousTableId) ??
          null)
        : null
    const proposedZone =
      proposedTableId && input.proposedZoneResolution
        ? (input.proposedZoneResolution.zoneByTableId.get(proposedTableId) ??
          null)
        : null

    const guestName =
      cleanString(guest?.name) ??
      cleanString(nextAssignment?.guest_name) ??
      cleanString(prevAssignment?.guest_name) ??
      guestId

    const row: ProposalGuestMovementRow = {
      guestId,
      guestName,
      comfortRequirement: guest?.comfort_requirement ?? 'STANDARD',
      companionGroupId: guest?.companion_group_id ?? null,
      status,
      moved,
      previousTableId,
      proposedTableId,
      previousZoneId: previousZone?.zone_id ?? null,
      proposedZoneId: proposedZone?.zone_id ?? null,
      previousZoneState: previousZone?.operational_state ?? null,
      proposedZoneState: proposedZone?.operational_state ?? null,
      overriddenPin,
      reason,
    }
    rows.push(row)
    if (moved) {
      movedRows.push(row)
    }
  }

  return {
    rows,
    movedRows,
    totalGuests: rows.length,
    movedCount,
    unchangedCount,
    addedCount,
    removedCount,
    unassignedCount,
    affectedTableIds: Array.from(affectedTableSet).sort((a, b) =>
      a.localeCompare(b),
    ),
  }
}

function buildZoneCapacityDeltas(
  prev: VenueZoneCapacitySummary,
  next: VenueZoneCapacitySummary,
): ProposalCapacityDeltas {
  return {
    structuralTotalCapacityDelta:
      next.structuralTotalCapacity - prev.structuralTotalCapacity,
    structuralWarmCapacityDelta:
      next.structuralWarmCapacity - prev.structuralWarmCapacity,
    fullyProtectiveWarmCapacityDelta:
      next.fullyProtectiveWarmCapacity - prev.fullyProtectiveWarmCapacity,
    reducedHeatingTotalCapacityDelta:
      next.reducedHeatingTotalCapacity - prev.reducedHeatingTotalCapacity,
    reducedHeatingWarmCapacityDelta:
      next.reducedHeatingWarmCapacity - prev.reducedHeatingWarmCapacity,
    heaterFailureTotalCapacityDelta:
      next.heaterFailureTotalCapacity - prev.heaterFailureTotalCapacity,
    heaterFailureWarmCapacityDelta:
      next.heaterFailureWarmCapacity - prev.heaterFailureWarmCapacity,
    unavailableTotalCapacityDelta:
      next.unavailableTotalCapacity - prev.unavailableTotalCapacity,
    unavailableWarmCapacityDelta:
      next.unavailableWarmCapacity - prev.unavailableWarmCapacity,
    operationalUsableCapacityDelta:
      next.operationalUsableCapacity - prev.operationalUsableCapacity,
    unresolvedCapacityDelta: next.unresolvedCapacity - prev.unresolvedCapacity,
  }
}

export function compareProposalPhysicalZones(
  activeVenue: Venue,
  proposal: Pick<ColdWaveProposal, 'target_zone_id' | 'proposed_zones'>,
): ProposalPhysicalZoneComparison {
  const previousResolution = resolveVenueZones(activeVenue)

  const safeProposedZones: VenueZone[] = Array.isArray(proposal.proposed_zones)
    ? proposal.proposed_zones.map((z) => ({ ...z }))
    : []
  const proposedVenueSnapshot: Venue = {
    ...activeVenue,
    zones: safeProposedZones,
  }
  const proposedResolution = resolveVenueZones(proposedVenueSnapshot)

  const prevGroupById = new Map(
    previousResolution.groups.map((g) => [g.zone.zone_id, g]),
  )
  const propGroupById = new Map(
    proposedResolution.groups.map((g) => [g.zone.zone_id, g]),
  )

  const allZoneIds = new Set<string>([
    ...previousResolution.zoneById.keys(),
    ...proposedResolution.zoneById.keys(),
  ])

  const orderMap = new Map<ZoneType, number>(
    THERMAL_ZONE_ORDER.map((z, idx) => [z, idx]),
  )
  const targetZoneId = normalizeZoneId(proposal.target_zone_id)

  const zoneDeltas: ProposalPhysicalZoneDelta[] = Array.from(allZoneIds)
    .map((zoneId) => {
      const prevZone = previousResolution.zoneById.get(zoneId) ?? null
      const propZone = proposedResolution.zoneById.get(zoneId) ?? null
      const prevGroup = prevGroupById.get(zoneId) ?? null
      const propGroup = propGroupById.get(zoneId) ?? null
      const previousState = prevZone?.operational_state ?? null
      const proposedState = propZone?.operational_state ?? null

      return {
        zoneId,
        zoneName: propZone?.name ?? prevZone?.name ?? zoneId,
        thermalClassification:
          propZone?.thermal_classification ??
          prevZone?.thermal_classification ??
          null,
        isTargetZone: targetZoneId === zoneId,
        previousState,
        proposedState,
        stateChanged: previousState !== proposedState,
        previousTableCount: prevGroup?.tables.length ?? 0,
        proposedTableCount: propGroup?.tables.length ?? 0,
        previousCapacity: prevGroup?.totalCapacity ?? 0,
        proposedCapacity: propGroup?.totalCapacity ?? 0,
      }
    })
    .sort((a, b) => {
      const aOrder = a.thermalClassification
        ? (orderMap.get(a.thermalClassification) ?? 999)
        : 999
      const bOrder = b.thermalClassification
        ? (orderMap.get(b.thermalClassification) ?? 999)
        : 999
      if (aOrder !== bOrder) return aOrder - bOrder
      return a.zoneId.localeCompare(b.zoneId)
    })

  return {
    zoneDeltas,
    changedZoneCount: zoneDeltas.filter((z) => z.stateChanged).length,
    previousResolution,
    proposedResolution,
    previousCapacitySummary: previousResolution.capacitySummary,
    proposedCapacitySummary: proposedResolution.capacitySummary,
    capacityDeltas: buildZoneCapacityDeltas(
      previousResolution.capacitySummary,
      proposedResolution.capacitySummary,
    ),
  }
}

export function compareColdWaveProposal(
  plan: StoredSeatingPlan,
  proposal: ColdWaveProposal,
): ColdWaveProposalComparison {
  const zones = compareProposalPhysicalZones(plan.venue, proposal)
  const movements = compareProposalGuestMovements({
    activeGuests: plan.active_guests,
    previousAssignments: plan.assignments,
    proposedAssignments: proposal.proposed_assignments,
    overriddenPins: proposal.overridden_pins,
    previousZoneResolution: zones.previousResolution,
    proposedZoneResolution: zones.proposedResolution,
  })

  return { movements, zones }
}
