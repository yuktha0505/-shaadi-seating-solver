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
import { SeatingProvider, useSeating } from '../context/SeatingContext'
import { ExportPage, buildExportFilename } from '../pages/ExportPage'
import type {
  ColdWaveProposal,
  ColdWaveProposalResponse,
  Guest,
  PlanExportResponse,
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
  venue_id: 'venue-export-cw',
  name: 'Royal Winter Courtyard',
  default_max_wheelchairs_per_accessible_table: 2,
  zones: [
    {
      zone_id: 'north_wing',
      name: 'North Heated Wing',
      thermal_classification: 'warm_heated',
      operational_state: 'NORMAL',
    },
    {
      zone_id: 'south_wing',
      name: 'South Heated Wing',
      thermal_classification: 'warm_heated',
      operational_state: 'NORMAL',
    },
  ],
  tables: [
    {
      table_id: 'T_NORTH',
      label: 'North Table 1',
      capacity: 8,
      zone: 'warm_heated',
      zone_id: 'north_wing',
      wheelchair_accessible: true,
      max_wheelchairs: 2,
      has_heating_shelter: true,
      draught_exposed: false,
    },
    {
      table_id: 'T_SOUTH',
      label: 'South Table 1',
      capacity: 8,
      zone: 'warm_heated',
      zone_id: 'south_wing',
      wheelchair_accessible: true,
      max_wheelchairs: 2,
      has_heating_shelter: true,
      draught_exposed: false,
    },
  ],
}

const VALIDATION_METRICS: VenueValidateResponse = {
  valid: true,
  metrics: {
    venue_id: TEST_VENUE.venue_id,
    table_count: 2,
    total_capacity: 16,
    accessible_table_count: 2,
    accessible_wheelchair_slots: 4,
    warm_sheltered_seats: 16,
    cold_draught_seats: 0,
    vip_stage_seats: 0,
  },
  warnings: [],
  errors: [],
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

function makeBasePlan(overrides: Partial<StoredSeatingPlan> = {}): StoredSeatingPlan {
  const guests = overrides.active_guests ?? [
    makeGuest({
      guest_id: 'G1',
      name: 'Dadi Kamla',
      elderly: true,
      wheelchair_required: true,
      vip: true,
      family_group_id: 'FAM_A',
      companion_group_id: 'COMP_1',
      comfort_requirement: 'REQUIRES_WARM',
      preferences: {
        preferred_zones: ['warm_heated'],
        prefer_warm_seating: true,
        prefer_quiet_zone: true,
        prefer_with_family: true,
        pinned_table_id: 'T_NORTH',
      },
    }),
    makeGuest({
      guest_id: 'G2',
      name: 'Rohan Sharma',
      family_group_id: 'FAM_A',
      companion_group_id: 'COMP_1',
      comfort_requirement: 'COLD_SENSITIVE',
    }),
    makeGuest({
      guest_id: 'G3',
      name: 'Meera Iyer',
      family_group_id: 'FAM_B',
      comfort_requirement: 'STANDARD',
    }),
  ]
  return {
    plan_id: 'plan-exp-cw',
    version: 3,
    revision: 7,
    venue: TEST_VENUE,
    active_guests: guests,
    assignments: [
      {
        guest_id: 'G1',
        guest_name: 'Dadi Kamla',
        table_id: 'T_NORTH',
        table_label: 'North Table 1',
        zone: 'warm_heated',
        rationale: ['Pinned north wing'],
      },
      {
        guest_id: 'G2',
        guest_name: 'Rohan Sharma',
        table_id: 'T_NORTH',
        table_label: 'North Table 1',
        zone: 'warm_heated',
        rationale: ['Companion group'],
      },
      {
        guest_id: 'G3',
        guest_name: 'Meera Iyer',
        table_id: 'T_SOUTH',
        table_label: 'South Table 1',
        zone: 'warm_heated',
        rationale: ['South wing'],
      },
    ],
    table_summaries: [
      {
        table_id: 'T_NORTH',
        label: 'North Table 1',
        zone: 'warm_heated',
        capacity: 8,
        assigned_count: 2,
        wheelchair_count: 1,
        max_wheelchairs: 2,
        elderly_count: 1,
        vip_count: 1,
        guest_ids: ['G1', 'G2'],
      },
      {
        table_id: 'T_SOUTH',
        label: 'South Table 1',
        zone: 'warm_heated',
        capacity: 8,
        assigned_count: 1,
        wheelchair_count: 0,
        max_wheelchairs: 2,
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
      total_guests_checked: guests.length,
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
  const proposedZones = TEST_VENUE.zones!.map((z) =>
    z.zone_id === 'north_wing'
      ? { ...z, operational_state: 'HEATER_FAILURE' as const }
      : { ...z },
  )
  return {
    proposal_id: 'cwp-exp-201',
    plan_id: 'plan-exp-cw',
    base_version: 3,
    base_revision: 7,
    target_zone_id: 'north_wing',
    target_operational_state: 'HEATER_FAILURE',
    previous_zones: TEST_VENUE.zones!.map((z) => ({ ...z })),
    proposed_zones: proposedZones,
    allow_pin_override: true,
    proposed_assignments: [
      {
        guest_id: 'G1',
        guest_name: 'Dadi Kamla',
        table_id: 'T_SOUTH',
        table_label: 'South Table 1',
        zone: 'warm_heated',
        rationale: ['Relocated from failed north_wing'],
      },
      {
        guest_id: 'G2',
        guest_name: 'Rohan Sharma',
        table_id: 'T_SOUTH',
        table_label: 'South Table 1',
        zone: 'warm_heated',
        rationale: ['Companion relocated'],
      },
      {
        guest_id: 'G3',
        guest_name: 'Meera Iyer',
        table_id: 'T_SOUTH',
        table_label: 'South Table 1',
        zone: 'warm_heated',
        rationale: ['Unchanged'],
      },
    ],
    proposed_table_summaries: [
      {
        table_id: 'T_NORTH',
        label: 'North Table 1',
        zone: 'warm_heated',
        capacity: 8,
        assigned_count: 0,
        wheelchair_count: 0,
        max_wheelchairs: 2,
        elderly_count: 0,
        vip_count: 0,
        guest_ids: [],
      },
      {
        table_id: 'T_SOUTH',
        label: 'South Table 1',
        zone: 'warm_heated',
        capacity: 8,
        assigned_count: 3,
        wheelchair_count: 1,
        max_wheelchairs: 2,
        elderly_count: 1,
        vip_count: 1,
        guest_ids: ['G1', 'G2', 'G3'],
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
      total_tables_used: 1,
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
    solve_duration_ms: 35,
    unprotected_guests: [],
    overridden_pins: [
      {
        guest_id: 'G1',
        guest_name: 'Dadi Kamla',
        pinned_table_id: 'T_NORTH',
        assigned_table_id: 'T_SOUTH',
        reason: 'Moved from failed north_wing to south_wing',
      },
    ],
    diagnostics: ['Moved G1 and G2 to South Wing'],
    created_at: '2026-12-17T12:00:00Z',
    ...overrides,
  }
}

async function openNavPage(buttonRegex: RegExp, headingRegex: RegExp) {
  const nav = screen.getByRole('navigation')
  fireEvent.click(within(nav).getByRole('button', { name: buttonRegex }))
  await waitFor(() => {
    expect(screen.getByRole('heading', { name: headingRegex })).toBeInTheDocument()
  })
}

function setupDownloadMocks() {
  const downloadedFilenames: string[] = []
  const downloadedBlobs: Blob[] = []
  const createObjectUrlSpy = vi.fn(() => 'blob:mock-download')
  const revokeObjectUrlSpy = vi.fn()
  Object.defineProperty(URL, 'createObjectURL', {
    configurable: true,
    writable: true,
    value: (blob: Blob) => {
      downloadedBlobs.push(blob)
      return createObjectUrlSpy()
    },
  })
  Object.defineProperty(URL, 'revokeObjectURL', {
    configurable: true,
    writable: true,
    value: revokeObjectUrlSpy,
  })
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    downloadedFilenames.push(this.download)
  })
  return { downloadedFilenames, downloadedBlobs }
}

describe('Step 4.3B.5 — Export UI Integration & Cross-Feature Regression', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('1. displays plan ID, version, revision, revision-tagged filenames, missing-revision r— fallback, and untouched backend CSV bytes', async () => {
    expect(
      buildExportFilename({
        plan_id: 'p1',
        version: 3,
        revision: 7,
        format: 'csv',
      }),
    ).toBe('p1-v3-r7.csv')
    expect(
      buildExportFilename({
        plan_id: 'p1',
        version: 3,
        revision: undefined,
        format: 'json',
      }),
    ).toBe('p1-v3.json')

    const planWithRevision = makeBasePlan({ version: 3, revision: 7 })
    const legacyPlanNoRevision = makeBasePlan({
      plan_id: 'plan-legacy-norev',
      version: 2,
      revision: undefined,
    })
    const { downloadedFilenames, downloadedBlobs } = setupDownloadMocks()

    const fullBackendCsv =
      'plan_id,version,revision,guest_id,guest_name,table_id,table_label,zone,zone_id,zone_name,operational_state,elderly,wheelchair_required,vip,comfort_requirement,family_group_id,companion_group_id,rationale\n' +
      'plan-exp-cw,3,7,G1,Dadi Kamla,T_NORTH,North Table 1,warm_heated,north_wing,North Heated Wing,NORMAL,True,True,True,REQUIRES_WARM,FAM_A,COMP_1,Pinned north wing\n'

    localStorage.setItem('shaadi_active_plan_id', planWithRevision.plan_id)
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url.endsWith('/health')) return jsonResponse({ status: 'ok' })
      if (url.endsWith(`/seating/plans/${planWithRevision.plan_id}`)) {
        return jsonResponse(planWithRevision)
      }
      if (url.endsWith(`/seating/plans/${legacyPlanNoRevision.plan_id}`)) {
        return jsonResponse(legacyPlanNoRevision)
      }
      if (url.endsWith('/venues/validate')) {
        return jsonResponse(VALIDATION_METRICS)
      }
      if (url.includes('/cold-wave/proposal')) {
        return jsonResponse({ detail: 'None pending' }, 404)
      }
      if (url.endsWith(`/seating/plans/${planWithRevision.plan_id}/export`)) {
        const resp: PlanExportResponse = {
          plan_id: planWithRevision.plan_id,
          version: 3,
          revision: 7,
          format: 'csv',
          s3_bucket: 'exports-bucket',
          s3_key: 'exports/plan-exp-cw/v3/r7_abc_seating.csv',
          byte_size: fullBackendCsv.length,
          presigned_url:
            '/api/v1/seating/plans/plan-exp-cw/exports/download?s3_key=exports/plan-exp-cw/v3/r7_abc_seating.csv&mode=stream',
          expires_in_seconds: 300,
        }
        return jsonResponse(resp)
      }
      if (url.endsWith(`/seating/plans/${legacyPlanNoRevision.plan_id}/export`)) {
        const resp: PlanExportResponse = {
          plan_id: legacyPlanNoRevision.plan_id,
          version: 2,
          revision: undefined,
          format: 'json',
          s3_bucket: 'exports-bucket',
          s3_key: 'exports/plan-legacy-norev/v2/abc_seating.json',
          byte_size: 512,
          presigned_url: null,
          expires_in_seconds: null,
        }
        return jsonResponse(resp)
      }
      if (url.includes('/exports/download')) {
        return new Response(fullBackendCsv, {
          status: 200,
          headers: { 'Content-Type': 'text/csv' },
        })
      }
      return jsonResponse({ detail: 'Unhandled' }, 404)
    })

    render(<App />)
    await openNavPage(/Export Plan/i, /Export Seating Plan/i)

    expect(screen.getByTestId('export-plan-status')).toHaveTextContent(
      'Plan plan-exp-cw · Version v3 · r7 · 3 active guest assignments',
    )

    fireEvent.click(screen.getByRole('button', { name: /Export & Download CSV/i }))
    await waitFor(() => {
      expect(screen.getByTestId('export-history-revision')).toHaveTextContent('r7')
    })

    expect(downloadedFilenames).toEqual(['plan-exp-cw-v3-r7.csv'])
    expect(downloadedBlobs).toHaveLength(1)
    expect(downloadedBlobs[0].size).toBe(fullBackendCsv.length)
    expect(screen.getByRole('link', { name: /Download Again/i })).toHaveAttribute(
      'download',
      'plan-exp-cw-v3-r7.csv',
    )

    // Verify missing revision renders r— and omits fabricated revision in filename
    cleanup()
    localStorage.setItem('shaadi_active_plan_id', legacyPlanNoRevision.plan_id)
    render(<App />)
    await openNavPage(/Export Plan/i, /Export Seating Plan/i)

    expect(screen.getByTestId('export-plan-status')).toHaveTextContent(
      'Plan plan-legacy-norev · Version v2 · r— · 3 active guest assignments',
    )

    fireEvent.click(screen.getByRole('button', { name: /Export & Download JSON/i }))
    await waitFor(() => {
      expect(screen.getByTestId('export-history-revision')).toHaveTextContent('r—')
    })
    expect(downloadedFilenames[1]).toBe('plan-legacy-norev-v2.json')
    expect(screen.getByRole('link', { name: /Download Again/i })).toHaveAttribute(
      'download',
      'plan-legacy-norev-v2.json',
    )
  })

  it('2. shows active-plan-only Cold Wave notice & staged RSVP warning with navigation, and excludes unapproved proposals', async () => {
    const proposal = makeProposal({
      proposal_id: 'cwp-warn-202',
      base_version: 3,
      base_revision: 8,
    })
    const stagedRsvp: RsvpChangeRequest = {
      add_guests: [makeGuest({ guest_id: 'G_LATE', name: 'Nani Late' })],
      cancel_guest_ids: ['G3'],
      update_guests: [{ guest_id: 'G2', vip: true }],
    }
    const currentPlan = makeBasePlan({
      version: 3,
      revision: 8,
      pending_rsvp_changes: stagedRsvp,
      pending_cold_wave_proposal: proposal,
    })
    const { downloadedFilenames, downloadedBlobs } = setupDownloadMocks()

    // Active CSV retains T_NORTH / north_wing (NOT T_SOUTH from unapproved proposal)
    const activeCsv =
      'plan_id,version,revision,guest_id,table_id,zone_id,operational_state\n' +
      'plan-exp-cw,3,8,G1,T_NORTH,north_wing,NORMAL\n'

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
        return jsonResponse(proposal)
      }
      if (url.endsWith(`/seating/plans/${currentPlan.plan_id}/export`)) {
        return jsonResponse({
          plan_id: currentPlan.plan_id,
          version: 3,
          revision: 8,
          format: 'csv',
          s3_bucket: 'exports-bucket',
          s3_key: 'exports/plan-exp-cw/v3/r8_active.csv',
          byte_size: activeCsv.length,
          presigned_url:
            '/api/v1/seating/plans/plan-exp-cw/exports/download?s3_key=exports/plan-exp-cw/v3/r8_active.csv&mode=stream',
          expires_in_seconds: 300,
        } satisfies PlanExportResponse)
      }
      if (url.includes('/exports/download')) {
        return new Response(activeCsv, { status: 200 })
      }
      return jsonResponse({ detail: 'Unhandled' }, 404)
    })

    render(<App />)
    await openNavPage(/Export Plan/i, /Export Seating Plan/i)

    const cwNotice = screen.getByTestId('export-pending-cold-wave-notice')
    expect(cwNotice).toHaveTextContent(/currently approved active plan only/i)
    expect(cwNotice).toHaveTextContent(/cwp-exp-201|cwp-warn-202/i)
    expect(cwNotice).toHaveTextContent(/excluded until approved/i)

    const rsvpNotice = screen.getByTestId('export-pending-rsvp-notice')
    expect(rsvpNotice).toHaveTextContent(/\+1 added, -1 cancelled, 1 updated/i)
    expect(rsvpNotice).toHaveTextContent(/not yet included/i)

    // Exporting still downloads only active-plan data with active v3 r8 filename
    fireEvent.click(screen.getByRole('button', { name: /Export & Download CSV/i }))
    await waitFor(() => {
      expect(downloadedFilenames).toEqual(['plan-exp-cw-v3-r8.csv'])
    })
    expect(downloadedBlobs).toHaveLength(1)
    expect(downloadedBlobs[0].size).toBe(activeCsv.length)

    // Notice actions navigate cleanly to Cold Wave Mode and RSVP Reoptimization
    fireEvent.click(
      within(screen.getByTestId('export-pending-rsvp-notice')).getByRole('button', {
        name: 'Open RSVP Reoptimization',
      }),
    )
    await waitFor(() => {
      expect(
        screen.getByRole('heading', { name: /RSVP Delta Reoptimization/i }),
      ).toBeInTheDocument()
    })

    await openNavPage(/Export Plan/i, /Export Seating Plan/i)
    fireEvent.click(
      within(screen.getByTestId('export-pending-cold-wave-notice')).getByRole(
        'button',
        { name: 'Open Cold Wave Mode' },
      ),
    )
    await waitFor(() => {
      expect(
        screen.getByRole('heading', { name: 'Cold Wave Mode' }),
      ).toBeInTheDocument()
    })
  })

  it('3. disables exports during global busy operations and plan transitions, deduplicates clicks, and surfaces failures without recording history', async () => {
    const planA = makeBasePlan({ plan_id: 'plan-busy-a', version: 1, revision: 1 })
    const planB = makeBasePlan({ plan_id: 'plan-busy-b', version: 2, revision: 4 })
    let resolvePlanBLoad: ((res: Response) => void) | null = null
    let resolvePendingRsvp: ((res: Response) => void) | null = null
    let resolveDeferredExport: ((res: Response) => void) | null = null
    let deferNextExport = false
    let exportCalls = 0
    let failExport = false
    let failDownload = false
    setupDownloadMocks()

    localStorage.setItem('shaadi_active_plan_id', planA.plan_id)

    vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url.endsWith('/health')) return Promise.resolve(jsonResponse({ status: 'ok' }))
      if (url.endsWith(`/seating/plans/${planA.plan_id}`)) {
        return Promise.resolve(jsonResponse(planA))
      }
      if (url.endsWith(`/seating/plans/${planB.plan_id}`)) {
        return new Promise<Response>((resolve) => {
          resolvePlanBLoad = resolve
        })
      }
      if (url.endsWith('/venues/validate')) {
        return Promise.resolve(jsonResponse(VALIDATION_METRICS))
      }
      if (url.includes('/cold-wave/proposal')) {
        return Promise.resolve(jsonResponse({ detail: 'None pending' }, 404))
      }
      if (url.includes(`/seating/plans/${planA.plan_id}/rsvp`)) {
        return new Promise<Response>((resolve) => {
          resolvePendingRsvp = resolve
        })
      }
      if (url.includes('/exports/download')) {
        if (failDownload) {
          return Promise.resolve(new Response('Download error', { status: 500 }))
        }
        return Promise.resolve(new Response('guest_id,table_id\nG1,T_NORTH\n', { status: 200 }))
      }
      if (url.endsWith('/export')) {
        exportCalls += 1
        if (failExport) {
          return Promise.resolve(jsonResponse({ detail: 'S3 bucket unavailable' }, 503))
        }
        const okResp = jsonResponse({
          plan_id: planB.plan_id,
          version: 2,
          revision: 4,
          format: 'csv',
          s3_bucket: 'exports-bucket',
          s3_key: 'exports/plan-busy-b/v2/r4_file.csv',
          byte_size: 44,
          presigned_url: null,
          expires_in_seconds: null,
        } satisfies PlanExportResponse)
        if (deferNextExport) {
          return new Promise<Response>((resolve) => {
            resolveDeferredExport = resolve
          })
        }
        return Promise.resolve(okResp)
      }
      return Promise.resolve(jsonResponse({ detail: 'Unhandled' }, 404))
    })

    function Harness() {
      const { loadPlanById, stageRsvpChanges } = useSeating()
      return (
        <div>
          <button
            type="button"
            onClick={() =>
              void stageRsvpChanges(
                { add_guests: [], cancel_guest_ids: ['G3'], update_guests: [] },
                'merge',
              )
            }
          >
            Start Busy RSVP
          </button>
          <button type="button" onClick={() => void loadPlanById(planB.plan_id)}>
            Start Plan B Transition
          </button>
          <ExportPage />
        </div>
      )
    }

    render(
      <SeatingProvider>
        <Harness />
      </SeatingProvider>,
    )

    await waitFor(() => {
      expect(screen.getByTestId('export-plan-status')).toHaveTextContent(
        'Plan plan-busy-a · Version v1 · r1',
      )
    })

    const csvBtn = () =>
      screen.getByRole('button', { name: /Export & Download CSV/i })
    const jsonBtn = () =>
      screen.getByRole('button', { name: /Export & Download JSON/i })

    // 1) Busy context operation locks export controls, then releases them once completed
    fireEvent.click(screen.getByRole('button', { name: 'Start Busy RSVP' }))
    await waitFor(() => {
      expect(screen.getByTestId('export-busy-notice')).toBeInTheDocument()
    })
    expect(csvBtn()).toBeDisabled()
    expect(jsonBtn()).toBeDisabled()

    resolvePendingRsvp!(
      jsonResponse({
        plan_id: planA.plan_id,
        current_version: 1,
        current_revision: 2,
        staged_changes: { add_guests: [], cancel_guest_ids: ['G3'], update_guests: [] },
        projected_active_guests: 2,
        added_count: 0,
        cancelled_count: 1,
        updated_count: 0,
      } satisfies RsvpStageResponse),
    )
    await waitFor(() => expect(csvBtn()).toBeEnabled())

    // 2) Active plan transition locks export controls until replacement plan finishes loading
    fireEvent.click(screen.getByRole('button', { name: 'Start Plan B Transition' }))
    await waitFor(() => {
      expect(screen.getByTestId('export-busy-notice')).toBeInTheDocument()
    })
    expect(csvBtn()).toBeDisabled()

    resolvePlanBLoad!(jsonResponse(planB))
    await waitFor(() => {
      expect(screen.getByTestId('export-plan-status')).toHaveTextContent(
        'Plan plan-busy-b · Version v2 · r4',
      )
    })
    expect(csvBtn()).toBeEnabled()

    // 3) Failed export (/export 503 and /exports/download 500) surfaces error without recording history
    failExport = true
    fireEvent.click(csvBtn())
    await waitFor(() => {
      expect(screen.getByTestId('export-error-notice')).toHaveTextContent(
        /S3 bucket unavailable/i,
      )
    })
    expect(screen.queryByText('Completed Exports')).not.toBeInTheDocument()

    failExport = false
    failDownload = true
    fireEvent.click(csvBtn())
    await waitFor(() => {
      expect(screen.getByTestId('export-error-notice')).toHaveTextContent(
        /Download failed with HTTP 500/i,
      )
    })
    expect(screen.queryByText('Completed Exports')).not.toBeInTheDocument()

    // 4) Duplicate clicks while export is in-flight fire only one request; completing clears error & records history
    failDownload = false
    deferNextExport = true
    const callsBefore = exportCalls
    fireEvent.click(csvBtn())
    const generatingBtn = screen.getByRole('button', {
      name: /Generating CSV Export/i,
    })
    expect(generatingBtn).toBeDisabled()
    fireEvent.click(generatingBtn)
    expect(exportCalls - callsBefore).toBe(1)

    resolveDeferredExport!(
      jsonResponse({
        plan_id: planB.plan_id,
        version: 2,
        revision: 4,
        format: 'csv',
        s3_bucket: 'exports-bucket',
        s3_key: 'exports/plan-busy-b/v2/r4_file.csv',
        byte_size: 44,
        presigned_url: null,
        expires_in_seconds: null,
      } satisfies PlanExportResponse),
    )
    await waitFor(() => {
      expect(screen.getByText('Completed Exports')).toBeInTheDocument()
    })
    expect(screen.queryByTestId('export-error-notice')).not.toBeInTheDocument()
    expect(exportCalls - callsBefore).toBe(1)
  })

  it('4. verifies full cross-feature flow: Guest edit + RSVP comfort/companion survive Cold Wave pending locks -> approval updates active export, rejection keeps export unchanged', async () => {
    let currentPlan = makeBasePlan({
      version: 1,
      revision: 1,
    })
    const proposal = makeProposal({
      proposal_id: 'cwp-e2e-flow',
      base_version: 1,
      base_revision: 3,
    })
    const { downloadedFilenames } = setupDownloadMocks()
    const exportedContents: string[] = []

    const csvBeforeDecision =
      'plan_id,version,revision,guest_id,table_id,zone_id,operational_state,comfort_requirement,companion_group_id\n' +
      'plan-exp-cw,1,4,G1,T_NORTH,north_wing,NORMAL,REQUIRES_WARM,COMP_1\n'
    const csvAfterApprove =
      'plan_id,version,revision,guest_id,table_id,zone_id,operational_state,comfort_requirement,companion_group_id\n' +
      'plan-exp-cw,2,5,G1,T_SOUTH,south_wing,NORMAL,REQUIRES_WARM,COMP_1\n'
    const csvAfterReject =
      'plan_id,version,revision,guest_id,table_id,zone_id,operational_state,comfort_requirement,companion_group_id\n' +
      'plan-exp-cw,1,5,G1,T_NORTH,north_wing,NORMAL,REQUIRES_WARM,COMP_1\n'

    localStorage.setItem('shaadi_active_plan_id', currentPlan.plan_id)

    let mode: 'initial' | 'pending' | 'approved' | 'rejected' = 'initial'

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
        return currentPlan.pending_cold_wave_proposal
          ? jsonResponse(currentPlan.pending_cold_wave_proposal)
          : jsonResponse({ detail: 'None pending' }, 404)
      }
      if (url.includes(`/seating/plans/${currentPlan.plan_id}/rsvp`)) {
        const body = JSON.parse(String(init?.body ?? '{}')) as RsvpChangeRequest
        currentPlan = {
          ...currentPlan,
          revision: (currentPlan.revision ?? 1) + 1,
          pending_rsvp_changes: body,
        }
        return jsonResponse({
          plan_id: currentPlan.plan_id,
          current_version: currentPlan.version,
          current_revision: currentPlan.revision ?? 2,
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
      if (url.endsWith(`/seating/plans/${currentPlan.plan_id}/cold-wave/propose`)) {
        mode = 'pending'
        currentPlan = {
          ...currentPlan,
          revision: (currentPlan.revision ?? 1) + 1,
          pending_cold_wave_proposal: {
            ...proposal,
            base_version: currentPlan.version,
            base_revision: currentPlan.revision ?? 3,
          },
        }
        return jsonResponse({
          plan_id: currentPlan.plan_id,
          proposal_created: true,
          current_version: currentPlan.version,
          current_revision: currentPlan.revision ?? 4,
          solver_status: 'OPTIMAL',
          validation_status: 'VALID',
          is_optimal_proven: true,
          stage_statuses: proposal.stage_statuses,
          proposal: currentPlan.pending_cold_wave_proposal,
          diagnostics: proposal.diagnostics,
        } satisfies ColdWaveProposalResponse)
      }
      if (url.endsWith(`/seating/plans/${currentPlan.plan_id}/cold-wave/approve`)) {
        mode = 'approved'
        currentPlan = makeBasePlan({
          version: 2,
          revision: 5,
          venue: {
            ...TEST_VENUE,
            zones: proposal.proposed_zones,
          },
          active_guests: currentPlan.active_guests,
          assignments: proposal.proposed_assignments,
          table_summaries: proposal.proposed_table_summaries,
          pending_rsvp_changes: currentPlan.pending_rsvp_changes,
          pending_cold_wave_proposal: null,
        })
        return jsonResponse(currentPlan)
      }
      if (url.endsWith(`/seating/plans/${currentPlan.plan_id}/cold-wave/reject`)) {
        mode = 'rejected'
        currentPlan = {
          ...currentPlan,
          version: 1,
          revision: 5,
          pending_cold_wave_proposal: null,
        }
        return jsonResponse(currentPlan)
      }
      if (url.endsWith(`/seating/plans/${currentPlan.plan_id}/export`)) {
        const key = `exports/${currentPlan.plan_id}/v${currentPlan.version}/r${currentPlan.revision}_seating.csv`
        return jsonResponse({
          plan_id: currentPlan.plan_id,
          version: currentPlan.version,
          revision: currentPlan.revision,
          format: 'csv',
          s3_bucket: 'exports-bucket',
          s3_key: key,
          byte_size: 120,
          presigned_url: `/api/v1/seating/plans/${currentPlan.plan_id}/exports/download?s3_key=${key}&mode=stream`,
          expires_in_seconds: 300,
        } satisfies PlanExportResponse)
      }
      if (url.includes('/exports/download')) {
        const payload =
          mode === 'approved'
            ? csvAfterApprove
            : mode === 'rejected'
              ? csvAfterReject
              : csvBeforeDecision
        exportedContents.push(payload)
        return new Response(payload, { status: 200 })
      }
      return jsonResponse({ detail: 'Unhandled' }, 404)
    })

    render(<App />)

    // 1. Guest Management: edit G3 comfort_requirement & companion_group_id (r1 -> r2)
    await openNavPage(/Guest Management/i, /Guest Management & RSVP Roster/i)
    fireEvent.click(screen.getByRole('button', { name: 'Edit guest G3' }))
    fireEvent.change(screen.getByLabelText(/Winter Comfort Requirement/i), {
      target: { value: 'COLD_SENSITIVE' },
    })
    fireEvent.change(screen.getByLabelText(/^Companion Group ID$/i), {
      target: { value: 'COMP_SOUTH' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }))

    await waitFor(() => {
      expect(screen.getByText('Companion: COMP_SOUTH')).toBeInTheDocument()
      expect(screen.getAllByText('Cold Sensitive')).toHaveLength(2)
    })

    // 2. RSVP Reoptimization: Quick Add guest with REQUIRES_WARM (r2 -> r3)
    await openNavPage(/RSVP Reoptimization/i, /RSVP Delta Reoptimization/i)
    fireEvent.change(
      screen.getByPlaceholderText('Add single late RSVP guest name'),
      { target: { value: 'Late Mausi' } },
    )
    fireEvent.change(screen.getByLabelText('Quick Add comfort requirement'), {
      target: { value: 'REQUIRES_WARM' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Stage +Add' }))

    await waitFor(() => {
      expect(screen.getByText(/Late Mausi \(REQUIRES_WARM\)/)).toBeInTheDocument()
    })

    // 3. Cold Wave Mode: generate proposal (r3 -> r4)
    await openNavPage(/Cold Wave Mode/i, /^Cold Wave Mode$/)
    fireEvent.click(
      screen.getByRole('button', { name: /Generate Incident Proposal/i }),
    )
    await waitFor(() => {
      expect(screen.getByText(/Pending Proposal cwp-e2e-flow/i)).toBeInTheDocument()
    })

    // 4. Verify BOTH Guest Management and RSVP are locked while proposal is pending
    await openNavPage(/Guest Management/i, /Guest Management & RSVP Roster/i)
    expect(screen.getByRole('button', { name: /Add Guest/i })).toBeDisabled()

    await openNavPage(/RSVP Reoptimization/i, /RSVP Delta Reoptimization/i)
    expect(
      screen.getByRole('button', {
        name: /Reoptimize Plan \(Minimize Guest Movement\)/i,
      }),
    ).toBeDisabled()

    // 5. Export while pending -> exports active plan (T_NORTH / north_wing / v1 / r4) + notice
    await openNavPage(/Export Plan/i, /Export Seating Plan/i)
    expect(screen.getByTestId('export-pending-cold-wave-notice')).toBeInTheDocument()
    expect(screen.getByTestId('export-pending-rsvp-notice')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /Export & Download CSV/i }))
    await waitFor(() => {
      expect(downloadedFilenames).toContain('plan-exp-cw-v1-r4.csv')
    })
    expect(exportedContents[0]).toContain('T_NORTH,north_wing')

    // 6. Approve Cold Wave proposal -> Guest/RSVP unlock, staged comfort/companion survive,
    //    and Export updates to v2 · r5 with approved T_SOUTH / south_wing assignment
    await openNavPage(/Cold Wave Mode/i, /^Cold Wave Mode$/)
    fireEvent.click(screen.getByRole('button', { name: 'Approve Proposal' }))
    fireEvent.click(
      screen.getByRole('button', { name: /Confirm & Apply Changes/i }),
    )
    await waitFor(() => {
      expect(screen.getByTestId('cold-wave-resolved-banner')).toBeInTheDocument()
    })

    await openNavPage(/Guest Management/i, /Guest Management & RSVP Roster/i)
    expect(screen.getByRole('button', { name: /Add Guest/i })).toBeEnabled()
    expect(screen.getAllByText('Cold Sensitive')).toHaveLength(2)
    expect(screen.getByText('Companion: COMP_SOUTH')).toBeInTheDocument()

    await openNavPage(/RSVP Reoptimization/i, /RSVP Delta Reoptimization/i)
    expect(
      screen.getByRole('button', {
        name: /Reoptimize Plan \(Minimize Guest Movement\)/i,
      }),
    ).toBeEnabled()
    expect(screen.getByText(/Late Mausi \(REQUIRES_WARM\)/)).toBeInTheDocument()

    await openNavPage(/Export Plan/i, /Export Seating Plan/i)
    expect(
      screen.queryByTestId('export-pending-cold-wave-notice'),
    ).not.toBeInTheDocument()
    expect(screen.getByTestId('export-plan-status')).toHaveTextContent(
      'Plan plan-exp-cw · Version v2 · r5',
    )
    fireEvent.click(screen.getByRole('button', { name: /Export & Download CSV/i }))
    await waitFor(() => {
      expect(downloadedFilenames).toContain('plan-exp-cw-v2-r5.csv')
    })
    expect(exportedContents[1]).toContain('T_SOUTH,south_wing')

    // 7. Reject path verification: active assignments & export remain unchanged at T_NORTH / v1 · r5
    cleanup()
    mode = 'pending'
    currentPlan = makeBasePlan({
      version: 1,
      revision: 4,
      pending_cold_wave_proposal: { ...proposal, base_version: 1, base_revision: 3 },
    })
    localStorage.setItem('shaadi_active_plan_id', currentPlan.plan_id)
    render(<App />)

    await openNavPage(/Cold Wave Mode/i, /^Cold Wave Mode$/)
    fireEvent.click(screen.getByRole('button', { name: 'Reject Proposal' }))
    fireEvent.click(screen.getByRole('button', { name: /Confirm Rejection/i }))
    await waitFor(() => {
      expect(screen.getByTestId('cold-wave-resolved-banner')).toBeInTheDocument()
    })

    await openNavPage(/Export Plan/i, /Export Seating Plan/i)
    expect(screen.getByTestId('export-plan-status')).toHaveTextContent(
      'Plan plan-exp-cw · Version v1 · r5',
    )
    fireEvent.click(screen.getByRole('button', { name: /Export & Download CSV/i }))
    await waitFor(() => {
      expect(downloadedFilenames).toContain('plan-exp-cw-v1-r5.csv')
    })
    expect(exportedContents[2]).toContain('T_NORTH,north_wing')
  })
})
