import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react'
import { StrictMode } from 'react'
import { type User } from 'oidc-client-ts'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  apiClient,
  ApiError,
  API_BASE_URL,
  isBackendApiUrl,
} from '../api/client'
import App, { AuthGate } from '../App'
import {
  buildCognitoLogoutUrl,
  createCognitoUserManager,
  readCognitoAuthConfig,
  type CognitoAuthConfig,
} from '../config/authConfig'
import {
  AuthProvider,
  useAuth,
  type AuthManagerAdapter,
} from '../context/AuthContext'
import {
  LEGACY_STORAGE_PLAN_KEY,
  resolvePlanStorageKey,
  SeatingProvider,
  useSeating,
} from '../context/SeatingContext'
import { Layout } from '../components/Layout'
import { DashboardPage } from '../pages/DashboardPage'
import { ExportPage } from '../pages/ExportPage'
import type {
  ColdWaveProposal,
  Guest,
  PlanExportResponse,
  StoredSeatingPlan,
  Venue,
  VenueValidateResponse,
} from '../types/api'

function makeCognitoConfig(
  overrides: Partial<CognitoAuthConfig> = {},
): CognitoAuthConfig {
  return {
    authEnabled: true,
    region: 'ap-south-1',
    userPoolId: 'ap-south-1_TestPool1',
    authority: 'https://cognito-idp.ap-south-1.amazonaws.com/ap-south-1_TestPool1',
    cognitoDomain: 'https://shaadi-test.auth.ap-south-1.amazoncognito.com',
    clientId: 'client-spa-123',
    redirectUri: 'http://127.0.0.1:5173/',
    logoutUri: 'http://127.0.0.1:5173/',
    scopes: 'openid email profile',
    configErrors: [],
    ...overrides,
  }
}

function makeOidcUser(params: {
  sub: string
  email?: string
  token?: string
  refreshToken?: string
  expiresOffsetSeconds?: number
}): User {
  const expiresAt =
    Math.floor(Date.now() / 1000) + (params.expiresOffsetSeconds ?? 3600)
  return {
    access_token: params.token ?? `token-for-${params.sub}`,
    id_token: `id-for-${params.sub}`,
    refresh_token: params.refreshToken,
    token_type: 'Bearer',
    scope: 'openid email profile',
    expires_at: expiresAt,
    expired: (params.expiresOffsetSeconds ?? 3600) <= 0,
    expires_in: params.expiresOffsetSeconds ?? 3600,
    state: undefined,
    toStorageString: () => '{}',
    profile: {
      sub: params.sub,
      iss: 'https://cognito-idp.ap-south-1.amazonaws.com/ap-south-1_TestPool1',
      aud: 'client-spa-123',
      exp: expiresAt,
      iat: Math.floor(Date.now() / 1000),
      email: params.email ?? `${params.sub}@example.com`,
    },
  } as unknown as User
}

class MiniOidcEvent<TArgs extends unknown[]> {
  private readonly handlers = new Set<(...args: TArgs) => unknown>()

  addHandler(cb: (...args: TArgs) => unknown): () => void {
    this.handlers.add(cb)
    return () => {
      this.handlers.delete(cb)
    }
  }

  removeHandler(cb: (...args: TArgs) => unknown): void {
    this.handlers.delete(cb)
  }

  raise(...args: TArgs): void {
    for (const cb of this.handlers) {
      void cb(...args)
    }
  }
}

interface MockManagerHarness {
  adapter: AuthManagerAdapter
  setCurrentUser: (user: User | null) => void
  signinRedirect: ReturnType<typeof vi.fn>
  signinRedirectCallback: ReturnType<typeof vi.fn>
  signinSilent: ReturnType<typeof vi.fn>
  removeUser: ReturnType<typeof vi.fn>
  revokeTokens: ReturnType<typeof vi.fn>
  fireUserLoaded: (user: User) => void
  fireAccessTokenExpired: () => void
  fireSilentRenewError: (err: Error) => void
}

function createMockManager(
  initialUser: User | null = null,
): MockManagerHarness {
  let currentUser = initialUser
  const userLoaded = new MiniOidcEvent<[User]>()
  const userUnloaded = new MiniOidcEvent<[]>()
  const accessTokenExpired = new MiniOidcEvent<[]>()
  const silentRenewError = new MiniOidcEvent<[Error]>()

  const signinRedirect = vi.fn(async () => undefined)
  const signinRedirectCallback = vi.fn(async () => {
    if (!currentUser) {
      throw new Error('No callback user configured')
    }
    return currentUser
  })
  const signinSilent = vi.fn(async () => currentUser)
  const removeUser = vi.fn(async () => {
    currentUser = null
  })
  const revokeTokens = vi.fn(async () => undefined)

  const adapter: AuthManagerAdapter = {
    getUser: vi.fn(async () => currentUser),
    signinRedirect,
    signinRedirectCallback,
    signinSilent,
    removeUser,
    revokeTokens,
    clearStaleState: vi.fn(async () => undefined),
    events: {
      addUserLoaded: (cb: (user: User) => void) => userLoaded.addHandler(cb),
      removeUserLoaded: (cb: (user: User) => void) =>
        userLoaded.removeHandler(cb),
      addUserUnloaded: (cb: () => void) => userUnloaded.addHandler(cb),
      removeUserUnloaded: (cb: () => void) => userUnloaded.removeHandler(cb),
      addAccessTokenExpired: (cb: () => void) =>
        accessTokenExpired.addHandler(cb),
      removeAccessTokenExpired: (cb: () => void) =>
        accessTokenExpired.removeHandler(cb),
      addSilentRenewError: (cb: (err: Error) => void) =>
        silentRenewError.addHandler(cb),
      removeSilentRenewError: (cb: (err: Error) => void) =>
        silentRenewError.removeHandler(cb),
    } as unknown as AuthManagerAdapter['events'],
  }

  return {
    adapter,
    setCurrentUser: (user: User | null) => {
      currentUser = user
    },
    signinRedirect,
    signinRedirectCallback,
    signinSilent,
    removeUser,
    revokeTokens,
    fireUserLoaded: (user: User) => {
      currentUser = user
      void userLoaded.raise(user)
    },
    fireAccessTokenExpired: () => {
      void accessTokenExpired.raise()
    },
    fireSilentRenewError: (err: Error) => {
      void silentRenewError.raise(err)
    },
  }
}

const SAMPLE_VENUE: Venue = {
  venue_id: 'venue-auth-1',
  name: 'Jaipur Winter Courtyard',
  default_max_wheelchairs_per_accessible_table: 2,
  zones: [
    {
      zone_id: 'zone_warm',
      name: 'Warm Pavilion',
      thermal_classification: 'warm_heated',
      operational_state: 'NORMAL',
    },
  ],
  tables: [
    {
      table_id: 'T1',
      label: 'Pavilion 1',
      capacity: 4,
      zone: 'warm_heated',
      zone_id: 'zone_warm',
      wheelchair_accessible: true,
      max_wheelchairs: 2,
      has_heating_shelter: true,
      draught_exposed: false,
    },
  ],
}

const SAMPLE_GUESTS: Guest[] = [
  {
    guest_id: 'G1',
    name: 'Dadi Ji',
    elderly: true,
    wheelchair_required: true,
    comfort_requirement: 'REQUIRES_WARM',
    family_group_id: 'FAM1',
    incompatible_guest_ids: [],
    vip: true,
    preferences: {
      preferred_zones: ['warm_heated'],
      prefer_warm_seating: true,
      prefer_quiet_zone: false,
      prefer_with_family: true,
      pinned_table_id: null,
    },
  },
]

const SAMPLE_VALIDATION: VenueValidateResponse = {
  valid: true,
  metrics: {
    venue_id: 'venue-auth-1',
    table_count: 1,
    total_capacity: 4,
    accessible_table_count: 1,
    accessible_wheelchair_slots: 2,
    warm_sheltered_seats: 4,
    cold_draught_seats: 0,
    vip_stage_seats: 0,
  },
  warnings: [],
  errors: [],
}

function makePlan(
  planId: string,
  ownerId: string | null,
  withProposal = false,
): StoredSeatingPlan {
  const proposal: ColdWaveProposal | null = withProposal
    ? {
        proposal_id: `cwp-${planId}`,
        plan_id: planId,
        base_version: 1,
        base_revision: 1,
        target_zone_id: 'zone_warm',
        target_operational_state: 'HEATER_FAILURE',
        previous_zones: SAMPLE_VENUE.zones!,
        proposed_zones: [
          {
            ...SAMPLE_VENUE.zones![0],
            operational_state: 'HEATER_FAILURE',
          },
        ],
        allow_pin_override: true,
        proposed_assignments: [
          {
            guest_id: 'G1',
            guest_name: 'Dadi Ji',
            table_id: 'T1',
            table_label: 'Pavilion 1',
            zone: 'warm_heated',
            rationale: ['Protected seating'],
          },
        ],
        proposed_table_summaries: [],
        proposed_validation_report: {
          status: 'VALID',
          is_hard_valid: true,
          hard_violation_count: 0,
          soft_violation_count: 0,
          hard_violations: [],
          preference_violations: [],
          total_guests_checked: 1,
          total_tables_used: 1,
        },
        solver_status: 'OPTIMAL',
        is_optimal_proven: true,
        stage_statuses: {},
        unprotected_count: 0,
        requires_warm_unprotected_count: 0,
        cold_sensitive_unprotected_count: 0,
        pin_override_count: 0,
        solve_duration_ms: 5,
        unprotected_guests: [],
        overridden_pins: [],
        diagnostics: [],
        created_at: '2026-12-19T00:00:00Z',
      }
    : null

  return {
    plan_id: planId,
    owner_id: ownerId,
    version: 1,
    revision: 1,
    venue: SAMPLE_VENUE,
    active_guests: SAMPLE_GUESTS,
    assignments: [
      {
        guest_id: 'G1',
        guest_name: 'Dadi Ji',
        table_id: 'T1',
        table_label: 'Pavilion 1',
        zone: 'warm_heated',
        rationale: ['Warm table'],
      },
    ],
    table_summaries: [
      {
        table_id: 'T1',
        label: 'Pavilion 1',
        zone: 'warm_heated',
        capacity: 4,
        assigned_count: 1,
        wheelchair_count: 1,
        max_wheelchairs: 2,
        elderly_count: 1,
        vip_count: 1,
        guest_ids: ['G1'],
      },
    ],
    validation_report: {
      status: 'VALID',
      is_hard_valid: true,
      hard_violation_count: 0,
      soft_violation_count: 0,
      hard_violations: [],
      preference_violations: [],
      total_guests_checked: 1,
      total_tables_used: 1,
    },
    pending_rsvp_changes: null,
    pending_cold_wave_proposal: proposal,
    created_at: '2026-12-19T00:00:00Z',
    updated_at: '2026-12-19T00:00:00Z',
  }
}

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

function setupDownloadAnchorMocks() {
  const downloadedFilenames: string[] = []
  Object.defineProperty(URL, 'createObjectURL', {
    configurable: true,
    writable: true,
    value: vi.fn(() => 'blob:mock-download'),
  })
  Object.defineProperty(URL, 'revokeObjectURL', {
    configurable: true,
    writable: true,
    value: vi.fn(),
  })
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    downloadedFilenames.push(this.download)
  })
  return downloadedFilenames
}

describe('Step 5.4D — Frontend Cognito Auth & User-Isolated Workspace', () => {
  beforeEach(() => {
    localStorage.clear()
    sessionStorage.clear()
    window.history.replaceState({}, '', '/')
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('builds PKCE S256 Cognito UserManager config cleanly and fails closed on missing vars', () => {
    const disabled = readCognitoAuthConfig({})
    expect(disabled.authEnabled).toBe(false)
    expect(disabled.configErrors).toEqual([])

    const invalid = readCognitoAuthConfig({ VITE_AUTH_ENABLED: 'true' })
    expect(invalid.authEnabled).toBe(true)
    expect(invalid.configErrors.length).toBeGreaterThanOrEqual(3)

    const valid = readCognitoAuthConfig({
      VITE_AUTH_ENABLED: 'true',
      VITE_COGNITO_REGION: 'ap-south-1',
      VITE_COGNITO_USER_POOL_ID: 'ap-south-1_PoolABC',
      VITE_COGNITO_DOMAIN: 'https://shaadi.auth.ap-south-1.amazoncognito.com/',
      VITE_COGNITO_CLIENT_ID: 'spa-client-xyz',
      VITE_COGNITO_REDIRECT_URI: 'http://127.0.0.1:5173/',
      VITE_COGNITO_LOGOUT_URI: 'http://127.0.0.1:5173/',
    })
    expect(valid.configErrors).toEqual([])
    expect(buildCognitoLogoutUrl(valid)).toBe(
      'https://shaadi.auth.ap-south-1.amazoncognito.com/logout?client_id=spa-client-xyz&logout_uri=http%3A%2F%2F127.0.0.1%3A5173%2F',
    )

    const um = createCognitoUserManager(valid)
    expect(um.settings.response_type).toBe('code')
    expect(um.settings.client_id).toBe('spa-client-xyz')
    expect(um.settings.client_secret).toBeUndefined()
    expect(um.settings.metadata?.authorization_endpoint).toBe(
      'https://shaadi.auth.ap-south-1.amazoncognito.com/oauth2/authorize',
    )
    expect(um.settings.metadata?.token_endpoint).toBe(
      'https://shaadi.auth.ap-south-1.amazoncognito.com/oauth2/token',
    )
  })

  it('renders loading screen during auth init and sign-in screen when unauthenticated without hydrating stored plans', async () => {
    localStorage.setItem(LEGACY_STORAGE_PLAN_KEY, 'plan-legacy-should-ignore')
    let resolveGetUser!: (user: User | null) => void
    const harness = createMockManager(null)
    ;(harness.adapter.getUser as ReturnType<typeof vi.fn>).mockImplementation(
      () =>
        new Promise<User | null>((resolve) => {
          resolveGetUser = resolve
        }),
    )

    const fetchCalls: string[] = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString()
      fetchCalls.push(url)
      if (url.endsWith('/health')) {
        return jsonResponse({
          status: 'ok',
          app_name: 'Shaadi',
          version: '0.2.0',
          ortools_version: '9.15',
          storage_backend: 'memory',
        })
      }
      return jsonResponse({ detail: 'Unexpected call' }, 500)
    })

    const cfg = makeCognitoConfig()
    render(
      <AuthProvider config={cfg} userManager={harness.adapter}>
        <SeatingProvider>
          <AuthGate />
        </SeatingProvider>
      </AuthProvider>,
    )

    // Still initializing -> AuthGate renders loading screen and NO getPlan called despite legacy key
    expect(screen.getByTestId('auth-loading-screen')).toBeInTheDocument()
    expect(fetchCalls.some((u) => u.includes('/seating/plans/'))).toBe(false)

    await act(async () => {
      resolveGetUser(null)
    })

    await waitFor(() => {
      expect(screen.getByTestId('auth-signin-screen')).toBeInTheDocument()
    })
    fireEvent.click(screen.getByRole('button', { name: /Sign in with Cognito/i }))
    await waitFor(() => {
      expect(harness.signinRedirect).toHaveBeenCalledTimes(1)
    })
    expect(fetchCalls.some((u) => u.includes('/seating/plans/'))).toBe(false)

    // Missing Cognito config renders fail-closed configuration error screen
    cleanup()
    render(
      <AuthProvider
        config={makeCognitoConfig({
          configErrors: ['VITE_COGNITO_CLIENT_ID'],
          clientId: '',
        })}
      >
        <SeatingProvider>
          <AuthGate />
        </SeatingProvider>
      </AuthProvider>,
    )
    expect(screen.getByTestId('auth-config-error-screen')).toBeInTheDocument()
    expect(screen.getByText('VITE_COGNITO_CLIENT_ID')).toBeInTheDocument()
  })

  it('completes PKCE callback, attaches Bearer tokens to JSON and FormData requests, refreshes expired tokens, and handles 401/403', async () => {
    window.history.replaceState({}, '', '/?code=pkce-code-123&state=state-xyz')
    const userA = makeOidcUser({
      sub: 'sub-user-a',
      email: 'ananya@example.com',
      token: 'jwt-user-a-initial',
      refreshToken: 'refresh-a',
    })
    const harness = createMockManager(userA)
    const cfg = makeCognitoConfig()

    const capturedRequests: Array<{
      url: string
      authHeader: string | null
      contentType: string | null
    }> = []

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString()
      const headers = new Headers(init?.headers)
      capturedRequests.push({
        url,
        authHeader: headers.get('Authorization'),
        contentType: headers.get('Content-Type'),
      })
      if (url.endsWith('/health')) {
        return jsonResponse({
          status: 'ok',
          app_name: 'Shaadi',
          version: '0.2.0',
          ortools_version: '9.15',
          storage_backend: 'memory',
        })
      }
      if (url.endsWith('/api/v1/guests/upload-csv')) {
        return jsonResponse({
          s3_bucket: 'b',
          s3_key: 'uploads/guests/sub-user-a/1_g.csv',
          row_count: 1,
          guests: SAMPLE_GUESTS,
          warnings: [],
        })
      }
      if (url.endsWith('/api/v1/venues/validate')) {
        return jsonResponse(SAMPLE_VALIDATION)
      }
      if (url.endsWith('/api/v1/guests/import')) {
        return jsonResponse({ detail: 'Forbidden upload prefix' }, 403)
      }
      if (url.endsWith('/api/v1/seating/plans/plan-expired')) {
        return jsonResponse({ detail: 'Token rejected' }, 401)
      }
      return jsonResponse({ detail: 'Not found' }, 404)
    })

    render(
      <AuthProvider config={cfg} userManager={harness.adapter}>
        <SeatingProvider>
          <AuthStatusBridge />
        </SeatingProvider>
      </AuthProvider>,
    )

    await waitFor(() => {
      expect(screen.getByTestId('auth-probe-status')).toHaveTextContent(
        'authenticated:sub-user-a',
      )
    })
    expect(harness.signinRedirectCallback).toHaveBeenCalledTimes(1)
    // Callback parameters stripped from browser URL after handling
    expect(window.location.search).toBe('')

    // Protected JSON request attaches Bearer token while /health omits it
    await apiClient.validateVenue(SAMPLE_VENUE)
    const healthReq = capturedRequests.find((r) => r.url.endsWith('/health'))
    const validateReq = capturedRequests.find((r) =>
      r.url.endsWith('/api/v1/venues/validate'),
    )
    expect(healthReq?.authHeader).toBeNull()
    expect(validateReq?.authHeader).toBe('Bearer jwt-user-a-initial')
    expect(validateReq?.contentType).toBe('application/json')

    // FormData CSV upload keeps multipart content-type automatic while attaching Bearer
    const csvFile = new File(['guest_id,name\nG1,A\n'], 'guests.csv', {
      type: 'text/csv',
    })
    await apiClient.uploadGuestCsv(csvFile)
    const uploadReq = capturedRequests.find((r) =>
      r.url.endsWith('/api/v1/guests/upload-csv'),
    )
    expect(uploadReq?.authHeader).toBe('Bearer jwt-user-a-initial')
    expect(uploadReq?.contentType).toBeNull()

    // Expired token triggers silent refresh automatically
    const expiredUser = makeOidcUser({
      sub: 'sub-user-a',
      token: 'stale-expired-jwt',
      refreshToken: 'refresh-a',
      expiresOffsetSeconds: -10,
    })
    const renewedUser = makeOidcUser({
      sub: 'sub-user-a',
      token: 'refreshed-jwt-token',
      refreshToken: 'refresh-a-2',
      expiresOffsetSeconds: 3600,
    })
    harness.setCurrentUser(expiredUser)
    harness.signinSilent.mockImplementationOnce(async () => {
      harness.setCurrentUser(renewedUser)
      return renewedUser
    })
    await act(async () => {
      await apiClient.validateVenue(SAMPLE_VENUE)
    })
    expect(harness.signinSilent).toHaveBeenCalledTimes(1)
    expect(capturedRequests[capturedRequests.length - 1].authHeader).toBe(
      'Bearer refreshed-jwt-token',
    )

    // 403 preserves authenticated session and throws ApiError(403)
    await expect(
      apiClient.importGuests({ s3_key: 'uploads/guests/sub-user-b/other.csv' }),
    ).rejects.toMatchObject({ status: 403 })
    expect(screen.getByTestId('auth-probe-status')).toHaveTextContent(
      'authenticated:sub-user-a',
    )

    // 401 clears session and returns to unauthenticated state
    await act(async () => {
      await expect(apiClient.getPlan('plan-expired')).rejects.toBeInstanceOf(
        ApiError,
      )
    })
    await waitFor(() => {
      expect(screen.getByTestId('auth-probe-status')).toHaveTextContent(
        'unauthenticated',
      )
    })
    expect(harness.removeUser).toHaveBeenCalled()
  })

  it('isolates localStorage by user sub, ignores legacy unscoped keys, resets workspace on logout & user switch, and hides custom plan ID when authenticated', async () => {
    const planA = makePlan('plan-uuid-user-a', 'sub-user-a', true)
    const planB = makePlan('plan-uuid-user-b', 'sub-user-b', false)

    // Seed BOTH legacy unscoped key AND User A & B scoped keys
    localStorage.setItem(LEGACY_STORAGE_PLAN_KEY, 'plan-legacy-unowned')
    localStorage.setItem(`${LEGACY_STORAGE_PLAN_KEY}:sub-user-a`, planA.plan_id)
    localStorage.setItem(`${LEGACY_STORAGE_PLAN_KEY}:sub-user-b`, planB.plan_id)

    expect(
      resolvePlanStorageKey({ authEnabled: true, userSub: 'sub-user-a' }),
    ).toBe('shaadi_active_plan_id:sub-user-a')
    expect(resolvePlanStorageKey({ authEnabled: true, userSub: null })).toBeNull()
    expect(
      resolvePlanStorageKey({ authEnabled: false, userSub: null }),
    ).toBe(LEGACY_STORAGE_PLAN_KEY)

    const userA = makeOidcUser({
      sub: 'sub-user-a',
      email: 'organizer.a@example.com',
    })
    const harness = createMockManager(userA)
    const redirectSpy = vi.fn()
    const fetchedPlanIds: string[] = []

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url.endsWith('/health')) {
        return jsonResponse({
          status: 'ok',
          app_name: 'Shaadi',
          version: '0.2.0',
          ortools_version: '9.15',
          storage_backend: 'memory',
        })
      }
      if (url.endsWith(`/api/v1/seating/plans/${planA.plan_id}`)) {
        fetchedPlanIds.push(planA.plan_id)
        return jsonResponse(planA)
      }
      if (url.endsWith(`/api/v1/seating/plans/${planB.plan_id}`)) {
        fetchedPlanIds.push(planB.plan_id)
        return jsonResponse(planB)
      }
      if (url.endsWith(`/api/v1/seating/plans/plan-legacy-unowned`)) {
        fetchedPlanIds.push('plan-legacy-unowned')
        return jsonResponse({ detail: 'Not found' }, 404)
      }
      if (url.endsWith('/api/v1/demo/sample-event')) {
        return jsonResponse({
          venue: SAMPLE_VENUE,
          guests: SAMPLE_GUESTS,
          time_limit_seconds: 5,
          num_workers: 4,
        })
      }
      if (url.endsWith('/api/v1/venues/validate')) {
        return jsonResponse(SAMPLE_VALIDATION)
      }
      return jsonResponse({ detail: 'Not found' }, 404)
    })

    const cfg = makeCognitoConfig()
    render(
      <AuthProvider
        config={cfg}
        userManager={harness.adapter}
        onRedirectUrl={redirectSpy}
      >
        <SeatingProvider>
          <Layout>
            <WorkspaceProbe />
          </Layout>
        </SeatingProvider>
      </AuthProvider>,
    )

    // User A loads planA (never legacy plan-legacy-unowned)
    await waitFor(() => {
      expect(screen.getByTestId('workspace-plan-id')).toHaveTextContent(
        planA.plan_id,
      )
    })
    expect(fetchedPlanIds).not.toContain('plan-legacy-unowned')
    expect(screen.getByTestId('authenticated-user-controls')).toHaveTextContent(
      'organizer.a@example.com',
    )
    expect(screen.getByTestId('workspace-pending-proposal')).toHaveTextContent(
      `cwp-${planA.plan_id}`,
    )

    // Optional custom plan ID input is hidden when auth is enabled (even in draft mode)
    fireEvent.click(screen.getByRole('button', { name: /Switch \/ Reset/i }))
    fireEvent.click(
      screen.getByRole('button', { name: /Load Sample Event as Editable Draft/i }),
    )
    await waitFor(() => {
      expect(
        screen.getByRole('button', { name: /Generate Seating/i }),
      ).toBeInTheDocument()
    })
    expect(screen.queryByLabelText(/Optional plan ID/i)).toBeNull()

    // Reload User A plan, stage draft guest, then switch identity directly to User B
    fireEvent.click(screen.getByRole('button', { name: /Load Plan A/i }))
    await waitFor(() => {
      expect(screen.getByTestId('workspace-plan-id')).toHaveTextContent(
        planA.plan_id,
      )
    })

    const userB = makeOidcUser({
      sub: 'sub-user-b',
      email: 'organizer.b@example.com',
    })
    await act(async () => {
      harness.fireUserLoaded(userB)
    })

    // User B sees ONLY planB and User B email, never User A's plan or pending proposal
    await waitFor(() => {
      expect(screen.getByTestId('workspace-plan-id')).toHaveTextContent(
        planB.plan_id,
      )
    })
    expect(screen.getByTestId('authenticated-user-controls')).toHaveTextContent(
      'organizer.b@example.com',
    )
    expect(screen.getByTestId('workspace-pending-proposal')).toHaveTextContent(
      'none',
    )
    expect(fetchedPlanIds).not.toContain('plan-legacy-unowned')

    // Click Sign out -> clears in-memory workspace, removes token, and redirects to Cognito /logout
    fireEvent.click(screen.getByRole('button', { name: /Sign out/i }))
    await waitFor(() => {
      expect(redirectSpy).toHaveBeenCalledWith(
        'https://shaadi-test.auth.ap-south-1.amazoncognito.com/logout?client_id=client-spa-123&logout_uri=http%3A%2F%2F127.0.0.1%3A5173%2F',
      )
      expect(screen.getByTestId('workspace-plan-id')).toHaveTextContent('none')
    })
    expect(screen.getByTestId('workspace-guest-count')).toHaveTextContent('0')
    expect(harness.revokeTokens).toHaveBeenCalledWith(['refresh_token'])
    expect(harness.removeUser).toHaveBeenCalled()
  })

  it('attaches Bearer token for authenticated backend export stream downloads and never leaks tokens to external S3 presigned URLs', async () => {
    const planA = makePlan('plan-export-auth', 'sub-user-a', false)
    localStorage.setItem(`${LEGACY_STORAGE_PLAN_KEY}:sub-user-a`, planA.plan_id)

    const userA = makeOidcUser({
      sub: 'sub-user-a',
      token: 'jwt-secret-bearer',
    })
    const harness = createMockManager(userA)
    setupDownloadAnchorMocks()

    const downloadHeaders: Array<{ url: string; auth: string | null }> = []
    let useExternalS3Url = false

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString()
      const headers = new Headers(init?.headers)
      if (url.endsWith('/health')) {
        return jsonResponse({
          status: 'ok',
          app_name: 'Shaadi',
          version: '0.2.0',
          ortools_version: '9.15',
          storage_backend: 'memory',
        })
      }
      if (url.endsWith(`/api/v1/seating/plans/${planA.plan_id}`)) {
        return jsonResponse(planA)
      }
      if (url.endsWith('/api/v1/venues/validate')) {
        return jsonResponse(SAMPLE_VALIDATION)
      }
      if (url.endsWith(`/api/v1/seating/plans/${planA.plan_id}/export`)) {
        const resp: PlanExportResponse = useExternalS3Url
          ? {
              plan_id: planA.plan_id,
              version: 1,
              revision: 1,
              format: 'json',
              s3_bucket: 'real-s3-bucket',
              s3_key: 'exports/sub-user-a/plan-export-auth/v1/r1_uuid_seating.json',
              byte_size: 42,
              presigned_url:
                'https://real-s3-bucket.s3.ap-south-1.amazonaws.com/exports/sub-user-a/plan-export-auth/v1/r1_uuid_seating.json?X-Amz-Signature=sig123',
              expires_in_seconds: 300,
            }
          : {
              plan_id: planA.plan_id,
              version: 1,
              revision: 1,
              format: 'csv',
              s3_bucket: 'local-store',
              s3_key: 'exports/sub-user-a/plan-export-auth/v1/r1_uuid_seating.csv',
              byte_size: 20,
              presigned_url:
                '/api/v1/seating/plans/plan-export-auth/exports/download?s3_key=exports/sub-user-a/plan-export-auth/v1/r1_uuid_seating.csv&mode=stream',
              expires_in_seconds: 300,
            }
        return jsonResponse(resp)
      }
      if (url.includes('/exports/download')) {
        downloadHeaders.push({ url, auth: headers.get('Authorization') })
        return new Response('guest_id,name\nG1,Dadi Ji\n', { status: 200 })
      }
      if (url.startsWith('https://real-s3-bucket.s3.ap-south-1.amazonaws.com/')) {
        downloadHeaders.push({ url, auth: headers.get('Authorization') })
        return new Response('{"ok":true}', { status: 200 })
      }
      return jsonResponse({ detail: 'Not found' }, 404)
    })

    render(
      <AuthProvider config={makeCognitoConfig()} userManager={harness.adapter}>
        <SeatingProvider>
          <Layout>
            <ExportPage />
          </Layout>
        </SeatingProvider>
      </AuthProvider>,
    )

    await waitFor(() => {
      expect(screen.getByTestId('export-plan-status')).toHaveTextContent(
        planA.plan_id,
      )
    })

    // 1. Backend stream download MUST include Bearer token (both initial & Download Again)
    fireEvent.click(screen.getByRole('button', { name: /Export & Download CSV/i }))
    await waitFor(() => {
      expect(screen.getByTestId('export-history-revision')).toHaveTextContent('r1')
    })
    expect(downloadHeaders[0].url).toBe(
      `${API_BASE_URL}/api/v1/seating/plans/plan-export-auth/exports/download?s3_key=exports/sub-user-a/plan-export-auth/v1/r1_uuid_seating.csv&mode=stream`,
    )
    expect(downloadHeaders[0].auth).toBe('Bearer jwt-secret-bearer')

    // Clicking "Download Again" on backend stream link must also send Bearer token via authenticated fetch
    const downloadAgainLink = screen.getByRole('link', { name: /Download Again/i })
    expect(downloadAgainLink).toHaveAttribute('href', '#download-export')
    fireEvent.click(downloadAgainLink)
    await waitFor(() => {
      expect(downloadHeaders).toHaveLength(2)
    })
    expect(downloadHeaders[1].auth).toBe('Bearer jwt-secret-bearer')

    // 2. External S3 presigned URL MUST NOT include Authorization header
    useExternalS3Url = true
    fireEvent.click(
      screen.getByRole('button', { name: /Export & Download JSON/i }),
    )
    await waitFor(() => {
      expect(downloadHeaders).toHaveLength(3)
    })
    expect(downloadHeaders[2].url).toContain('s3.ap-south-1.amazonaws.com')
    expect(downloadHeaders[2].auth).toBeNull()
  })

  it('preserves existing unauthenticated local development behavior when auth is disabled', async () => {
    const devPlan = makePlan('plan-local-dev', null, false)
    localStorage.setItem(LEGACY_STORAGE_PLAN_KEY, devPlan.plan_id)

    const authHeaders: Array<string | null> = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString()
      const headers = new Headers(init?.headers)
      authHeaders.push(headers.get('Authorization'))
      if (url.endsWith('/health')) {
        return jsonResponse({
          status: 'ok',
          app_name: 'Shaadi',
          version: '0.2.0',
          ortools_version: '9.15',
          storage_backend: 'memory',
        })
      }
      if (url.endsWith(`/api/v1/seating/plans/${devPlan.plan_id}`)) {
        return jsonResponse(devPlan)
      }
      if (url.endsWith('/api/v1/demo/sample-event')) {
        return jsonResponse({
          venue: SAMPLE_VENUE,
          guests: SAMPLE_GUESTS,
          time_limit_seconds: 5,
          num_workers: 4,
        })
      }
      if (url.endsWith('/api/v1/venues/validate')) {
        return jsonResponse(SAMPLE_VALIDATION)
      }
      return jsonResponse({ detail: 'Not found' }, 404)
    })

    render(<App />)

    await waitFor(() => {
      expect(screen.getAllByText(/plan-local-dev/i).length).toBeGreaterThan(0)
    })
    expect(screen.queryByTestId('authenticated-user-controls')).toBeNull()
    expect(authHeaders.every((h) => h === null)).toBe(true)

    fireEvent.click(screen.getByRole('button', { name: /Switch \/ Reset/i }))
    fireEvent.click(
      screen.getByRole('button', { name: /Load Sample Event as Editable Draft/i }),
    )
    await waitFor(() => {
      expect(screen.getByLabelText(/Optional plan ID/i)).toBeInTheDocument()
    })
  })

  it('deduplicates StrictMode PKCE callbacks without flashing unauthenticated or leaving stale URL params', async () => {
    window.history.replaceState(
      {},
      '',
      '/?code=strict-pkce-code&state=strict-pkce-state',
    )
    const userA = makeOidcUser({
      sub: 'sub-strict-user',
      email: 'strict.organizer@example.com',
      token: 'strict-jwt-token',
    })
    const harness = createMockManager(null)
    let resolveExchange!: (user: User) => void
    harness.signinRedirectCallback.mockImplementation(
      () =>
        new Promise<User>((resolve) => {
          resolveExchange = resolve
        }),
    )

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url.endsWith('/health')) {
        return jsonResponse({
          status: 'ok',
          app_name: 'Shaadi',
          version: '0.2.0',
          ortools_version: '9.15',
          storage_backend: 'memory',
        })
      }
      return jsonResponse({ detail: 'Not found' }, 404)
    })

    const cfg = makeCognitoConfig()
    render(
      <StrictMode>
        <AuthProvider config={cfg} userManager={harness.adapter}>
          <SeatingProvider>
            <AuthGate />
          </SeatingProvider>
        </AuthProvider>
      </StrictMode>,
    )

    // Both StrictMode effect runs share one callback exchange and stay in loading
    await waitFor(() => {
      expect(harness.signinRedirectCallback).toHaveBeenCalledTimes(1)
    })
    expect(screen.getByTestId('auth-loading-screen')).toBeInTheDocument()
    expect(screen.queryByTestId('auth-signin-screen')).toBeNull()
    expect(window.location.search).toContain('code=strict-pkce-code')

    // Complete exchange -> authenticated dashboard renders and URL params are cleared
    await act(async () => {
      harness.setCurrentUser(userA)
      resolveExchange(userA)
    })

    await waitFor(() => {
      expect(
        screen.getByTestId('authenticated-user-controls'),
      ).toHaveTextContent('strict.organizer@example.com')
    })
    expect(harness.signinRedirectCallback).toHaveBeenCalledTimes(1)
    expect(window.location.search).toBe('')

    // Subsequent callback login is NOT blocked by stale cache
    cleanup()
    window.history.replaceState(
      {},
      '',
      '/?code=strict-pkce-code&state=strict-pkce-state',
    )
    const userB = makeOidcUser({
      sub: 'sub-next-user',
      email: 'next.organizer@example.com',
    })
    harness.setCurrentUser(userB)
    harness.signinRedirectCallback.mockImplementationOnce(async () => userB)

    render(
      <AuthProvider config={cfg} userManager={harness.adapter}>
        <SeatingProvider>
          <AuthGate />
        </SeatingProvider>
      </AuthProvider>,
    )

    await waitFor(() => {
      expect(
        screen.getByTestId('authenticated-user-controls'),
      ).toHaveTextContent('next.organizer@example.com')
    })
    expect(harness.signinRedirectCallback).toHaveBeenCalledTimes(2)
    expect(window.location.search).toBe('')
  })

  it('handles OAuth error callbacks, rejected callback exchanges, and allows retry', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url.endsWith('/api/v1/venues/validate')) {
        return jsonResponse(SAMPLE_VALIDATION)
      }
      return jsonResponse({
        status: 'ok',
        app_name: 'Shaadi',
        version: '0.2.0',
        ortools_version: '9.15',
        storage_backend: 'memory',
      })
    })

    // 1. OAuth error callback inside StrictMode
    window.history.replaceState(
      {},
      '',
      '/?error=access_denied&error_description=User+cancelled&state=s1',
    )
    const cfg = makeCognitoConfig()
    const errorHarness = createMockManager(null)

    render(
      <StrictMode>
        <AuthProvider config={cfg} userManager={errorHarness.adapter}>
          <SeatingProvider>
            <AuthGate />
          </SeatingProvider>
        </AuthProvider>
      </StrictMode>,
    )

    await waitFor(() => {
      expect(screen.getByTestId('auth-signin-screen')).toBeInTheDocument()
    })
    expect(screen.getByRole('alert')).toHaveTextContent(
      'access_denied: User cancelled',
    )
    expect(window.location.search).toBe('')

    // 2. Rejected signinRedirectCallback clears query params & does not block subsequent login
    cleanup()
    window.history.replaceState({}, '', '/?code=bad-code&state=bad-state')
    const rejectHarness = createMockManager(null)
    rejectHarness.signinRedirectCallback.mockRejectedValueOnce(
      new Error('PKCE state mismatch'),
    )

    render(
      <StrictMode>
        <AuthProvider config={cfg} userManager={rejectHarness.adapter}>
          <SeatingProvider>
            <AuthGate />
          </SeatingProvider>
        </AuthProvider>
      </StrictMode>,
    )

    await waitFor(() => {
      expect(screen.getByTestId('auth-signin-screen')).toBeInTheDocument()
    })
    expect(screen.getByRole('alert')).toHaveTextContent('PKCE state mismatch')
    expect(rejectHarness.removeUser).toHaveBeenCalledTimes(1)
    expect(window.location.search).toBe('')

    // Subsequent valid callback succeeds cleanly
    cleanup()
    window.history.replaceState({}, '', '/?code=good-code&state=good-state')
    const recoveredUser = makeOidcUser({
      sub: 'sub-recovered',
      email: 'recovered@example.com',
    })
    rejectHarness.signinRedirectCallback.mockResolvedValueOnce(recoveredUser)
    render(
      <AuthProvider config={cfg} userManager={rejectHarness.adapter}>
        <SeatingProvider>
          <AuthGate />
        </SeatingProvider>
      </AuthProvider>,
    )
    await waitFor(() => {
      expect(
        screen.getByTestId('authenticated-user-controls'),
      ).toHaveTextContent('recovered@example.com')
    })
  })

  it('honors valid tokens inside 30s buffer without refresh_token and clears expired or failed-refresh sessions', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url.endsWith('/api/v1/venues/validate')) {
        return jsonResponse(SAMPLE_VALIDATION)
      }
      return jsonResponse({
        status: 'ok',
        app_name: 'Shaadi',
        version: '0.2.0',
        ortools_version: '9.15',
        storage_backend: 'memory',
      })
    })

    const cfg = makeCognitoConfig()

    // 1. Valid token within 30s buffer & NO refresh_token remains active
    const nearExpiryNoRefresh = makeOidcUser({
      sub: 'sub-no-refresh',
      token: 'valid-short-token',
      refreshToken: undefined,
      expiresOffsetSeconds: 15,
    })
    const harness = createMockManager(nearExpiryNoRefresh)

    render(
      <AuthProvider config={cfg} userManager={harness.adapter}>
        <SeatingProvider>
          <AuthStatusBridge />
        </SeatingProvider>
      </AuthProvider>,
    )

    await waitFor(() => {
      expect(screen.getByTestId('auth-probe-status')).toHaveTextContent(
        'authenticated:sub-no-refresh',
      )
    })
    await expect(apiClient.validateVenue(SAMPLE_VENUE)).resolves.toBeDefined()
    expect(harness.signinSilent).not.toHaveBeenCalled()

    // Even if AutomaticSilentRenew emits silentRenewError without refresh_token while valid, stay authenticated
    await act(async () => {
      harness.fireSilentRenewError(new Error('No silent_redirect_uri configured'))
    })
    expect(screen.getByTestId('auth-probe-status')).toHaveTextContent(
      'authenticated:sub-no-refresh',
    )

    // 2. Actually expired token with NO refresh_token clears session
    const expiredNoRefresh = makeOidcUser({
      sub: 'sub-no-refresh',
      token: 'expired-no-refresh-token',
      refreshToken: undefined,
      expiresOffsetSeconds: -10,
    })
    harness.setCurrentUser(expiredNoRefresh)
    await act(async () => {
      await expect(apiClient.validateVenue(SAMPLE_VENUE)).rejects.toMatchObject({
        status: 401,
      })
    })
    await waitFor(() => {
      expect(screen.getByTestId('auth-probe-status')).toHaveTextContent(
        'unauthenticated',
      )
    })
    expect(harness.removeUser).toHaveBeenCalled()
    cleanup()

    // 3. Silent refresh rejecting clears session cleanly
    const expiringWithRefresh = makeOidcUser({
      sub: 'sub-reject-refresh',
      token: 'expiring-token',
      refreshToken: 'rt-1',
      expiresOffsetSeconds: 10,
    })
    const rejectHarness = createMockManager(expiringWithRefresh)
    rejectHarness.signinSilent.mockRejectedValueOnce(new Error('invalid_grant'))
    render(
      <AuthProvider config={cfg} userManager={rejectHarness.adapter}>
        <SeatingProvider>
          <AuthGate />
          <AuthStatusBridge />
        </SeatingProvider>
      </AuthProvider>,
    )
    await waitFor(() => {
      expect(screen.getByTestId('auth-signin-screen')).toBeInTheDocument()
    })
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Your previous session has expired. Please sign in again.',
    )
    expect(rejectHarness.removeUser).toHaveBeenCalled()
    cleanup()

    // 4. Silent refresh returning null during getAccessToken clears session
    const freshThenExpiring = makeOidcUser({
      sub: 'sub-null-refresh',
      token: 'fresh-token',
      refreshToken: 'rt-2',
      expiresOffsetSeconds: 3600,
    })
    const nullHarness = createMockManager(freshThenExpiring)
    render(
      <AuthProvider config={cfg} userManager={nullHarness.adapter}>
        <SeatingProvider>
          <AuthGate />
          <AuthStatusBridge />
        </SeatingProvider>
      </AuthProvider>,
    )
    await waitFor(() => {
      expect(screen.getByTestId('auth-probe-status')).toHaveTextContent(
        'authenticated:sub-null-refresh',
      )
    })
    nullHarness.setCurrentUser(
      makeOidcUser({
        sub: 'sub-null-refresh',
        token: 'expiring-token-2',
        refreshToken: 'rt-2',
        expiresOffsetSeconds: 10,
      }),
    )
    nullHarness.signinSilent.mockResolvedValueOnce(null)
    await act(async () => {
      await expect(apiClient.validateVenue(SAMPLE_VENUE)).rejects.toMatchObject({
        status: 401,
      })
    })
    await waitFor(() => {
      expect(screen.getByTestId('auth-signin-screen')).toBeInTheDocument()
    })
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Your session has expired. Please sign in again.',
    )
    expect(nullHarness.removeUser).toHaveBeenCalled()
  })

  it('prevents stale in-flight User A hydration from overwriting User B or logged-out state and supports AuthGate alert dismissal after 401', async () => {
    const planA = makePlan('plan-stale-a', 'sub-user-a', false)
    const planB = makePlan('plan-fresh-b', 'sub-user-b', false)
    localStorage.setItem(`${LEGACY_STORAGE_PLAN_KEY}:sub-user-a`, planA.plan_id)
    localStorage.setItem(`${LEGACY_STORAGE_PLAN_KEY}:sub-user-b`, planB.plan_id)

    let resolvePlanA!: (resp: Response) => void
    const harness = createMockManager(
      makeOidcUser({ sub: 'sub-user-a', email: 'a@example.com' }),
    )

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url.endsWith('/health')) {
        return jsonResponse({
          status: 'ok',
          app_name: 'Shaadi',
          version: '0.2.0',
          ortools_version: '9.15',
          storage_backend: 'memory',
        })
      }
      if (url.endsWith(`/api/v1/seating/plans/${planA.plan_id}`)) {
        return new Promise<Response>((resolve) => {
          resolvePlanA = resolve
        })
      }
      if (url.endsWith(`/api/v1/seating/plans/${planB.plan_id}`)) {
        return jsonResponse(planB)
      }
      if (url.endsWith('/api/v1/seating/plans/plan-trigger-401')) {
        return jsonResponse({ detail: 'Bearer token expired' }, 401)
      }
      if (url.endsWith('/api/v1/venues/validate')) {
        return jsonResponse(SAMPLE_VALIDATION)
      }
      return jsonResponse({ detail: 'Not found' }, 404)
    })

    render(
      <AuthProvider config={makeCognitoConfig()} userManager={harness.adapter}>
        <SeatingProvider>
          <AuthGate />
          <WorkspaceProbe />
        </SeatingProvider>
      </AuthProvider>,
    )

    // Wait for User A's in-flight hydration request to start
    await waitFor(() => {
      expect(resolvePlanA).toBeDefined()
    })

    // Switch identity to User B before User A's getPlan resolves
    await act(async () => {
      harness.fireUserLoaded(
        makeOidcUser({ sub: 'sub-user-b', email: 'b@example.com' }),
      )
    })

    await waitFor(() => {
      expect(screen.getByTestId('workspace-plan-id')).toHaveTextContent(
        planB.plan_id,
      )
    })

    // Now resolve stale User A getPlan response -> User B workspace remains untouched
    await act(async () => {
      resolvePlanA(jsonResponse(planA))
    })
    expect(screen.getByTestId('workspace-plan-id')).toHaveTextContent(
      planB.plan_id,
    )

    // Trigger 401 -> AuthGate renders expiry alert and Dismiss button clears it
    await act(async () => {
      await expect(
        apiClient.getPlan('plan-trigger-401'),
      ).rejects.toMatchObject({ status: 401 })
    })

    await waitFor(() => {
      expect(screen.getByTestId('auth-signin-screen')).toBeInTheDocument()
    })
    expect(screen.getByRole('alert')).toHaveTextContent('Bearer token expired')
    fireEvent.click(screen.getByRole('button', { name: /Dismiss/i }))
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('rejects protocol-relative and external URLs in isBackendApiUrl and downloadExportFile', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch')

    expect(isBackendApiUrl('//evil.example.com')).toBe(false)
    expect(isBackendApiUrl('//evil.example.com/exports/secret.csv')).toBe(false)
    expect(
      isBackendApiUrl('https://bucket.s3.ap-south-1.amazonaws.com/exports/a.csv'),
    ).toBe(false)
    expect(
      isBackendApiUrl(`https://evil.example.com/?next=${API_BASE_URL}/`),
    ).toBe(false)
    expect(isBackendApiUrl('/api/v1/seating/plans/p1/exports/download')).toBe(
      true,
    )
    expect(
      isBackendApiUrl(
        `${API_BASE_URL}/api/v1/seating/plans/p1/exports/download?s3_key=x`,
      ),
    ).toBe(true)

    await expect(
      apiClient.downloadExportFile('//evil.example.com/exports/a.csv'),
    ).rejects.toMatchObject({ status: 400 })
    expect(fetchSpy).not.toHaveBeenCalled()
  })
})

function AuthStatusBridge() {
  const { status, user, login } = useAuth()
  return (
    <div>
      <span data-testid="auth-probe-status">
        {status === 'authenticated' && user
          ? `authenticated:${user.sub}`
          : status}
      </span>
      <button type="button" onClick={() => void login()}>
        Trigger Login
      </button>
    </div>
  )
}

function WorkspaceProbe() {
  const { plan, guests, pendingColdWaveProposal, loadPlanById } = useSeating()
  return (
    <div>
      <span data-testid="workspace-plan-id">{plan?.plan_id ?? 'none'}</span>
      <span data-testid="workspace-guest-count">{guests.length}</span>
      <span data-testid="workspace-pending-proposal">
        {pendingColdWaveProposal?.proposal_id ?? 'none'}
      </span>
      <button
        type="button"
        onClick={() => void loadPlanById('plan-uuid-user-a')}
      >
        Load Plan A
      </button>
      <DashboardPage />
    </div>
  )
}
