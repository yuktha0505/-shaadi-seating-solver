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
import { RsvpReoptimizationPage } from '../pages/RsvpReoptimizationPage'
import type {
  ColdWaveProposal,
  ColdWaveProposalResponse,
  Guest,
  ReoptimizationResult,
  RsvpChangeRequest,
  RsvpStageResponse,
  StoredSeatingPlan,
  Venue,
  VenueValidateResponse,
} from '../types/api'

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

const TEST_VENUE: Venue = {
  venue_id: 'venue-rsvp-cw',
  name: 'Royal Winter Mandap',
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
      capacity: 12,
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
      capacity: 12,
      zone: 'warm_heated',
      zone_id: 'Z_HEATER_2',
      wheelchair_accessible: true,
      max_wheelchairs: 2,
      has_heating_shelter: true,
      draught_exposed: false,
    },
    {
      table_id: 'T3',
      label: 'Warm Wing 3',
      capacity: 12,
      zone: 'warm_heated',
      zone_id: 'Z_HEATER_3',
      wheelchair_accessible: true,
      max_wheelchairs: 2,
      has_heating_shelter: true,
      draught_exposed: false,
    },
    {
      table_id: 'T4',
      label: 'Perimeter Breeze',
      capacity: 12,
      zone: 'cold_draught',
      zone_id: 'Z_COLD',
      wheelchair_accessible: false,
      max_wheelchairs: 0,
      has_heating_shelter: false,
      draught_exposed: true,
    },
  ],
}

function makeGuest(overrides: Partial<Guest> & { guest_id: string; name: string }): Guest {
  return {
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
      prefer_with_family: true,
      pinned_table_id: null,
    },
    ...overrides,
  }
}

function makeActiveGuests(): Guest[] {
  return [
    makeGuest({
      guest_id: 'G1',
      name: 'Dadi Kamla',
      elderly: true,
      wheelchair_required: true,
      vip: true,
      family_group_id: 'fam_a',
      comfort_requirement: 'REQUIRES_WARM',
      companion_group_id: 'comp_1',
      preferences: {
        preferred_zones: ['warm_heated'],
        prefer_warm_seating: true,
        prefer_quiet_zone: true,
        prefer_with_family: true,
        pinned_table_id: 'T2',
      },
    }),
    makeGuest({
      guest_id: 'G2',
      name: 'Rohan Sharma',
      family_group_id: 'fam_a',
      comfort_requirement: 'COLD_SENSITIVE',
      companion_group_id: 'comp_1',
    }),
    makeGuest({ guest_id: 'G3', name: 'Meera Iyer', comfort_requirement: 'STANDARD' }),
    makeGuest({ guest_id: 'G4', name: 'Vikram Rao', comfort_requirement: 'PREFERS_SHELTERED' }),
    makeGuest({ guest_id: 'G5', name: 'Ananya Verma', comfort_requirement: 'STANDARD' }),
    makeGuest({ guest_id: 'G6', name: 'Kabir Mehta', comfort_requirement: 'STANDARD' }),
  ]
}

const VALIDATION_METRICS: VenueValidateResponse = {
  valid: true,
  metrics: {
    venue_id: TEST_VENUE.venue_id,
    table_count: 4,
    total_capacity: 48,
    accessible_table_count: 3,
    accessible_wheelchair_slots: 6,
    warm_sheltered_seats: 36,
    cold_draught_seats: 12,
    vip_stage_seats: 12,
  },
  warnings: [],
  errors: [],
}

function makeBasePlan(overrides: Partial<StoredSeatingPlan> = {}): StoredSeatingPlan {
  const guests = overrides.active_guests ?? makeActiveGuests()
  return {
    plan_id: 'plan-rsvp-cw',
    version: 1,
    revision: 1,
    venue: TEST_VENUE,
    active_guests: guests,
    assignments: [
      {
        guest_id: 'G1',
        guest_name: 'Dadi Kamla',
        table_id: 'T2',
        zone: 'warm_heated',
        rationale: ['Pinned warm wing'],
      },
      {
        guest_id: 'G2',
        guest_name: 'Rohan Sharma',
        table_id: 'T2',
        zone: 'warm_heated',
        rationale: ['Companion group'],
      },
      {
        guest_id: 'G3',
        guest_name: 'Meera Iyer',
        table_id: 'T4',
        zone: 'cold_draught',
        rationale: ['Perimeter breeze'],
      },
      {
        guest_id: 'G4',
        guest_name: 'Vikram Rao',
        table_id: 'T3',
        zone: 'warm_heated',
        rationale: ['Sheltered wing'],
      },
      {
        guest_id: 'G5',
        guest_name: 'Ananya Verma',
        table_id: 'T3',
        zone: 'warm_heated',
        rationale: ['Warm wing'],
      },
      {
        guest_id: 'G6',
        guest_name: 'Kabir Mehta',
        table_id: 'T4',
        zone: 'cold_draught',
        rationale: ['Perimeter breeze'],
      },
    ],
    table_summaries: [
      {
        table_id: 'T1',
        label: 'VIP Stage 1',
        zone: 'vip_stage',
        capacity: 12,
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
        capacity: 12,
        assigned_count: 2,
        wheelchair_count: 1,
        max_wheelchairs: 2,
        elderly_count: 1,
        vip_count: 1,
        guest_ids: ['G1', 'G2'],
      },
      {
        table_id: 'T3',
        label: 'Warm Wing 3',
        zone: 'warm_heated',
        capacity: 12,
        assigned_count: 2,
        wheelchair_count: 0,
        max_wheelchairs: 2,
        elderly_count: 0,
        vip_count: 0,
        guest_ids: ['G4', 'G5'],
      },
      {
        table_id: 'T4',
        label: 'Perimeter Breeze',
        zone: 'cold_draught',
        capacity: 12,
        assigned_count: 2,
        wheelchair_count: 0,
        max_wheelchairs: 0,
        elderly_count: 0,
        vip_count: 0,
        guest_ids: ['G3', 'G6'],
      },
    ],
    validation_report: {
      status: 'VALID',
      is_hard_valid: true,
      hard_violation_count: 0,
      soft_violation_count: 0,
      hard_violations: [],
      preference_violations: [],
      total_guests_checked: guests.length,
      total_tables_used: 3,
    },
    pending_rsvp_changes: null,
    pending_cold_wave_proposal: null,
    created_at: '2026-12-17T10:00:00Z',
    updated_at: '2026-12-17T10:00:00Z',
    ...overrides,
  }
}

function makeProposal(overrides: Partial<ColdWaveProposal> = {}): ColdWaveProposal {
  const basePlan = makeBasePlan()
  const proposedZones = TEST_VENUE.zones!.map((z) =>
    z.zone_id === 'Z_HEATER_2'
      ? { ...z, operational_state: 'HEATER_FAILURE' as const }
      : { ...z },
  )
  return {
    proposal_id: 'cwp-rsvp-101',
    plan_id: 'plan-rsvp-cw',
    base_version: 1,
    base_revision: 2,
    target_zone_id: 'Z_HEATER_2',
    target_operational_state: 'HEATER_FAILURE',
    previous_zones: TEST_VENUE.zones!.map((z) => ({ ...z })),
    proposed_zones: proposedZones,
    allow_pin_override: true,
    proposed_assignments: basePlan.assignments.map((a) =>
      a.guest_id === 'G1' || a.guest_id === 'G2'
        ? { ...a, table_id: 'T3', rationale: ['Moved to heated Z_HEATER_3'] }
        : { ...a },
    ),
    proposed_table_summaries: [
      basePlan.table_summaries[0],
      {
        ...basePlan.table_summaries[1],
        assigned_count: 0,
        wheelchair_count: 0,
        elderly_count: 0,
        vip_count: 0,
        guest_ids: [],
      },
      {
        ...basePlan.table_summaries[2],
        assigned_count: 4,
        wheelchair_count: 1,
        elderly_count: 1,
        vip_count: 1,
        guest_ids: ['G4', 'G5', 'G1', 'G2'],
      },
      basePlan.table_summaries[3],
    ],
    proposed_validation_report: {
      status: 'VALID',
      is_hard_valid: true,
      hard_violation_count: 0,
      soft_violation_count: 0,
      hard_violations: [],
      preference_violations: [],
      total_guests_checked: 6,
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
    solve_duration_ms: 42,
    unprotected_guests: [],
    overridden_pins: [
      {
        guest_id: 'G1',
        guest_name: 'Dadi Kamla',
        pinned_table_id: 'T2',
        assigned_table_id: 'T3',
        reason: 'Relocated out of failed Z_HEATER_2 to preserve warm seating.',
      },
    ],
    diagnostics: ['Z_HEATER_2 failed; protected guests relocated to Z_HEATER_3.'],
    created_at: '2026-12-17T11:30:00Z',
    ...overrides,
  }
}

async function openRsvpPage() {
  const nav = screen.getByRole('navigation')
  fireEvent.click(within(nav).getByRole('button', { name: /RSVP Reoptimization/i }))
  await waitFor(() => {
    expect(
      screen.getByRole('heading', { name: /RSVP Delta Reoptimization/i }),
    ).toBeInTheDocument()
  })
}

async function openColdWavePage() {
  const nav = screen.getByRole('navigation')
  fireEvent.click(within(nav).getByRole('button', { name: /Cold Wave Mode/i }))
  await waitFor(() => {
    expect(
      screen.getByRole('heading', { name: 'Cold Wave Mode' }),
    ).toBeInTheDocument()
  })
}

describe('Step 4.3B.3 — RSVP Reoptimization Cold Wave Integration', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('1. locks all RSVP mutations when Cold Wave proposal is pending, keeps read-only inspection working, navigates to Cold Wave Mode, and unlocks on approval', async () => {
    const proposal = makeProposal({
      proposal_id: 'cwp-lock-1',
      base_version: 1,
      base_revision: 2,
    })
    const initialRsvp: RsvpChangeRequest = {
      add_guests: [
        makeGuest({
          guest_id: 'G_LATE_1',
          name: 'Nani Sushma',
          elderly: true,
          comfort_requirement: 'COLD_SENSITIVE',
        }),
      ],
      cancel_guest_ids: ['G3'],
      update_guests: [],
    }

    let currentPlan = makeBasePlan({
      version: 1,
      revision: 2,
      pending_rsvp_changes: initialRsvp,
      pending_cold_wave_proposal: proposal,
    })

    const rsvpMutationCalls: string[] = []

    localStorage.setItem('shaadi_active_plan_id', currentPlan.plan_id)
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url.endsWith('/health')) return jsonResponse({ status: 'ok' })
      if (url.endsWith(`/seating/plans/${currentPlan.plan_id}`)) {
        return jsonResponse(currentPlan)
      }
      if (url.endsWith('/venues/validate')) {
        return jsonResponse(VALIDATION_METRICS)
      }
      if (url.endsWith(`/seating/plans/${currentPlan.plan_id}/cold-wave/proposal`)) {
        return currentPlan.pending_cold_wave_proposal
          ? jsonResponse(currentPlan.pending_cold_wave_proposal)
          : jsonResponse({ detail: 'No pending proposal' }, 404)
      }
      if (url.includes(`/seating/plans/${currentPlan.plan_id}/rsvp`)) {
        rsvpMutationCalls.push(url)
        return jsonResponse({ detail: 'Locked' }, 409)
      }
      if (url.endsWith(`/seating/plans/${currentPlan.plan_id}/reoptimize`)) {
        rsvpMutationCalls.push(url)
        return jsonResponse({ detail: 'Locked' }, 409)
      }
      if (url.endsWith(`/seating/plans/${currentPlan.plan_id}/cold-wave/approve`)) {
        currentPlan = makeBasePlan({
          version: 2,
          revision: 3,
          venue: {
            ...TEST_VENUE,
            zones: proposal.proposed_zones,
          },
          assignments: proposal.proposed_assignments,
          table_summaries: proposal.proposed_table_summaries,
          pending_rsvp_changes: initialRsvp,
          pending_cold_wave_proposal: null,
        })
        return jsonResponse(currentPlan)
      }
      return jsonResponse({ detail: 'Unhandled' }, 404)
    })

    render(<App />)
    await openRsvpPage()

    // Notices, plan badge, and preserved staged queue indicator
    await waitFor(() => {
      expect(screen.getByTestId('rsvp-pending-cold-wave-notice')).toBeInTheDocument()
    })
    expect(screen.getByTestId('rsvp-cold-wave-status-pill')).toHaveTextContent(
      'Cold Wave Pending (cwp-lock-1)',
    )
    expect(screen.getByTestId('rsvp-plan-status-badge')).toHaveTextContent(
      'Current Plan: plan-rsvp-cw · v1 · r2',
    )
    expect(screen.getByTestId('rsvp-preserved-queue-note')).toHaveTextContent(
      /Nani Sushma|staged RSVP/i,
    )

    // Every RSVP mutation control must be disabled while proposal is pending
    const burstButton = screen.getByRole('button', {
      name: /Stage Demo RSVP Burst/i,
    })
    const burstComfortSelect = screen.getByLabelText(
      'Demo burst comfort requirement',
    )
    const quickAddInput = screen.getByPlaceholderText(
      'Add single late RSVP guest name',
    )
    const quickAddComfortSelect = screen.getByLabelText(
      'Quick Add comfort requirement',
    )
    const quickAddElderly = screen.getByRole('checkbox', { name: /Elderly/i })
    const stageAddButton = screen.getByRole('button', { name: 'Stage +Add' })
    const cancelSelect = screen.getByLabelText('Select guest to cancel RSVP')
    const stageCancelButton = screen.getByRole('button', { name: 'Stage -Cancel' })
    const clearStagedButton = screen.getByRole('button', { name: 'Clear Staged' })
    const reoptMinButton = screen.getByRole('button', {
      name: /Reoptimize Plan \(Minimize Guest Movement\)/i,
    })
    const reoptUnconstrainedButton = screen.getByRole('button', {
      name: /Run Unconstrained Reoptimize/i,
    })

    expect(burstButton).toBeDisabled()
    expect(burstComfortSelect).toBeDisabled()
    expect(quickAddInput).toBeDisabled()
    expect(quickAddComfortSelect).toBeDisabled()
    expect(quickAddElderly).toBeDisabled()
    expect(stageAddButton).toBeDisabled()
    expect(cancelSelect).toBeDisabled()
    expect(stageCancelButton).toBeDisabled()
    expect(clearStagedButton).toBeDisabled()
    expect(reoptMinButton).toBeDisabled()
    expect(reoptUnconstrainedButton).toBeDisabled()
    expect(rsvpMutationCalls).toHaveLength(0)

    // Read-only inspection remains usable: staged queue & read-only Seating Chart view
    expect(screen.getByText(/\+1 Added · -1 Cancelled · 0 Updated/)).toBeInTheDocument()
    expect(screen.getByText(/Nani Sushma \(COLD_SENSITIVE\)/)).toBeInTheDocument()

    // Navigate to Seating Chart for read-only spatial inspection while proposal is pending, then back to RSVP
    fireEvent.click(
      within(screen.getByRole('navigation')).getByRole('button', {
        name: /Seating Chart/i,
      }),
    )
    await waitFor(() => {
      expect(screen.getByText('Warm Wing 2')).toBeInTheDocument()
    })
    const table2Button = screen.getByText('Warm Wing 2').closest('button')!
    expect(table2Button).toBeEnabled()
    fireEvent.click(table2Button)
    expect(screen.getByText('Table Inspector')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: /T2 · Warm Wing 2/i })).toBeInTheDocument()

    await openRsvpPage()

    // Navigate directly from the RSVP lock notice to Cold Wave Mode and approve
    fireEvent.click(
      within(screen.getByTestId('rsvp-pending-cold-wave-notice')).getByRole(
        'button',
        { name: 'Open Cold Wave Mode' },
      ),
    )
    await waitFor(() => {
      expect(
        screen.getByRole('heading', { name: 'Cold Wave Mode' }),
      ).toBeInTheDocument()
    })

    fireEvent.click(screen.getByRole('button', { name: 'Approve Proposal' }))
    fireEvent.click(screen.getByRole('button', { name: /Confirm & Apply Changes/i }))

    await waitFor(() => {
      expect(screen.getByTestId('cold-wave-resolved-banner')).toBeInTheDocument()
    })

    // Return to RSVP Reoptimization without restarting app: unlocked & staged RSVP preserved
    await openRsvpPage()

    expect(
      screen.queryByTestId('rsvp-pending-cold-wave-notice'),
    ).not.toBeInTheDocument()
    expect(screen.getByTestId('rsvp-plan-status-badge')).toHaveTextContent(
      'Current Plan: plan-rsvp-cw · v2 · r3',
    )
    expect(
      screen.getByRole('button', { name: /Stage Demo RSVP Burst/i }),
    ).toBeEnabled()
    expect(
      screen.getByPlaceholderText('Add single late RSVP guest name'),
    ).toBeEnabled()
    expect(screen.getByLabelText('Select guest to cancel RSVP')).toBeEnabled()
    expect(screen.getByRole('button', { name: 'Clear Staged' })).toBeEnabled()
    expect(
      screen.getByRole('button', {
        name: /Reoptimize Plan \(Minimize Guest Movement\)/i,
      }),
    ).toBeEnabled()
    expect(
      screen.getByRole('button', { name: /Run Unconstrained Reoptimize/i }),
    ).toBeEnabled()
    expect(screen.getByText(/Nani Sushma \(COLD_SENSITIVE\)/)).toBeInTheDocument()
  })

  it('2. unlocks RSVP controls immediately after Cold Wave rejection and keeps read-only movement filters usable', async () => {
    const proposal = makeProposal({
      proposal_id: 'cwp-reject-unlock',
      base_version: 2,
      base_revision: 4,
    })
    let currentPlan = makeBasePlan({
      version: 2,
      revision: 4,
      pending_rsvp_changes: {
        add_guests: [makeGuest({ guest_id: 'G_STAGED', name: 'Bua Geeta' })],
        cancel_guest_ids: [],
        update_guests: [],
      },
      pending_cold_wave_proposal: proposal,
    })

    localStorage.setItem('shaadi_active_plan_id', currentPlan.plan_id)
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url.endsWith('/health')) return jsonResponse({ status: 'ok' })
      if (url.endsWith(`/seating/plans/${currentPlan.plan_id}`)) {
        return jsonResponse(currentPlan)
      }
      if (url.endsWith('/venues/validate')) {
        return jsonResponse(VALIDATION_METRICS)
      }
      if (url.endsWith(`/seating/plans/${currentPlan.plan_id}/cold-wave/proposal`)) {
        return currentPlan.pending_cold_wave_proposal
          ? jsonResponse(currentPlan.pending_cold_wave_proposal)
          : jsonResponse({ detail: 'No pending proposal' }, 404)
      }
      if (url.endsWith(`/seating/plans/${currentPlan.plan_id}/cold-wave/reject`)) {
        currentPlan = makeBasePlan({
          version: 2,
          revision: 5,
          pending_rsvp_changes: currentPlan.pending_rsvp_changes,
          pending_cold_wave_proposal: null,
        })
        return jsonResponse(currentPlan)
      }
      if (url.endsWith(`/seating/plans/${currentPlan.plan_id}/reoptimize`)) {
        const nextPlan = makeBasePlan({
          version: 3,
          revision: 6,
          pending_rsvp_changes: null,
          pending_cold_wave_proposal: null,
        })
        currentPlan = nextPlan
        const result: ReoptimizationResult = {
          plan_id: nextPlan.plan_id,
          previous_version: 2,
          new_version: 3,
          solver_status: 'OPTIMAL',
          validation_status: 'VALID',
          objective_value: 10,
          solve_duration_ms: 25,
          plan: nextPlan,
          movement_report: {
            active_guests_before: 6,
            active_guests_after: 7,
            added_count: 1,
            cancelled_count: 0,
            updated_count: 0,
            existing_guests_moved: 1,
            tables_affected_count: 2,
            affected_table_ids: ['T2', 'T3'],
            guest_movements: [
              {
                guest_id: 'G2',
                guest_name: 'Rohan Sharma',
                previous_table_id: 'T2',
                new_table_id: 'T3',
                is_newly_added: false,
                is_cancelled: false,
                moved: true,
                reason: 'Room for Bua Geeta',
              },
              {
                guest_id: 'G_STAGED',
                guest_name: 'Bua Geeta',
                previous_table_id: null,
                new_table_id: 'T2',
                is_newly_added: true,
                is_cancelled: false,
                moved: true,
                reason: 'Late RSVP addition',
              },
            ],
          },
          validation_report: nextPlan.validation_report,
          preference_violations: [],
          diagnostics: [],
          previous_plan_preserved: false,
        }
        return jsonResponse(result)
      }
      return jsonResponse({ detail: 'Unhandled' }, 404)
    })

    render(<App />)
    await openRsvpPage()

    expect(
      screen.getByRole('button', {
        name: /Reoptimize Plan \(Minimize Guest Movement\)/i,
      }),
    ).toBeDisabled()

    await openColdWavePage()
    fireEvent.click(screen.getByRole('button', { name: 'Reject Proposal' }))
    fireEvent.click(screen.getByRole('button', { name: /Confirm Rejection/i }))

    await waitFor(() => {
      expect(screen.getByTestId('cold-wave-resolved-banner')).toBeInTheDocument()
    })

    await openRsvpPage()
    expect(
      screen.queryByTestId('rsvp-pending-cold-wave-notice'),
    ).not.toBeInTheDocument()
    expect(screen.getByTestId('rsvp-plan-status-badge')).toHaveTextContent(
      'Current Plan: plan-rsvp-cw · v2 · r5',
    )
    const reoptBtn = screen.getByRole('button', {
      name: /Reoptimize Plan \(Minimize Guest Movement\)/i,
    })
    expect(reoptBtn).toBeEnabled()

    // Staged queue remained intact through rejection and now reoptimizes cleanly
    fireEvent.click(reoptBtn)
    await waitFor(() => {
      expect(screen.getByTestId('rsvp-plan-status-badge')).toHaveTextContent(
        'Current Plan: plan-rsvp-cw · v3 · r6',
      )
    })

    // Movement filters operate cleanly
    fireEvent.click(screen.getByRole('button', { name: 'Moved Existing' }))
    expect(screen.getAllByText('Rohan Sharma').length).toBeGreaterThanOrEqual(1)
    fireEvent.click(screen.getByRole('button', { name: 'All Changes' }))
    expect(screen.getAllByText('Bua Geeta').length).toBeGreaterThanOrEqual(1)
    expect(screen.getByText('Warm Wing 2')).toBeInTheDocument()
  })

  it('3. supports all four ComfortRequirement options in Quick Add and preserves Demo Burst comfort selection without age inference or metadata loss', async () => {
    let currentPlan = makeBasePlan({ version: 1, revision: 1 })
    const rsvpPayloads: RsvpChangeRequest[] = []

    localStorage.setItem('shaadi_active_plan_id', currentPlan.plan_id)
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url.endsWith('/health')) return jsonResponse({ status: 'ok' })
      if (url.endsWith(`/seating/plans/${currentPlan.plan_id}`)) {
        return jsonResponse(currentPlan)
      }
      if (url.endsWith('/venues/validate')) {
        return jsonResponse(VALIDATION_METRICS)
      }
      if (url.endsWith(`/seating/plans/${currentPlan.plan_id}/cold-wave/proposal`)) {
        return jsonResponse({ detail: 'No pending proposal' }, 404)
      }
      if (url.includes(`/seating/plans/${currentPlan.plan_id}/rsvp`)) {
        const body = JSON.parse(String(init?.body ?? '{}')) as RsvpChangeRequest
        rsvpPayloads.push(body)
        currentPlan = {
          ...currentPlan,
          revision: (currentPlan.revision ?? 1) + 1,
          pending_rsvp_changes: body,
        }
        const response: RsvpStageResponse = {
          plan_id: currentPlan.plan_id,
          current_version: currentPlan.version,
          current_revision: currentPlan.revision ?? 1,
          staged_changes: body,
          projected_active_guests:
            currentPlan.active_guests.length +
            body.add_guests.length -
            body.cancel_guest_ids.length,
          added_count: body.add_guests.length,
          cancelled_count: body.cancel_guest_ids.length,
          updated_count: body.update_guests.length,
        }
        return jsonResponse(response)
      }
      return jsonResponse({ detail: 'Unhandled' }, 404)
    })

    render(<App />)
    await openRsvpPage()

    const nameInput = screen.getByPlaceholderText('Add single late RSVP guest name')
    const comfortSelect = screen.getByLabelText('Quick Add comfort requirement')
    const elderlyCheckbox = screen.getByRole('checkbox', { name: /Elderly/i })
    const stageAddBtn = screen.getByRole('button', { name: 'Stage +Add' })

    // Verify all 4 backend ComfortRequirement values exist in Quick Add selector
    const optionValues = Array.from(
      (comfortSelect as HTMLSelectElement).options,
    ).map((o) => o.value)
    expect(optionValues).toEqual([
      'STANDARD',
      'PREFERS_SHELTERED',
      'COLD_SENSITIVE',
      'REQUIRES_WARM',
    ])

    // 1) Elderly checked + STANDARD must NOT infer REQUIRES_WARM from age
    fireEvent.change(nameInput, { target: { value: 'Dada Mohan' } })
    fireEvent.change(comfortSelect, { target: { value: 'STANDARD' } })
    fireEvent.click(elderlyCheckbox)
    fireEvent.click(stageAddBtn)

    await waitFor(() => expect(rsvpPayloads).toHaveLength(1))
    expect(rsvpPayloads[0].add_guests[0]).toMatchObject({
      name: 'Dada Mohan',
      elderly: true,
      comfort_requirement: 'STANDARD',
      companion_group_id: null,
    })

    // 2) Non-elderly (checkbox auto-resets after stage) + REQUIRES_WARM preserves explicit REQUIRES_WARM
    expect(elderlyCheckbox).not.toBeChecked()
    fireEvent.change(nameInput, { target: { value: 'Baby Kiara' } })
    fireEvent.change(comfortSelect, { target: { value: 'REQUIRES_WARM' } })
    fireEvent.click(stageAddBtn)

    await waitFor(() => expect(rsvpPayloads).toHaveLength(2))
    expect(rsvpPayloads[1].add_guests).toHaveLength(2)
    expect(rsvpPayloads[1].add_guests[0]).toMatchObject({
      name: 'Dada Mohan',
      comfort_requirement: 'STANDARD',
    })
    expect(rsvpPayloads[1].add_guests[1]).toMatchObject({
      name: 'Baby Kiara',
      elderly: false,
      comfort_requirement: 'REQUIRES_WARM',
    })

    // 3) PREFERS_SHELTERED
    fireEvent.change(nameInput, { target: { value: 'Chacha Ravi' } })
    fireEvent.change(comfortSelect, { target: { value: 'PREFERS_SHELTERED' } })
    fireEvent.click(stageAddBtn)

    await waitFor(() => expect(rsvpPayloads).toHaveLength(3))
    expect(rsvpPayloads[2].add_guests[2]).toMatchObject({
      name: 'Chacha Ravi',
      comfort_requirement: 'PREFERS_SHELTERED',
    })

    // 4) COLD_SENSITIVE via Quick Add
    fireEvent.change(nameInput, { target: { value: 'Mausi Rekha' } })
    fireEvent.change(comfortSelect, { target: { value: 'COLD_SENSITIVE' } })
    fireEvent.click(stageAddBtn)

    await waitFor(() => expect(rsvpPayloads).toHaveLength(4))
    expect(rsvpPayloads[3].add_guests[3]).toMatchObject({
      name: 'Mausi Rekha',
      comfort_requirement: 'COLD_SENSITIVE',
    })

    // 5) Demo Burst appends to existing Quick Add staged guests and propagates comfort_requirement
    const burstComfortSelect = screen.getByLabelText(
      'Demo burst comfort requirement',
    )
    fireEvent.change(burstComfortSelect, { target: { value: 'REQUIRES_WARM' } })
    fireEvent.click(
      screen.getByRole('button', { name: /Stage Demo RSVP Burst/i }),
    )

    await waitFor(() => expect(rsvpPayloads).toHaveLength(5))
    const mergedAdds = rsvpPayloads[4].add_guests
    expect(mergedAdds).toHaveLength(14)
    expect(mergedAdds[0]).toMatchObject({
      name: 'Dada Mohan',
      comfort_requirement: 'STANDARD',
    })
    expect(mergedAdds[1]).toMatchObject({
      name: 'Baby Kiara',
      comfort_requirement: 'REQUIRES_WARM',
    })
    expect(mergedAdds[2]).toMatchObject({
      name: 'Chacha Ravi',
      comfort_requirement: 'PREFERS_SHELTERED',
    })
    expect(mergedAdds[3]).toMatchObject({
      name: 'Mausi Rekha',
      comfort_requirement: 'COLD_SENSITIVE',
    })
    const burstAdditions = mergedAdds.slice(4)
    expect(burstAdditions).toHaveLength(10)
    expect(
      burstAdditions.every(
        (g) =>
          g.comfort_requirement === 'REQUIRES_WARM' &&
          g.companion_group_id === null,
      ),
    ).toBe(true)
  })

  it('4. preserves staged RSVP queue across Cold Wave propose -> approve and reoptimize, keeping venue, validation, version, and revision in sync', async () => {
    let currentPlan = makeBasePlan({ version: 1, revision: 1 })
    const approvedVenue: Venue = {
      ...TEST_VENUE,
      zones: TEST_VENUE.zones!.map((z) =>
        z.zone_id === 'Z_HEATER_2'
          ? { ...z, operational_state: 'HEATER_FAILURE' as const }
          : { ...z },
      ),
    }
    const postReoptMetrics: VenueValidateResponse = {
      ...VALIDATION_METRICS,
      metrics: {
        ...VALIDATION_METRICS.metrics,
        warm_sheltered_seats: 24,
      },
    }
    let validateCallCount = 0

    localStorage.setItem('shaadi_active_plan_id', currentPlan.plan_id)
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url.endsWith('/health')) return jsonResponse({ status: 'ok' })
      if (url.endsWith(`/seating/plans/${currentPlan.plan_id}`)) {
        return jsonResponse(currentPlan)
      }
      if (url.endsWith('/venues/validate')) {
        validateCallCount += 1
        return jsonResponse(validateCallCount > 1 ? postReoptMetrics : VALIDATION_METRICS)
      }
      if (url.endsWith(`/seating/plans/${currentPlan.plan_id}/cold-wave/proposal`)) {
        return currentPlan.pending_cold_wave_proposal
          ? jsonResponse(currentPlan.pending_cold_wave_proposal)
          : jsonResponse({ detail: 'None pending' }, 404)
      }
      if (url.includes(`/seating/plans/${currentPlan.plan_id}/rsvp`)) {
        const body = JSON.parse(String(init?.body ?? '{}')) as RsvpChangeRequest
        currentPlan = {
          ...currentPlan,
          revision: 2,
          pending_rsvp_changes: body,
        }
        return jsonResponse({
          plan_id: currentPlan.plan_id,
          current_version: 1,
          current_revision: 2,
          staged_changes: body,
          projected_active_guests: 7,
          added_count: body.add_guests.length,
          cancelled_count: body.cancel_guest_ids.length,
          updated_count: body.update_guests.length,
        } satisfies RsvpStageResponse)
      }
      if (url.endsWith(`/seating/plans/${currentPlan.plan_id}/cold-wave/propose`)) {
        const proposal = makeProposal({
          proposal_id: 'cwp-lifecycle-4',
          base_version: 1,
          base_revision: 2,
        })
        currentPlan = {
          ...currentPlan,
          revision: 3,
          pending_cold_wave_proposal: proposal,
        }
        const resp: ColdWaveProposalResponse = {
          plan_id: currentPlan.plan_id,
          proposal_created: true,
          current_version: 1,
          current_revision: 3,
          solver_status: 'OPTIMAL',
          validation_status: 'VALID',
          is_optimal_proven: true,
          stage_statuses: proposal.stage_statuses,
          proposal,
          diagnostics: proposal.diagnostics,
        }
        return jsonResponse(resp)
      }
      if (url.endsWith(`/seating/plans/${currentPlan.plan_id}/cold-wave/approve`)) {
        const proposal = currentPlan.pending_cold_wave_proposal!
        currentPlan = makeBasePlan({
          version: 2,
          revision: 4,
          venue: approvedVenue,
          assignments: proposal.proposed_assignments,
          table_summaries: proposal.proposed_table_summaries,
          pending_rsvp_changes: currentPlan.pending_rsvp_changes,
          pending_cold_wave_proposal: null,
        })
        return jsonResponse(currentPlan)
      }
      if (url.endsWith(`/seating/plans/${currentPlan.plan_id}/reoptimize`)) {
        expect(currentPlan.pending_rsvp_changes?.add_guests[0]?.name).toBe(
          'Late Uncle Prem',
        )
        const nextGuest = currentPlan.pending_rsvp_changes!.add_guests[0]
        const nextPlan = makeBasePlan({
          version: 3,
          revision: 5,
          venue: approvedVenue,
          active_guests: [...currentPlan.active_guests, nextGuest],
          assignments: [
            ...currentPlan.assignments,
            {
              guest_id: nextGuest.guest_id,
              guest_name: nextGuest.name,
              table_id: 'T3',
              zone: 'warm_heated',
              rationale: ['Placed in remaining heated wing'],
            },
          ],
          pending_rsvp_changes: null,
          pending_cold_wave_proposal: null,
        })
        currentPlan = nextPlan
        const result: ReoptimizationResult = {
          plan_id: nextPlan.plan_id,
          previous_version: 2,
          new_version: 3,
          solver_status: 'OPTIMAL',
          validation_status: 'VALID',
          objective_value: 4,
          solve_duration_ms: 19,
          plan: nextPlan,
          movement_report: {
            active_guests_before: 6,
            active_guests_after: 7,
            added_count: 1,
            cancelled_count: 0,
            updated_count: 0,
            existing_guests_moved: 0,
            tables_affected_count: 1,
            affected_table_ids: ['T3'],
            guest_movements: [
              {
                guest_id: nextGuest.guest_id,
                guest_name: nextGuest.name,
                previous_table_id: null,
                new_table_id: 'T3',
                is_newly_added: true,
                is_cancelled: false,
                moved: true,
                reason: 'Added after Cold Wave approval',
              },
            ],
          },
          validation_report: nextPlan.validation_report,
          preference_violations: [],
          diagnostics: [],
          previous_plan_preserved: false,
        }
        return jsonResponse(result)
      }
      return jsonResponse({ detail: 'Unhandled' }, 404)
    })

    render(<App />)
    await openRsvpPage()

    // Step 1: Stage RSVP guest before Cold Wave proposal
    fireEvent.change(
      screen.getByPlaceholderText('Add single late RSVP guest name'),
      { target: { value: 'Late Uncle Prem' } },
    )
    fireEvent.change(screen.getByLabelText('Quick Add comfort requirement'), {
      target: { value: 'REQUIRES_WARM' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Stage +Add' }))

    await waitFor(() => {
      expect(screen.getByTestId('rsvp-plan-status-badge')).toHaveTextContent(
        'Current Plan: plan-rsvp-cw · v1 · r2',
      )
    })
    expect(screen.getByText(/Late Uncle Prem \(REQUIRES_WARM\)/)).toBeInTheDocument()

    // Step 2: Propose Cold Wave incident in Cold Wave Mode
    await openColdWavePage()
    fireEvent.click(
      screen.getByRole('button', { name: /Generate Incident Proposal/i }),
    )
    await waitFor(() => {
      expect(
        screen.getByText(/Pending Proposal cwp-lifecycle-4/i),
      ).toBeInTheDocument()
    })

    // Step 3: Return to RSVP page — proposal coexists with preserved staged queue
    await openRsvpPage()
    expect(screen.getByTestId('rsvp-pending-cold-wave-notice')).toBeInTheDocument()
    expect(screen.getByTestId('rsvp-preserved-queue-note')).toBeInTheDocument()
    expect(screen.getByText(/Late Uncle Prem \(REQUIRES_WARM\)/)).toBeInTheDocument()

    // Step 4: Approve Cold Wave proposal, then verify staged RSVP survives & reoptimizes
    fireEvent.click(
      within(screen.getByTestId('rsvp-pending-cold-wave-notice')).getByRole(
        'button',
        { name: 'Open Cold Wave Mode' },
      ),
    )
    await waitFor(() => {
      expect(
        screen.getByRole('button', { name: 'Approve Proposal' }),
      ).toBeInTheDocument()
    })
    fireEvent.click(screen.getByRole('button', { name: 'Approve Proposal' }))
    fireEvent.click(
      screen.getByRole('button', { name: /Confirm & Apply Changes/i }),
    )
    await waitFor(() => {
      expect(screen.getByTestId('cold-wave-resolved-banner')).toBeInTheDocument()
    })

    await openRsvpPage()
    expect(screen.getByTestId('rsvp-plan-status-badge')).toHaveTextContent(
      'Current Plan: plan-rsvp-cw · v2 · r4',
    )
    expect(screen.getByText(/Late Uncle Prem \(REQUIRES_WARM\)/)).toBeInTheDocument()

    fireEvent.click(
      screen.getByRole('button', {
        name: /Reoptimize Plan \(Minimize Guest Movement\)/i,
      }),
    )

    await waitFor(() => {
      expect(screen.getByTestId('rsvp-plan-status-badge')).toHaveTextContent(
        'Current Plan: plan-rsvp-cw · v3 · r5',
      )
    })
    // Reoptimization synced venue validation & zone state from approved Cold Wave venue
    expect(validateCallCount).toBeGreaterThanOrEqual(2)
    expect(screen.getAllByText(/Late Uncle Prem/).length).toBeGreaterThanOrEqual(1)
  })

  it('5. displays r— when revision is absent, preserves staged RSVP data & syncs on HTTP 409 conflicts', async () => {
    const legacyPlanWithoutRevision = makeBasePlan({
      version: 4,
      revision: undefined,
      pending_rsvp_changes: {
        add_guests: [makeGuest({ guest_id: 'G_SAVED', name: 'Mausi Kavita' })],
        cancel_guest_ids: [],
        update_guests: [],
      },
      pending_cold_wave_proposal: null,
    })

    const serverConflictProposal = makeProposal({
      proposal_id: 'cwp-server-409',
      base_version: 4,
      base_revision: 8,
    })
    const serverPlanAfterConflict = makeBasePlan({
      version: 4,
      revision: 9,
      pending_rsvp_changes: legacyPlanWithoutRevision.pending_rsvp_changes,
      pending_cold_wave_proposal: serverConflictProposal,
    })

    let conflictOccurred = false
    localStorage.setItem('shaadi_active_plan_id', legacyPlanWithoutRevision.plan_id)

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url.endsWith('/health')) return jsonResponse({ status: 'ok' })
      if (url.endsWith(`/seating/plans/${legacyPlanWithoutRevision.plan_id}`)) {
        return jsonResponse(
          conflictOccurred ? serverPlanAfterConflict : legacyPlanWithoutRevision,
        )
      }
      if (url.endsWith('/venues/validate')) {
        return jsonResponse(VALIDATION_METRICS)
      }
      if (
        url.endsWith(
          `/seating/plans/${legacyPlanWithoutRevision.plan_id}/cold-wave/proposal`,
        )
      ) {
        return conflictOccurred
          ? jsonResponse(serverConflictProposal)
          : jsonResponse({ detail: 'No pending proposal' }, 404)
      }
      if (url.includes(`/seating/plans/${legacyPlanWithoutRevision.plan_id}/rsvp`)) {
        conflictOccurred = true
        return jsonResponse(
          {
            detail:
              'Conflict: pending Cold Wave proposal cwp-server-409 must be approved or rejected before staging RSVP changes.',
          },
          409,
        )
      }
      return jsonResponse({ detail: 'Unhandled' }, 404)
    })

    render(<App />)
    await openRsvpPage()

    // Missing revision must display r— (never fabricate r1)
    expect(screen.getByTestId('rsvp-plan-status-badge')).toHaveTextContent(
      'Current Plan: plan-rsvp-cw · v4 · r—',
    )
    expect(screen.getByText(/Mausi Kavita/)).toBeInTheDocument()

    // Attempt staging when another tab/session already created a pending Cold Wave proposal -> HTTP 409
    fireEvent.change(
      screen.getByPlaceholderText('Add single late RSVP guest name'),
      { target: { value: 'Blocked Guest' } },
    )
    fireEvent.click(screen.getByRole('button', { name: 'Stage +Add' }))

    // Conflict sync pulls latest server revision (r9) and proposal (cwp-server-409),
    // displays conflict notice, preserves Mausi Kavita, and locks controls
    await waitFor(() => {
      expect(screen.getByTestId('rsvp-pending-cold-wave-notice')).toBeInTheDocument()
    })
    expect(screen.getByTestId('rsvp-plan-status-badge')).toHaveTextContent(
      'Current Plan: plan-rsvp-cw · v4 · r9',
    )
    expect(screen.getByTestId('rsvp-error-notice')).toHaveTextContent(
      /Pending Cold Wave proposal cwp-server-409/i,
    )
    expect(screen.getByText(/Mausi Kavita/)).toBeInTheDocument()
    expect(
      screen.getByRole('button', {
        name: /Reoptimize Plan \(Minimize Guest Movement\)/i,
      }),
    ).toBeDisabled()
  })

  it('6. preserves staged RSVP data on HTTP 409 reoptimize conflict and rejects stale async RSVP responses after plan switch', async () => {
    const planA = makeBasePlan({
      plan_id: 'plan-a-stale',
      version: 1,
      revision: 1,
      pending_rsvp_changes: {
        add_guests: [makeGuest({ guest_id: 'G_A', name: 'Guest Plan A' })],
        cancel_guest_ids: [],
        update_guests: [],
      },
    })
    const planB = makeBasePlan({
      plan_id: 'plan-b-target',
      version: 7,
      revision: 12,
      pending_rsvp_changes: {
        add_guests: [makeGuest({ guest_id: 'G_B', name: 'Guest Plan B' })],
        cancel_guest_ids: [],
        update_guests: [],
      },
    })
    const serverProposalOnA = makeProposal({
      proposal_id: 'cwp-reopt-409',
      plan_id: planA.plan_id,
      base_version: 1,
      base_revision: 1,
    })

    let resolveLateRsvp: ((res: Response) => void) | null = null
    let reoptConflictTriggered = false

    localStorage.setItem('shaadi_active_plan_id', planA.plan_id)

    vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url.endsWith('/health')) return Promise.resolve(jsonResponse({ status: 'ok' }))
      if (url.endsWith(`/seating/plans/${planA.plan_id}`)) {
        return Promise.resolve(
          jsonResponse(
            reoptConflictTriggered
              ? {
                  ...planA,
                  revision: 2,
                  pending_cold_wave_proposal: serverProposalOnA,
                }
              : planA,
          ),
        )
      }
      if (url.endsWith(`/seating/plans/${planB.plan_id}`)) {
        return Promise.resolve(jsonResponse(planB))
      }
      if (url.endsWith('/venues/validate')) {
        return Promise.resolve(jsonResponse(VALIDATION_METRICS))
      }
      if (url.endsWith(`/seating/plans/${planA.plan_id}/cold-wave/proposal`)) {
        return Promise.resolve(
          reoptConflictTriggered
            ? jsonResponse(serverProposalOnA)
            : jsonResponse({ detail: 'None pending' }, 404),
        )
      }
      if (url.endsWith(`/seating/plans/${planB.plan_id}/cold-wave/proposal`)) {
        return Promise.resolve(jsonResponse({ detail: 'None pending' }, 404))
      }
      if (url.endsWith(`/seating/plans/${planA.plan_id}/reoptimize`)) {
        reoptConflictTriggered = true
        return Promise.resolve(
          jsonResponse(
            {
              detail:
                'Conflict: pending Cold Wave proposal cwp-reopt-409 requires review before reoptimization.',
            },
            409,
          ),
        )
      }
      if (url.includes(`/seating/plans/${planA.plan_id}/rsvp`)) {
        return new Promise<Response>((resolve) => {
          resolveLateRsvp = resolve
        })
      }
      return Promise.resolve(jsonResponse({ detail: 'Unhandled' }, 404))
    })

    function Harness() {
      const { plan, loadPlanById } = useSeating()
      const [switched, setSwitched] = useState(false)
      return (
        <div>
          <button
            type="button"
            onClick={async () => {
              await loadPlanById(planB.plan_id)
              setSwitched(true)
            }}
          >
            Switch To Plan B
          </button>
          <span data-testid="harness-plan-state">
            {plan?.plan_id ?? 'none'}-r{plan?.revision ?? 'x'}-{String(switched)}
          </span>
          <RsvpReoptimizationPage />
        </div>
      )
    }

    render(
      <SeatingProvider>
        <Harness />
      </SeatingProvider>,
    )

    // Part A: Start in-flight RSVP staging on Plan A, switch to Plan B before it resolves,
    // and confirm Plan A's late response does not overwrite Plan B's staged RSVPs or revision
    await waitFor(() => {
      expect(screen.getByTestId('rsvp-plan-status-badge')).toHaveTextContent(
        'Current Plan: plan-a-stale · v1 · r1',
      )
    })

    fireEvent.change(
      screen.getByPlaceholderText('Add single late RSVP guest name'),
      { target: { value: 'Slow Guest A' } },
    )
    fireEvent.click(screen.getByRole('button', { name: 'Stage +Add' }))

    await waitFor(() => {
      expect(resolveLateRsvp).not.toBeNull()
    })

    fireEvent.click(screen.getByRole('button', { name: 'Switch To Plan B' }))
    await waitFor(() => {
      expect(screen.getByTestId('harness-plan-state')).toHaveTextContent(
        'plan-b-target-r12-true',
      )
    })

    // Resolve Plan A's stale stage response late
    resolveLateRsvp!(
      jsonResponse({
        plan_id: planA.plan_id,
        current_version: 1,
        current_revision: 99,
        staged_changes: {
          add_guests: [makeGuest({ guest_id: 'G_STALE', name: 'Slow Guest A' })],
          cancel_guest_ids: [],
          update_guests: [],
        },
        projected_active_guests: 7,
        added_count: 1,
        cancelled_count: 0,
        updated_count: 0,
      } satisfies RsvpStageResponse),
    )

    // Plan B remains untouched
    await waitFor(() => {
      expect(screen.getByTestId('rsvp-plan-status-badge')).toHaveTextContent(
        'Current Plan: plan-b-target · v7 · r12',
      )
    })
    expect(screen.getByText(/Guest Plan B/)).toBeInTheDocument()
    expect(screen.queryByText(/Slow Guest A/)).not.toBeInTheDocument()

    // Part B: Switch back to Plan A and verify HTTP 409 on Reoptimize retains Guest Plan A
    // and syncs the server-side Cold Wave proposal lock
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url.endsWith('/health')) return jsonResponse({ status: 'ok' })
      if (url.endsWith(`/seating/plans/${planA.plan_id}`)) {
        return jsonResponse(
          reoptConflictTriggered
            ? {
                ...planA,
                revision: 2,
                pending_cold_wave_proposal: serverProposalOnA,
              }
            : planA,
        )
      }
      if (url.endsWith('/venues/validate')) {
        return jsonResponse(VALIDATION_METRICS)
      }
      if (url.endsWith(`/seating/plans/${planA.plan_id}/cold-wave/proposal`)) {
        return reoptConflictTriggered
          ? jsonResponse(serverProposalOnA)
          : jsonResponse({ detail: 'None pending' }, 404)
      }
      if (url.endsWith(`/seating/plans/${planA.plan_id}/reoptimize`)) {
        reoptConflictTriggered = true
        return jsonResponse(
          {
            detail:
              'Conflict: pending Cold Wave proposal cwp-reopt-409 requires review before reoptimization.',
          },
          409,
        )
      }
      return jsonResponse({ detail: 'Unhandled' }, 404)
    })

    // Trigger clean plan load for Plan A via localStorage + fresh App render
    cleanup()
    localStorage.setItem('shaadi_active_plan_id', planA.plan_id)
    render(<App />)
    await openRsvpPage()

    fireEvent.click(
      screen.getByRole('button', {
        name: /Reoptimize Plan \(Minimize Guest Movement\)/i,
      }),
    )

    await waitFor(() => {
      expect(screen.getByTestId('rsvp-pending-cold-wave-notice')).toBeInTheDocument()
    })
    expect(screen.getByTestId('rsvp-plan-status-badge')).toHaveTextContent(
      'Current Plan: plan-a-stale · v1 · r2',
    )
    expect(screen.getByTestId('rsvp-error-notice')).toHaveTextContent(
      /cwp-reopt-409/i,
    )
    expect(screen.getByText(/Guest Plan A/)).toBeInTheDocument()
  })

  it('7. appends Demo Burst without discarding prior staged additions/cancellations/updates or metadata, allocates unique IDs on repeat, and preserves queue on failed requests', async () => {
    const existingStaged: RsvpChangeRequest = {
      add_guests: [
        makeGuest({
          guest_id: 'LATE-01',
          name: 'Vip Nani Pushpa',
          elderly: true,
          wheelchair_required: true,
          vip: true,
          family_group_id: 'fam_vip_late',
          companion_group_id: 'comp_late_suite',
          comfort_requirement: 'REQUIRES_WARM',
        }),
      ],
      cancel_guest_ids: ['G3'],
      update_guests: [
        {
          guest_id: 'G4',
          comfort_requirement: 'COLD_SENSITIVE',
          companion_group_id: 'comp_g4',
        },
      ],
    }

    let currentPlan = makeBasePlan({
      version: 2,
      revision: 3,
      pending_rsvp_changes: existingStaged,
    })

    const rsvpPayloads: RsvpChangeRequest[] = []
    let failNextRsvp = false

    localStorage.setItem('shaadi_active_plan_id', currentPlan.plan_id)
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url.endsWith('/health')) return jsonResponse({ status: 'ok' })
      if (url.endsWith(`/seating/plans/${currentPlan.plan_id}`)) {
        return jsonResponse(currentPlan)
      }
      if (url.endsWith('/venues/validate')) {
        return jsonResponse(VALIDATION_METRICS)
      }
      if (url.endsWith(`/seating/plans/${currentPlan.plan_id}/cold-wave/proposal`)) {
        return jsonResponse({ detail: 'None pending' }, 404)
      }
      if (url.includes(`/seating/plans/${currentPlan.plan_id}/rsvp`)) {
        if (failNextRsvp) {
          return jsonResponse({ detail: 'Temporary RSVP store failure' }, 500)
        }
        const body = JSON.parse(String(init?.body ?? '{}')) as RsvpChangeRequest
        rsvpPayloads.push(body)
        currentPlan = {
          ...currentPlan,
          revision: (currentPlan.revision ?? 3) + 1,
          pending_rsvp_changes: body,
        }
        return jsonResponse({
          plan_id: currentPlan.plan_id,
          current_version: currentPlan.version,
          current_revision: currentPlan.revision ?? 4,
          staged_changes: body,
          projected_active_guests:
            currentPlan.active_guests.length +
            body.add_guests.length -
            body.cancel_guest_ids.length,
          added_count: body.add_guests.length,
          cancelled_count: body.cancel_guest_ids.length,
          updated_count: body.update_guests.length,
        } satisfies RsvpStageResponse)
      }
      return jsonResponse({ detail: 'Unhandled' }, 404)
    })

    render(<App />)
    await openRsvpPage()

    expect(screen.getByText(/\+1 Added · -1 Cancelled · 1 Updated/)).toBeInTheDocument()

    // First Demo Burst click: skips colliding LATE-01 ID, skips already cancelled G3 & updated G4,
    // preserves Vip Nani Pushpa metadata, G3 cancel, and G4 update, and leaves >=1 continuing guest
    fireEvent.change(screen.getByLabelText('Demo burst comfort requirement'), {
      target: { value: 'PREFERS_SHELTERED' },
    })
    fireEvent.click(
      screen.getByRole('button', { name: /Stage Demo RSVP Burst/i }),
    )

    await waitFor(() => expect(rsvpPayloads).toHaveLength(1))
    const firstMerged = rsvpPayloads[0]

    // Preserved original staged guest + 10 newly generated LATE-02..LATE-11
    expect(firstMerged.add_guests).toHaveLength(11)
    expect(firstMerged.add_guests[0]).toMatchObject({
      guest_id: 'LATE-01',
      name: 'Vip Nani Pushpa',
      elderly: true,
      wheelchair_required: true,
      vip: true,
      family_group_id: 'fam_vip_late',
      companion_group_id: 'comp_late_suite',
      comfort_requirement: 'REQUIRES_WARM',
    })
    expect(firstMerged.add_guests.slice(1).map((g) => g.guest_id)).toEqual([
      'LATE-02',
      'LATE-03',
      'LATE-04',
      'LATE-05',
      'LATE-06',
      'LATE-07',
      'LATE-08',
      'LATE-09',
      'LATE-10',
      'LATE-11',
    ])
    expect(
      firstMerged.add_guests
        .slice(1)
        .every((g) => g.comfort_requirement === 'PREFERS_SHELTERED'),
    ).toBe(true)

    // Original cancel G3 & update G4 both intact; active guest G4 was NOT cancelled, and >= 1 active guest stayed uncancelled
    expect(firstMerged.update_guests).toEqual(existingStaged.update_guests)
    expect(firstMerged.cancel_guest_ids).toContain('G3')
    expect(firstMerged.cancel_guest_ids).not.toContain('G4')
    expect(firstMerged.cancel_guest_ids.length).toBeLessThan(
      currentPlan.active_guests.length,
    )

    // Failed second Demo Burst request preserves the existing staged queue and shows inline error
    failNextRsvp = true
    fireEvent.click(
      screen.getByRole('button', { name: /Stage Demo RSVP Burst/i }),
    )
    await waitFor(() => {
      expect(screen.getByTestId('rsvp-error-notice')).toHaveTextContent(
        /Temporary RSVP store failure/i,
      )
    })
    expect(screen.getByText(/Vip Nani Pushpa \(REQUIRES_WARM\)/)).toBeInTheDocument()
    expect(screen.getByText(/\+11 Added · -5 Cancelled · 1 Updated/)).toBeInTheDocument()

    // Succeeding on retry appends LATE-12..LATE-21 without touching LATE-01..LATE-11
    failNextRsvp = false
    fireEvent.click(
      screen.getByRole('button', { name: /Stage Demo RSVP Burst/i }),
    )
    await waitFor(() => expect(rsvpPayloads).toHaveLength(2))
    expect(rsvpPayloads[1].add_guests).toHaveLength(21)
    expect(rsvpPayloads[1].add_guests[0].guest_id).toBe('LATE-01')
    expect(rsvpPayloads[1].add_guests[11].guest_id).toBe('LATE-12')
    expect(rsvpPayloads[1].add_guests[20].guest_id).toBe('LATE-21')
  })
})
