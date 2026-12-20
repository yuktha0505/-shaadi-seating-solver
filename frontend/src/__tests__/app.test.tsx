import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  ApiError,
  extractErrorMessage,
  resolveBackendUrl,
} from '../api/client'
import App from '../App'
import { SpatialSeatingGrid } from '../components/SpatialSeatingGrid'
import { Layout } from '../components/Layout'
import { OperationalStateBadge } from '../components/ZoneBadge'
import { DashboardPage } from '../pages/DashboardPage'
import {
  computeBaselineComparison,
  mergeRsvpChanges,
} from '../context/SeatingContext'
import type {
  ColdWaveProposal,
  Guest,
  StoredSeatingPlan,
  Venue,
  VenueValidateResponse,
} from '../types/api'
import {
  compareColdWaveProposal,
  compareProposalGuestMovements,
  NEUTRAL_COLD_WAVE_MOVE_REASON,
} from '../utils/coldWaveProposal'
import { resolveVenueZones } from '../utils/physicalZones'
import { SeatingProvider, useSeating } from '../context/SeatingContext'

const SAMPLE_VENUE: Venue = {
  venue_id: 'venue-winter-1',
  name: 'Royal Winter Mandap',
  default_max_wheelchairs_per_accessible_table: 2,
  tables: [
    {
      table_id: 'T1',
      label: 'Mandap Heater 1',
      capacity: 6,
      zone: 'warm_heated',
      wheelchair_accessible: true,
      max_wheelchairs: 2,
      has_heating_shelter: true,
      draught_exposed: false,
    },
    {
      table_id: 'T2',
      label: 'Garden Breeze',
      capacity: 6,
      zone: 'cold_draught',
      wheelchair_accessible: false,
      max_wheelchairs: 0,
      has_heating_shelter: false,
      draught_exposed: true,
    },
  ],
}

const SAMPLE_GUESTS: Guest[] = [
  {
    guest_id: 'G1',
    name: 'Dadi Kamla',
    elderly: true,
    wheelchair_required: true,
    family_group_id: 'fam_kapoor',
    incompatible_guest_ids: [],
    vip: true,
    preferences: {
      preferred_zones: ['warm_heated'],
      prefer_warm_seating: true,
      prefer_quiet_zone: true,
      prefer_with_family: true,
      pinned_table_id: null,
    },
  },
  {
    guest_id: 'G2',
    name: 'Aarav Kapoor',
    elderly: false,
    wheelchair_required: false,
    family_group_id: 'fam_kapoor',
    incompatible_guest_ids: [],
    vip: false,
    preferences: {
      preferred_zones: [],
      prefer_warm_seating: false,
      prefer_quiet_zone: false,
      prefer_with_family: true,
      pinned_table_id: null,
    },
  },
]

const SAMPLE_PLAN: StoredSeatingPlan = {
  plan_id: 'plan-test1234',
  version: 1,
  venue: SAMPLE_VENUE,
  active_guests: SAMPLE_GUESTS,
  assignments: [
    {
      guest_id: 'G1',
      guest_name: 'Dadi Kamla',
      table_id: 'T1',
      table_label: 'Mandap Heater 1',
      zone: 'warm_heated',
      rationale: ['Wheelchair accessible', 'Warm heated zone for elderly'],
    },
    {
      guest_id: 'G2',
      guest_name: 'Aarav Kapoor',
      table_id: 'T1',
      table_label: 'Mandap Heater 1',
      zone: 'warm_heated',
      rationale: ['Grouped with fam_kapoor'],
    },
  ],
  table_summaries: [
    {
      table_id: 'T1',
      label: 'Mandap Heater 1',
      zone: 'warm_heated',
      capacity: 6,
      assigned_count: 2,
      wheelchair_count: 1,
      max_wheelchairs: 2,
      elderly_count: 1,
      vip_count: 1,
      guest_ids: ['G1', 'G2'],
    },
    {
      table_id: 'T2',
      label: 'Garden Breeze',
      zone: 'cold_draught',
      capacity: 6,
      assigned_count: 0,
      wheelchair_count: 0,
      max_wheelchairs: 0,
      elderly_count: 0,
      vip_count: 0,
      guest_ids: [],
    },
  ],
  validation_report: {
    status: 'VALID',
    is_hard_valid: true,
    hard_violation_count: 0,
    soft_violation_count: 0,
    hard_violations: [],
    preference_violations: [],
    total_guests_checked: 2,
    total_tables_used: 1,
  },
  pending_rsvp_changes: null,
  created_at: '2026-12-17T08:00:00Z',
  updated_at: '2026-12-17T08:00:00Z',
}

const SAMPLE_VENUE_VALIDATE: VenueValidateResponse = {
  valid: true,
  metrics: {
    venue_id: 'venue-winter-1',
    table_count: 2,
    total_capacity: 12,
    accessible_table_count: 1,
    accessible_wheelchair_slots: 2,
    warm_sheltered_seats: 6,
    cold_draught_seats: 6,
    vip_stage_seats: 0,
  },
  warnings: [],
  errors: [],
}

describe('API client helpers & movement baseline math', () => {
  it('extracts readable errors from FastAPI validation payloads', () => {
    expect(
      extractErrorMessage(
        { detail: [{ loc: ['body', 'guests'], msg: 'duplicate guest_id' }] },
        'fallback',
      ),
    ).toBe('body.guests: duplicate guest_id')

    expect(
      extractErrorMessage(
        { detail: { message: 'Infeasible', errors: ['Too many wheelchairs'] } },
        'fallback',
      ),
    ).toBe('Infeasible — Too many wheelchairs')

    const err = new ApiError('Conflict', { status: 409 })
    expect(err.isConflict).toBe(true)
    expect(resolveBackendUrl('/api/v1/test')).toMatch(/\/api\/v1\/test$/)
  })

  it('merges staged RSVP changes accurately across add, edit, cancel', () => {
    const first = mergeRsvpChanges(null, {
      add_guests: [SAMPLE_GUESTS[0]],
      cancel_guest_ids: ['G9'],
    })
    const second = mergeRsvpChanges(first, {
      cancel_guest_ids: ['G1'],
      update_guests: [{ guest_id: 'G2', vip: true }],
    })
    // Cancelling a newly staged guest removes it from add_guests rather than cancelling an existing ID
    expect(second.add_guests).toHaveLength(0)
    expect(second.cancel_guest_ids).toEqual(['G9'])
    expect(second.update_guests).toHaveLength(1)
  })

  it('computes authentic movement reduction percentage from real solver outputs', () => {
    const cmp = computeBaselineComparison({
      previousAssignments: [
        {
          guest_id: 'G1',
          guest_name: 'A',
          table_id: 'T1',
          zone: 'warm_heated',
          rationale: [],
        },
        {
          guest_id: 'G2',
          guest_name: 'B',
          table_id: 'T1',
          zone: 'warm_heated',
          rationale: [],
        },
        {
          guest_id: 'G3',
          guest_name: 'C',
          table_id: 'T2',
          zone: 'cold_draught',
          rationale: [],
        },
      ],
      newActiveGuests: [
        SAMPLE_GUESTS[0],
        SAMPLE_GUESTS[1],
        { ...SAMPLE_GUESTS[1], guest_id: 'G3', name: 'C' },
      ],
      fullOptAssignments: [
        {
          guest_id: 'G1',
          guest_name: 'A',
          table_id: 'T2',
          zone: 'cold_draught',
          rationale: [],
        },
        {
          guest_id: 'G2',
          guest_name: 'B',
          table_id: 'T2',
          zone: 'cold_draught',
          rationale: [],
        },
        {
          guest_id: 'G3',
          guest_name: 'C',
          table_id: 'T1',
          zone: 'warm_heated',
          rationale: [],
        },
      ],
      fullSolveDurationMs: 42,
      fullSolverStatus: 'OPTIMAL',
      minimalMoved: 1,
      minimalTablesAffected: 2,
    })

    expect(cmp.fullMoved).toBe(3)
    expect(cmp.guestsMovedSaved).toBe(2)
    expect(cmp.reductionPercent).toBe(66.7)
  })
})

describe('Organizer UI Pages', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('loads sample event, creates plan, inspects table chart, and flags infeasible results accurately', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      if (url.endsWith('/health')) {
        return new Response(
          JSON.stringify({
            status: 'ok',
            app_name: 'Shaadi Seating Solver',
            version: '0.1.0',
            ortools_version: '9.15',
            storage_backend: 'memory',
          }),
          { status: 200 },
        )
      }
      if (url.endsWith('/api/v1/demo/sample-event')) {
        return new Response(
          JSON.stringify({
            venue: SAMPLE_VENUE,
            guests: SAMPLE_GUESTS,
            time_limit_seconds: 10,
            num_workers: 4,
          }),
          { status: 200 },
        )
      }
      if (url.endsWith('/api/v1/venues/validate')) {
        return new Response(JSON.stringify(SAMPLE_VENUE_VALIDATE), {
          status: 200,
        })
      }
      if (url.endsWith('/api/v1/seating/optimize')) {
        return new Response(
          JSON.stringify({
            venue_id: SAMPLE_VENUE.venue_id,
            solver_status: 'OPTIMAL',
            validation_status: 'VALID',
            objective_value: 0,
            solve_duration_ms: 14,
            plan: {
              venue_id: SAMPLE_VENUE.venue_id,
              assignments: SAMPLE_PLAN.assignments,
              table_summaries: SAMPLE_PLAN.table_summaries,
            },
            validation_report: SAMPLE_PLAN.validation_report,
            preference_violations: [],
            diagnostics: [],
          }),
          { status: 200 },
        )
      }
      if (url.endsWith('/api/v1/seating/plans')) {
        return new Response(JSON.stringify(SAMPLE_PLAN), { status: 201 })
      }
      return new Response('Not found', { status: 404 })
    })

    render(<App />)

    await waitFor(() => {
      expect(screen.getByText(/Solver API Online/i)).toBeInTheDocument()
    })

    fireEvent.click(
      screen.getByRole('button', { name: /Load & Optimize Sample Wedding/i }),
    )

    await waitFor(() => {
      expect(
        screen.getByRole('heading', { name: 'Royal Winter Mandap' }),
      ).toBeInTheDocument()
      expect(localStorage.getItem('shaadi_active_plan_id')).toBe(
        'plan-test1234',
      )
    })

    // Navigate to Interactive Seating Chart and inspect T1
    fireEvent.click(screen.getByRole('button', { name: 'View Seating Chart' }))
    await waitFor(() => {
      expect(
        screen.getByText(/Illustrative Seating Layout/i),
      ).toBeInTheDocument()
    })

    fireEvent.click(screen.getByText('Mandap Heater 1').closest('button')!)
    await waitFor(() => {
      expect(screen.getByText('Table Inspector')).toBeInTheDocument()
      expect(
        screen.getByText(/Warm heated zone for elderly/i),
      ).toBeInTheDocument()
    })

    expect(fetchMock).toHaveBeenCalled()
  })

  it('displays explicit error state when optimizer returns INFEASIBLE', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      if (url.endsWith('/health')) {
        return new Response(
          JSON.stringify({
            status: 'ok',
            app_name: 'Shaadi Seating Solver',
            version: '0.1.0',
            ortools_version: '9.15',
            storage_backend: 'memory',
          }),
          { status: 200 },
        )
      }
      if (url.endsWith('/api/v1/demo/sample-event')) {
        return new Response(
          JSON.stringify({
            venue: SAMPLE_VENUE,
            guests: SAMPLE_GUESTS,
            time_limit_seconds: 10,
            num_workers: 4,
          }),
          { status: 200 },
        )
      }
      if (url.endsWith('/api/v1/venues/validate')) {
        return new Response(JSON.stringify(SAMPLE_VENUE_VALIDATE), {
          status: 200,
        })
      }
      if (url.endsWith('/api/v1/seating/optimize')) {
        return new Response(
          JSON.stringify({
            venue_id: SAMPLE_VENUE.venue_id,
            solver_status: 'INFEASIBLE',
            validation_status: 'INFEASIBLE',
            objective_value: null,
            solve_duration_ms: 8,
            plan: null,
            validation_report: {
              status: 'INFEASIBLE',
              is_hard_valid: false,
              hard_violation_count: 1,
              soft_violation_count: 0,
              hard_violations: [
                {
                  code: 'NO_SOLUTION',
                  message: 'Wheelchair slots exceeded',
                  guest_ids: ['G1'],
                  table_id: null,
                },
              ],
              preference_violations: [],
              total_guests_checked: 2,
              total_tables_used: 0,
            },
            preference_violations: [],
            diagnostics: ['Wheelchair demand exceeds accessible slots'],
          }),
          { status: 200 },
        )
      }
      return new Response('Not found', { status: 404 })
    })

    render(<App />)

    fireEvent.click(
      screen.getByRole('button', { name: /Load Sample Event as Editable Draft/i }),
    )
    await waitFor(() => {
      expect(
        screen.getByRole('heading', { name: 'Royal Winter Mandap' }),
      ).toBeInTheDocument()
    })

    fireEvent.click(screen.getByRole('button', { name: /Generate Seating/i }))

    await waitFor(() => {
      expect(
        screen.getByText(/Seating could not be finalized \(INFEASIBLE\)/i),
      ).toBeInTheDocument()
    })

    fireEvent.click(screen.getByRole('button', { name: /Optimization Results/i }))
    await waitFor(() => {
      expect(
        screen.getByText(/Seating Requirements Could Not Be Satisfied/i),
      ).toBeInTheDocument()
      expect(screen.getByText('FAILED')).toBeInTheDocument()
    })
  })

  it('exercises Venue Config, Guest Management, Flagship RSVP Reoptimization, and Export workflows', async () => {
    localStorage.setItem('shaadi_active_plan_id', 'plan-test1234')
    const urlCreateSpy = vi.fn(() => 'blob:test-export')
    const urlRevokeSpy = vi.fn()
    vi.stubGlobal('URL', {
      ...URL,
      createObjectURL: urlCreateSpy,
      revokeObjectURL: urlRevokeSpy,
    })

    const v2Plan: StoredSeatingPlan = {
      ...SAMPLE_PLAN,
      version: 2,
      active_guests: [
        SAMPLE_GUESTS[0],
        {
          ...SAMPLE_GUESTS[1],
          guest_id: 'LATE-01',
          name: 'Nani Kusum Verma',
        },
      ],
      assignments: [
        SAMPLE_PLAN.assignments[0],
        {
          guest_id: 'LATE-01',
          guest_name: 'Nani Kusum Verma',
          table_id: 'T2',
          table_label: 'Garden Breeze',
          zone: 'cold_draught',
          rationale: ['Seated in available seat'],
        },
      ],
    }

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      if (url.endsWith('/health')) {
        return new Response(
          JSON.stringify({
            status: 'ok',
            app_name: 'Shaadi Seating Solver',
            version: '0.2.0',
            ortools_version: '9.15',
            storage_backend: 'memory',
          }),
          { status: 200 },
        )
      }
      if (url.endsWith('/api/v1/seating/plans/plan-test1234')) {
        return new Response(JSON.stringify(SAMPLE_PLAN), { status: 200 })
      }
      if (url.endsWith('/api/v1/venues/validate')) {
        return new Response(JSON.stringify(SAMPLE_VENUE_VALIDATE), {
          status: 200,
        })
      }
      if (url.endsWith('/api/v1/seating/plans/plan-test1234/rsvp')) {
        return new Response(
          JSON.stringify({
            plan_id: 'plan-test1234',
            current_version: 1,
            staged_changes: {
              add_guests: [
                { ...SAMPLE_GUESTS[1], guest_id: 'LATE-01', name: 'Nani Kusum Verma' },
              ],
              cancel_guest_ids: ['G2'],
              update_guests: [],
            },
            projected_active_guests: 2,
            added_count: 1,
            cancelled_count: 1,
            updated_count: 0,
          }),
          { status: 200 },
        )
      }
      if (url.endsWith('/api/v1/seating/plans/plan-test1234/reoptimize')) {
        return new Response(
          JSON.stringify({
            plan_id: 'plan-test1234',
            previous_version: 1,
            new_version: 2,
            solver_status: 'OPTIMAL',
            validation_status: 'VALID',
            objective_value: 0,
            solve_duration_ms: 11,
            plan: v2Plan,
            movement_report: {
              active_guests_before: 2,
              active_guests_after: 2,
              added_count: 1,
              cancelled_count: 1,
              updated_count: 0,
              existing_guests_moved: 0,
              tables_affected_count: 2,
              affected_table_ids: ['T1', 'T2'],
              guest_movements: [
                {
                  guest_id: 'G1',
                  guest_name: 'Dadi Kamla',
                  previous_table_id: 'T1',
                  new_table_id: 'T1',
                  is_newly_added: false,
                  is_cancelled: false,
                  moved: false,
                  reason: 'Preserved existing assignment',
                },
                {
                  guest_id: 'G2',
                  guest_name: 'Aarav Kapoor',
                  previous_table_id: 'T1',
                  new_table_id: null,
                  is_newly_added: false,
                  is_cancelled: true,
                  moved: false,
                  reason: 'RSVP cancelled',
                },
                {
                  guest_id: 'LATE-01',
                  guest_name: 'Nani Kusum Verma',
                  previous_table_id: null,
                  new_table_id: 'T2',
                  is_newly_added: true,
                  is_cancelled: false,
                  moved: true,
                  reason: 'Newly added guest assigned',
                },
              ],
            },
            validation_report: v2Plan.validation_report,
            preference_violations: [],
            diagnostics: [],
            previous_plan_preserved: false,
          }),
          { status: 200 },
        )
      }
      if (url.endsWith('/api/v1/seating/optimize')) {
        return new Response(
          JSON.stringify({
            venue_id: SAMPLE_VENUE.venue_id,
            solver_status: 'OPTIMAL',
            validation_status: 'VALID',
            objective_value: 0,
            solve_duration_ms: 19,
            plan: {
              venue_id: SAMPLE_VENUE.venue_id,
              assignments: [
                {
                  guest_id: 'G1',
                  guest_name: 'Dadi Kamla',
                  table_id: 'T2',
                  zone: 'cold_draught',
                  rationale: [],
                },
                {
                  guest_id: 'LATE-01',
                  guest_name: 'Nani Kusum Verma',
                  table_id: 'T1',
                  zone: 'warm_heated',
                  rationale: [],
                },
              ],
              table_summaries: v2Plan.table_summaries,
            },
            validation_report: v2Plan.validation_report,
            preference_violations: [],
            diagnostics: [],
          }),
          { status: 200 },
        )
      }
      if (url.endsWith('/api/v1/seating/plans/plan-test1234/export')) {
        return new Response(
          JSON.stringify({
            plan_id: 'plan-test1234',
            version: 2,
            format: 'csv',
            s3_bucket: 'local-memory-bucket',
            s3_key: 'exports/plan-test1234/v2/seating.csv',
            byte_size: 256,
            presigned_url:
              '/api/v1/seating/plans/plan-test1234/exports/download?s3_key=exports/plan-test1234/v2/seating.csv&mode=stream',
            expires_in_seconds: 900,
          }),
          { status: 200 },
        )
      }
      if (url.includes('/exports/download')) {
        return new Response('guest_id,table_id\nG1,T1\n', { status: 200 })
      }
      return new Response('Not found', { status: 404 })
    })

    render(<App />)

    // Restored automatically via localStorage
    await waitFor(() => {
      expect(
        screen.getByRole('heading', { name: 'Royal Winter Mandap' }),
      ).toBeInTheDocument()
    })

    // Page 2: Venue & Tables
    fireEvent.click(screen.getByRole('button', { name: /Venue & Tables/i }))
    await waitFor(() => {
      expect(screen.getByText('Mandap Heater 1')).toBeInTheDocument()
      expect(screen.getByText('Garden Breeze')).toBeInTheDocument()
    })

    // Page 3: Guest Management
    fireEvent.click(screen.getByRole('button', { name: /Guest Management/i }))
    await waitFor(() => {
      expect(screen.getByText('Dadi Kamla')).toBeInTheDocument()
      expect(screen.getByText('Aarav Kapoor')).toBeInTheDocument()
    })

    // Page 6: Flagship RSVP Reoptimization
    fireEvent.click(screen.getByRole('button', { name: /RSVP Reoptimization/i }))
    await waitFor(() => {
      expect(
        screen.getByRole('button', {
          name: /Reoptimize Plan \(Minimize Guest Movement\)/i,
        }),
      ).toBeInTheDocument()
    })

    fireEvent.click(
      screen.getByRole('button', {
        name: /Stage Demo RSVP Burst \(\+10 New Guests, -5 Cancellations\)/i,
      }),
    )
    await waitFor(() => {
      expect(screen.getByText(/RSVP changes staged/i)).toBeInTheDocument()
    })

    fireEvent.click(
      screen.getByRole('button', {
        name: /Reoptimize Plan \(Minimize Guest Movement\)/i,
      }),
    )
    await waitFor(() => {
      expect(
        screen.getByText(/Before \/ After Reoptimization Comparison \(v1 → v2\)/i),
      ).toBeInTheDocument()
      expect(screen.getByText('100%')).toBeInTheDocument()
      expect(screen.getByText(/Preserved existing assignment/i)).toBeInTheDocument()
    })

    // Page 7: Export Plan
    fireEvent.click(screen.getByRole('button', { name: /Export Plan/i }))
    await waitFor(() => {
      expect(
        screen.getByRole('button', { name: /Export & Download CSV/i }),
      ).toBeInTheDocument()
    })

    fireEvent.click(
      screen.getByRole('button', { name: /Export & Download CSV/i }),
    )
    await waitFor(() => {
      expect(
        screen.getByText(/CSV Export Ready · v2 \(256 bytes\)/i),
      ).toBeInTheDocument()
    })
  })
})

const MULTI_ZONE_VENUE: Venue = {
  venue_id: 'venue-multi-zone',
  name: 'Rajputana Shamiyana Multi-Zone',
  default_max_wheelchairs_per_accessible_table: 2,
  zones: [
    {
      zone_id: 'Z_VIP',
      name: 'Stage VIP Pavilion',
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
      operational_state: 'HEATER_FAILURE',
    },
    {
      zone_id: 'Z_CENTRAL',
      name: 'Central Heated Annex',
      thermal_classification: 'warm_heated',
      operational_state: 'REDUCED_HEATING',
    },
    {
      zone_id: 'Z_NORTH',
      name: 'North Entrance Lawn',
      thermal_classification: 'cold_draught',
      operational_state: 'UNAVAILABLE',
    },
  ],
  tables: [
    {
      table_id: 'T1',
      label: 'VIP Table 1',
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
      label: 'Wing 2 Warm',
      capacity: 10,
      zone: 'warm_heated',
      zone_id: 'Z_HEATER_2',
      wheelchair_accessible: true,
      max_wheelchairs: 2,
      has_heating_shelter: true,
      draught_exposed: false,
    },
    {
      table_id: 'T3',
      label: 'Wing 3 Warm',
      capacity: 8,
      zone: 'warm_heated',
      zone_id: 'Z_HEATER_3',
      wheelchair_accessible: false,
      has_heating_shelter: true,
      draught_exposed: false,
    },
    {
      table_id: 'T4',
      label: 'Annex Reduced',
      capacity: 4,
      zone: 'warm_heated',
      zone_id: 'Z_CENTRAL',
      wheelchair_accessible: false,
      has_heating_shelter: true,
      draught_exposed: false,
    },
    {
      table_id: 'T5',
      label: 'North Unavailable',
      capacity: 12,
      zone: 'cold_draught',
      zone_id: 'Z_NORTH',
      wheelchair_accessible: false,
      has_heating_shelter: false,
      draught_exposed: true,
    },
  ],
}

describe('Phase 4 Step 3 — Physical-Zone UI Integration', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('synthesizes legacy zones immutably matching backend naming and NORMAL defaults', () => {
    const legacySnapshot = JSON.stringify(SAMPLE_VENUE)
    const resolution = resolveVenueZones(SAMPLE_VENUE)

    expect(resolution.isLegacySynthesized).toBe(true)
    expect(resolution.issues).toHaveLength(0)
    expect(resolution.unresolvedTables).toHaveLength(0)
    expect(resolution.zones).toEqual([
      {
        zone_id: 'zone_warm_heated',
        name: 'Warm Heated Area',
        thermal_classification: 'warm_heated',
        operational_state: 'NORMAL',
      },
      {
        zone_id: 'zone_cold_draught',
        name: 'Cold Draught Perimeter',
        thermal_classification: 'cold_draught',
        operational_state: 'NORMAL',
      },
    ])
    expect(resolution.zoneByTableId.get('T1')?.zone_id).toBe('zone_warm_heated')
    expect(resolution.zoneByTableId.get('T2')?.zone_id).toBe(
      'zone_cold_draught',
    )
    // Input objects remain completely unmutated
    expect(JSON.stringify(SAMPLE_VENUE)).toBe(legacySnapshot)
  })

  it('computes structural vs operational capacities distinctly without conflation', () => {
    const resolution = resolveVenueZones(MULTI_ZONE_VENUE)
    expect(resolution.capacitySummary).toEqual({
      structuralTotalCapacity: 40,
      structuralWarmCapacity: 28, // T1(6) + T2(10) + T3(8) + T4(4)
      fullyProtectiveWarmCapacity: 16, // NORMAL warm/vip: T1(6) + T2(10)
      reducedHeatingTotalCapacity: 4, // REDUCED_HEATING: T4(4)
      reducedHeatingWarmCapacity: 4,
      heaterFailureTotalCapacity: 8, // HEATER_FAILURE: T3(8)
      heaterFailureWarmCapacity: 8,
      unavailableTotalCapacity: 12, // UNAVAILABLE: T5(12)
      unavailableWarmCapacity: 0,
      operationalUsableCapacity: 28, // 40 - 12 unavailable
      unresolvedCapacity: 0,
    })
  })

  it('detects missing, duplicate, unknown, mismatched, and mixed zone references without discarding tables', () => {
    const brokenVenue: Venue = {
      venue_id: 'venue-broken',
      name: 'Broken Refs Venue',
      default_max_wheelchairs_per_accessible_table: 2,
      zones: [
        {
          zone_id: 'Z_DUP',
          name: 'First Warm',
          thermal_classification: 'warm_heated',
          operational_state: 'NORMAL',
        },
        {
          zone_id: 'Z_DUP',
          name: 'Duplicate Warm',
          thermal_classification: 'warm_heated',
          operational_state: 'HEATER_FAILURE',
        },
      ],
      tables: [
        {
          table_id: 'T_OK',
          capacity: 4,
          zone: 'warm_heated',
          zone_id: 'Z_DUP',
          wheelchair_accessible: false,
          has_heating_shelter: true,
          draught_exposed: false,
        },
        {
          table_id: 'T_MISSING',
          capacity: 4,
          zone: 'warm_heated',
          zone_id: null,
          wheelchair_accessible: false,
          has_heating_shelter: true,
          draught_exposed: false,
        },
        {
          table_id: 'T_UNKNOWN',
          capacity: 4,
          zone: 'warm_heated',
          zone_id: 'Z_NO_SUCH_ZONE',
          wheelchair_accessible: false,
          has_heating_shelter: true,
          draught_exposed: false,
        },
        {
          table_id: 'T_MISMATCH',
          capacity: 4,
          zone: 'cold_draught',
          zone_id: 'Z_DUP',
          wheelchair_accessible: false,
          has_heating_shelter: false,
          draught_exposed: true,
        },
      ],
    }

    const res = resolveVenueZones(brokenVenue)
    expect(res.zones).toHaveLength(1)
    expect(res.unresolvedTables.map((t) => t.table_id)).toEqual([
      'T_MISSING',
      'T_UNKNOWN',
      'T_MISMATCH',
    ])
    expect(res.issues.some((i) => i.includes('Duplicate zone_id'))).toBe(true)
    expect(res.issues.some((i) => i.includes('T_MISSING'))).toBe(true)
    expect(res.issues.some((i) => i.includes('Z_NO_SUCH_ZONE'))).toBe(true)
    expect(res.issues.some((i) => i.includes('T_MISMATCH'))).toBe(true)
    expect(res.capacitySummary.unresolvedCapacity).toBe(12)

    // Mixed legacy (no zones, explicit table.zone_id) keeps tables visible as unresolved
    const mixedVenue: Venue = {
      venue_id: 'venue-mixed',
      name: 'Mixed Legacy',
      default_max_wheelchairs_per_accessible_table: 2,
      tables: [
        {
          table_id: 'T_EXP',
          capacity: 6,
          zone: 'warm_heated',
          zone_id: 'Z_ORPHAN',
          wheelchair_accessible: false,
          has_heating_shelter: true,
          draught_exposed: false,
        },
      ],
    }
    const mixedRes = resolveVenueZones(mixedVenue)
    expect(mixedRes.isLegacySynthesized).toBe(false)
    expect(mixedRes.unresolvedTables).toHaveLength(1)
    expect(mixedRes.issues[0]).toContain('defines no physical zones')
  })

  it('renders all four OperationalStateBadge variants clearly', () => {
    render(
      <div>
        <OperationalStateBadge state="NORMAL" />
        <OperationalStateBadge state="REDUCED_HEATING" />
        <OperationalStateBadge state="HEATER_FAILURE" />
        <OperationalStateBadge state="UNAVAILABLE" />
      </div>,
    )
    expect(screen.getByText('Normal Operation')).toBeInTheDocument()
    expect(screen.getByText('Reduced Heating')).toBeInTheDocument()
    expect(screen.getByText('Heater Failure')).toBeInTheDocument()
    expect(screen.getByText('Unavailable')).toBeInTheDocument()
  })

  it('groups SpatialSeatingGrid by physical zone_id while preserving guests, inspector, movement highlights, and unresolved tables', () => {
    const venueWithUnresolved: Venue = {
      ...MULTI_ZONE_VENUE,
      tables: [
        ...MULTI_ZONE_VENUE.tables,
        {
          table_id: 'T_BAD',
          label: 'Orphan Table',
          capacity: 4,
          zone: 'warm_heated',
          zone_id: 'Z_MISSING',
          wheelchair_accessible: false,
          has_heating_shelter: true,
          draught_exposed: false,
        },
      ],
    }

    render(
      <SpatialSeatingGrid
        venue={venueWithUnresolved}
        guests={SAMPLE_GUESTS}
        assignments={[
          {
            guest_id: 'G1',
            guest_name: 'Dadi Kamla',
            table_id: 'T2',
            zone: 'warm_heated',
            rationale: ['Wheelchair accessible warm wing'],
          },
          {
            guest_id: 'G2',
            guest_name: 'Aarav Kapoor',
            table_id: 'T3',
            zone: 'warm_heated',
            rationale: ['Overflow wing'],
          },
        ]}
        tableSummaries={[
          {
            table_id: 'T2',
            zone: 'warm_heated',
            capacity: 10,
            assigned_count: 1,
            wheelchair_count: 1,
            max_wheelchairs: 2,
            elderly_count: 1,
            vip_count: 1,
            guest_ids: ['G1'],
          },
          {
            table_id: 'T3',
            zone: 'warm_heated',
            capacity: 8,
            assigned_count: 1,
            wheelchair_count: 0,
            max_wheelchairs: 0,
            elderly_count: 0,
            vip_count: 0,
            guest_ids: ['G2'],
          },
        ]}
        highlightChanges
        movementReport={{
          active_guests_before: 2,
          active_guests_after: 2,
          added_count: 0,
          cancelled_count: 0,
          updated_count: 0,
          existing_guests_moved: 1,
          tables_affected_count: 1,
          affected_table_ids: ['T3'],
          guest_movements: [
            {
              guest_id: 'G2',
              guest_name: 'Aarav Kapoor',
              previous_table_id: 'T2',
              new_table_id: 'T3',
              is_newly_added: false,
              is_cancelled: false,
              moved: true,
              reason: 'Balanced capacity',
            },
          ],
        }}
      />,
    )

    // Both warm zones remain distinct sections keyed by physical zone_id
    const wing2 = screen.getByTestId('physical-zone-group-Z_HEATER_2')
    const wing3 = screen.getByTestId('physical-zone-group-Z_HEATER_3')
    expect(within(wing2).getByText('Heater Canopy Wing 2')).toBeInTheDocument()
    expect(within(wing2).getByText('Normal Operation')).toBeInTheDocument()
    expect(within(wing2).getByText('T2')).toBeInTheDocument()
    expect(within(wing2).getByText('Dadi Kamla')).toBeInTheDocument()

    expect(within(wing3).getByText('Heater Canopy Wing 3')).toBeInTheDocument()
    expect(within(wing3).getAllByText('Heater Failure').length).toBeGreaterThanOrEqual(1)
    expect(within(wing3).getByText('T3')).toBeInTheDocument()
    expect(within(wing3).getByText('Aarav Kapoor')).toBeInTheDocument()
    expect(within(wing3).getByText('Affected')).toBeInTheDocument()

    // Unresolved table remains visible instead of being silently dropped
    const unresolved = screen.getByTestId('physical-zone-group-unresolved')
    expect(within(unresolved).getByText('T_BAD')).toBeInTheDocument()
    expect(within(unresolved).getByText('Unresolved Zone')).toBeInTheDocument()

    // Clicking T3 opens Table Inspector showing physical zone details + movement rationale
    fireEvent.click(within(wing3).getByText('T3'))
    expect(screen.getByText('Table Inspector')).toBeInTheDocument()
    expect(screen.getByText('Moved from T2')).toBeInTheDocument()
    expect(
      screen.getByText(/Solver rationale: Overflow wing/i),
    ).toBeInTheDocument()
  })

  it('displays physical zones, zone-specific filtering, and operational vs structural capacities across Dashboard, Venue Config, and Seating Chart', async () => {
    const multiZonePlan: StoredSeatingPlan = {
      ...SAMPLE_PLAN,
      plan_id: 'plan-multizone',
      venue: MULTI_ZONE_VENUE,
      assignments: [
        {
          guest_id: 'G1',
          guest_name: 'Dadi Kamla',
          table_id: 'T2',
          zone: 'warm_heated',
          rationale: ['Warm heated wing'],
        },
        {
          guest_id: 'G2',
          guest_name: 'Aarav Kapoor',
          table_id: 'T3',
          zone: 'warm_heated',
          rationale: ['Overflow'],
        },
      ],
      table_summaries: [
        {
          table_id: 'T2',
          zone: 'warm_heated',
          capacity: 10,
          assigned_count: 1,
          wheelchair_count: 1,
          max_wheelchairs: 2,
          elderly_count: 1,
          vip_count: 1,
          guest_ids: ['G1'],
        },
        {
          table_id: 'T3',
          zone: 'warm_heated',
          capacity: 8,
          assigned_count: 1,
          wheelchair_count: 0,
          max_wheelchairs: 0,
          elderly_count: 0,
          vip_count: 0,
          guest_ids: ['G2'],
        },
      ],
    }

    const multiZoneValidate: VenueValidateResponse = {
      valid: true,
      metrics: {
        venue_id: MULTI_ZONE_VENUE.venue_id,
        table_count: 5,
        total_capacity: 40,
        accessible_table_count: 2,
        accessible_wheelchair_slots: 4,
        warm_sheltered_seats: 28,
        cold_draught_seats: 12,
        vip_stage_seats: 6,
      },
      warnings: [],
      errors: [],
    }

    localStorage.setItem('shaadi_active_plan_id', 'plan-multizone')

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url.endsWith('/health')) {
        return new Response(
          JSON.stringify({
            status: 'ok',
            app_name: 'Shaadi Seating Solver',
            version: '1.0.0',
            ortools_version: '9.11',
            storage_backend: 'memory',
          }),
          { status: 200 },
        )
      }
      if (url.endsWith('/api/v1/seating/plans/plan-multizone')) {
        return new Response(JSON.stringify(multiZonePlan), { status: 200 })
      }
      if (url.endsWith('/api/v1/venues/validate')) {
        return new Response(JSON.stringify(multiZoneValidate), { status: 200 })
      }
      return new Response('Not found', { status: 404 })
    })

    render(<App />)

    // Dashboard displays physical zone summary and structural vs NORMAL warm capacity
    await waitFor(() => {
      expect(
        screen.getByRole('heading', { name: 'Rajputana Shamiyana Multi-Zone' }),
      ).toBeInTheDocument()
    })
    expect(screen.getByText('Physical Venue Zones (5)')).toBeInTheDocument()
    expect(
      screen.getByText(/Structural warm\/sheltered capacity: 28 seats/i),
    ).toBeInTheDocument()
    expect(screen.getByText(/NORMAL warm seats/i)).toBeInTheDocument()
    expect(
      screen.getByText(/Unavailable capacity: 12 seats/i),
    ).toBeInTheDocument()

    // Venue & Tables page shows physical zones and filters specifically by Z_HEATER_3
    fireEvent.click(screen.getByRole('button', { name: /Venue & Tables/i }))
    await waitFor(() => {
      expect(
        screen.getByText('Fully Protective Warm (NORMAL): 16 seats'),
      ).toBeInTheDocument()
    })
    expect(
      screen.getByText('Reduced-Heating Capacity: 4 seats (4 warm-base)'),
    ).toBeInTheDocument()
    expect(
      screen.getByText('Heater-Failure Capacity: 8 seats'),
    ).toBeInTheDocument()
    expect(screen.getByText('Unavailable Capacity: 12 seats')).toBeInTheDocument()

    fireEvent.click(
      screen.getByRole('button', { name: 'Heater Canopy Wing 3 (Z_HEATER_3)' }),
    )
    expect(screen.getByText('Wing 3 Warm')).toBeInTheDocument()
    expect(screen.queryByText('Wing 2 Warm')).not.toBeInTheDocument()

    // Seating Chart page reports physical zone count + non-normal zone notices
    fireEvent.click(screen.getByRole('button', { name: /Seating Chart/i }))
    await waitFor(() => {
      expect(
        screen.getByText(/across 5 tables in 5 physical zones/i),
      ).toBeInTheDocument()
    })
    expect(screen.getByText(/Non-normal zones:/i)).toBeInTheDocument()
  })
})

describe('Phase 4 Step 4.0 — Physical-Zone Maintenance & Cold Wave Comparison Utilities', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('normalizes padded zone_ids, rejects whitespace-only IDs, detects collisions after trimming, and keeps inputs immutable', () => {
    const paddedVenue: Venue = {
      venue_id: 'venue-norm',
      name: 'Normalization Venue',
      default_max_wheelchairs_per_accessible_table: 2,
      zones: [
        {
          zone_id: '  Z_WARM  ',
          name: 'Padded Warm Wing',
          thermal_classification: 'warm_heated',
          operational_state: 'NORMAL',
        },
        {
          zone_id: 'Z_DUP',
          name: 'Primary Wing',
          thermal_classification: 'warm_heated',
          operational_state: 'NORMAL',
        },
        {
          zone_id: ' Z_DUP ',
          name: 'Colliding Padded Wing',
          thermal_classification: 'warm_heated',
          operational_state: 'HEATER_FAILURE',
        },
        {
          zone_id: '   ',
          name: 'Blank ID Wing',
          thermal_classification: 'sheltered_neutral',
          operational_state: 'NORMAL',
        },
      ],
      tables: [
        {
          table_id: 'T_NORM_VALID',
          capacity: 6,
          zone: 'warm_heated',
          zone_id: 'Z_WARM',
          wheelchair_accessible: false,
          has_heating_shelter: true,
          draught_exposed: false,
        },
        {
          table_id: 'T_PADDED_REF',
          capacity: 4,
          zone: 'warm_heated',
          zone_id: '  Z_DUP ',
          wheelchair_accessible: false,
          has_heating_shelter: true,
          draught_exposed: false,
        },
        {
          table_id: 'T_BLANK_REF',
          capacity: 5,
          zone: 'sheltered_neutral',
          zone_id: '   ',
          wheelchair_accessible: false,
          has_heating_shelter: false,
          draught_exposed: false,
        },
      ],
    }

    const beforeSnapshot = JSON.stringify(paddedVenue)
    const res = resolveVenueZones(paddedVenue)

    expect(res.zones.map((z) => z.zone_id)).toEqual(['Z_WARM', 'Z_DUP'])
    expect(res.zoneByTableId.get('T_NORM_VALID')?.zone_id).toBe('Z_WARM')
    expect(res.zoneByTableId.get('T_PADDED_REF')?.zone_id).toBe('Z_DUP')
    expect(res.unresolvedTables.map((t) => t.table_id)).toEqual(['T_BLANK_REF'])
    expect(res.issues.some((i) => i.includes('empty zone_id'))).toBe(true)
    expect(res.issues.some((i) => i.includes('Duplicate zone_id'))).toBe(true)
    expect(res.issues.some((i) => i.includes('T_BLANK_REF'))).toBe(true)
    expect(res.capacitySummary.fullyProtectiveWarmCapacity).toBe(10)
    expect(res.capacitySummary.unresolvedCapacity).toBe(5)
    expect(JSON.stringify(paddedVenue)).toBe(beforeSnapshot)
  })

  it('shows empty-filter state and resets combined thermal and physical filters on VenueConfigPage', async () => {
    const plan: StoredSeatingPlan = {
      ...SAMPLE_PLAN,
      plan_id: 'plan-empty-filter',
      venue: MULTI_ZONE_VENUE,
    }
    const val: VenueValidateResponse = {
      valid: true,
      metrics: {
        venue_id: MULTI_ZONE_VENUE.venue_id,
        table_count: 5,
        total_capacity: 40,
        accessible_table_count: 2,
        accessible_wheelchair_slots: 4,
        warm_sheltered_seats: 28,
        cold_draught_seats: 12,
        vip_stage_seats: 6,
      },
      warnings: [],
      errors: [],
    }
    localStorage.setItem('shaadi_active_plan_id', 'plan-empty-filter')
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url.endsWith('/health')) {
        return new Response(
          JSON.stringify({
            status: 'ok',
            app_name: 'Shaadi Seating Solver',
            version: '1.0.0',
            ortools_version: '9.11',
            storage_backend: 'memory',
          }),
          { status: 200 },
        )
      }
      if (url.endsWith('/api/v1/seating/plans/plan-empty-filter')) {
        return new Response(JSON.stringify(plan), { status: 200 })
      }
      if (url.endsWith('/api/v1/venues/validate')) {
        return new Response(JSON.stringify(val), { status: 200 })
      }
      return new Response('Not found', { status: 404 })
    })

    render(<App />)
    await waitFor(() => {
      expect(
        screen.getByRole('heading', { name: 'Rajputana Shamiyana Multi-Zone' }),
      ).toBeInTheDocument()
    })

    fireEvent.click(screen.getByRole('button', { name: /Venue & Tables/i }))
    await waitFor(() => {
      expect(screen.getByText('Wing 3 Warm')).toBeInTheDocument()
    })

    // Combine incompatible thermal filter + physical zone filter
    fireEvent.click(screen.getByRole('button', { name: 'Cold / Draught' }))
    fireEvent.click(
      screen.getByRole('button', { name: 'Heater Canopy Wing 3 (Z_HEATER_3)' }),
    )

    expect(
      screen.getByText('No tables match the selected filters.'),
    ).toBeInTheDocument()
    expect(screen.queryByText('Wing 3 Warm')).not.toBeInTheDocument()

    // Reset Filters restores all tables across both filters
    fireEvent.click(screen.getByRole('button', { name: 'Reset Filters' }))
    expect(
      screen.queryByText('No tables match the selected filters.'),
    ).not.toBeInTheDocument()
    expect(screen.getByText('Wing 3 Warm')).toBeInTheDocument()
    expect(screen.getByText('North Unavailable')).toBeInTheDocument()
  })

  it('shows unresolved capacity on Dashboard only when unresolvedCapacity > 0 without inflating NORMAL warm seats', async () => {
    const venueWithUnresolved: Venue = {
      ...MULTI_ZONE_VENUE,
      tables: [
        ...MULTI_ZONE_VENUE.tables,
        {
          table_id: 'T_ORPHAN',
          capacity: 7,
          zone: 'warm_heated',
          zone_id: 'Z_DOES_NOT_EXIST',
          wheelchair_accessible: false,
          has_heating_shelter: true,
          draught_exposed: false,
        },
      ],
    }

    const planWithUnresolved: StoredSeatingPlan = {
      ...SAMPLE_PLAN,
      plan_id: 'plan-dash-unresolved',
      venue: venueWithUnresolved,
    }
    const planClean: StoredSeatingPlan = {
      ...SAMPLE_PLAN,
      plan_id: 'plan-dash-clean',
      venue: MULTI_ZONE_VENUE,
    }
    const valResp: VenueValidateResponse = {
      valid: true,
      metrics: {
        venue_id: MULTI_ZONE_VENUE.venue_id,
        table_count: 5,
        total_capacity: 40,
        accessible_table_count: 2,
        accessible_wheelchair_slots: 4,
        warm_sheltered_seats: 28,
        cold_draught_seats: 12,
        vip_stage_seats: 6,
      },
      warnings: [],
      errors: [],
    }

    localStorage.setItem('shaadi_active_plan_id', 'plan-dash-clean')
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url.endsWith('/health')) {
        return new Response(
          JSON.stringify({
            status: 'ok',
            app_name: 'Shaadi Seating Solver',
            version: '1.0.0',
            ortools_version: '9.11',
            storage_backend: 'memory',
          }),
          { status: 200 },
        )
      }
      if (url.endsWith('/api/v1/seating/plans/plan-dash-clean')) {
        return new Response(JSON.stringify(planClean), { status: 200 })
      }
      if (url.endsWith('/api/v1/seating/plans/plan-dash-unresolved')) {
        return new Response(JSON.stringify(planWithUnresolved), { status: 200 })
      }
      if (url.endsWith('/api/v1/venues/validate')) {
        return new Response(JSON.stringify(valResp), { status: 200 })
      }
      return new Response('Not found', { status: 404 })
    })

    render(<App />)
    await waitFor(() => {
      expect(screen.getByText('Physical Venue Zones (5)')).toBeInTheDocument()
    })
    // Clean venue hides unresolved capacity line
    expect(screen.queryByText(/Unresolved capacity:/i)).not.toBeInTheDocument()

    // Switch to venue with unresolved table -> shows 7 seats unresolved without inflating 16 NORMAL warm seats
    fireEvent.change(screen.getByPlaceholderText(/Enter plan ID/i), {
      target: { value: 'plan-dash-unresolved' },
    })
    fireEvent.click(screen.getByRole('button', { name: /Load Plan by ID/i }))

    await waitFor(() => {
      expect(
        screen.getByText('Unresolved capacity: 7 seats.'),
      ).toBeInTheDocument()
    })
    expect(screen.getByText('16')).toBeInTheDocument()
  })

  it('compares Cold Wave guest movements deterministically across moved, unchanged, added, removed, unassigned, and malformed entries', () => {
    const summary = compareProposalGuestMovements({
      activeGuests: [
        { ...SAMPLE_GUESTS[0], guest_id: 'G03', name: 'C Guest' },
        {
          ...SAMPLE_GUESTS[1],
          guest_id: 'G01',
          name: 'A Guest',
          comfort_requirement: 'REQUIRES_WARM',
          companion_group_id: 'COMP_1',
        },
        { ...SAMPLE_GUESTS[1], guest_id: 'G02', name: 'B Guest' },
        { ...SAMPLE_GUESTS[1], guest_id: 'G05', name: 'E Unassigned' },
        null as unknown as Guest,
      ],
      previousAssignments: [
        {
          guest_id: 'G03',
          guest_name: 'C Guest',
          table_id: 'T1',
          zone: 'warm_heated',
          rationale: [],
        },
        {
          guest_id: 'G01',
          guest_name: 'A Guest',
          table_id: 'T3',
          zone: 'warm_heated',
          rationale: [],
        },
        {
          guest_id: 'G02',
          guest_name: 'B Guest',
          table_id: 'T2',
          zone: 'warm_heated',
          rationale: [],
        },
        {
          guest_id: 'G04',
          guest_name: 'D Removed',
          table_id: 'T4',
          zone: 'warm_heated',
          rationale: [],
        },
        {
          guest_id: '',
          guest_name: 'Malformed',
          table_id: 'T9',
          zone: 'warm_heated',
          rationale: [],
        },
      ],
      proposedAssignments: [
        {
          guest_id: 'G02',
          guest_name: 'B Guest',
          table_id: 'T2',
          zone: 'warm_heated',
          rationale: [],
        },
        {
          guest_id: 'G01',
          guest_name: 'A Guest',
          table_id: 'T2',
          zone: 'warm_heated',
          rationale: [],
        },
        {
          guest_id: 'G03',
          guest_name: 'C Guest',
          table_id: 'T4',
          zone: 'warm_heated',
          rationale: [],
        },
        {
          guest_id: 'G06',
          guest_name: 'F Added',
          table_id: 'T1',
          zone: 'vip_stage',
          rationale: [],
        },
      ],
      overriddenPins: [
        {
          guest_id: 'G01',
          guest_name: 'A Guest',
          pinned_table_id: 'T3',
          assigned_table_id: 'T2',
          reason: 'Pinned warm table lost heating in Z_HEATER_3.',
        },
      ],
    })

    // Deterministic guest_id ordering G01..G06
    expect(summary.rows.map((r) => r.guestId)).toEqual([
      'G01',
      'G02',
      'G03',
      'G04',
      'G05',
      'G06',
    ])
    expect(summary.movedCount).toBe(2)
    expect(summary.unchangedCount).toBe(1)
    expect(summary.removedCount).toBe(1)
    expect(summary.addedCount).toBe(1)
    expect(summary.unassignedCount).toBe(1)
    expect(summary.affectedTableIds).toEqual(['T1', 'T2', 'T3', 'T4'])

    const g1 = summary.rows.find((r) => r.guestId === 'G01')!
    expect(g1.status).toBe('MOVED')
    expect(g1.moved).toBe(true)
    expect(g1.reason).toBe('Pinned warm table lost heating in Z_HEATER_3.')
    expect(g1.comfortRequirement).toBe('REQUIRES_WARM')
    expect(g1.companionGroupId).toBe('COMP_1')

    const g2 = summary.rows.find((r) => r.guestId === 'G02')!
    expect(g2.status).toBe('UNCHANGED')
    expect(g2.moved).toBe(false)
    expect(g2.reason).toBeNull()

    const g3 = summary.rows.find((r) => r.guestId === 'G03')!
    expect(g3.status).toBe('MOVED')
    expect(g3.reason).toBe(NEUTRAL_COLD_WAVE_MOVE_REASON)

    expect(summary.rows.find((r) => r.guestId === 'G04')?.status).toBe(
      'REMOVED',
    )
    expect(summary.rows.find((r) => r.guestId === 'G05')?.status).toBe(
      'UNASSIGNED',
    )
    expect(summary.rows.find((r) => r.guestId === 'G06')?.status).toBe('ADDED')
  })

  it('compares Cold Wave physical zones, capacity deltas, distinct warm wings, and unresolved refs without mutating inputs', () => {
    const activeVenue: Venue = {
      venue_id: 'venue-cw-cmp',
      name: 'Comparison Venue',
      default_max_wheelchairs_per_accessible_table: 2,
      zones: [
        {
          zone_id: 'Z_HEATER_2',
          name: 'Wing 2 Warm',
          thermal_classification: 'warm_heated',
          operational_state: 'NORMAL',
        },
        {
          zone_id: 'Z_HEATER_3',
          name: 'Wing 3 Warm',
          thermal_classification: 'warm_heated',
          operational_state: 'NORMAL',
        },
        {
          zone_id: 'Z_CENTRAL',
          name: 'Central Heated',
          thermal_classification: 'warm_heated',
          operational_state: 'REDUCED_HEATING',
        },
      ],
      tables: [
        {
          table_id: 'T2',
          capacity: 10,
          zone: 'warm_heated',
          zone_id: 'Z_HEATER_2',
          wheelchair_accessible: true,
          max_wheelchairs: 2,
          has_heating_shelter: true,
          draught_exposed: false,
        },
        {
          table_id: 'T3',
          capacity: 8,
          zone: 'warm_heated',
          zone_id: 'Z_HEATER_3',
          wheelchair_accessible: false,
          has_heating_shelter: true,
          draught_exposed: false,
        },
        {
          table_id: 'T4',
          capacity: 6,
          zone: 'warm_heated',
          zone_id: 'Z_CENTRAL',
          wheelchair_accessible: false,
          has_heating_shelter: true,
          draught_exposed: false,
        },
        {
          table_id: 'T_UNRES',
          capacity: 5,
          zone: 'warm_heated',
          zone_id: 'Z_MISSING',
          wheelchair_accessible: false,
          has_heating_shelter: true,
          draught_exposed: false,
        },
      ],
    }

    const activePlan: StoredSeatingPlan = {
      ...SAMPLE_PLAN,
      plan_id: 'plan-cw-cmp',
      version: 1,
      revision: 1,
      venue: activeVenue,
      active_guests: [
        {
          ...SAMPLE_GUESTS[0],
          guest_id: 'G1',
          comfort_requirement: 'REQUIRES_WARM',
        },
      ],
      assignments: [
        {
          guest_id: 'G1',
          guest_name: 'Dadi Kamla',
          table_id: 'T3',
          zone: 'warm_heated',
          rationale: [],
        },
      ],
    }

    const proposal: ColdWaveProposal = {
      proposal_id: 'cwp-1234',
      plan_id: 'plan-cw-cmp',
      base_version: 1,
      base_revision: 1,
      target_zone_id: ' Z_HEATER_3 ',
      target_operational_state: 'HEATER_FAILURE',
      previous_zones: activeVenue.zones!,
      proposed_zones: [
        {
          zone_id: 'Z_HEATER_2',
          name: 'Wing 2 Warm',
          thermal_classification: 'warm_heated',
          operational_state: 'NORMAL',
        },
        {
          zone_id: 'Z_HEATER_3',
          name: 'Wing 3 Warm',
          thermal_classification: 'warm_heated',
          operational_state: 'HEATER_FAILURE',
        },
        {
          zone_id: 'Z_CENTRAL',
          name: 'Central Heated',
          thermal_classification: 'warm_heated',
          operational_state: 'UNAVAILABLE',
        },
      ],
      allow_pin_override: true,
      proposed_assignments: [
        {
          guest_id: 'G1',
          guest_name: 'Dadi Kamla',
          table_id: 'T2',
          zone: 'warm_heated',
          rationale: [],
        },
      ],
      proposed_table_summaries: [],
      proposed_validation_report: SAMPLE_PLAN.validation_report,
      solver_status: 'OPTIMAL',
      is_optimal_proven: true,
      stage_statuses: { stage1: 'OPTIMAL' },
      unprotected_count: 0,
      requires_warm_unprotected_count: 0,
      cold_sensitive_unprotected_count: 0,
      pin_override_count: 0,
      solve_duration_ms: 15,
      unprotected_guests: [],
      overridden_pins: [],
      diagnostics: [],
      created_at: '2026-12-17T10:00:00Z',
    }

    const planSnapshot = JSON.stringify(activePlan)
    const proposalSnapshot = JSON.stringify(proposal)

    const comparison = compareColdWaveProposal(activePlan, proposal)

    // Distinct warm zones stay separate and ordered deterministically
    expect(comparison.zones.zoneDeltas.map((z) => z.zoneId)).toEqual([
      'Z_CENTRAL',
      'Z_HEATER_2',
      'Z_HEATER_3',
    ])
    const z2 = comparison.zones.zoneDeltas.find(
      (z) => z.zoneId === 'Z_HEATER_2',
    )!
    const z3 = comparison.zones.zoneDeltas.find(
      (z) => z.zoneId === 'Z_HEATER_3',
    )!
    const zc = comparison.zones.zoneDeltas.find(
      (z) => z.zoneId === 'Z_CENTRAL',
    )!

    expect(z2.stateChanged).toBe(false)
    expect(z3.isTargetZone).toBe(true)
    expect(z3.previousState).toBe('NORMAL')
    expect(z3.proposedState).toBe('HEATER_FAILURE')
    expect(z3.stateChanged).toBe(true)
    expect(zc.previousState).toBe('REDUCED_HEATING')
    expect(zc.proposedState).toBe('UNAVAILABLE')
    expect(zc.stateChanged).toBe(true)
    expect(comparison.zones.changedZoneCount).toBe(2)

    // Capacity deltas distinguish NORMAL warm, reduced, heater failure, unavailable, and unresolved
    expect(comparison.zones.capacityDeltas).toEqual({
      structuralTotalCapacityDelta: 0,
      structuralWarmCapacityDelta: 0,
      fullyProtectiveWarmCapacityDelta: -8, // 18 -> 10
      reducedHeatingTotalCapacityDelta: -6, // 6 -> 0
      reducedHeatingWarmCapacityDelta: -6,
      heaterFailureTotalCapacityDelta: 8, // 0 -> 8
      heaterFailureWarmCapacityDelta: 8,
      unavailableTotalCapacityDelta: 6, // 0 -> 6
      unavailableWarmCapacityDelta: 6,
      operationalUsableCapacityDelta: -6, // 24 -> 18
      unresolvedCapacityDelta: 0, // T_UNRES(5) unresolved in both
    })
    expect(
      comparison.zones.proposedResolution.unresolvedTables,
    ).toHaveLength(1)

    // Movement picks up zone IDs and states
    expect(comparison.movements.movedCount).toBe(1)
    expect(comparison.movements.rows[0].previousZoneId).toBe('Z_HEATER_3')
    expect(comparison.movements.rows[0].proposedZoneId).toBe('Z_HEATER_2')
    expect(comparison.movements.rows[0].previousZoneState).toBe('NORMAL')
    expect(comparison.movements.rows[0].proposedZoneState).toBe('NORMAL')

    // Zero input mutation
    expect(JSON.stringify(activePlan)).toBe(planSnapshot)
    expect(JSON.stringify(proposal)).toBe(proposalSnapshot)
  })
})

describe('Phase 4 Step 4.1 — Routing, Global Pending-Proposal Awareness & Guest Persistence', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('routes Cold Wave Mode cleanly when no plan is loaded and shows no pending-proposal UI', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url.endsWith('/health')) {
        return new Response(
          JSON.stringify({
            status: 'ok',
            app_name: 'Shaadi Seating Solver',
            version: '1.0.0',
            ortools_version: '9.11',
            storage_backend: 'memory',
          }),
          { status: 200 },
        )
      }
      return new Response('Not found', { status: 404 })
    })

    render(<App />)

    expect(
      screen.queryByTestId('global-pending-cold-wave-banner'),
    ).not.toBeInTheDocument()
    expect(
      screen.queryByTestId('dashboard-pending-cold-wave-card'),
    ).not.toBeInTheDocument()

    const coldWaveNav = screen.getByRole('button', {
      name: /Cold Wave Mode/i,
    })
    expect(within(coldWaveNav).queryByText('Pending')).not.toBeInTheDocument()

    fireEvent.click(coldWaveNav)
    await waitFor(() => {
      expect(
        screen.getByRole('heading', { name: 'Cold Wave Mode' }),
      ).toBeInTheDocument()
    })
    expect(
      screen.getByText(/Cold Wave incident handling requires a saved seating plan/i),
    ).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Back to Dashboard' }))
    expect(
      screen.getByRole('heading', {
        name: /Winter-aware seating optimization/i,
      }),
    ).toBeInTheDocument()
  })

  it('surfaces persisted pending Cold Wave proposal across nav badge, global banner, Dashboard summary, and v/r display, and clears on refreshed plan', async () => {
    const pendingProposal: ColdWaveProposal = {
      proposal_id: 'cwp-step41',
      plan_id: 'plan-cw-41',
      base_version: 2,
      base_revision: 3,
      target_zone_id: 'Z_HEATER_2',
      target_operational_state: 'HEATER_FAILURE',
      previous_zones: MULTI_ZONE_VENUE.zones!,
      proposed_zones: MULTI_ZONE_VENUE.zones!.map((z) =>
        z.zone_id === 'Z_HEATER_2'
          ? { ...z, operational_state: 'HEATER_FAILURE' }
          : z,
      ),
      allow_pin_override: true,
      proposed_assignments: [
        {
          guest_id: 'G1',
          guest_name: 'Dadi Kamla',
          table_id: 'T1',
          zone: 'vip_stage',
          rationale: ['Relocated'],
        },
        {
          guest_id: 'G2',
          guest_name: 'Aarav Kapoor',
          table_id: 'T2',
          zone: 'warm_heated',
          rationale: ['Unchanged'],
        },
      ],
      proposed_table_summaries: [],
      proposed_validation_report: SAMPLE_PLAN.validation_report,
      solver_status: 'FEASIBLE',
      is_optimal_proven: false,
      stage_statuses: { stage1: 'OPTIMAL', stage2: 'FEASIBLE' },
      unprotected_count: 1,
      requires_warm_unprotected_count: 1,
      cold_sensitive_unprotected_count: 0,
      pin_override_count: 2,
      solve_duration_ms: 42,
      unprotected_guests: [],
      overridden_pins: [],
      diagnostics: [],
      created_at: '2026-12-17T12:00:00Z',
    }

    const planWithPending: StoredSeatingPlan = {
      ...SAMPLE_PLAN,
      plan_id: 'plan-cw-41',
      version: 2,
      revision: 4,
      venue: MULTI_ZONE_VENUE,
      pending_cold_wave_proposal: pendingProposal,
    }

    const cleanPlan: StoredSeatingPlan = {
      ...SAMPLE_PLAN,
      plan_id: 'plan-clean-41',
      version: 3,
      revision: 5,
      venue: MULTI_ZONE_VENUE,
      pending_cold_wave_proposal: null,
    }

    const valResp: VenueValidateResponse = {
      valid: true,
      metrics: {
        venue_id: MULTI_ZONE_VENUE.venue_id,
        table_count: 5,
        total_capacity: 40,
        accessible_table_count: 2,
        accessible_wheelchair_slots: 4,
        warm_sheltered_seats: 28,
        cold_draught_seats: 12,
        vip_stage_seats: 6,
      },
      warnings: [],
      errors: [],
    }

    localStorage.setItem('shaadi_active_plan_id', 'plan-cw-41')
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url.endsWith('/health')) {
        return new Response(
          JSON.stringify({
            status: 'ok',
            app_name: 'Shaadi Seating Solver',
            version: '1.0.0',
            ortools_version: '9.11',
            storage_backend: 'memory',
          }),
          { status: 200 },
        )
      }
      if (url.endsWith('/api/v1/seating/plans/plan-cw-41')) {
        return new Response(JSON.stringify(planWithPending), { status: 200 })
      }
      if (url.endsWith('/api/v1/seating/plans/plan-clean-41')) {
        return new Response(JSON.stringify(cleanPlan), { status: 200 })
      }
      if (url.endsWith('/api/v1/venues/validate')) {
        return new Response(JSON.stringify(valResp), { status: 200 })
      }
      return new Response('Not found', { status: 404 })
    })

    render(<App />)

    await waitFor(() => {
      expect(
        screen.getByTestId('global-pending-cold-wave-banner'),
      ).toBeInTheDocument()
    })

    // Version and revision display across Layout & Dashboard
    expect(screen.getAllByText(/v2 · r4/i).length).toBeGreaterThanOrEqual(2)

    // Nav badge shows Pending
    const nav = screen.getByRole('navigation')
    const coldWaveNav = within(nav).getByRole('button', {
      name: /Cold Wave Mode/i,
    })
    expect(within(coldWaveNav).getByText('Pending')).toBeInTheDocument()

    // Global banner action navigates to Cold Wave Mode
    const globalBanner = screen.getByTestId('global-pending-cold-wave-banner')
    expect(
      within(globalBanner).getByText(/cwp-step41/i),
    ).toBeInTheDocument()
    fireEvent.click(
      within(globalBanner).getByRole('button', {
        name: /Open Cold Wave Mode/i,
      }),
    )
    expect(
      screen.getByRole('heading', { name: 'Cold Wave Mode' }),
    ).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Back to Dashboard' }))

    // Dashboard summary renders strictly supported proposal fields
    const dashCard = screen.getByTestId('dashboard-pending-cold-wave-card')
    expect(within(dashCard).getByText(/Heater Canopy Wing 2/i)).toBeInTheDocument()
    expect(within(dashCard).getByText(/Z_HEATER_2/)).toBeInTheDocument()
    expect(within(dashCard).getByText(/Solver: FEASIBLE/i)).toBeInTheDocument()
    expect(within(dashCard).getByText(/Unprotected: 1/i)).toBeInTheDocument()
    expect(within(dashCard).getByText(/Pin overrides: 2/i)).toBeInTheDocument()

    fireEvent.click(
      within(dashCard).getByRole('button', {
        name: /Review Cold Wave Proposal/i,
      }),
    )
    expect(
      screen.getByRole('heading', { name: 'Cold Wave Mode' }),
    ).toBeInTheDocument()
    expect(
      screen.getByText(/Pending Proposal cwp-step41/i),
    ).toBeInTheDocument()

    // Return to Dashboard and load a plan without a pending proposal -> pending UI disappears cleanly
    fireEvent.click(screen.getByRole('button', { name: 'Back to Dashboard' }))
    fireEvent.change(screen.getByPlaceholderText(/Enter plan ID/i), {
      target: { value: 'plan-clean-41' },
    })
    fireEvent.click(screen.getByRole('button', { name: /Load Plan by ID/i }))

    await waitFor(() => {
      expect(screen.getAllByText(/v3 · r5/i).length).toBeGreaterThanOrEqual(2)
    })
    expect(
      screen.queryByTestId('global-pending-cold-wave-banner'),
    ).not.toBeInTheDocument()
    expect(
      screen.queryByTestId('dashboard-pending-cold-wave-card'),
    ).not.toBeInTheDocument()
    expect(within(coldWaveNav).queryByText('Pending')).not.toBeInTheDocument()
  })

  it('preserves comfort_requirement and companion_group_id in mergeRsvpChanges across add_guests and update_guests', () => {
    const stagedAdd: Guest = {
      ...SAMPLE_GUESTS[0],
      guest_id: 'NEW-1',
      comfort_requirement: 'REQUIRES_WARM',
      companion_group_id: 'COMP_ALPHA',
    }
    const base = mergeRsvpChanges(null, {
      add_guests: [stagedAdd],
      update_guests: [
        {
          guest_id: 'G2',
          comfort_requirement: 'COLD_SENSITIVE',
          companion_group_id: 'COMP_BETA',
        },
      ],
    })

    // Unrelated edit leaves comfort_requirement and companion_group_id intact
    const afterUnrelated = mergeRsvpChanges(base, {
      update_guests: [
        { guest_id: 'NEW-1', vip: false, comfort_requirement: undefined },
        { guest_id: 'G2', vip: true, companion_group_id: undefined },
      ],
    })

    expect(afterUnrelated.add_guests[0].comfort_requirement).toBe(
      'REQUIRES_WARM',
    )
    expect(afterUnrelated.add_guests[0].companion_group_id).toBe('COMP_ALPHA')
    expect(afterUnrelated.update_guests[0].comfort_requirement).toBe(
      'COLD_SENSITIVE',
    )
    expect(afterUnrelated.update_guests[0].companion_group_id).toBe('COMP_BETA')
    expect(afterUnrelated.update_guests[0].vip).toBe(true)

    // Explicit null clears companion_group_id cleanly
    const afterClear = mergeRsvpChanges(afterUnrelated, {
      update_guests: [
        { guest_id: 'NEW-1', companion_group_id: null },
        { guest_id: 'G2', companion_group_id: null },
      ],
    })
    expect(afterClear.add_guests[0].companion_group_id).toBeNull()
    expect(afterClear.add_guests[0].comfort_requirement).toBe('REQUIRES_WARM')
    expect(afterClear.update_guests[0].companion_group_id).toBeNull()
    expect(afterClear.update_guests[0].comfort_requirement).toBe(
      'COLD_SENSITIVE',
    )
  })

  it('preserves comfort_requirement and companion_group_id in saveDraftGuest for both draft edits and active-plan RSVP updates', async () => {
    const rsvpBodies: unknown[] = []
    const activeGuestWithColdFields: Guest = {
      ...SAMPLE_GUESTS[0],
      comfort_requirement: 'REQUIRES_WARM',
      companion_group_id: 'COMP_SHARMA',
    }
    const planWithColdGuest: StoredSeatingPlan = {
      ...SAMPLE_PLAN,
      plan_id: 'plan-guest-fields',
      version: 1,
      revision: 2,
      active_guests: [activeGuestWithColdFields, SAMPLE_GUESTS[1]],
    }

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url.endsWith('/health')) {
        return new Response(
          JSON.stringify({
            status: 'ok',
            app_name: 'Shaadi Seating Solver',
            version: '1.0.0',
            ortools_version: '9.11',
            storage_backend: 'memory',
          }),
          { status: 200 },
        )
      }
      if (url.endsWith('/api/v1/seating/plans/plan-guest-fields')) {
        return new Response(JSON.stringify(planWithColdGuest), { status: 200 })
      }
      if (url.endsWith('/api/v1/venues/validate')) {
        return new Response(JSON.stringify(SAMPLE_VENUE_VALIDATE), {
          status: 200,
        })
      }
      if (url.includes('/api/v1/seating/plans/plan-guest-fields/rsvp')) {
        rsvpBodies.push(JSON.parse(String(init?.body ?? '{}')))
        return new Response(
          JSON.stringify({
            plan_id: 'plan-guest-fields',
            current_version: 1,
            current_revision: 3,
            staged_changes: rsvpBodies[rsvpBodies.length - 1],
            projected_active_guests: 2,
            added_count: 0,
            cancelled_count: 0,
            updated_count: 1,
          }),
          { status: 200 },
        )
      }
      return new Response('Not found', { status: 404 })
    })

    function Harness() {
      const { guests, plan, loadPlanById, saveDraftGuest } = useSeating()
      return (
        <div>
          <span data-testid="guest-count">{guests.length}</span>
          <span data-testid="plan-id">{plan?.plan_id ?? 'draft'}</span>
          <span data-testid="g1-comfort">
            {guests.find((g) => g.guest_id === 'G1')?.comfort_requirement ??
              'none'}
          </span>
          <span data-testid="g1-comp">
            {guests.find((g) => g.guest_id === 'G1')?.companion_group_id ??
              'none'}
          </span>
          <button
            type="button"
            onClick={() => void saveDraftGuest(activeGuestWithColdFields, false)}
          >
            Add Draft G1
          </button>
          <button
            type="button"
            onClick={() =>
              void saveDraftGuest(
                { ...SAMPLE_GUESTS[0], vip: false },
                true,
              )
            }
          >
            Edit G1 Omitting Cold Fields
          </button>
          <button
            type="button"
            onClick={() =>
              void saveDraftGuest(
                {
                  ...SAMPLE_GUESTS[0],
                  comfort_requirement: 'STANDARD',
                  companion_group_id: null,
                },
                true,
              )
            }
          >
            Clear G1 Cold Fields
          </button>
          <button
            type="button"
            onClick={() => void loadPlanById('plan-guest-fields')}
          >
            Load Plan
          </button>
        </div>
      )
    }

    render(
      <SeatingProvider>
        <Harness />
      </SeatingProvider>,
    )

    // Draft mode: adding then editing without cold fields preserves existing values
    fireEvent.click(screen.getByRole('button', { name: 'Add Draft G1' }))
    await waitFor(() => {
      expect(screen.getByTestId('g1-comfort')).toHaveTextContent(
        'REQUIRES_WARM',
      )
      expect(screen.getByTestId('g1-comp')).toHaveTextContent('COMP_SHARMA')
    })

    fireEvent.click(
      screen.getByRole('button', { name: 'Edit G1 Omitting Cold Fields' }),
    )
    await waitFor(() => {
      expect(screen.getByTestId('g1-comfort')).toHaveTextContent(
        'REQUIRES_WARM',
      )
      expect(screen.getByTestId('g1-comp')).toHaveTextContent('COMP_SHARMA')
    })

    // Persisted plan mode: editing G1 without cold fields preserves and forwards both in update_guests
    fireEvent.click(screen.getByRole('button', { name: 'Load Plan' }))
    await waitFor(() => {
      expect(screen.getByTestId('plan-id')).toHaveTextContent(
        'plan-guest-fields',
      )
    })

    fireEvent.click(
      screen.getByRole('button', { name: 'Edit G1 Omitting Cold Fields' }),
    )
    await waitFor(() => {
      expect(rsvpBodies).toHaveLength(1)
    })
    const sent = rsvpBodies[0] as {
      update_guests: Array<{
        guest_id: string
        comfort_requirement?: string
        companion_group_id?: string | null
      }>
    }
    expect(sent.update_guests[0].guest_id).toBe('G1')
    expect(sent.update_guests[0].comfort_requirement).toBe('REQUIRES_WARM')
    expect(sent.update_guests[0].companion_group_id).toBe('COMP_SHARMA')

    // Explicitly clearing companion_group_id with null and resetting comfort_requirement to STANDARD forwards both
    fireEvent.click(
      screen.getByRole('button', { name: 'Clear G1 Cold Fields' }),
    )
    await waitFor(() => {
      expect(rsvpBodies).toHaveLength(2)
    })
    const cleared = rsvpBodies[1] as {
      update_guests: Array<{
        guest_id: string
        comfort_requirement?: string
        companion_group_id?: string | null
      }>
    }
    expect(cleared.update_guests[0].comfort_requirement).toBe('STANDARD')
    expect(cleared.update_guests[0].companion_group_id).toBeNull()
  })

  it('clears nav badge, global banner, and Dashboard card when same plan refreshes or returns 404 for pending proposal', async () => {
    const pendingProposal: ColdWaveProposal = {
      proposal_id: 'cwp-refresh-404',
      plan_id: 'plan-refresh-same',
      base_version: 1,
      base_revision: 1,
      target_zone_id: 'Z_HEATER_2',
      target_operational_state: 'HEATER_FAILURE',
      previous_zones: MULTI_ZONE_VENUE.zones!,
      proposed_zones: MULTI_ZONE_VENUE.zones!,
      allow_pin_override: true,
      proposed_assignments: SAMPLE_PLAN.assignments,
      proposed_table_summaries: SAMPLE_PLAN.table_summaries,
      proposed_validation_report: SAMPLE_PLAN.validation_report,
      solver_status: 'OPTIMAL',
      is_optimal_proven: true,
      stage_statuses: { stage1: 'OPTIMAL' },
      unprotected_count: 0,
      requires_warm_unprotected_count: 0,
      cold_sensitive_unprotected_count: 0,
      pin_override_count: 0,
      solve_duration_ms: 10,
      unprotected_guests: [],
      overridden_pins: [],
      diagnostics: [],
      created_at: '2026-12-17T12:30:00Z',
    }
    const planWithPending: StoredSeatingPlan = {
      ...SAMPLE_PLAN,
      plan_id: 'plan-refresh-same',
      version: 1,
      revision: 2,
      venue: MULTI_ZONE_VENUE,
      pending_cold_wave_proposal: pendingProposal,
    }
    const valResp: VenueValidateResponse = {
      valid: true,
      metrics: {
        venue_id: MULTI_ZONE_VENUE.venue_id,
        table_count: 5,
        total_capacity: 40,
        accessible_table_count: 2,
        accessible_wheelchair_slots: 4,
        warm_sheltered_seats: 28,
        cold_draught_seats: 12,
        vip_stage_seats: 6,
      },
      warnings: [],
      errors: [],
    }

    localStorage.setItem('shaadi_active_plan_id', 'plan-refresh-same')
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url.endsWith('/health')) {
        return new Response(
          JSON.stringify({
            status: 'ok',
            app_name: 'Shaadi Seating Solver',
            version: '1.0.0',
            ortools_version: '9.11',
            storage_backend: 'memory',
          }),
          { status: 200 },
        )
      }
      if (url.endsWith('/api/v1/seating/plans/plan-refresh-same')) {
        return new Response(JSON.stringify(planWithPending), { status: 200 })
      }
      if (
        url.endsWith(
          '/api/v1/seating/plans/plan-refresh-same/cold-wave/proposal',
        )
      ) {
        return new Response(
          JSON.stringify({ detail: 'No pending Cold Wave proposal' }),
          { status: 404 },
        )
      }
      if (url.endsWith('/api/v1/venues/validate')) {
        return new Response(JSON.stringify(valResp), { status: 200 })
      }
      return new Response('Not found', { status: 404 })
    })

    function RefreshTrigger() {
      const { refreshPendingColdWaveProposal, pendingColdWaveProposal } =
        useSeating()
      return (
        <div>
          <span data-testid="ctx-pending-id">
            {pendingColdWaveProposal?.proposal_id ?? 'none'}
          </span>
          <button
            type="button"
            onClick={() => void refreshPendingColdWaveProposal()}
          >
            Trigger Proposal Refresh
          </button>
        </div>
      )
    }

    render(
      <SeatingProvider>
        <Layout>
          <RefreshTrigger />
          <DashboardPage />
        </Layout>
      </SeatingProvider>,
    )

    await waitFor(() => {
      expect(
        screen.getByTestId('global-pending-cold-wave-banner'),
      ).toBeInTheDocument()
      expect(
        screen.getByTestId('dashboard-pending-cold-wave-card'),
      ).toBeInTheDocument()
    })
    const nav = screen.getByRole('navigation')
    expect(
      within(
        within(nav).getByRole('button', { name: /Cold Wave Mode/i }),
      ).getByText('Pending'),
    ).toBeInTheDocument()

    // Trigger refresh -> 404 clears pendingColdWaveProposal and plan.pending_cold_wave_proposal atomically
    fireEvent.click(
      screen.getByRole('button', { name: 'Trigger Proposal Refresh' }),
    )

    await waitFor(() => {
      expect(screen.getByTestId('ctx-pending-id')).toHaveTextContent('none')
    })
    expect(
      screen.queryByTestId('global-pending-cold-wave-banner'),
    ).not.toBeInTheDocument()
    expect(
      screen.queryByTestId('dashboard-pending-cold-wave-card'),
    ).not.toBeInTheDocument()
    expect(
      within(
        within(nav).getByRole('button', { name: /Cold Wave Mode/i }),
      ).queryByText('Pending'),
    ).not.toBeInTheDocument()
  })
})

describe('Phase 5.1A — Revision Display Consistency', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  async function renderPlanWithRevision(revision: number | undefined) {
    const planId = `plan-rev-${revision ?? 'missing'}`
    const pendingProposal: ColdWaveProposal = {
      proposal_id: 'cwp-rev-check',
      plan_id: planId,
      base_version: 2,
      base_revision: revision ?? 1,
      target_zone_id: 'Z_HEATER_2',
      target_operational_state: 'HEATER_FAILURE',
      previous_zones: MULTI_ZONE_VENUE.zones!,
      proposed_zones: MULTI_ZONE_VENUE.zones!.map((z) =>
        z.zone_id === 'Z_HEATER_2'
          ? { ...z, operational_state: 'HEATER_FAILURE' }
          : z,
      ),
      allow_pin_override: true,
      proposed_assignments: SAMPLE_PLAN.assignments,
      proposed_table_summaries: SAMPLE_PLAN.table_summaries,
      proposed_validation_report: SAMPLE_PLAN.validation_report,
      solver_status: 'FEASIBLE',
      is_optimal_proven: false,
      stage_statuses: { stage_1: 'OPTIMAL', stage_2: 'FEASIBLE' },
      unprotected_count: 1,
      requires_warm_unprotected_count: 1,
      cold_sensitive_unprotected_count: 0,
      pin_override_count: 0,
      solve_duration_ms: 25,
      unprotected_guests: [],
      overridden_pins: [],
      diagnostics: [],
      created_at: '2026-12-17T12:00:00Z',
    }

    const planWithTargetRevision: StoredSeatingPlan = {
      ...SAMPLE_PLAN,
      plan_id: planId,
      version: 2,
      revision,
      venue: MULTI_ZONE_VENUE,
      pending_cold_wave_proposal: pendingProposal,
    }

    localStorage.setItem('shaadi_active_plan_id', planId)
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url.endsWith('/health')) {
        return new Response(JSON.stringify({
            status: 'ok',
            app_name: 'Shaadi Seating Solver',
            version: '0.2.0',
            ortools_version: '9.15',
            storage_backend: 'memory',
          }), { status: 200 })
      }
      if (url.endsWith(`/seating/plans/${planId}`)) {
        return new Response(JSON.stringify(planWithTargetRevision), {
          status: 200,
        })
      }
      if (url.endsWith('/venues/validate')) {
        return new Response(
          JSON.stringify({
            valid: true,
            metrics: {
              venue_id: MULTI_ZONE_VENUE.venue_id,
              table_count: 5,
              total_capacity: 26,
              accessible_table_count: 3,
              accessible_wheelchair_slots: 6,
              warm_sheltered_seats: 18,
              cold_draught_seats: 8,
              vip_stage_seats: 6,
            },
            warnings: [],
            errors: [],
          } satisfies VenueValidateResponse),
          { status: 200 },
        )
      }
      if (url.endsWith(`/seating/plans/${planId}/cold-wave/proposal`)) {
        return new Response(JSON.stringify(pendingProposal), { status: 200 })
      }
      if (url.endsWith('/api/v1/guests/import')) {
        return new Response(
          JSON.stringify({
            valid: true,
            guest_count: 1,
            guests: [SAMPLE_GUESTS[0]],
            warnings: [],
            errors: [],
          }),
          { status: 200 },
        )
      }
      return new Response(JSON.stringify({ detail: 'Not found' }), {
        status: 404,
      })
    })

    render(<App />)

    await waitFor(() => {
      expect(
        screen.getByTestId('global-pending-cold-wave-banner'),
      ).toBeInTheDocument()
      expect(
        screen.getByTestId('dashboard-pending-cold-wave-card'),
      ).toBeInTheDocument()
    })
  }

  it('displays r3 across Layout, Dashboard, and Guest replace-draft dialog when revision is 3', async () => {
    await renderPlanWithRevision(3)

    // Layout mobile header (1), sidebar venue box (1), top context bar (1), global banner (1),
    // plus Dashboard plan badge (1) and Dashboard pending card (1) => all show v2 · r3
    expect(screen.getAllByText(/v2 · r3\b/).length).toBeGreaterThanOrEqual(6)

    // Guest Management replace-draft confirmation dialog (triggered with clean pending_cold_wave_proposal=null)
    cleanup()
    vi.restoreAllMocks()
    const cleanPlan: StoredSeatingPlan = {
      ...SAMPLE_PLAN,
      plan_id: 'plan-rev-3-clean',
      version: 2,
      revision: 3,
      venue: MULTI_ZONE_VENUE,
      pending_cold_wave_proposal: null,
    }
    localStorage.setItem('shaadi_active_plan_id', cleanPlan.plan_id)
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url.endsWith('/health')) {
        return new Response(JSON.stringify({
            status: 'ok',
            app_name: 'Shaadi Seating Solver',
            version: '0.2.0',
            ortools_version: '9.15',
            storage_backend: 'memory',
          }), { status: 200 })
      }
      if (url.endsWith(`/seating/plans/${cleanPlan.plan_id}`)) {
        return new Response(JSON.stringify(cleanPlan), { status: 200 })
      }
      if (url.endsWith('/venues/validate')) {
        return new Response(
          JSON.stringify({
            valid: true,
            metrics: {
              venue_id: MULTI_ZONE_VENUE.venue_id,
              table_count: 5,
              total_capacity: 26,
              accessible_table_count: 3,
              accessible_wheelchair_slots: 6,
              warm_sheltered_seats: 18,
              cold_draught_seats: 8,
              vip_stage_seats: 6,
            },
            warnings: [],
            errors: [],
          } satisfies VenueValidateResponse),
          { status: 200 },
        )
      }
      if (url.endsWith(`/seating/plans/${cleanPlan.plan_id}/cold-wave/proposal`)) {
        return new Response(JSON.stringify({ detail: 'None' }), { status: 404 })
      }
      if (url.endsWith('/api/v1/guests/upload-csv')) {
        return new Response(
          JSON.stringify({
            s3_bucket: 'test-bucket',
            s3_key: 'uploads/guests/test.csv',
            row_count: 1,
            guests: [SAMPLE_GUESTS[0]],
            warnings: [],
          }),
          { status: 200 },
        )
      }
      if (url.endsWith('/api/v1/guests/import')) {
        return new Response(
          JSON.stringify({
            valid: true,
            guest_count: 1,
            guests: [SAMPLE_GUESTS[0]],
            warnings: [],
            errors: [],
          }),
          { status: 200 },
        )
      }
      return new Response(JSON.stringify({ detail: 'Not found' }), {
        status: 404,
      })
    })

    render(<App />)
    await waitFor(() => {
      expect(screen.getAllByText(/v2 · r3\b/).length).toBeGreaterThanOrEqual(4)
    })

    fireEvent.click(
      within(screen.getByRole('navigation')).getByRole('button', {
        name: /Guest Management/i,
      }),
    )
    fireEvent.click(screen.getByRole('button', { name: /Upload Guest CSV/i }))
    const fileInput = document.querySelector(
      'input[type="file"]',
    ) as HTMLInputElement
    fireEvent.change(fileInput, {
      target: {
        files: [
          new File(['guest_id,name\nG1,Dadi Kamla\n'], 'guests.csv', {
            type: 'text/csv',
          }),
        ],
      },
    })
    await waitFor(() => {
      expect(
        screen.getByRole('button', { name: /Load as New Draft/i }),
      ).toBeInTheDocument()
    })
    fireEvent.click(screen.getByRole('button', { name: /Load as New Draft/i }))

    const dialog = screen.getByTestId('confirm-replace-draft-dialog')
    expect(dialog).toHaveTextContent(/\(v2 · r3\)/)
  })

  it('displays r1 consistently when revision is explicitly 1', async () => {
    await renderPlanWithRevision(1)

    expect(screen.getAllByText(/v2 · r1\b/).length).toBeGreaterThanOrEqual(6)
    expect(
      screen.getByTestId('global-pending-cold-wave-banner'),
    ).toHaveTextContent(/v2 · r1\b/)
    expect(
      screen.getByTestId('dashboard-pending-cold-wave-card'),
    ).toHaveTextContent(/v2 · r1\b/)
  })

  it('displays r— and never fabricates r1 when revision is undefined across Layout, Dashboard, and Guest dialog', async () => {
    await renderPlanWithRevision(undefined)

    expect(screen.getAllByText(/v2 · r—/).length).toBeGreaterThanOrEqual(6)
    expect(screen.queryAllByText(/v2 · r1\b/)).toHaveLength(0)

    const banner = screen.getByTestId('global-pending-cold-wave-banner')
    expect(banner).toHaveTextContent(/v2 · r—/)
    expect(banner).not.toHaveTextContent(/\br1\b/)

    const dashCard = screen.getByTestId('dashboard-pending-cold-wave-card')
    expect(dashCard).toHaveTextContent(/v2 · r—/)
    expect(dashCard).not.toHaveTextContent(/\br1\b/)

    // Also verify GuestManagementPage confirm-replace-draft-dialog with missing revision
    cleanup()
    vi.restoreAllMocks()
    const cleanMissingPlan: StoredSeatingPlan = {
      ...SAMPLE_PLAN,
      plan_id: 'plan-rev-missing-clean',
      version: 2,
      revision: undefined,
      venue: MULTI_ZONE_VENUE,
      pending_cold_wave_proposal: null,
    }
    localStorage.setItem('shaadi_active_plan_id', cleanMissingPlan.plan_id)
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url.endsWith('/health')) {
        return new Response(JSON.stringify({
            status: 'ok',
            app_name: 'Shaadi Seating Solver',
            version: '0.2.0',
            ortools_version: '9.15',
            storage_backend: 'memory',
          }), { status: 200 })
      }
      if (url.endsWith(`/seating/plans/${cleanMissingPlan.plan_id}`)) {
        return new Response(JSON.stringify(cleanMissingPlan), { status: 200 })
      }
      if (url.endsWith('/venues/validate')) {
        return new Response(
          JSON.stringify({
            valid: true,
            metrics: {
              venue_id: MULTI_ZONE_VENUE.venue_id,
              table_count: 5,
              total_capacity: 26,
              accessible_table_count: 3,
              accessible_wheelchair_slots: 6,
              warm_sheltered_seats: 18,
              cold_draught_seats: 8,
              vip_stage_seats: 6,
            },
            warnings: [],
            errors: [],
          } satisfies VenueValidateResponse),
          { status: 200 },
        )
      }
      if (
        url.endsWith(
          `/seating/plans/${cleanMissingPlan.plan_id}/cold-wave/proposal`,
        )
      ) {
        return new Response(JSON.stringify({ detail: 'None' }), { status: 404 })
      }
      if (url.endsWith('/api/v1/guests/upload-csv')) {
        return new Response(
          JSON.stringify({
            s3_bucket: 'test-bucket',
            s3_key: 'uploads/guests/test-missing.csv',
            row_count: 1,
            guests: [SAMPLE_GUESTS[0]],
            warnings: [],
          }),
          { status: 200 },
        )
      }
      if (url.endsWith('/api/v1/guests/import')) {
        return new Response(
          JSON.stringify({
            valid: true,
            guest_count: 1,
            guests: [SAMPLE_GUESTS[0]],
            warnings: [],
            errors: [],
          }),
          { status: 200 },
        )
      }
      return new Response(JSON.stringify({ detail: 'Not found' }), {
        status: 404,
      })
    })

    render(<App />)
    await waitFor(() => {
      expect(screen.getAllByText(/v2 · r—/).length).toBeGreaterThanOrEqual(4)
    })
    expect(screen.queryAllByText(/v2 · r1\b/)).toHaveLength(0)

    fireEvent.click(
      within(screen.getByRole('navigation')).getByRole('button', {
        name: /Guest Management/i,
      }),
    )
    fireEvent.click(screen.getByRole('button', { name: /Upload Guest CSV/i }))
    const fileInput = document.querySelector(
      'input[type="file"]',
    ) as HTMLInputElement
    fireEvent.change(fileInput, {
      target: {
        files: [
          new File(['guest_id,name\nG1,Dadi Kamla\n'], 'guests.csv', {
            type: 'text/csv',
          }),
        ],
      },
    })
    await waitFor(() => {
      expect(
        screen.getByRole('button', { name: /Load as New Draft/i }),
      ).toBeInTheDocument()
    })
    fireEvent.click(screen.getByRole('button', { name: /Load as New Draft/i }))

    const dialog = screen.getByTestId('confirm-replace-draft-dialog')
    expect(dialog).toHaveTextContent(/\(v2 · r—\)/)
    expect(dialog).not.toHaveTextContent(/\br1\b/)
  })
})
