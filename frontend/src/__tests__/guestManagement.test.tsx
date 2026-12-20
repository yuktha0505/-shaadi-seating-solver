import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from '../App'
import type {
  ColdWaveProposal,
  CsvImportResponse,
  CsvUploadResponse,
  Guest,
  RsvpChangeRequest,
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
  venue_id: 'venue-guest-43b2',
  name: 'Mandap Pavilion',
  default_max_wheelchairs_per_accessible_table: 2,
  zones: [
    {
      zone_id: 'Z_HEATER_1',
      name: 'Warm Canopy 1',
      thermal_classification: 'warm_heated',
      operational_state: 'NORMAL',
    },
    {
      zone_id: 'Z_COLD_1',
      name: 'Lawn Perimeter',
      thermal_classification: 'cold_draught',
      operational_state: 'NORMAL',
    },
  ],
  tables: [
    {
      table_id: 'T1',
      label: 'Warm Table 1',
      capacity: 6,
      zone: 'warm_heated',
      zone_id: 'Z_HEATER_1',
      wheelchair_accessible: true,
      max_wheelchairs: 2,
      has_heating_shelter: true,
      draught_exposed: false,
    },
    {
      table_id: 'T2',
      label: 'Perimeter Table 2',
      capacity: 6,
      zone: 'cold_draught',
      zone_id: 'Z_COLD_1',
      wheelchair_accessible: false,
      max_wheelchairs: 0,
      has_heating_shelter: false,
      draught_exposed: true,
    },
  ],
}

const BASE_GUESTS: Guest[] = [
  {
    guest_id: 'G1',
    name: 'Dadi Kamla',
    elderly: true,
    wheelchair_required: true,
    family_group_id: 'fam_kapoor',
    companion_group_id: 'comp_senior',
    comfort_requirement: 'REQUIRES_WARM',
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
    companion_group_id: null,
    comfort_requirement: 'STANDARD',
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

const VALIDATION_METRICS: VenueValidateResponse = {
  valid: true,
  metrics: {
    venue_id: TEST_VENUE.venue_id,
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

function makePlan(overrides: Partial<StoredSeatingPlan> = {}): StoredSeatingPlan {
  return {
    plan_id: 'plan-gm-43b2',
    version: 1,
    revision: 2,
    venue: TEST_VENUE,
    active_guests: BASE_GUESTS,
    assignments: [
      {
        guest_id: 'G1',
        guest_name: 'Dadi Kamla',
        table_id: 'T1',
        zone: 'warm_heated',
        rationale: ['Warm table'],
      },
      {
        guest_id: 'G2',
        guest_name: 'Aarav Kapoor',
        table_id: 'T2',
        zone: 'cold_draught',
        rationale: ['Standard'],
      },
    ],
    table_summaries: [
      {
        table_id: 'T1',
        label: 'Warm Table 1',
        zone: 'warm_heated',
        capacity: 6,
        assigned_count: 1,
        wheelchair_count: 1,
        max_wheelchairs: 2,
        elderly_count: 1,
        vip_count: 1,
        guest_ids: ['G1'],
      },
      {
        table_id: 'T2',
        label: 'Perimeter Table 2',
        zone: 'cold_draught',
        capacity: 6,
        assigned_count: 1,
        wheelchair_count: 0,
        max_wheelchairs: 0,
        elderly_count: 0,
        vip_count: 0,
        guest_ids: ['G2'],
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
      total_tables_used: 2,
    },
    pending_rsvp_changes: null,
    pending_cold_wave_proposal: null,
    created_at: '2026-12-17T10:00:00Z',
    updated_at: '2026-12-17T10:00:00Z',
    ...overrides,
  }
}

function makePendingProposal(): ColdWaveProposal {
  return {
    proposal_id: 'cwp-gm-lock',
    plan_id: 'plan-gm-43b2',
    base_version: 1,
    base_revision: 1,
    target_zone_id: 'Z_HEATER_1',
    target_operational_state: 'REDUCED_HEATING',
    previous_zones: TEST_VENUE.zones!,
    proposed_zones: TEST_VENUE.zones!.map((z) =>
      z.zone_id === 'Z_HEATER_1'
        ? { ...z, operational_state: 'REDUCED_HEATING' as const }
        : z,
    ),
    allow_pin_override: true,
    proposed_assignments: makePlan().assignments,
    proposed_table_summaries: makePlan().table_summaries,
    proposed_validation_report: makePlan().validation_report,
    solver_status: 'OPTIMAL',
    is_optimal_proven: true,
    stage_statuses: { stage_1: 'OPTIMAL' },
    unprotected_count: 0,
    requires_warm_unprotected_count: 0,
    cold_sensitive_unprotected_count: 0,
    pin_override_count: 0,
    weighted_movement_cost: 0,
    comfort_objective_value: 0,
    solve_duration_ms: 15,
    unprotected_guests: [],
    overridden_pins: [],
    diagnostics: [],
    created_at: '2026-12-17T11:00:00Z',
  }
}

async function openGuestManagement() {
  const nav = screen.getByRole('navigation')
  fireEvent.click(
    within(nav).getByRole('button', { name: /Guest Management/i }),
  )
  await waitFor(() => {
    expect(
      screen.getByRole('heading', { name: /Guest Management & RSVP Roster/i }),
    ).toBeInTheDocument()
  })
}

describe('Step 4.3B.2 — Guest Management Integration', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('supports comfort_requirement and companion_group_id in Add Guest, preserves unrelated edits, clears companion_group_id, and resets comfort_requirement to STANDARD', async () => {
    let currentPlan = makePlan()
    const rsvpPayloads: RsvpChangeRequest[] = []

    localStorage.setItem('shaadi_active_plan_id', currentPlan.plan_id)
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url.endsWith('/health')) return jsonResponse({ status: 'ok' })
      if (url.endsWith(`/seating/plans/${currentPlan.plan_id}`)) {
        return jsonResponse(currentPlan)
      }
      if (url.endsWith('/venues/validate')) return jsonResponse(VALIDATION_METRICS)
      if (url.endsWith(`/seating/plans/${currentPlan.plan_id}/cold-wave/proposal`)) {
        return jsonResponse({ detail: 'None pending' }, 404)
      }
      if (url.includes(`/seating/plans/${currentPlan.plan_id}/rsvp`)) {
        const body = JSON.parse(String(init?.body ?? '{}')) as RsvpChangeRequest
        rsvpPayloads.push(body)
        currentPlan = makePlan({
          revision: currentPlan.revision! + 1,
          pending_rsvp_changes: body,
        })
        return jsonResponse({
          plan_id: currentPlan.plan_id,
          current_version: currentPlan.version,
          current_revision: currentPlan.revision,
          staged_changes: body,
          projected_active_guests:
            currentPlan.active_guests.length + body.add_guests.length,
          added_count: body.add_guests.length,
          cancelled_count: body.cancel_guest_ids.length,
          updated_count: body.update_guests.length,
        })
      }
      return jsonResponse({ detail: 'Unhandled' }, 404)
    })

    render(<App />)
    await openGuestManagement()

    // Status badge shows version and revision accurately
    expect(screen.getByTestId('guest-plan-status-badge')).toHaveTextContent(
      'Plan plan-gm-43b2 · v1 · r2',
    )

    // 1. Add Guest with comfort_requirement + companion_group_id + verify distinct Family Group ID label
    fireEvent.click(screen.getByRole('button', { name: /Add Guest/i }))
    expect(screen.getByLabelText(/^Family Group ID$/i)).toBeInTheDocument()
    expect(screen.getByLabelText(/^Companion Group ID$/i)).toBeInTheDocument()
    expect(
      screen.getByLabelText(/Winter Comfort Requirement/i),
    ).toBeInTheDocument()

    fireEvent.change(screen.getByLabelText(/Guest ID \*/i), {
      target: { value: 'G-ADD-1' },
    })
    fireEvent.change(screen.getByLabelText(/Full Name \*/i), {
      target: { value: 'Neha Verma' },
    })
    fireEvent.change(screen.getByLabelText(/^Family Group ID$/i), {
      target: { value: 'fam_verma' },
    })
    fireEvent.change(screen.getByLabelText(/^Companion Group ID$/i), {
      target: { value: 'comp_verma' },
    })
    fireEvent.change(screen.getByLabelText(/Winter Comfort Requirement/i), {
      target: { value: 'COLD_SENSITIVE' },
    })
    fireEvent.click(screen.getAllByRole('button', { name: 'Add Guest' })[1])

    await waitFor(() => {
      expect(screen.getByText('Neha Verma')).toBeInTheDocument()
    })
    expect(screen.getByText('Cold Sensitive')).toBeInTheDocument()
    expect(screen.getByText('Companion: comp_verma')).toBeInTheDocument()
    expect(screen.getByText('Family: fam_verma')).toBeInTheDocument()

    const addSent = rsvpPayloads[0]
    expect(addSent.add_guests[0].comfort_requirement).toBe('COLD_SENSITIVE')
    expect(addSent.add_guests[0].companion_group_id).toBe('comp_verma')

    // 2. Edit G1 changing only name -> preserves REQUIRES_WARM and comp_senior
    fireEvent.click(screen.getByRole('button', { name: 'Edit guest G1' }))
    fireEvent.change(screen.getByLabelText(/Full Name \*/i), {
      target: { value: 'Dadi Kamla Ji' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }))

    await waitFor(() => {
      expect(screen.getByText('Dadi Kamla Ji')).toBeInTheDocument()
    })
    const edit1 = rsvpPayloads[1].update_guests[0]
    expect(edit1.comfort_requirement).toBe('REQUIRES_WARM')
    expect(edit1.companion_group_id).toBe('comp_senior')

    // 3. Clear companion_group_id -> sends explicit null; reset comfort_requirement -> sends STANDARD
    fireEvent.click(screen.getByRole('button', { name: 'Edit guest G1' }))
    fireEvent.change(screen.getByLabelText(/^Companion Group ID$/i), {
      target: { value: '' },
    })
    fireEvent.change(screen.getByLabelText(/Winter Comfort Requirement/i), {
      target: { value: 'STANDARD' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }))

    await waitFor(() => {
      expect(
        screen.queryByText('Companion: comp_senior'),
      ).not.toBeInTheDocument()
    })
    const edit2 = rsvpPayloads[2].update_guests[0]
    expect(edit2.companion_group_id).toBeNull()
    expect(edit2.comfort_requirement).toBe('STANDARD')
    expect(screen.queryByText('Requires Warm')).not.toBeInTheDocument()
  })

  it('displays staged update overlay for comfort_requirement and companion_group_id and exposes CSV guidance with both metadata columns', async () => {
    const planWithStagedEdit = makePlan({
      pending_rsvp_changes: {
        add_guests: [],
        cancel_guest_ids: [],
        update_guests: [
          {
            guest_id: 'G2',
            comfort_requirement: 'PREFERS_SHELTERED',
            companion_group_id: 'comp_staged_2',
          },
        ],
      },
    })
    const csvImportedGuest: Guest = {
      ...BASE_GUESTS[1],
      guest_id: 'CSV-10',
      name: 'Kavita Nair',
      comfort_requirement: 'COLD_SENSITIVE',
      companion_group_id: 'comp_csv',
    }
    const rsvpPayloads: unknown[] = []

    localStorage.setItem('shaadi_active_plan_id', planWithStagedEdit.plan_id)
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url.endsWith('/health')) return jsonResponse({ status: 'ok' })
      if (url.endsWith(`/seating/plans/${planWithStagedEdit.plan_id}`)) {
        return jsonResponse(planWithStagedEdit)
      }
      if (url.endsWith('/venues/validate')) return jsonResponse(VALIDATION_METRICS)
      if (
        url.endsWith(
          `/seating/plans/${planWithStagedEdit.plan_id}/cold-wave/proposal`,
        )
      ) {
        return jsonResponse({ detail: 'None pending' }, 404)
      }
      if (url.endsWith('/guests/upload-csv')) {
        const res: CsvUploadResponse = {
          s3_bucket: 'bucket',
          s3_key: 'uploads/guests/meta.csv',
          row_count: 1,
          guests: [csvImportedGuest],
          warnings: [],
        }
        return jsonResponse(res)
      }
      if (url.endsWith('/guests/import')) {
        const res: CsvImportResponse = {
          valid: true,
          guest_count: 1,
          guests: [csvImportedGuest],
          warnings: [],
          errors: [],
        }
        return jsonResponse(res)
      }
      if (url.includes(`/seating/plans/${planWithStagedEdit.plan_id}/rsvp`)) {
        rsvpPayloads.push(JSON.parse(String(init?.body ?? '{}')))
        return jsonResponse({
          plan_id: planWithStagedEdit.plan_id,
          current_version: 1,
          current_revision: 3,
          staged_changes: rsvpPayloads[0],
          projected_active_guests: 3,
          added_count: 1,
          cancelled_count: 0,
          updated_count: 1,
        })
      }
      return jsonResponse({ detail: 'Unhandled' }, 404)
    })

    render(<App />)
    await openGuestManagement()

    // Staged update overlay renders updated comfort & companion for G2
    expect(screen.getByText('Prefers Sheltered')).toBeInTheDocument()
    expect(screen.getByText('Companion: comp_staged_2')).toBeInTheDocument()

    // Edit modal pre-populates staged comfort & companion values
    fireEvent.click(screen.getByRole('button', { name: 'Edit guest G2' }))
    expect(
      (screen.getByLabelText(/Winter Comfort Requirement/i) as HTMLSelectElement)
        .value,
    ).toBe('PREFERS_SHELTERED')
    expect(
      (screen.getByLabelText(/^Companion Group ID$/i) as HTMLInputElement).value,
    ).toBe('comp_staged_2')
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))

    // CSV guidance lists both columns and accepted enum values, and import preserves them
    fireEvent.click(screen.getByRole('button', { name: /Upload Guest CSV/i }))
    expect(screen.getByText(/companion_group_id, comfort_requirement/i)).toBeInTheDocument()
    expect(
      screen.getByText(
        /REQUIRES_WARM, COLD_SENSITIVE, PREFERS_SHELTERED, STANDARD/i,
      ),
    ).toBeInTheDocument()

    const fileInput = document.querySelector(
      'input[type="file"]',
    ) as HTMLInputElement
    fireEvent.change(fileInput, {
      target: {
        files: [new File(['guest_id,name\nCSV-10,Kavita Nair\n'], 'm.csv')],
      },
    })

    await waitFor(() => {
      expect(
        screen.getByRole('button', { name: /Stage New Guests as RSVP Additions/i }),
      ).toBeEnabled()
    })
    fireEvent.click(
      screen.getByRole('button', { name: /Stage New Guests as RSVP Additions/i }),
    )
    await waitFor(() => {
      expect(rsvpPayloads).toHaveLength(1)
    })
    const sent = rsvpPayloads[0] as { add_guests: Guest[] }
    expect(sent.add_guests[0].comfort_requirement).toBe('COLD_SENSITIVE')
    expect(sent.add_guests[0].companion_group_id).toBe('comp_csv')
  })

  it('locks guest mutations while a Cold Wave proposal is pending, preserves read-only search/filtering, and unlocks after approval/rejection', async () => {
    const proposal = makePendingProposal()
    let currentPlan = makePlan({
      pending_cold_wave_proposal: proposal,
    })

    let uploadCalls = 0
    let importCalls = 0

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
        currentPlan = makePlan({
          revision: 3,
          pending_cold_wave_proposal: null,
        })
        return jsonResponse(currentPlan)
      }
      if (url.endsWith('/guests/upload-csv')) {
        uploadCalls += 1
        const res: CsvUploadResponse = {
          s3_bucket: 'bucket',
          s3_key: 'uploads/guests/locked.csv',
          row_count: 1,
          guests: [{ ...BASE_GUESTS[1], guest_id: 'CSV-LOCK', name: 'Lock CSV' }],
          warnings: [],
        }
        return jsonResponse(res)
      }
      if (url.endsWith('/guests/import')) {
        importCalls += 1
        const res: CsvImportResponse = {
          valid: true,
          guest_count: 1,
          guests: [{ ...BASE_GUESTS[1], guest_id: 'CSV-LOCK', name: 'Lock CSV' }],
          warnings: [],
          errors: [],
        }
        return jsonResponse(res)
      }
      return jsonResponse({ detail: 'Unhandled' }, 404)
    })

    render(<App />)
    await openGuestManagement()

    const lockNotice = screen.getByTestId('guest-pending-cold-wave-notice')
    expect(within(lockNotice).getByText(/cwp-gm-lock/i)).toBeInTheDocument()

    expect(
      screen.getByRole('button', { name: /Upload Guest CSV/i }),
    ).toBeDisabled()
    expect(screen.getByRole('button', { name: /Add Guest/i })).toBeDisabled()
    expect(
      screen.getByRole('button', { name: 'Edit guest G1' }),
    ).toBeDisabled()
    expect(
      screen.getByRole('button', { name: 'Cancel RSVP G1' }),
    ).toBeDisabled()
    expect(uploadCalls).toBe(0)
    expect(importCalls).toBe(0)

    // Read-only search & filter stay available
    const searchInput = screen.getByPlaceholderText(
      /Search guest name, ID, family, or companion/i,
    )
    expect(searchInput).toBeEnabled()
    fireEvent.change(searchInput, { target: { value: 'Aarav' } })
    expect(screen.getByText('Aarav Kapoor')).toBeInTheDocument()
    expect(screen.queryByText('Dadi Kamla')).not.toBeInTheDocument()
    fireEvent.change(searchInput, { target: { value: '' } })

    // Navigate to Cold Wave Mode via notice action and reject the proposal
    fireEvent.click(
      within(lockNotice).getByRole('button', {
        name: /Review in Cold Wave Mode/i,
      }),
    )
    await waitFor(() => {
      expect(
        screen.getByRole('heading', { name: 'Cold Wave Mode' }),
      ).toBeInTheDocument()
    })
    fireEvent.click(screen.getByRole('button', { name: 'Reject Proposal' }))
    fireEvent.click(screen.getByRole('button', { name: /Confirm Rejection/i }))
    await waitFor(() => {
      expect(
        screen.getByTestId('cold-wave-resolved-banner'),
      ).toBeInTheDocument()
    })

    // Return to Guest Management: controls (including Upload Guest CSV) re-enable without app restart
    await openGuestManagement()
    expect(
      screen.queryByTestId('guest-pending-cold-wave-notice'),
    ).not.toBeInTheDocument()
    const uploadCsvButton = screen.getByRole('button', {
      name: /Upload Guest CSV/i,
    })
    expect(uploadCsvButton).toBeEnabled()
    expect(screen.getByRole('button', { name: /Add Guest/i })).toBeEnabled()
    expect(screen.getByRole('button', { name: 'Edit guest G1' })).toBeEnabled()
    expect(
      screen.getByRole('button', { name: 'Cancel RSVP G1' }),
    ).toBeEnabled()

    // CSV file input is enabled again after proposal rejection
    fireEvent.click(uploadCsvButton)
    const unlockedFileInput = document.querySelector(
      'input[type="file"]',
    ) as HTMLInputElement
    expect(unlockedFileInput).toBeEnabled()
  })

  it('blocks CSV file chooser, synthetic uploads, draft replacement, and RSVP staging when a pending proposal arrives while the CSV panel is open', async () => {
    const conflictProposal: ColdWaveProposal = {
      ...makePendingProposal(),
      proposal_id: 'cwp-csv-lock',
    }
    let currentPlan = makePlan({ pending_cold_wave_proposal: null })
    let uploadCalls = 0
    let importCalls = 0
    let rsvpCalls = 0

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
        uploadCalls += 1
        const res: CsvUploadResponse = {
          s3_bucket: 'bucket',
          s3_key: 'uploads/guests/preloaded.csv',
          row_count: 1,
          guests: [
            { ...BASE_GUESTS[1], guest_id: 'CSV-PRE', name: 'Preloaded CSV' },
          ],
          warnings: [],
        }
        return jsonResponse(res)
      }
      if (url.endsWith('/guests/import')) {
        importCalls += 1
        const res: CsvImportResponse = {
          valid: true,
          guest_count: 1,
          guests: [
            { ...BASE_GUESTS[1], guest_id: 'CSV-PRE', name: 'Preloaded CSV' },
          ],
          warnings: [],
          errors: [],
        }
        return jsonResponse(res)
      }
      if (url.includes(`/seating/plans/${currentPlan.plan_id}/rsvp`)) {
        rsvpCalls += 1
        currentPlan = makePlan({
          revision: 3,
          pending_cold_wave_proposal: conflictProposal,
        })
        return jsonResponse(
          {
            detail:
              "Plan 'plan-gm-43b2' has pending Cold Wave proposal 'cwp-csv-lock'.",
          },
          409,
        )
      }
      return jsonResponse({ detail: 'Unhandled' }, 404)
    })

    // Part A: Unparsed open CSV panel locks when a pending proposal arrives via 409 sync
    render(<App />)
    await openGuestManagement()

    fireEvent.click(screen.getByRole('button', { name: /Upload Guest CSV/i }))
    expect(
      screen.queryByTestId('csv-panel-pending-lock'),
    ).not.toBeInTheDocument()

    // Trigger 409 conflict via row Cancel RSVP while panel stays open with no parsed CSV
    fireEvent.click(screen.getByRole('button', { name: 'Cancel RSVP G2' }))

    await waitFor(() => {
      expect(
        screen.getByTestId('csv-panel-pending-lock'),
      ).toBeInTheDocument()
    })
    expect(
      within(screen.getByTestId('csv-panel-pending-lock')).getByText(
        /cwp-csv-lock/i,
      ),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: /Upload Guest CSV/i }),
    ).toBeDisabled()

    const lockedInput = document.querySelector(
      'input[type="file"]',
    ) as HTMLInputElement
    expect(lockedInput).toBeDisabled()

    // Synthetic file-change event cannot trigger upload/import requests while locked
    fireEvent.change(lockedInput, {
      target: {
        files: [new File(['guest_id,name\nCSV-LOCK,Lock CSV\n'], 'l.csv')],
      },
    })
    expect(uploadCalls).toBe(0)
    expect(importCalls).toBe(0)
    expect(rsvpCalls).toBe(1)
    expect(
      screen.getByText(
        /CSV upload and import are locked while Cold Wave proposal cwp-csv-lock is pending/i,
      ),
    ).toBeInTheDocument()

    // Part B: Pre-parsed CSV panel locks both Load as New Draft & Stage New Guests when proposal arrives
    cleanup()
    currentPlan = makePlan({ pending_cold_wave_proposal: null })
    render(<App />)
    await openGuestManagement()

    fireEvent.click(screen.getByRole('button', { name: /Upload Guest CSV/i }))
    const initialInput = document.querySelector(
      'input[type="file"]',
    ) as HTMLInputElement
    fireEvent.change(initialInput, {
      target: {
        files: [new File(['guest_id,name\nCSV-PRE,Preloaded CSV\n'], 'p.csv')],
      },
    })
    await waitFor(() => {
      expect(
        screen.getByRole('button', {
          name: /Stage New Guests as RSVP Additions/i,
        }),
      ).toBeEnabled()
    })
    expect(uploadCalls).toBe(1)
    expect(importCalls).toBe(1)

    fireEvent.click(
      screen.getByRole('button', {
        name: /Stage New Guests as RSVP Additions/i,
      }),
    )
    await waitFor(() => {
      expect(
        screen.getByTestId('csv-pending-proposal-warning'),
      ).toBeInTheDocument()
    })
    expect(
      screen.getByRole('button', { name: /Load as New Draft/i }),
    ).toBeDisabled()
    expect(
      screen.getByRole('button', {
        name: /Stage New Guests as RSVP Additions/i,
      }),
    ).toBeDisabled()
    expect(
      document.querySelector('input[type="file"]') as HTMLInputElement,
    ).toBeDisabled()
    expect(rsvpCalls).toBe(2)

    // Clicking disabled buttons or synthetic upload does not trigger extra calls
    fireEvent.click(screen.getByRole('button', { name: /Load as New Draft/i }))
    fireEvent.click(
      screen.getByRole('button', {
        name: /Stage New Guests as RSVP Additions/i,
      }),
    )
    expect(uploadCalls).toBe(1)
    expect(importCalls).toBe(1)
    expect(rsvpCalls).toBe(2)
  })

  it('shows saveDraftGuest failure inline inside the Guest modal, preserves user input, and clears on successful retry', async () => {
    const currentPlan = makePlan({ revision: undefined })
    let failRsvp = true

    localStorage.setItem('shaadi_active_plan_id', currentPlan.plan_id)
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url.endsWith('/health')) return jsonResponse({ status: 'ok' })
      if (url.endsWith(`/seating/plans/${currentPlan.plan_id}`)) {
        return jsonResponse(currentPlan)
      }
      if (url.endsWith('/venues/validate')) return jsonResponse(VALIDATION_METRICS)
      if (url.endsWith(`/seating/plans/${currentPlan.plan_id}/cold-wave/proposal`)) {
        return jsonResponse({ detail: 'None pending' }, 404)
      }
      if (url.includes(`/seating/plans/${currentPlan.plan_id}/rsvp`)) {
        if (failRsvp) {
          return jsonResponse(
            { detail: 'Cannot stage update: duplicate group lock.' },
            422,
          )
        }
        const body = JSON.parse(String(init?.body ?? '{}'))
        return jsonResponse({
          plan_id: currentPlan.plan_id,
          current_version: 1,
          current_revision: 2,
          staged_changes: body,
          projected_active_guests: 2,
          added_count: 0,
          cancelled_count: 0,
          updated_count: 1,
        })
      }
      return jsonResponse({ detail: 'Unhandled' }, 404)
    })

    render(<App />)
    await openGuestManagement()

    // Missing revision displays r— cleanly without guessing
    expect(screen.getByTestId('guest-plan-status-badge')).toHaveTextContent(
      'Plan plan-gm-43b2 · v1 · r—',
    )

    fireEvent.click(screen.getByRole('button', { name: 'Edit guest G2' }))
    fireEvent.change(screen.getByLabelText(/Full Name \*/i), {
      target: { value: 'Aarav Retry Name' },
    })
    fireEvent.change(screen.getByLabelText(/^Companion Group ID$/i), {
      target: { value: 'comp_retry' },
    })
    fireEvent.change(screen.getByLabelText(/Winter Comfort Requirement/i), {
      target: { value: 'REQUIRES_WARM' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }))

    await waitFor(() => {
      expect(
        screen.getByTestId('guest-modal-inline-error'),
      ).toBeInTheDocument()
    })
    expect(
      within(screen.getByTestId('guest-modal-inline-error')).getByText(
        /Cannot stage update: duplicate group lock\./i,
      ),
    ).toBeInTheDocument()

    // Form inputs remain preserved after failed save
    expect(
      (screen.getByLabelText(/Full Name \*/i) as HTMLInputElement).value,
    ).toBe('Aarav Retry Name')
    expect(
      (screen.getByLabelText(/^Companion Group ID$/i) as HTMLInputElement).value,
    ).toBe('comp_retry')
    expect(
      (screen.getByLabelText(/Winter Comfort Requirement/i) as HTMLSelectElement)
        .value,
    ).toBe('REQUIRES_WARM')

    // Retry succeeds -> modal closes cleanly
    failRsvp = false
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }))
    await waitFor(() => {
      expect(
        screen.queryByTestId('guest-modal-inline-error'),
      ).not.toBeInTheDocument()
      expect(
        screen.queryByRole('heading', { name: /Edit Guest \(G2\)/i }),
      ).not.toBeInTheDocument()
    })
  })
})
