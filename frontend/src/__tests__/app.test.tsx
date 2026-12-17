import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  ApiError,
  extractErrorMessage,
  resolveBackendUrl,
} from '../api/client'
import App from '../App'
import {
  computeBaselineComparison,
  mergeRsvpChanges,
} from '../context/SeatingContext'
import type {
  Guest,
  StoredSeatingPlan,
  Venue,
  VenueValidateResponse,
} from '../types/api'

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
