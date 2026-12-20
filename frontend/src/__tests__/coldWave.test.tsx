import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from '../App'
import { SeatingProvider, useSeating } from '../context/SeatingContext'
import type {
  ColdWaveProposal,
  ColdWaveProposalResponse,
  CsvImportResponse,
  CsvUploadResponse,
  Guest,
  OptimizationResult,
  ReoptimizationResult,
  StoredSeatingPlan,
  Venue,
  VenueValidateResponse,
} from '../types/api'
import { NEUTRAL_COLD_WAVE_MOVE_REASON } from '../utils/coldWaveProposal'

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

const MULTI_WING_VENUE: Venue = {
  venue_id: 'venue-cold-wave-test',
  name: 'Royal Winter Courtyard',
  default_max_wheelchairs_per_accessible_table: 2,
  zones: [
    {
      zone_id: 'Z_VIP',
      name: 'Royal VIP Pavilion',
      thermal_classification: 'vip_stage',
      operational_state: 'NORMAL',
    },
    {
      zone_id: 'Z_HEATER_2',
      name: 'Heater Canopy Wing 2',
      thermal_classification: 'warm_heated',
      operational_state: 'NORMAL',
    },
    {
      zone_id: 'Z_HEATER_3',
      name: 'Heater Canopy Wing 3',
      thermal_classification: 'warm_heated',
      operational_state: 'NORMAL',
    },
    {
      zone_id: 'Z_COLD',
      name: 'Garden Breeze Perimeter',
      thermal_classification: 'cold_draught',
      operational_state: 'NORMAL',
    },
  ],
  tables: [
    {
      table_id: 'T1',
      label: 'VIP Stage 1',
      capacity: 6,
      zone: 'vip_stage',
      zone_id: 'Z_VIP',
      wheelchair_accessible: true,
      max_wheelchairs: 2,
      has_heating_shelter: true,
      draught_exposed: false,
    },
    {
      table_id: 'T2',
      label: 'Warm Wing 2',
      capacity: 6,
      zone: 'warm_heated',
      zone_id: 'Z_HEATER_2',
      wheelchair_accessible: true,
      max_wheelchairs: 1,
      has_heating_shelter: true,
      draught_exposed: false,
    },
    {
      table_id: 'T3',
      label: 'Warm Wing 3',
      capacity: 8,
      zone: 'warm_heated',
      zone_id: 'Z_HEATER_3',
      wheelchair_accessible: true,
      max_wheelchairs: 1,
      has_heating_shelter: true,
      draught_exposed: false,
    },
    {
      table_id: 'T4',
      label: 'Perimeter Breeze',
      capacity: 6,
      zone: 'cold_draught',
      zone_id: 'Z_COLD',
      wheelchair_accessible: false,
      max_wheelchairs: 0,
      has_heating_shelter: false,
      draught_exposed: true,
    },
  ],
}

const TEST_GUESTS: Guest[] = [
  {
    guest_id: 'G1',
    name: 'Dadi Kamla',
    elderly: true,
    wheelchair_required: true,
    family_group_id: 'fam_a',
    incompatible_guest_ids: [],
    vip: true,
    comfort_requirement: 'REQUIRES_WARM',
    companion_group_id: null,
    preferences: {
      preferred_zones: ['warm_heated'],
      prefer_warm_seating: true,
      prefer_quiet_zone: true,
      prefer_with_family: true,
      pinned_table_id: 'T2',
    },
  },
  {
    guest_id: 'G2',
    name: 'Rohan Sharma',
    elderly: false,
    wheelchair_required: false,
    family_group_id: 'fam_a',
    incompatible_guest_ids: [],
    vip: false,
    comfort_requirement: 'COLD_SENSITIVE',
    companion_group_id: 'comp_1',
    preferences: {
      preferred_zones: [],
      prefer_warm_seating: true,
      prefer_quiet_zone: false,
      prefer_with_family: true,
      pinned_table_id: null,
    },
  },
  {
    guest_id: 'G3',
    name: 'Meera Iyer',
    elderly: false,
    wheelchair_required: false,
    family_group_id: null,
    incompatible_guest_ids: [],
    vip: false,
    comfort_requirement: 'STANDARD',
    companion_group_id: null,
    preferences: {
      preferred_zones: [],
      prefer_warm_seating: false,
      prefer_quiet_zone: false,
      prefer_with_family: false,
      pinned_table_id: null,
    },
  },
]

const VALIDATION_METRICS: VenueValidateResponse = {
  valid: true,
  metrics: {
    venue_id: MULTI_WING_VENUE.venue_id,
    table_count: 4,
    total_capacity: 26,
    accessible_table_count: 3,
    accessible_wheelchair_slots: 4,
    warm_sheltered_seats: 20,
    cold_draught_seats: 6,
    vip_stage_seats: 6,
  },
  warnings: [],
  errors: [],
}

function makeBasePlan(overrides: Partial<StoredSeatingPlan> = {}): StoredSeatingPlan {
  return {
    plan_id: 'plan-cw-suite',
    version: 1,
    revision: 1,
    venue: MULTI_WING_VENUE,
    active_guests: TEST_GUESTS,
    assignments: [
      {
        guest_id: 'G1',
        guest_name: 'Dadi Kamla',
        table_id: 'T2',
        zone: 'warm_heated',
        rationale: ['Pinned warm table'],
      },
      {
        guest_id: 'G2',
        guest_name: 'Rohan Sharma',
        table_id: 'T2',
        zone: 'warm_heated',
        rationale: ['Warm wing'],
      },
      {
        guest_id: 'G3',
        guest_name: 'Meera Iyer',
        table_id: 'T4',
        zone: 'cold_draught',
        rationale: ['Standard seating'],
      },
    ],
    table_summaries: [
      {
        table_id: 'T1',
        label: 'VIP Stage 1',
        zone: 'vip_stage',
        capacity: 6,
        assigned_count: 0,
        wheelchair_count: 0,
        max_wheelchairs: 2,
        elderly_count: 0,
        vip_count: 0,
        guest_ids: [],
      },
      {
        table_id: 'T2',
        label: 'Warm Wing 2',
        zone: 'warm_heated',
        capacity: 6,
        assigned_count: 2,
        wheelchair_count: 1,
        max_wheelchairs: 1,
        elderly_count: 1,
        vip_count: 1,
        guest_ids: ['G1', 'G2'],
      },
      {
        table_id: 'T3',
        label: 'Warm Wing 3',
        zone: 'warm_heated',
        capacity: 8,
        assigned_count: 0,
        wheelchair_count: 0,
        max_wheelchairs: 1,
        elderly_count: 0,
        vip_count: 0,
        guest_ids: [],
      },
      {
        table_id: 'T4',
        label: 'Perimeter Breeze',
        zone: 'cold_draught',
        capacity: 6,
        assigned_count: 1,
        wheelchair_count: 0,
        max_wheelchairs: 0,
        elderly_count: 0,
        vip_count: 0,
        guest_ids: ['G3'],
      },
    ],
    validation_report: {
      status: 'VALID',
      is_hard_valid: true,
      hard_violation_count: 0,
      soft_violation_count: 0,
      hard_violations: [],
      preference_violations: [],
      total_guests_checked: 3,
      total_tables_used: 2,
    },
    pending_rsvp_changes: null,
    pending_cold_wave_proposal: null,
    created_at: '2026-12-17T10:00:00Z',
    updated_at: '2026-12-17T10:00:00Z',
    ...overrides,
  }
}

function makeProposal(overrides: Partial<ColdWaveProposal> = {}): ColdWaveProposal {
  const proposedZones = MULTI_WING_VENUE.zones!.map((z) =>
    z.zone_id === 'Z_HEATER_2'
      ? { ...z, operational_state: 'HEATER_FAILURE' as const }
      : { ...z },
  )
  return {
    proposal_id: 'cwp-101',
    plan_id: 'plan-cw-suite',
    base_version: 1,
    base_revision: 1,
    target_zone_id: 'Z_HEATER_2',
    target_operational_state: 'HEATER_FAILURE',
    previous_zones: MULTI_WING_VENUE.zones!.map((z) => ({ ...z })),
    proposed_zones: proposedZones,
    allow_pin_override: true,
    proposed_assignments: [
      {
        guest_id: 'G1',
        guest_name: 'Dadi Kamla',
        table_id: 'T3',
        zone: 'warm_heated',
        rationale: ['Relocated due to Z_HEATER_2 heater failure'],
      },
      {
        guest_id: 'G2',
        guest_name: 'Rohan Sharma',
        table_id: 'T3',
        zone: 'warm_heated',
        rationale: ['Relocated to Wing 3'],
      },
      {
        guest_id: 'G3',
        guest_name: 'Meera Iyer',
        table_id: 'T4',
        zone: 'cold_draught',
        rationale: ['Unchanged'],
      },
    ],
    proposed_table_summaries: [
      {
        table_id: 'T1',
        label: 'VIP Stage 1',
        zone: 'vip_stage',
        capacity: 6,
        assigned_count: 0,
        wheelchair_count: 0,
        max_wheelchairs: 2,
        elderly_count: 0,
        vip_count: 0,
        guest_ids: [],
      },
      {
        table_id: 'T2',
        label: 'Warm Wing 2',
        zone: 'warm_heated',
        capacity: 6,
        assigned_count: 0,
        wheelchair_count: 0,
        max_wheelchairs: 1,
        elderly_count: 0,
        vip_count: 0,
        guest_ids: [],
      },
      {
        table_id: 'T3',
        label: 'Warm Wing 3',
        zone: 'warm_heated',
        capacity: 8,
        assigned_count: 2,
        wheelchair_count: 1,
        max_wheelchairs: 1,
        elderly_count: 1,
        vip_count: 1,
        guest_ids: ['G1', 'G2'],
      },
      {
        table_id: 'T4',
        label: 'Perimeter Breeze',
        zone: 'cold_draught',
        capacity: 6,
        assigned_count: 1,
        wheelchair_count: 0,
        max_wheelchairs: 0,
        elderly_count: 0,
        vip_count: 0,
        guest_ids: ['G3'],
      },
    ],
    proposed_validation_report: {
      status: 'VALID',
      is_hard_valid: true,
      hard_violation_count: 0,
      soft_violation_count: 0,
      hard_violations: [],
      preference_violations: [],
      total_guests_checked: 3,
      total_tables_used: 2,
    },
    solver_status: 'OPTIMAL',
    is_optimal_proven: true,
    stage_statuses: {
      stage_1: 'OPTIMAL',
      stage_2: 'OPTIMAL',
      stage_3: 'OPTIMAL',
      stage_4: 'OPTIMAL',
    },
    unprotected_count: 0,
    requires_warm_unprotected_count: 0,
    cold_sensitive_unprotected_count: 0,
    pin_override_count: 1,
    weighted_movement_cost: 6,
    comfort_objective_value: 0,
    solve_duration_ms: 48,
    unprotected_guests: [],
    overridden_pins: [
      {
        guest_id: 'G1',
        guest_name: 'Dadi Kamla',
        pinned_table_id: 'T2',
        assigned_table_id: 'T3',
        reason: 'Relocated out of failed Z_HEATER_2 to preserve warm protection.',
      },
    ],
    diagnostics: ['Z_HEATER_2 marked HEATER_FAILURE; 2 guests moved to Z_HEATER_3.'],
    created_at: '2026-12-17T11:30:00Z',
    ...overrides,
  }
}

async function openColdWaveWorkspace() {
  const nav = screen.getByRole('navigation')
  fireEvent.click(within(nav).getByRole('button', { name: /Cold Wave Mode/i }))
  await waitFor(() => {
    expect(
      screen.getByRole('heading', { name: 'Cold Wave Mode' }),
    ).toBeInTheDocument()
  })
}

describe('ColdWavePage — Step 4.2 Proposal Review Workspace', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('1. renders clear empty state when no active plan is loaded and navigates back to Dashboard', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url.endsWith('/health')) {
        return jsonResponse({ status: 'ok' })
      }
      return jsonResponse({ detail: 'Not found' }, 404)
    })

    render(<App />)
    await openColdWaveWorkspace()

    expect(
      screen.getByText(/Cold Wave incident handling requires a saved seating plan/i),
    ).toBeInTheDocument()
    expect(
      screen.queryByTestId('cold-wave-config-panel'),
    ).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Back to Dashboard' }))
    expect(
      screen.getByRole('heading', {
        name: /Winter-aware seating optimization/i,
      }),
    ).toBeInTheDocument()
  })

  it('2. keeps same-thermal physical zones distinct in selector, excludes unresolved zone refs, and submits target zone/state', async () => {
    const venueWithUnresolved: Venue = {
      ...MULTI_WING_VENUE,
      tables: [
        ...MULTI_WING_VENUE.tables,
        {
          table_id: 'T_BROKEN',
          label: 'Unlinked Table',
          capacity: 4,
          zone: 'warm_heated',
          zone_id: 'Z_MISSING',
          wheelchair_accessible: false,
          max_wheelchairs: 0,
          has_heating_shelter: true,
          draught_exposed: false,
        },
      ],
    }
    const basePlan = makeBasePlan({ venue: venueWithUnresolved })
    const proposal = makeProposal({
      target_zone_id: 'Z_HEATER_3',
      target_operational_state: 'UNAVAILABLE',
    })
    const proposeRequests: Array<Record<string, unknown>> = []

    localStorage.setItem('shaadi_active_plan_id', basePlan.plan_id)
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url.endsWith('/health')) return jsonResponse({ status: 'ok' })
      if (url.endsWith(`/seating/plans/${basePlan.plan_id}`)) {
        return jsonResponse(basePlan)
      }
      if (url.endsWith('/venues/validate')) return jsonResponse(VALIDATION_METRICS)
      if (url.endsWith(`/seating/plans/${basePlan.plan_id}/cold-wave/proposal`)) {
        return jsonResponse({ detail: 'None pending' }, 404)
      }
      if (url.endsWith(`/seating/plans/${basePlan.plan_id}/cold-wave/propose`)) {
        const body = JSON.parse(String(init?.body ?? '{}')) as Record<
          string,
          unknown
        >
        proposeRequests.push(body)
        const resp: ColdWaveProposalResponse = {
          plan_id: basePlan.plan_id,
          proposal_created: true,
          current_version: 1,
          current_revision: 2,
          solver_status: 'OPTIMAL',
          validation_status: 'VALID',
          is_optimal_proven: true,
          stage_statuses: proposal.stage_statuses,
          proposal,
          diagnostics: proposal.diagnostics,
        }
        return jsonResponse(resp)
      }
      return jsonResponse({ detail: 'Unhandled' }, 404)
    })

    render(<App />)
    await waitFor(() => {
      expect(
      screen.getAllByText(/Plan plan-cw-suite/i).length,
    ).toBeGreaterThanOrEqual(1)
    })
    await openColdWaveWorkspace()

    const zoneWarnings = screen.getByTestId('cold-wave-zone-issues')
    expect(within(zoneWarnings).getByText(/Z_MISSING/i)).toBeInTheDocument()

    const zoneSelect = screen.getByLabelText(
      /Target Physical Zone/i,
    ) as HTMLSelectElement
    const optionTexts = Array.from(zoneSelect.options).map((o) => o.text)
    expect(optionTexts.some((t) => t.includes('Z_HEATER_2'))).toBe(true)
    expect(optionTexts.some((t) => t.includes('Z_HEATER_3'))).toBe(true)
    expect(optionTexts.some((t) => t.includes('Z_MISSING'))).toBe(false)

    fireEvent.change(zoneSelect, { target: { value: 'Z_HEATER_3' } })
    fireEvent.change(screen.getByLabelText(/New Operational State/i), {
      target: { value: 'UNAVAILABLE' },
    })
    fireEvent.click(screen.getByLabelText(/Allow justified pin overrides/i))
    fireEvent.click(
      screen.getByRole('button', { name: /Generate Incident Proposal/i }),
    )

    await waitFor(() => {
      expect(
        screen.getByTestId('cold-wave-pending-workspace'),
      ).toBeInTheDocument()
    })

    expect(proposeRequests).toHaveLength(1)
    expect(proposeRequests[0]).toEqual({
      zone_id: 'Z_HEATER_3',
      operational_state: 'UNAVAILABLE',
      expected_revision: 1,
      allow_pin_override: false,
    })
  })

  it('3. handles infeasible/failed proposal generation (proposal_created: false) without inventing a pending proposal', async () => {
    const basePlan = makeBasePlan()
    localStorage.setItem('shaadi_active_plan_id', basePlan.plan_id)
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url.endsWith('/health')) return jsonResponse({ status: 'ok' })
      if (url.endsWith(`/seating/plans/${basePlan.plan_id}`)) {
        return jsonResponse(basePlan)
      }
      if (url.endsWith('/venues/validate')) return jsonResponse(VALIDATION_METRICS)
      if (url.endsWith(`/seating/plans/${basePlan.plan_id}/cold-wave/proposal`)) {
        return jsonResponse({ detail: 'None pending' }, 404)
      }
      if (url.endsWith(`/seating/plans/${basePlan.plan_id}/cold-wave/propose`)) {
        const resp: ColdWaveProposalResponse = {
          plan_id: basePlan.plan_id,
          proposal_created: false,
          current_version: 1,
          current_revision: 1,
          solver_status: 'INFEASIBLE',
          validation_status: 'INFEASIBLE',
          is_optimal_proven: false,
          stage_statuses: { stage_1: 'INFEASIBLE' },
          proposal: null,
          diagnostics: [
            'Insufficient wheelchair-accessible capacity remaining outside Z_HEATER_2.',
          ],
        }
        return jsonResponse(resp)
      }
      return jsonResponse({ detail: 'Unhandled' }, 404)
    })

    render(<App />)
    await waitFor(() => {
      expect(
      screen.getAllByText(/Plan plan-cw-suite/i).length,
    ).toBeGreaterThanOrEqual(1)
    })
    await openColdWaveWorkspace()

    fireEvent.click(
      screen.getByRole('button', { name: /Generate Incident Proposal/i }),
    )

    await waitFor(() => {
      expect(
        screen.getByTestId('cold-wave-generation-failed'),
      ).toBeInTheDocument()
    })
    const failedBox = screen.getByTestId('cold-wave-generation-failed')
    expect(within(failedBox).getAllByText('INFEASIBLE')).toHaveLength(2)
    expect(
      within(failedBox).getByText(/Insufficient wheelchair-accessible capacity/i),
    ).toBeInTheDocument()
    expect(
      screen.queryByTestId('cold-wave-pending-workspace'),
    ).not.toBeInTheDocument()
  })

  it('4. displays API/network errors on proposal generation and keeps active plan safe', async () => {
    const basePlan = makeBasePlan()
    localStorage.setItem('shaadi_active_plan_id', basePlan.plan_id)
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url.endsWith('/health')) return jsonResponse({ status: 'ok' })
      if (url.endsWith(`/seating/plans/${basePlan.plan_id}`)) {
        return jsonResponse(basePlan)
      }
      if (url.endsWith('/venues/validate')) return jsonResponse(VALIDATION_METRICS)
      if (url.endsWith(`/seating/plans/${basePlan.plan_id}/cold-wave/proposal`)) {
        return jsonResponse({ detail: 'None pending' }, 404)
      }
      if (url.endsWith(`/seating/plans/${basePlan.plan_id}/cold-wave/propose`)) {
        return jsonResponse({ detail: 'Optimizer service timeout' }, 500)
      }
      return jsonResponse({ detail: 'Unhandled' }, 404)
    })

    render(<App />)
    await waitFor(() => {
      expect(
      screen.getAllByText(/Plan plan-cw-suite/i).length,
    ).toBeGreaterThanOrEqual(1)
    })
    await openColdWaveWorkspace()

    fireEvent.click(
      screen.getByRole('button', { name: /Generate Incident Proposal/i }),
    )

    await waitFor(() => {
      expect(screen.getByTestId('cold-wave-error-notice')).toBeInTheDocument()
    })
    expect(
      within(screen.getByTestId('cold-wave-error-notice')).getByText(
        /Optimizer service timeout/i,
      ),
    ).toBeInTheDocument()
    expect(
      screen.queryByTestId('cold-wave-pending-workspace'),
    ).not.toBeInTheDocument()
  })

  it('5. renders pending proposal review details, FEASIBLE unproven labeling, guest movements, capacity deltas, and separated Active vs Proposed grids', async () => {
    const feasibleProposal = makeProposal({
      proposal_id: 'cwp-feasible-5',
      solver_status: 'FEASIBLE',
      is_optimal_proven: false,
      stage_statuses: {
        stage_1: 'OPTIMAL',
        stage_2: 'FEASIBLE',
        stage_3: 'FEASIBLE',
        stage_4: 'FEASIBLE',
      },
      unprotected_count: 1,
      requires_warm_unprotected_count: 0,
      cold_sensitive_unprotected_count: 1,
      unprotected_guests: [
        {
          guest_id: 'G2',
          guest_name: 'Rohan Sharma',
          comfort_requirement: 'COLD_SENSITIVE',
          assigned_table_id: 'T4',
          assigned_zone_id: 'Z_COLD',
          thermal_classification: 'cold_draught',
          zone_operational_state: 'NORMAL',
        },
      ],
      proposed_assignments: [
        {
          guest_id: 'G1',
          guest_name: 'Dadi Kamla',
          table_id: 'T3',
          zone: 'warm_heated',
          rationale: ['Relocated'],
        },
        {
          guest_id: 'G2',
          guest_name: 'Rohan Sharma',
          table_id: 'T4',
          zone: 'cold_draught',
          rationale: ['Overflow'],
        },
        {
          guest_id: 'G3',
          guest_name: 'Meera Iyer',
          table_id: 'T4',
          zone: 'cold_draught',
          rationale: ['Unchanged'],
        },
      ],
    })
    const planWithProposal = makeBasePlan({
      version: 2,
      revision: 3,
      pending_cold_wave_proposal: feasibleProposal,
    })

    localStorage.setItem('shaadi_active_plan_id', planWithProposal.plan_id)
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url.endsWith('/health')) return jsonResponse({ status: 'ok' })
      if (url.endsWith(`/seating/plans/${planWithProposal.plan_id}`)) {
        return jsonResponse(planWithProposal)
      }
      if (url.endsWith('/venues/validate')) return jsonResponse(VALIDATION_METRICS)
      if (
        url.endsWith(`/seating/plans/${planWithProposal.plan_id}/cold-wave/proposal`)
      ) {
        return jsonResponse(feasibleProposal)
      }
      return jsonResponse({ detail: 'Unhandled' }, 404)
    })

    render(<App />)
    await waitFor(() => {
      expect(
        screen.getByTestId('dashboard-pending-cold-wave-card'),
      ).toBeInTheDocument()
    })
    await openColdWaveWorkspace()

    const workspace = screen.getByTestId('cold-wave-pending-workspace')
    expect(
      within(workspace).getByText(/Unapproved Proposal — Active Seating Unchanged/i),
    ).toBeInTheDocument()
    expect(
      within(workspace).getByText(/Pending Proposal cwp-feasible-5/i),
    ).toBeInTheDocument()
    expect(
      within(workspace).getByText(
        /Best-Known Valid Plan \(Optimality Unproven\)/i,
      ),
    ).toBeInTheDocument()
    expect(
      within(workspace).queryByText(/Proven Lexicographic Optimum/i),
    ).not.toBeInTheDocument()

    // Overridden pins & unprotected guests
    expect(
      within(workspace).getAllByText(
        /Relocated out of failed Z_HEATER_2 to preserve warm protection/i,
      ).length,
    ).toBeGreaterThanOrEqual(1)
    expect(
      within(workspace).getByText(/Unprotected Vulnerable Guests \(1\)/i),
    ).toBeInTheDocument()

    // Guest movement comparison & filter toggle
    const moveSection = screen.getByTestId('cold-wave-movements-section')
    expect(within(moveSection).getByText('Dadi Kamla')).toBeInTheDocument()
    expect(
      within(moveSection).getByText(NEUTRAL_COLD_WAVE_MOVE_REASON),
    ).toBeInTheDocument()
    expect(within(moveSection).queryByText('Meera Iyer')).not.toBeInTheDocument()

    fireEvent.click(within(moveSection).getByRole('button', { name: /All Guests/i }))
    expect(within(moveSection).getByText('Meera Iyer')).toBeInTheDocument()

    // Physical-zone capacity comparison: Z_HEATER_2 (6 seats) failed -> protective -6, heater failure +6
    const zonesSection = screen.getByTestId('cold-wave-zones-section')
    expect(
      within(zonesSection).getByText(/Fully Protective Warm Capacity/i),
    ).toBeInTheDocument()
    expect(
      within(zonesSection).getByText(/Reduced-Heating Capacity \(Not Fully Protective\)/i),
    ).toBeInTheDocument()
    expect(within(zonesSection).getByText('-6')).toBeInTheDocument()
    expect(within(zonesSection).getByText('+6')).toBeInTheDocument()

    // Active preview retains Dadi Kamla at T2; Proposed preview moves Dadi Kamla to T3
    const activePreview = screen.getByTestId('cold-wave-active-preview')
    const proposedPreview = screen.getByTestId('cold-wave-proposed-preview')
    const activeT2 = within(activePreview).getByText('Warm Wing 2').closest('button')!
    const proposedT2 = within(proposedPreview)
      .getByText('Warm Wing 2')
      .closest('button')!
    expect(within(activeT2).getByText('Dadi Kamla')).toBeInTheDocument()
    expect(within(proposedT2).queryByText('Dadi Kamla')).not.toBeInTheDocument()
  })

  it('6. enforces confirmation before approval, disables approval when hard-invalid, and handles zero-move approval without bumping version', async () => {
    const invalidProposal = makeProposal({
      proposal_id: 'cwp-invalid-6',
      proposed_validation_report: {
        status: 'INFEASIBLE',
        is_hard_valid: false,
        hard_violation_count: 1,
        soft_violation_count: 0,
        hard_violations: [
          {
            code: 'CAPACITY_EXCEEDED',
            message: 'Table T3 exceeds physical capacity.',
            guest_ids: ['G1'],
            table_id: 'T3',
          },
        ],
        preference_violations: [],
        total_guests_checked: 3,
        total_tables_used: 2,
      },
    })

    const stateOnlyProposal = makeProposal({
      proposal_id: 'cwp-zeromove-6',
      base_version: 2,
      base_revision: 3,
      target_zone_id: 'Z_HEATER_2',
      target_operational_state: 'REDUCED_HEATING',
      proposed_zones: MULTI_WING_VENUE.zones!.map((z) =>
        z.zone_id === 'Z_HEATER_2'
          ? { ...z, operational_state: 'REDUCED_HEATING' as const }
          : { ...z },
      ),
      proposed_assignments: makeBasePlan().assignments,
      proposed_table_summaries: makeBasePlan().table_summaries,
      pin_override_count: 0,
      overridden_pins: [],
      weighted_movement_cost: 0,
      diagnostics: ['No guests needed relocation; zone state updated only.'],
    })

    let currentPlan = makeBasePlan({
      version: 2,
      revision: 3,
      pending_cold_wave_proposal: invalidProposal,
    })

    let approveCalled = false
    localStorage.setItem('shaadi_active_plan_id', currentPlan.plan_id)
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url.endsWith('/health')) return jsonResponse({ status: 'ok' })
      if (url.endsWith(`/seating/plans/${currentPlan.plan_id}`)) {
        return jsonResponse(currentPlan)
      }
      if (url.endsWith('/venues/validate')) return jsonResponse(VALIDATION_METRICS)
      if (url.endsWith(`/seating/plans/${currentPlan.plan_id}/cold-wave/proposal`)) {
        return currentPlan.pending_cold_wave_proposal
          ? jsonResponse(currentPlan.pending_cold_wave_proposal)
          : jsonResponse({ detail: 'None pending' }, 404)
      }
      if (url.endsWith(`/seating/plans/${currentPlan.plan_id}/cold-wave/approve`)) {
        approveCalled = true
        currentPlan = makeBasePlan({
          version: 2,
          revision: 4,
          venue: {
            ...MULTI_WING_VENUE,
            zones: stateOnlyProposal.proposed_zones,
          },
          pending_cold_wave_proposal: null,
        })
        return jsonResponse(currentPlan)
      }
      return jsonResponse({ detail: 'Unhandled' }, 404)
    })

    render(<App />)
    await openColdWaveWorkspace()

    // Hard-invalid proposal cannot be approved
    await waitFor(() => {
      expect(
        screen.getByTestId('cold-wave-approval-blocked'),
      ).toBeInTheDocument()
    })
    expect(screen.getByRole('button', { name: 'Approve Proposal' })).toBeDisabled()

    // Switch to valid zero-move proposal and refresh
    currentPlan = makeBasePlan({
      version: 2,
      revision: 3,
      pending_cold_wave_proposal: stateOnlyProposal,
    })
    fireEvent.click(screen.getByRole('button', { name: /Refresh Status/i }))

    await waitFor(() => {
      expect(
        screen.getByText(/Pending Proposal cwp-zeromove-6/i),
      ).toBeInTheDocument()
    })
    expect(
      screen.getByText(/No guest table movements were required/i),
    ).toBeInTheDocument()

    // Clicking Approve Proposal opens confirmation, does not call API yet
    fireEvent.click(screen.getByRole('button', { name: 'Approve Proposal' }))
    expect(approveCalled).toBe(false)
    expect(screen.getByTestId('cold-wave-confirm-dialog')).toBeInTheDocument()

    fireEvent.click(
      screen.getByRole('button', { name: /Confirm & Apply Changes/i }),
    )

    await waitFor(() => {
      expect(screen.getByTestId('cold-wave-resolved-banner')).toBeInTheDocument()
    })
    expect(approveCalled).toBe(true)

    const resolvedBanner = screen.getByTestId('cold-wave-resolved-banner')
    expect(
      within(resolvedBanner).getByText(/0 guest movements/i),
    ).toBeInTheDocument()
    expect(resolvedBanner.textContent).toMatch(/v2/i)
    expect(resolvedBanner.textContent).toMatch(/from\s+r3\s+to\s+r4/i)
    expect(
      screen.queryByTestId('cold-wave-pending-workspace'),
    ).not.toBeInTheDocument()
    expect(
      screen.queryByTestId('global-pending-cold-wave-banner'),
    ).not.toBeInTheDocument()
  })

  it('7. requires confirmation for rejection, keeps active seating unchanged, and clears pending badges', async () => {
    const proposal = makeProposal({ proposal_id: 'cwp-reject-7' })
    let currentPlan = makeBasePlan({
      version: 2,
      revision: 3,
      pending_cold_wave_proposal: proposal,
    })
    let rejectCalled = false

    localStorage.setItem('shaadi_active_plan_id', currentPlan.plan_id)
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url.endsWith('/health')) return jsonResponse({ status: 'ok' })
      if (url.endsWith(`/seating/plans/${currentPlan.plan_id}`)) {
        return jsonResponse(currentPlan)
      }
      if (url.endsWith('/venues/validate')) return jsonResponse(VALIDATION_METRICS)
      if (url.endsWith(`/seating/plans/${currentPlan.plan_id}/cold-wave/proposal`)) {
        return currentPlan.pending_cold_wave_proposal
          ? jsonResponse(currentPlan.pending_cold_wave_proposal)
          : jsonResponse({ detail: 'None pending' }, 404)
      }
      if (url.endsWith(`/seating/plans/${currentPlan.plan_id}/cold-wave/reject`)) {
        rejectCalled = true
        currentPlan = makeBasePlan({
          version: 2,
          revision: 4,
          pending_cold_wave_proposal: null,
        })
        return jsonResponse(currentPlan)
      }
      return jsonResponse({ detail: 'Unhandled' }, 404)
    })

    render(<App />)
    await openColdWaveWorkspace()

    await waitFor(() => {
      expect(screen.getByText(/Pending Proposal cwp-reject-7/i)).toBeInTheDocument()
    })

    fireEvent.click(screen.getByRole('button', { name: 'Reject Proposal' }))
    expect(rejectCalled).toBe(false)
    expect(screen.getByTestId('cold-wave-confirm-dialog')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: /Confirm Rejection/i }))
    await waitFor(() => {
      expect(screen.getByTestId('cold-wave-resolved-banner')).toBeInTheDocument()
    })
    expect(rejectCalled).toBe(true)
    expect(
      within(screen.getByTestId('cold-wave-resolved-banner')).getByText(
        /Proposal cwp-reject-7 Rejected/i,
      ),
    ).toBeInTheDocument()
    expect(
      within(screen.getByTestId('cold-wave-resolved-banner')).getByText(
        /v2 · r4/i,
      ),
    ).toBeInTheDocument()
  })

  it('8. handles 409 stale conflicts by refreshing server state and requiring fresh review before retry', async () => {
    const staleProposal = makeProposal({
      proposal_id: 'cwp-stale-8',
      base_version: 1,
      base_revision: 1,
    })
    const newerProposal = makeProposal({
      proposal_id: 'cwp-fresh-8',
      base_version: 1,
      base_revision: 2,
      target_zone_id: 'Z_HEATER_3',
    })
    let currentPlan = makeBasePlan({
      version: 1,
      revision: 2,
      pending_cold_wave_proposal: staleProposal,
    })

    localStorage.setItem('shaadi_active_plan_id', currentPlan.plan_id)
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url.endsWith('/health')) return jsonResponse({ status: 'ok' })
      if (url.endsWith(`/seating/plans/${currentPlan.plan_id}`)) {
        return jsonResponse(currentPlan)
      }
      if (url.endsWith('/venues/validate')) return jsonResponse(VALIDATION_METRICS)
      if (url.endsWith(`/seating/plans/${currentPlan.plan_id}/cold-wave/proposal`)) {
        return jsonResponse(currentPlan.pending_cold_wave_proposal)
      }
      if (url.endsWith(`/seating/plans/${currentPlan.plan_id}/cold-wave/approve`)) {
        currentPlan = makeBasePlan({
          version: 1,
          revision: 3,
          pending_cold_wave_proposal: newerProposal,
        })
        return jsonResponse({ detail: 'Expected revision 2 did not match 3.' }, 409)
      }
      return jsonResponse({ detail: 'Unhandled' }, 404)
    })

    render(<App />)
    await openColdWaveWorkspace()

    await waitFor(() => {
      expect(screen.getByText(/Pending Proposal cwp-stale-8/i)).toBeInTheDocument()
    })

    fireEvent.click(screen.getByRole('button', { name: 'Approve Proposal' }))
    fireEvent.click(
      screen.getByRole('button', { name: /Confirm & Apply Changes/i }),
    )

    await waitFor(() => {
      expect(screen.getByText(/Pending Proposal cwp-fresh-8/i)).toBeInTheDocument()
    })
    const errNotice = screen.getByTestId('cold-wave-error-notice')
    expect(
      within(errNotice).getByText(/Expected revision 2 did not match 3\./i),
    ).toBeInTheDocument()
    expect(
      within(errNotice).getByText(/automatically synchronized/i),
    ).toBeInTheDocument()
    expect(
      screen.queryByTestId('cold-wave-confirm-dialog'),
    ).not.toBeInTheDocument()
    expect(
      screen.getAllByText(/v1 · r3/i).length,
    ).toBeGreaterThanOrEqual(1)
  })

  it('9. prevents duplicate proposal generation submissions while request is in flight', async () => {
    const basePlan = makeBasePlan()
    const proposal = makeProposal({ proposal_id: 'cwp-dedupe-9' })
    let proposeCount = 0
    let resolvePropose!: (value: Response) => void

    localStorage.setItem('shaadi_active_plan_id', basePlan.plan_id)
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url.endsWith('/health')) return jsonResponse({ status: 'ok' })
      if (url.endsWith(`/seating/plans/${basePlan.plan_id}`)) {
        return jsonResponse(basePlan)
      }
      if (url.endsWith('/venues/validate')) return jsonResponse(VALIDATION_METRICS)
      if (url.endsWith(`/seating/plans/${basePlan.plan_id}/cold-wave/proposal`)) {
        return jsonResponse({ detail: 'None pending' }, 404)
      }
      if (url.endsWith(`/seating/plans/${basePlan.plan_id}/cold-wave/propose`)) {
        proposeCount += 1
        return await new Promise<Response>((resolve) => {
          resolvePropose = resolve
        })
      }
      return jsonResponse({ detail: 'Unhandled' }, 404)
    })

    render(<App />)
    await waitFor(() => {
      expect(
      screen.getAllByText(/Plan plan-cw-suite/i).length,
    ).toBeGreaterThanOrEqual(1)
    })
    await openColdWaveWorkspace()

    const generateBtn = screen.getByRole('button', {
      name: /Generate Incident Proposal/i,
    })
    fireEvent.click(generateBtn)
    fireEvent.click(generateBtn)

    await waitFor(() => {
      expect(
        screen.getByTestId('cold-wave-busy-indicator'),
      ).toBeInTheDocument()
    })
    expect(proposeCount).toBe(1)

    const resp: ColdWaveProposalResponse = {
      plan_id: basePlan.plan_id,
      proposal_created: true,
      current_version: 1,
      current_revision: 2,
      solver_status: 'OPTIMAL',
      validation_status: 'VALID',
      is_optimal_proven: true,
      stage_statuses: proposal.stage_statuses,
      proposal,
      diagnostics: proposal.diagnostics,
    }
    resolvePropose(jsonResponse(resp))

    await waitFor(() => {
      expect(
        screen.getByText(/Pending Proposal cwp-dedupe-9/i),
      ).toBeInTheDocument()
    })
  })

  it('10. automatically refreshes plan and proposal when proposeColdWave hits a 409 conflict', async () => {
    const basePlan = makeBasePlan({ version: 1, revision: 1 })
    const remoteProposal = makeProposal({
      proposal_id: 'cwp-remote-10',
      base_version: 1,
      base_revision: 1,
    })
    const refreshedPlan = makeBasePlan({
      version: 1,
      revision: 2,
      pending_cold_wave_proposal: remoteProposal,
    })

    localStorage.setItem('shaadi_active_plan_id', basePlan.plan_id)
    let fetchedAfterConflict = false
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url.endsWith('/health')) return jsonResponse({ status: 'ok' })
      if (url.endsWith(`/seating/plans/${basePlan.plan_id}`)) {
        return jsonResponse(fetchedAfterConflict ? refreshedPlan : basePlan)
      }
      if (url.endsWith('/venues/validate')) return jsonResponse(VALIDATION_METRICS)
      if (url.endsWith(`/seating/plans/${basePlan.plan_id}/cold-wave/proposal`)) {
        return fetchedAfterConflict
          ? jsonResponse(remoteProposal)
          : jsonResponse({ detail: 'None pending' }, 404)
      }
      if (url.endsWith(`/seating/plans/${basePlan.plan_id}/cold-wave/propose`)) {
        fetchedAfterConflict = true
        return jsonResponse(
          { detail: 'Proposal already pending on revision 2.' },
          409,
        )
      }
      return jsonResponse({ detail: 'Unhandled' }, 404)
    })

    render(<App />)
    await waitFor(() => {
      expect(
        screen.getAllByText(/Plan plan-cw-suite/i).length,
      ).toBeGreaterThanOrEqual(1)
    })
    await openColdWaveWorkspace()

    fireEvent.click(
      screen.getByRole('button', { name: /Generate Incident Proposal/i }),
    )

    await waitFor(() => {
      expect(
        screen.getByText(/Pending Proposal cwp-remote-10/i),
      ).toBeInTheDocument()
    })
    const errNotice = screen.getByTestId('cold-wave-error-notice')
    expect(
      within(errNotice).getByText(/Proposal already pending on revision 2\./i),
    ).toBeInTheDocument()
    expect(
      within(errNotice).getByText(/automatically synchronized/i),
    ).toBeInTheDocument()
  })

  it('11. automatically synchronizes latest plan when rejectColdWaveProposal hits HTTP 409', async () => {
    const staleProposal = makeProposal({
      proposal_id: 'cwp-stale-rej-11',
      base_version: 1,
      base_revision: 1,
    })
    const serverUpdatedPlan = makeBasePlan({
      version: 2,
      revision: 4,
      pending_cold_wave_proposal: makeProposal({
        proposal_id: 'cwp-fresh-rej-11',
        base_version: 2,
        base_revision: 3,
      }),
    })
    let currentPlan = makeBasePlan({
      version: 1,
      revision: 2,
      pending_cold_wave_proposal: staleProposal,
    })

    localStorage.setItem('shaadi_active_plan_id', currentPlan.plan_id)
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url.endsWith('/health')) return jsonResponse({ status: 'ok' })
      if (url.endsWith(`/seating/plans/${currentPlan.plan_id}`)) {
        return jsonResponse(currentPlan)
      }
      if (url.endsWith('/venues/validate')) return jsonResponse(VALIDATION_METRICS)
      if (url.endsWith(`/seating/plans/${currentPlan.plan_id}/cold-wave/proposal`)) {
        return jsonResponse(currentPlan.pending_cold_wave_proposal)
      }
      if (url.endsWith(`/seating/plans/${currentPlan.plan_id}/cold-wave/reject`)) {
        currentPlan = serverUpdatedPlan
        return jsonResponse(
          { detail: 'Plan already updated to v2 rev 4.' },
          409,
        )
      }
      return jsonResponse({ detail: 'Unhandled' }, 404)
    })

    render(<App />)
    await openColdWaveWorkspace()

    await waitFor(() => {
      expect(
        screen.getByText(/Pending Proposal cwp-stale-rej-11/i),
      ).toBeInTheDocument()
    })

    fireEvent.click(screen.getByRole('button', { name: 'Reject Proposal' }))
    fireEvent.click(screen.getByRole('button', { name: /Confirm Rejection/i }))

    await waitFor(() => {
      expect(
        screen.getByText(/Pending Proposal cwp-fresh-rej-11/i),
      ).toBeInTheDocument()
    })
    const errNotice = screen.getByTestId('cold-wave-error-notice')
    expect(
      within(errNotice).getByText(/Plan already updated to v2 rev 4\./i),
    ).toBeInTheDocument()
    expect(
      within(errNotice).getByText(/automatically synchronized/i),
    ).toBeInTheDocument()
    expect(
      screen.queryByTestId('cold-wave-confirm-dialog'),
    ).not.toBeInTheDocument()
    expect(
      screen.getAllByText(/v2 · r4/i).length,
    ).toBeGreaterThanOrEqual(1)
  })

  it('12. increments version on nonzero-move approval and displays Proven Lexicographic Optimum when proven', async () => {
    const provenMoveProposal = makeProposal({
      proposal_id: 'cwp-moves-12',
      base_version: 1,
      base_revision: 1,
      solver_status: 'OPTIMAL',
      is_optimal_proven: true,
    })
    let currentPlan = makeBasePlan({
      version: 1,
      revision: 2,
      pending_cold_wave_proposal: provenMoveProposal,
    })

    localStorage.setItem('shaadi_active_plan_id', currentPlan.plan_id)
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url.endsWith('/health')) return jsonResponse({ status: 'ok' })
      if (url.endsWith(`/seating/plans/${currentPlan.plan_id}`)) {
        return jsonResponse(currentPlan)
      }
      if (url.endsWith('/venues/validate')) return jsonResponse(VALIDATION_METRICS)
      if (url.endsWith(`/seating/plans/${currentPlan.plan_id}/cold-wave/proposal`)) {
        return currentPlan.pending_cold_wave_proposal
          ? jsonResponse(currentPlan.pending_cold_wave_proposal)
          : jsonResponse({ detail: 'None pending' }, 404)
      }
      if (url.endsWith(`/seating/plans/${currentPlan.plan_id}/cold-wave/approve`)) {
        currentPlan = makeBasePlan({
          version: 2,
          revision: 3,
          venue: {
            ...MULTI_WING_VENUE,
            zones: provenMoveProposal.proposed_zones,
          },
          assignments: provenMoveProposal.proposed_assignments,
          table_summaries: provenMoveProposal.proposed_table_summaries,
          pending_cold_wave_proposal: null,
        })
        return jsonResponse(currentPlan)
      }
      return jsonResponse({ detail: 'Unhandled' }, 404)
    })

    render(<App />)
    await openColdWaveWorkspace()

    await waitFor(() => {
      expect(
        screen.getByText(/Pending Proposal cwp-moves-12/i),
      ).toBeInTheDocument()
    })
    const workspace = screen.getByTestId('cold-wave-pending-workspace')
    expect(
      within(workspace).getByText('Proven Lexicographic Optimum'),
    ).toBeInTheDocument()
    expect(
      within(workspace).queryByText(/Optimality Unproven/i),
    ).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Approve Proposal' }))
    fireEvent.click(
      screen.getByRole('button', { name: /Confirm & Apply Changes/i }),
    )

    await waitFor(() => {
      expect(
        screen.getByTestId('cold-wave-resolved-banner'),
      ).toBeInTheDocument()
    })
    const resolved = screen.getByTestId('cold-wave-resolved-banner')
    expect(resolved.textContent).toMatch(/v1 · r2 to v2 · r3/i)
    expect(resolved.textContent).toMatch(/2 guest move\(s\)/i)
  })

  it('13. invalidates an open confirmation dialog when Refresh Status loads a different proposal ID', async () => {
    const initialProposal = makeProposal({ proposal_id: 'cwp-initial-13' })
    const replacementProposal = makeProposal({
      proposal_id: 'cwp-replaced-13',
      target_zone_id: 'Z_HEATER_3',
    })
    let activeProposalResponse: ColdWaveProposal = initialProposal
    const basePlan = makeBasePlan({
      version: 1,
      revision: 2,
      pending_cold_wave_proposal: initialProposal,
    })

    localStorage.setItem('shaadi_active_plan_id', basePlan.plan_id)
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url.endsWith('/health')) return jsonResponse({ status: 'ok' })
      if (url.endsWith(`/seating/plans/${basePlan.plan_id}`)) {
        return jsonResponse(basePlan)
      }
      if (url.endsWith('/venues/validate')) return jsonResponse(VALIDATION_METRICS)
      if (url.endsWith(`/seating/plans/${basePlan.plan_id}/cold-wave/proposal`)) {
        return jsonResponse(activeProposalResponse)
      }
      return jsonResponse({ detail: 'Unhandled' }, 404)
    })

    render(<App />)
    await openColdWaveWorkspace()

    await waitFor(() => {
      expect(
        screen.getByText(/Pending Proposal cwp-initial-13/i),
      ).toBeInTheDocument()
    })

    fireEvent.click(screen.getByRole('button', { name: 'Approve Proposal' }))
    expect(screen.getByTestId('cold-wave-confirm-dialog')).toBeInTheDocument()

    activeProposalResponse = replacementProposal
    fireEvent.click(screen.getByRole('button', { name: /Refresh Status/i }))

    await waitFor(() => {
      expect(
        screen.getByText(/Pending Proposal cwp-replaced-13/i),
      ).toBeInTheDocument()
    })
    expect(
      screen.queryByTestId('cold-wave-confirm-dialog'),
    ).not.toBeInTheDocument()
  })

  it('14. invalidates confirmation and clears pending proposal workspace when Refresh Status returns 404', async () => {
    const initialProposal = makeProposal({ proposal_id: 'cwp-gone-14' })
    let proposalExists = true
    const basePlan = makeBasePlan({
      version: 1,
      revision: 2,
      pending_cold_wave_proposal: initialProposal,
    })

    localStorage.setItem('shaadi_active_plan_id', basePlan.plan_id)
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url.endsWith('/health')) return jsonResponse({ status: 'ok' })
      if (url.endsWith(`/seating/plans/${basePlan.plan_id}`)) {
        return jsonResponse(basePlan)
      }
      if (url.endsWith('/venues/validate')) return jsonResponse(VALIDATION_METRICS)
      if (url.endsWith(`/seating/plans/${basePlan.plan_id}/cold-wave/proposal`)) {
        return proposalExists
          ? jsonResponse(initialProposal)
          : jsonResponse({ detail: 'No pending Cold Wave proposal.' }, 404)
      }
      return jsonResponse({ detail: 'Unhandled' }, 404)
    })

    render(<App />)
    await openColdWaveWorkspace()

    await waitFor(() => {
      expect(
        screen.getByText(/Pending Proposal cwp-gone-14/i),
      ).toBeInTheDocument()
    })

    fireEvent.click(screen.getByRole('button', { name: 'Reject Proposal' }))
    expect(screen.getByTestId('cold-wave-confirm-dialog')).toBeInTheDocument()

    proposalExists = false
    fireEvent.click(screen.getByRole('button', { name: /Refresh Status/i }))

    await waitFor(() => {
      expect(
        screen.queryByTestId('cold-wave-pending-workspace'),
      ).not.toBeInTheDocument()
    })
    expect(
      screen.queryByTestId('cold-wave-confirm-dialog'),
    ).not.toBeInTheDocument()
    expect(screen.getByText('No Pending Proposal')).toBeInTheDocument()
    expect(
      screen.queryByTestId('cold-wave-error-notice'),
    ).not.toBeInTheDocument()
  })

  it('15. renders unavailable revision indicator instead of inferring +1 when decision response omits revision', async () => {
    const proposal = makeProposal({ proposal_id: 'cwp-norev-15' })
    let currentPlan = makeBasePlan({
      version: 1,
      revision: 2,
      pending_cold_wave_proposal: proposal,
    })

    localStorage.setItem('shaadi_active_plan_id', currentPlan.plan_id)
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url.endsWith('/health')) return jsonResponse({ status: 'ok' })
      if (url.endsWith(`/seating/plans/${currentPlan.plan_id}`)) {
        return jsonResponse(currentPlan)
      }
      if (url.endsWith('/venues/validate')) return jsonResponse(VALIDATION_METRICS)
      if (url.endsWith(`/seating/plans/${currentPlan.plan_id}/cold-wave/proposal`)) {
        return currentPlan.pending_cold_wave_proposal
          ? jsonResponse(currentPlan.pending_cold_wave_proposal)
          : jsonResponse({ detail: 'None pending' }, 404)
      }
      if (url.endsWith(`/seating/plans/${currentPlan.plan_id}/cold-wave/reject`)) {
        currentPlan = makeBasePlan({
          version: 1,
          revision: undefined,
          pending_cold_wave_proposal: null,
        })
        return jsonResponse(currentPlan)
      }
      return jsonResponse({ detail: 'Unhandled' }, 404)
    })

    render(<App />)
    await openColdWaveWorkspace()

    await waitFor(() => {
      expect(
        screen.getByText(/Pending Proposal cwp-norev-15/i),
      ).toBeInTheDocument()
    })

    fireEvent.click(screen.getByRole('button', { name: 'Reject Proposal' }))
    fireEvent.click(screen.getByRole('button', { name: /Confirm Rejection/i }))

    await waitFor(() => {
      expect(
        screen.getByTestId('cold-wave-resolved-banner'),
      ).toBeInTheDocument()
    })
    const resolved = screen.getByTestId('cold-wave-resolved-banner')
    expect(resolved.textContent).toMatch(/v1 · r—/i)
    expect(resolved.textContent).not.toMatch(/v1 · r3/i)
  })
})

describe('Step 4.3B.1 — Plan Lifecycle Integrity & Context Synchronization', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('16. blocks generateSeatingPlan and OptimizationResults Re-run Optimizer when a Cold Wave proposal is pending, while allowing normal generation when none is pending', async () => {
    const pendingProposal = makeProposal({ proposal_id: 'cwp-guard-16' })
    let currentPlan = makeBasePlan({
      version: 1,
      revision: 2,
      pending_cold_wave_proposal: pendingProposal,
    })
    let optimizeCalls = 0
    let createPlanCalls = 0

    localStorage.setItem('shaadi_active_plan_id', currentPlan.plan_id)
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url.endsWith('/health')) return jsonResponse({ status: 'ok' })
      if (url.endsWith(`/seating/plans/${currentPlan.plan_id}`)) {
        return jsonResponse(currentPlan)
      }
      if (url.endsWith('/venues/validate')) return jsonResponse(VALIDATION_METRICS)
      if (url.endsWith(`/seating/plans/${currentPlan.plan_id}/cold-wave/proposal`)) {
        return currentPlan.pending_cold_wave_proposal
          ? jsonResponse(currentPlan.pending_cold_wave_proposal)
          : jsonResponse({ detail: 'None pending' }, 404)
      }
      if (url.endsWith('/seating/optimize')) {
        optimizeCalls += 1
        const res: OptimizationResult = {
          venue_id: MULTI_WING_VENUE.venue_id,
          solver_status: 'OPTIMAL',
          validation_status: 'VALID',
          objective_value: 10,
          solve_duration_ms: 25,
          plan: {
            venue_id: MULTI_WING_VENUE.venue_id,
            assignments: currentPlan.assignments,
            table_summaries: currentPlan.table_summaries,
          },
          validation_report: currentPlan.validation_report,
          preference_violations: [],
          diagnostics: [],
        }
        return jsonResponse(res)
      }
      if (url.endsWith('/seating/plans')) {
        createPlanCalls += 1
        return jsonResponse(
          makeBasePlan({ plan_id: 'plan-new-16', version: 1, revision: 1 }),
        )
      }
      return jsonResponse({ detail: 'Unhandled' }, 404)
    })

    // First verify direct context guard prevents API requests when proposal is pending
    function DirectCaller() {
      const { generateSeatingPlan, plan, banner } = useSeating()
      const [lastResult, setLastResult] = useState<string>('none')
      return (
        <div>
          <span data-testid="ctx-plan-id">{plan?.plan_id ?? 'none'}</span>
          <span data-testid="ctx-gen-res">{lastResult}</span>
          <span data-testid="ctx-banner">{banner?.title ?? 'none'}</span>
          <button
            type="button"
            onClick={() => {
              void generateSeatingPlan('bypass-plan').then((ok) =>
                setLastResult(String(ok)),
              )
            }}
          >
            Invoke Direct Generate
          </button>
        </div>
      )
    }

    const { unmount } = render(
      <SeatingProvider>
        <DirectCaller />
      </SeatingProvider>,
    )

    await waitFor(() => {
      expect(screen.getByTestId('ctx-plan-id')).toHaveTextContent('plan-cw-suite')
    })

    fireEvent.click(screen.getByRole('button', { name: 'Invoke Direct Generate' }))
    await waitFor(() => {
      expect(screen.getByTestId('ctx-gen-res')).toHaveTextContent('false')
    })
    expect(optimizeCalls).toBe(0)
    expect(createPlanCalls).toBe(0)
    expect(screen.getByTestId('ctx-plan-id')).toHaveTextContent('plan-cw-suite')
    expect(screen.getByTestId('ctx-banner')).toHaveTextContent(
      /Cold Wave proposal pending/i,
    )
    unmount()

    // Now verify UI on OptimizationResultsPage disables Re-run Optimizer and shows notice
    render(<App />)
    await waitFor(() => {
      expect(
        screen.getAllByText(/Plan plan-cw-suite/i).length,
      ).toBeGreaterThanOrEqual(1)
    })

    const nav = screen.getByRole('navigation')
    fireEvent.click(
      within(nav).getByRole('button', { name: /Optimization Results/i }),
    )
    expect(
      screen.getByTestId('results-pending-cold-wave-notice'),
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Re-run Optimizer' })).toBeDisabled()

    // When no proposal is pending, Re-run Optimizer executes normally
    currentPlan = makeBasePlan({
      version: 1,
      revision: 3,
      pending_cold_wave_proposal: null,
    })
    fireEvent.click(
      within(nav).getByRole('button', { name: /Organizer Dashboard/i }),
    )
    fireEvent.change(screen.getByPlaceholderText(/Enter plan ID/i), {
      target: { value: 'plan-cw-suite' },
    })
    fireEvent.click(screen.getByRole('button', { name: /Load Plan by ID/i }))
    await waitFor(() => {
      expect(
        screen.queryByTestId('global-pending-cold-wave-banner'),
      ).not.toBeInTheDocument()
    })

    fireEvent.click(
      within(nav).getByRole('button', { name: /Optimization Results/i }),
    )
    const rerunBtn = screen.getByRole('button', { name: 'Re-run Optimizer' })
    expect(rerunBtn).toBeEnabled()
    fireEvent.click(rerunBtn)

    await waitFor(() => {
      expect(optimizeCalls).toBe(1)
      expect(createPlanCalls).toBe(1)
    })
    expect(localStorage.getItem('shaadi_active_plan_id')).toBe('plan-new-16')
  })

  it('17. requires explicit confirmation for replacement-draft import, preserves state on Cancel, and blocks bypass while Cold Wave proposal is pending', async () => {
    const importedGuests: Guest[] = [
      {
        ...TEST_GUESTS[0],
        guest_id: 'CSV-1',
        name: 'Imported Guest',
      },
    ]
    let currentPlan = makeBasePlan({
      version: 1,
      revision: 2,
      pending_cold_wave_proposal: null,
    })

    localStorage.setItem('shaadi_active_plan_id', currentPlan.plan_id)
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url.endsWith('/health')) return jsonResponse({ status: 'ok' })
      if (url.endsWith(`/seating/plans/${currentPlan.plan_id}`)) {
        return jsonResponse(currentPlan)
      }
      if (url.endsWith('/venues/validate')) return jsonResponse(VALIDATION_METRICS)
      if (url.endsWith(`/seating/plans/${currentPlan.plan_id}/cold-wave/proposal`)) {
        return currentPlan.pending_cold_wave_proposal
          ? jsonResponse(currentPlan.pending_cold_wave_proposal)
          : jsonResponse({ detail: 'None pending' }, 404)
      }
      if (url.endsWith('/guests/upload-csv')) {
        const res: CsvUploadResponse = {
          s3_bucket: 'bucket',
          s3_key: 'uploads/guests/test.csv',
          row_count: 1,
          guests: importedGuests,
          warnings: [],
        }
        return jsonResponse(res)
      }
      if (url.endsWith('/guests/import')) {
        const res: CsvImportResponse = {
          valid: true,
          guest_count: 1,
          guests: importedGuests,
          warnings: [],
          errors: [],
        }
        return jsonResponse(res)
      }
      return jsonResponse({ detail: 'Unhandled' }, 404)
    })

    render(<App />)
    await waitFor(() => {
      expect(
        screen.getAllByText(/Plan plan-cw-suite/i).length,
      ).toBeGreaterThanOrEqual(1)
    })

    const nav = screen.getByRole('navigation')
    fireEvent.click(
      within(nav).getByRole('button', { name: /Guest Management/i }),
    )
    fireEvent.click(screen.getByRole('button', { name: /Upload Guest CSV/i }))

    const fileInput = document.querySelector(
      'input[type="file"]',
    ) as HTMLInputElement
    const file = new File(['guest_id,name\nCSV-1,Imported Guest\n'], 'g.csv', {
      type: 'text/csv',
    })
    fireEvent.change(fileInput, { target: { files: [file] } })

    await waitFor(() => {
      expect(
        screen.getByRole('button', { name: /Load as New Draft/i }),
      ).toBeInTheDocument()
    })

    // Clicking Load as New Draft opens explicit confirmation; Cancel leaves plan/guests/localStorage intact
    fireEvent.click(screen.getByRole('button', { name: /Load as New Draft/i }))
    expect(
      screen.getByTestId('confirm-replace-draft-dialog'),
    ).toBeInTheDocument()
    expect(localStorage.getItem('shaadi_active_plan_id')).toBe('plan-cw-suite')
    expect(screen.getByText('Dadi Kamla')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(
      screen.queryByTestId('confirm-replace-draft-dialog'),
    ).not.toBeInTheDocument()
    expect(localStorage.getItem('shaadi_active_plan_id')).toBe('plan-cw-suite')
    expect(screen.getByText('Dadi Kamla')).toBeInTheDocument()

    // Confirm Replace Draft switches local workspace cleanly
    fireEvent.click(screen.getByRole('button', { name: /Load as New Draft/i }))
    fireEvent.click(
      screen.getByRole('button', { name: /Confirm Replace Draft/i }),
    )
    await waitFor(() => {
      expect(screen.getByText('Imported Guest')).toBeInTheDocument()
    })
    expect(localStorage.getItem('shaadi_active_plan_id')).toBeNull()
    expect(screen.queryByText('Dadi Kamla')).not.toBeInTheDocument()
  })

  it('18. blocks context-level applyImportedGuests replacement bypass while a Cold Wave proposal is pending', async () => {
    const pendingProposal = makeProposal({ proposal_id: 'cwp-bypass-18' })
    const activePlan = makeBasePlan({
      version: 1,
      revision: 2,
      pending_cold_wave_proposal: pendingProposal,
    })
    const importedGuests: Guest[] = [
      { ...TEST_GUESTS[0], guest_id: 'CSV-BYPASS', name: 'Bypass Guest' },
    ]

    localStorage.setItem('shaadi_active_plan_id', activePlan.plan_id)
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url.endsWith('/health')) return jsonResponse({ status: 'ok' })
      if (url.endsWith(`/seating/plans/${activePlan.plan_id}`)) {
        return jsonResponse(activePlan)
      }
      if (url.endsWith('/venues/validate')) return jsonResponse(VALIDATION_METRICS)
      if (url.endsWith(`/seating/plans/${activePlan.plan_id}/cold-wave/proposal`)) {
        return jsonResponse(pendingProposal)
      }
      return jsonResponse({ detail: 'Unhandled' }, 404)
    })

    function BypassHarness() {
      const { plan, guests, banner, applyImportedGuests } = useSeating()
      const [ok, setOk] = useState<string>('unset')
      return (
        <div>
          <span data-testid="bh-plan">{plan?.plan_id ?? 'none'}</span>
          <span data-testid="bh-guests">{guests.map((g) => g.guest_id).join(',')}</span>
          <span data-testid="bh-ok">{ok}</span>
          <span data-testid="bh-banner">{banner?.title ?? 'none'}</span>
          <button
            type="button"
            onClick={() => {
              void applyImportedGuests(importedGuests, 'replace_draft', {
                confirmReplacePlan: true,
              }).then((res) => setOk(String(res)))
            }}
          >
            Attempt Bypass Replace
          </button>
        </div>
      )
    }

    render(
      <SeatingProvider>
        <BypassHarness />
      </SeatingProvider>,
    )

    await waitFor(() => {
      expect(screen.getByTestId('bh-plan')).toHaveTextContent('plan-cw-suite')
    })

    fireEvent.click(
      screen.getByRole('button', { name: 'Attempt Bypass Replace' }),
    )
    await waitFor(() => {
      expect(screen.getByTestId('bh-ok')).toHaveTextContent('false')
    })
    expect(screen.getByTestId('bh-plan')).toHaveTextContent('plan-cw-suite')
    expect(screen.getByTestId('bh-guests')).toHaveTextContent('G1,G2,G3')
    expect(localStorage.getItem('shaadi_active_plan_id')).toBe('plan-cw-suite')
    expect(screen.getByTestId('bh-banner')).toHaveTextContent(
      /Cold Wave proposal pending/i,
    )
  })

  it('19. updates venue, refreshes venueValidation, and invalidates stale lastOptimizationResult on revision-only 409 sync', async () => {
    const preSyncPlan = makeBasePlan({ version: 1, revision: 2 })
    const zeroMoveSyncedPlan = makeBasePlan({
      version: 1,
      revision: 3,
      venue: {
        ...MULTI_WING_VENUE,
        zones: MULTI_WING_VENUE.zones!.map((z) =>
          z.zone_id === 'Z_HEATER_2'
            ? { ...z, operational_state: 'REDUCED_HEATING' as const }
            : z,
        ),
      },
      validation_report: {
        status: 'VALID_WITH_SOFT_VIOLATIONS',
        is_hard_valid: true,
        hard_violation_count: 0,
        soft_violation_count: 1,
        hard_violations: [],
        preference_violations: [
          {
            code: 'REDUCED_HEATING',
            message: 'Wing 2 running at reduced heating.',
            penalty_weight: 5,
            guest_ids: ['G2'],
            table_id: 'T2',
          },
        ],
        total_guests_checked: 3,
        total_tables_used: 2,
      },
      pending_cold_wave_proposal: null,
    })

    let conflictTriggered = false
    let validateCount = 0
    localStorage.setItem('shaadi_active_plan_id', preSyncPlan.plan_id)
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url.endsWith('/health')) return jsonResponse({ status: 'ok' })
      if (url.endsWith(`/seating/plans/${preSyncPlan.plan_id}`)) {
        return jsonResponse(conflictTriggered ? zeroMoveSyncedPlan : preSyncPlan)
      }
      if (url.endsWith('/venues/validate')) {
        validateCount += 1
        return jsonResponse({
          ...VALIDATION_METRICS,
          warnings: conflictTriggered
            ? ['Wing 2 heating reduced in synced revision.']
            : [],
        })
      }
      if (url.endsWith(`/seating/plans/${preSyncPlan.plan_id}/cold-wave/proposal`)) {
        return jsonResponse({ detail: 'None pending' }, 404)
      }
      if (url.includes(`/seating/plans/${preSyncPlan.plan_id}/rsvp`)) {
        conflictTriggered = true
        return jsonResponse(
          { detail: 'Expected revision 2 did not match 3.' },
          409,
        )
      }
      return jsonResponse({ detail: 'Unhandled' }, 404)
    })

    function SyncHarness() {
      const {
        plan,
        venue,
        venueValidation,
        lastOptimizationResult,
        stageRsvpChanges,
      } = useSeating()
      const z2State =
        venue?.zones?.find((z) => z.zone_id === 'Z_HEATER_2')
          ?.operational_state ?? 'none'
      return (
        <div>
          <span data-testid="sh-rev">{plan?.revision ?? 'none'}</span>
          <span data-testid="sh-zone">{z2State}</span>
          <span data-testid="sh-val-warn">
            {venueValidation?.warnings[0] ?? 'none'}
          </span>
          <span data-testid="sh-opt">
            {lastOptimizationResult
              ? lastOptimizationResult.validation_status
              : 'null'}
          </span>
          <span data-testid="sh-plan-val">
            {plan?.validation_report.status ?? 'none'}
          </span>
          <button
            type="button"
            onClick={() =>
              void stageRsvpChanges(
                { add_guests: [], cancel_guest_ids: ['G3'], update_guests: [] },
                'replace',
              )
            }
          >
            Trigger 409 RSVP Stage
          </button>
        </div>
      )
    }

    render(
      <SeatingProvider>
        <SyncHarness />
      </SeatingProvider>,
    )

    await waitFor(() => {
      expect(screen.getByTestId('sh-rev')).toHaveTextContent('2')
      expect(screen.getByTestId('sh-opt')).toHaveTextContent('VALID')
    })
    const initialValCalls = validateCount

    fireEvent.click(
      screen.getByRole('button', { name: 'Trigger 409 RSVP Stage' }),
    )

    await waitFor(() => {
      expect(screen.getByTestId('sh-rev')).toHaveTextContent('3')
      expect(screen.getByTestId('sh-val-warn')).toHaveTextContent(
        'Wing 2 heating reduced in synced revision.',
      )
    })
    expect(validateCount).toBeGreaterThan(initialValCalls)
    expect(screen.getByTestId('sh-zone')).toHaveTextContent('REDUCED_HEATING')
    expect(screen.getByTestId('sh-opt')).toHaveTextContent('null')
    expect(screen.getByTestId('sh-plan-val')).toHaveTextContent(
      'VALID_WITH_SOFT_VIOLATIONS',
    )
  })

  it('20. synchronizes venue context from returned plan after RSVP reoptimization', async () => {
    const initialPlan = makeBasePlan({ version: 1, revision: 1 })
    const updatedVenue: Venue = {
      ...MULTI_WING_VENUE,
      name: 'Royal Winter Courtyard (RSVP Updated Venue)',
      zones: MULTI_WING_VENUE.zones!.map((z) =>
        z.zone_id === 'Z_HEATER_3'
          ? { ...z, operational_state: 'REDUCED_HEATING' as const }
          : z,
      ),
    }
    const reoptPlan = makeBasePlan({
      version: 2,
      revision: 2,
      venue: updatedVenue,
    })

    localStorage.setItem('shaadi_active_plan_id', initialPlan.plan_id)
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url.endsWith('/health')) return jsonResponse({ status: 'ok' })
      if (url.endsWith(`/seating/plans/${initialPlan.plan_id}`)) {
        return jsonResponse(initialPlan)
      }
      if (url.endsWith('/venues/validate')) return jsonResponse(VALIDATION_METRICS)
      if (url.endsWith(`/seating/plans/${initialPlan.plan_id}/cold-wave/proposal`)) {
        return jsonResponse({ detail: 'None pending' }, 404)
      }
      if (url.endsWith(`/seating/plans/${initialPlan.plan_id}/reoptimize`)) {
        const res: ReoptimizationResult = {
          plan_id: initialPlan.plan_id,
          previous_version: 1,
          new_version: 2,
          solver_status: 'OPTIMAL',
          validation_status: 'VALID',
          objective_value: 0,
          solve_duration_ms: 30,
          plan: reoptPlan,
          movement_report: {
            active_guests_before: 3,
            active_guests_after: 3,
            added_count: 0,
            cancelled_count: 0,
            updated_count: 0,
            existing_guests_moved: 0,
            tables_affected_count: 0,
            affected_table_ids: [],
            guest_movements: [],
          },
          validation_report: reoptPlan.validation_report,
          preference_violations: [],
          diagnostics: [],
          previous_plan_preserved: true,
        }
        return jsonResponse(res)
      }
      return jsonResponse({ detail: 'Unhandled' }, 404)
    })

    function ReoptVenueHarness() {
      const { venue, plan, runReoptimization } = useSeating()
      const z3State =
        venue?.zones?.find((z) => z.zone_id === 'Z_HEATER_3')
          ?.operational_state ?? 'none'
      return (
        <div>
          <span data-testid="rv-ver">{plan?.version ?? 'none'}</span>
          <span data-testid="rv-vname">{venue?.name ?? 'none'}</span>
          <span data-testid="rv-z3">{z3State}</span>
          <button
            type="button"
            onClick={() =>
              void runReoptimization({
                minimizeMovement: true,
                compareWithFullReopt: false,
              })
            }
          >
            Run Reopt
          </button>
        </div>
      )
    }

    render(
      <SeatingProvider>
        <ReoptVenueHarness />
      </SeatingProvider>,
    )

    await waitFor(() => {
      expect(screen.getByTestId('rv-ver')).toHaveTextContent('1')
    })
    fireEvent.click(screen.getByRole('button', { name: 'Run Reopt' }))

    await waitFor(() => {
      expect(screen.getByTestId('rv-ver')).toHaveTextContent('2')
    })
    expect(screen.getByTestId('rv-vname')).toHaveTextContent(
      'Royal Winter Courtyard (RSVP Updated Venue)',
    )
    expect(screen.getByTestId('rv-z3')).toHaveTextContent('REDUCED_HEATING')
  })

  it('21. blocks replace_draft with or without confirmation while startup hydration is pending and hydrates pending Cold Wave proposal cleanly', async () => {
    const pendingProposal = makeProposal({ proposal_id: 'cwp-hydrate-21' })
    const hydratedPlan = makeBasePlan({
      plan_id: 'plan-cw-hydrate',
      version: 2,
      revision: 3,
      pending_cold_wave_proposal: pendingProposal,
    })
    const importedGuests: Guest[] = [
      { ...TEST_GUESTS[0], guest_id: 'CSV-RACE', name: 'Race Guest' },
    ]
    const existingDraftGuest: Guest = {
      ...TEST_GUESTS[1],
      guest_id: 'DRAFT-1',
      name: 'Existing Draft Guest',
    }

    let resolveGetPlan!: (value: Response) => void
    localStorage.setItem('shaadi_active_plan_id', 'plan-cw-hydrate')
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url.endsWith('/health')) return jsonResponse({ status: 'ok' })
      if (url.endsWith('/seating/plans/plan-cw-hydrate')) {
        return await new Promise<Response>((resolve) => {
          resolveGetPlan = resolve
        })
      }
      if (url.endsWith('/venues/validate')) return jsonResponse(VALIDATION_METRICS)
      if (url.endsWith('/seating/plans/plan-cw-hydrate/cold-wave/proposal')) {
        return jsonResponse(pendingProposal)
      }
      if (url.endsWith('/guests/upload-csv')) {
        const res: CsvUploadResponse = {
          s3_bucket: 'bucket',
          s3_key: 'uploads/guests/race.csv',
          row_count: 1,
          guests: importedGuests,
          warnings: [],
        }
        return jsonResponse(res)
      }
      if (url.endsWith('/guests/import')) {
        const res: CsvImportResponse = {
          valid: true,
          guest_count: 1,
          guests: importedGuests,
          warnings: [],
          errors: [],
        }
        return jsonResponse(res)
      }
      return jsonResponse({ detail: 'Unhandled' }, 404)
    })

    function HydrationHarness() {
      const {
        plan,
        guests,
        isPlanTransitioning,
        pendingColdWaveProposal,
        saveDraftGuest,
        applyImportedGuests,
      } = useSeating()
      const [results, setResults] = useState<string[]>([])
      return (
        <div>
          <span data-testid="hh-plan">{plan?.plan_id ?? 'null'}</span>
          <span data-testid="hh-cw">
            {pendingColdWaveProposal?.proposal_id ?? 'none'}
          </span>
          <span data-testid="hh-trans">{String(isPlanTransitioning)}</span>
          <span data-testid="hh-guests">
            {guests.map((g) => g.guest_id).join(',')}
          </span>
          <span data-testid="hh-res">{results.join(',')}</span>
          <button
            type="button"
            onClick={() => void saveDraftGuest(existingDraftGuest, false)}
          >
            Seed Draft Guest
          </button>
          <button
            type="button"
            onClick={() => {
              void applyImportedGuests(importedGuests, 'replace_draft').then(
                (ok) => setResults((prev) => [...prev, `unconf:${String(ok)}`]),
              )
            }}
          >
            Replace Unconfirmed
          </button>
          <button
            type="button"
            onClick={() => {
              void applyImportedGuests(importedGuests, 'replace_draft', {
                confirmReplacePlan: true,
                confirmUnresolvedPersistedWorkspace: true,
              }).then((ok) =>
                setResults((prev) => [...prev, `conf:${String(ok)}`]),
              )
            }}
          >
            Replace Confirmed
          </button>
        </div>
      )
    }

    const { unmount } = render(
      <SeatingProvider>
        <HydrationHarness />
      </SeatingProvider>,
    )

    expect(screen.getByTestId('hh-plan')).toHaveTextContent('null')
    expect(screen.getByTestId('hh-trans')).toHaveTextContent('true')

    fireEvent.click(screen.getByRole('button', { name: 'Seed Draft Guest' }))
    await waitFor(() => {
      expect(screen.getByTestId('hh-guests')).toHaveTextContent('DRAFT-1')
    })

    fireEvent.click(screen.getByRole('button', { name: 'Replace Unconfirmed' }))
    fireEvent.click(screen.getByRole('button', { name: 'Replace Confirmed' }))

    await waitFor(() => {
      expect(screen.getByTestId('hh-res')).toHaveTextContent(
        'unconf:false,conf:false',
      )
    })
    expect(localStorage.getItem('shaadi_active_plan_id')).toBe(
      'plan-cw-hydrate',
    )
    expect(screen.getByTestId('hh-guests')).toHaveTextContent('DRAFT-1')

    resolveGetPlan(jsonResponse(hydratedPlan))

    await waitFor(() => {
      expect(screen.getByTestId('hh-plan')).toHaveTextContent(
        'plan-cw-hydrate',
      )
      expect(screen.getByTestId('hh-cw')).toHaveTextContent('cwp-hydrate-21')
      expect(screen.getByTestId('hh-trans')).toHaveTextContent('false')
    })
    unmount()

    // Also verify GuestManagementPage disables Load as New Draft during hydration
    localStorage.setItem('shaadi_active_plan_id', 'plan-cw-hydrate')
    render(<App />)
    const nav = screen.getByRole('navigation')
    fireEvent.click(
      within(nav).getByRole('button', { name: /Guest Management/i }),
    )
    fireEvent.click(screen.getByRole('button', { name: /Upload Guest CSV/i }))
    const fileInput = document.querySelector(
      'input[type="file"]',
    ) as HTMLInputElement
    fireEvent.change(fileInput, {
      target: {
        files: [new File(['guest_id,name\nCSV-RACE,Race Guest\n'], 'r.csv')],
      },
    })

    await waitFor(() => {
      expect(screen.getByTestId('csv-hydrating-warning')).toBeInTheDocument()
    })
    expect(
      screen.getByRole('button', { name: /Load as New Draft/i }),
    ).toBeDisabled()

    resolveGetPlan(jsonResponse(hydratedPlan))
    await waitFor(() => {
      expect(
        screen.queryByTestId('csv-hydrating-warning'),
      ).not.toBeInTheDocument()
    })
    expect(
      screen.getByTestId('csv-pending-proposal-warning'),
    ).toBeInTheDocument()
  })

  it('22. preserves persisted ID on failed hydration (HTTP 503), requires explicit unresolved-workspace confirmation, and switches only local workspace', async () => {
    const importedGuests: Guest[] = [
      { ...TEST_GUESTS[0], guest_id: 'CSV-503', name: 'Fallback Draft Guest' },
    ]
    const deleteCalls: string[] = []

    localStorage.setItem('shaadi_active_plan_id', 'plan-cw-503')
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (init?.method === 'DELETE') {
        deleteCalls.push(url)
      }
      if (url.endsWith('/health')) return jsonResponse({ status: 'ok' })
      if (url.endsWith('/seating/plans/plan-cw-503')) {
        return jsonResponse({ detail: 'DynamoDB unavailable' }, 503)
      }
      if (url.endsWith('/venues/validate')) return jsonResponse(VALIDATION_METRICS)
      if (url.endsWith('/guests/upload-csv')) {
        const res: CsvUploadResponse = {
          s3_bucket: 'bucket',
          s3_key: 'uploads/guests/fallback.csv',
          row_count: 1,
          guests: importedGuests,
          warnings: [],
        }
        return jsonResponse(res)
      }
      if (url.endsWith('/guests/import')) {
        const res: CsvImportResponse = {
          valid: true,
          guest_count: 1,
          guests: importedGuests,
          warnings: [],
          errors: [],
        }
        return jsonResponse(res)
      }
      return jsonResponse({ detail: 'Unhandled' }, 404)
    })

    // First verify context rejects unconfirmed replacement & plain confirmReplacePlan without unresolved confirmation
    function FailedHydrationHarness() {
      const {
        plan,
        guests,
        isPlanTransitioning,
        persistedPlanId,
        saveDraftGuest,
        applyImportedGuests,
      } = useSeating()
      const [results, setResults] = useState<string[]>([])
      return (
        <div>
          <span data-testid="fh-plan">{plan?.plan_id ?? 'null'}</span>
          <span data-testid="fh-persisted">{persistedPlanId ?? 'null'}</span>
          <span data-testid="fh-trans">{String(isPlanTransitioning)}</span>
          <span data-testid="fh-guests">
            {guests.map((g) => g.guest_id).join(',')}
          </span>
          <span data-testid="fh-res">{results.join(',')}</span>
          <button
            type="button"
            onClick={() =>
              void saveDraftGuest(
                { ...TEST_GUESTS[2], guest_id: 'KEEP-DRAFT', name: 'Keep' },
                false,
              )
            }
          >
            Add Local Draft
          </button>
          <button
            type="button"
            onClick={() => {
              void applyImportedGuests(importedGuests, 'replace_draft').then(
                (ok) => setResults((p) => [...p, `u:${String(ok)}`]),
              )
            }}
          >
            Try Unconfirmed
          </button>
          <button
            type="button"
            onClick={() => {
              void applyImportedGuests(importedGuests, 'replace_draft', {
                confirmReplacePlan: true,
              }).then((ok) => setResults((p) => [...p, `p:${String(ok)}`]))
            }}
          >
            Try Loaded Confirm Flag
          </button>
        </div>
      )
    }

    const { unmount } = render(
      <SeatingProvider>
        <FailedHydrationHarness />
      </SeatingProvider>,
    )

    await waitFor(() => {
      expect(screen.getByTestId('fh-trans')).toHaveTextContent('false')
    })
    expect(screen.getByTestId('fh-plan')).toHaveTextContent('null')
    expect(screen.getByTestId('fh-persisted')).toHaveTextContent('plan-cw-503')
    expect(localStorage.getItem('shaadi_active_plan_id')).toBe('plan-cw-503')

    fireEvent.click(screen.getByRole('button', { name: 'Add Local Draft' }))
    fireEvent.click(screen.getByRole('button', { name: 'Try Unconfirmed' }))
    fireEvent.click(
      screen.getByRole('button', { name: 'Try Loaded Confirm Flag' }),
    )

    await waitFor(() => {
      expect(screen.getByTestId('fh-res')).toHaveTextContent('u:false,p:false')
    })
    expect(localStorage.getItem('shaadi_active_plan_id')).toBe('plan-cw-503')
    expect(screen.getByTestId('fh-guests')).toHaveTextContent('KEEP-DRAFT')
    unmount()

    // Now test GuestManagementPage unresolved-workspace warning, Cancel, and Confirm
    render(<App />)
    await waitFor(() => {
      expect(
        screen.getByText(/Unable to restore persisted seating plan/i),
      ).toBeInTheDocument()
    })

    const nav = screen.getByRole('navigation')
    fireEvent.click(
      within(nav).getByRole('button', { name: /Guest Management/i }),
    )
    fireEvent.click(screen.getByRole('button', { name: /Upload Guest CSV/i }))
    const fileInput = document.querySelector(
      'input[type="file"]',
    ) as HTMLInputElement
    fireEvent.change(fileInput, {
      target: {
        files: [
          new File(['guest_id,name\nCSV-503,Fallback Draft Guest\n'], 'f.csv'),
        ],
      },
    })

    await waitFor(() => {
      expect(
        screen.getByRole('button', { name: /Load as New Draft/i }),
      ).toBeEnabled()
    })

    fireEvent.click(screen.getByRole('button', { name: /Load as New Draft/i }))
    const dialog = screen.getByTestId('confirm-replace-unresolved-dialog')
    expect(
      within(dialog).getAllByText(/could not be inspected/i).length,
    ).toBeGreaterThanOrEqual(1)
    expect(
      within(dialog).getByText(/may contain a pending Cold Wave proposal/i),
    ).toBeInTheDocument()
    expect(
      within(dialog).getByText(/backend plan will not be deleted/i),
    ).toBeInTheDocument()

    // Cancel preserves persisted ID and local state
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    expect(
      screen.queryByTestId('confirm-replace-unresolved-dialog'),
    ).not.toBeInTheDocument()
    expect(localStorage.getItem('shaadi_active_plan_id')).toBe('plan-cw-503')
    expect(screen.queryByText('Fallback Draft Guest')).not.toBeInTheDocument()

    // Confirm replaces only local active workspace reference without deleting backend plan
    fireEvent.click(screen.getByRole('button', { name: /Load as New Draft/i }))
    fireEvent.click(
      screen.getByRole('button', { name: /Confirm Switch Local Workspace/i }),
    )
    await waitFor(() => {
      expect(screen.getByText('Fallback Draft Guest')).toBeInTheDocument()
    })
    expect(localStorage.getItem('shaadi_active_plan_id')).toBeNull()
    expect(deleteCalls).toHaveLength(0)
  })

  it('23. allows direct CSV draft replacement when no active plan or persisted ID exists and rejects stage_additions without a loaded plan', async () => {
    const importedGuests: Guest[] = [
      { ...TEST_GUESTS[0], guest_id: 'CSV-FIRST', name: 'First Import Guest' },
    ]
    let rsvpCalls = 0

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url.endsWith('/health')) return jsonResponse({ status: 'ok' })
      if (url.includes('/rsvp')) {
        rsvpCalls += 1
        return jsonResponse({}, 500)
      }
      if (url.endsWith('/guests/upload-csv')) {
        const res: CsvUploadResponse = {
          s3_bucket: 'bucket',
          s3_key: 'uploads/guests/first.csv',
          row_count: 1,
          guests: importedGuests,
          warnings: [],
        }
        return jsonResponse(res)
      }
      if (url.endsWith('/guests/import')) {
        const res: CsvImportResponse = {
          valid: true,
          guest_count: 1,
          guests: importedGuests,
          warnings: [],
          errors: [],
        }
        return jsonResponse(res)
      }
      return jsonResponse({ detail: 'Unhandled' }, 404)
    })

    // Verify stage_additions without a loaded plan returns false without falling back to replace_draft
    function NoPlanStageHarness() {
      const { applyImportedGuests, guests } = useSeating()
      const [res, setRes] = useState('unset')
      return (
        <div>
          <span data-testid="nps-res">{res}</span>
          <span data-testid="nps-count">{guests.length}</span>
          <button
            type="button"
            onClick={() =>
              void applyImportedGuests(importedGuests, 'stage_additions').then(
                (ok) => setRes(String(ok)),
              )
            }
          >
            Stage Without Plan
          </button>
        </div>
      )
    }

    const { unmount } = render(
      <SeatingProvider>
        <NoPlanStageHarness />
      </SeatingProvider>,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Stage Without Plan' }))
    await waitFor(() => {
      expect(screen.getByTestId('nps-res')).toHaveTextContent('false')
    })
    expect(screen.getByTestId('nps-count')).toHaveTextContent('0')
    expect(rsvpCalls).toBe(0)
    unmount()

    // First-time CSV replacement via UI works immediately with no confirmation dialog
    render(<App />)
    const nav = screen.getByRole('navigation')
    fireEvent.click(
      within(nav).getByRole('button', { name: /Guest Management/i }),
    )
    fireEvent.click(screen.getByRole('button', { name: /Upload Guest CSV/i }))
    const fileInput = document.querySelector(
      'input[type="file"]',
    ) as HTMLInputElement
    fireEvent.change(fileInput, {
      target: {
        files: [
          new File(['guest_id,name\nCSV-FIRST,First Import Guest\n'], 'i.csv'),
        ],
      },
    })

    await waitFor(() => {
      expect(
        screen.getByRole('button', { name: /Load as New Draft/i }),
      ).toBeEnabled()
    })
    fireEvent.click(screen.getByRole('button', { name: /Load as New Draft/i }))

    await waitFor(() => {
      expect(screen.getByText('First Import Guest')).toBeInTheDocument()
    })
    expect(
      screen.queryByTestId('confirm-replace-draft-dialog'),
    ).not.toBeInTheDocument()
    expect(
      screen.queryByTestId('confirm-replace-unresolved-dialog'),
    ).not.toBeInTheDocument()
  })
})
