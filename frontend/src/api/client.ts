import type {
  ColdWaveDecisionRequest,
  ColdWaveProposal,
  ColdWaveProposalResponse,
  ColdWaveProposeRequest,
  CsvImportResponse,
  CsvUploadResponse,
  Guest,
  HealthResponse,
  OptimizationResult,
  PlanExportResponse,
  ReoptimizationResult,
  ReoptimizePlanRequest,
  RsvpChangeRequest,
  RsvpStageResponse,
  SampleEventResponse,
  StoredSeatingPlan,
  Venue,
  VenueValidateResponse,
} from '../types/api'

export const API_BASE_URL = (
  import.meta.env.VITE_API_BASE_URL || 'http://127.0.0.1:8000'
).replace(/\/+$/, '')

export interface ApiAuthBridge {
  isAuthEnabled: () => boolean
  getAccessToken: () => Promise<string | null>
  onUnauthorized: (detail?: string) => void | Promise<void>
}

let apiAuthBridge: ApiAuthBridge | null = null

export function configureApiAuth(bridge: ApiAuthBridge | null): void {
  apiAuthBridge = bridge
}

export function isBackendApiUrl(urlOrPath: string): boolean {
  if (!urlOrPath || urlOrPath.startsWith('//')) return false
  if (urlOrPath.startsWith('/')) return true
  try {
    const parsed = new URL(urlOrPath)
    const base = new URL(API_BASE_URL)
    return (
      parsed.origin === base.origin &&
      (urlOrPath === API_BASE_URL || urlOrPath.startsWith(`${API_BASE_URL}/`))
    )
  } catch {
    return false
  }
}

export class ApiError extends Error {
  status: number
  detail: unknown
  isNetworkError: boolean
  isConflict: boolean

  constructor(
    message: string,
    options: {
      status: number
      detail?: unknown
      isNetworkError?: boolean
    },
  ) {
    super(message)
    this.name = 'ApiError'
    this.status = options.status
    this.detail = options.detail
    this.isNetworkError = Boolean(options.isNetworkError)
    this.isConflict = options.status === 409
  }
}

export function extractErrorMessage(payload: unknown, fallback: string): string {
  if (!payload || typeof payload !== 'object') {
    return fallback
  }
  const detail = (payload as { detail?: unknown }).detail ?? payload
  if (typeof detail === 'string') {
    return detail
  }
  if (Array.isArray(detail)) {
    const parts = detail
      .map((item) => {
        if (item && typeof item === 'object') {
          const loc = Array.isArray((item as { loc?: unknown }).loc)
            ? (item as { loc: unknown[] }).loc.join('.')
            : ''
          const msg = (item as { msg?: string }).msg
          if (msg) return loc ? `${loc}: ${msg}` : msg
        }
        return JSON.stringify(item)
      })
      .filter(Boolean)
    if (parts.length > 0) return parts.join('; ')
  }
  if (detail && typeof detail === 'object') {
    const obj = detail as {
      message?: string
      errors?: string[]
      diagnostics?: string[]
    }
    const lines: string[] = []
    if (obj.message) lines.push(obj.message)
    if (Array.isArray(obj.errors) && obj.errors.length > 0) {
      lines.push(obj.errors.join('; '))
    }
    if (Array.isArray(obj.diagnostics) && obj.diagnostics.length > 0) {
      lines.push(obj.diagnostics.join('; '))
    }
    if (lines.length > 0) return lines.join(' — ')
  }
  return fallback
}

async function requestJson<T>(
  path: string,
  init?: RequestInit,
): Promise<T> {
  const url = `${API_BASE_URL}${path}`
  const isPublicEndpoint = path === '/health'
  let requestInit: RequestInit | undefined = init

  if (!isPublicEndpoint && apiAuthBridge?.isAuthEnabled()) {
    const token = await apiAuthBridge.getAccessToken()
    if (!token) {
      await apiAuthBridge.onUnauthorized(
        'Your session has expired. Please sign in again.',
      )
      throw new ApiError('Authentication required. Please sign in.', {
        status: 401,
      })
    }
    const headers = new Headers(init?.headers)
    headers.set('Authorization', `Bearer ${token}`)
    requestInit = {
      ...init,
      headers,
    }
  }

  let response: Response
  try {
    response = await fetch(url, requestInit)
  } catch (err) {
    const message =
      err instanceof Error ? err.message : 'Unable to reach optimization backend'
    throw new ApiError(
      `Network error connecting to backend (${API_BASE_URL}): ${message}`,
      { status: 0, isNetworkError: true },
    )
  }

  let body: unknown = null
  const text = await response.text()
  if (text) {
    try {
      body = JSON.parse(text)
    } catch {
      body = text
    }
  }

  if (!response.ok) {
    const message = extractErrorMessage(
      body,
      `Request failed with HTTP ${response.status}`,
    )
    if (!isPublicEndpoint && response.status === 401 && apiAuthBridge?.isAuthEnabled()) {
      await apiAuthBridge.onUnauthorized(message)
    }
    throw new ApiError(message, {
      status: response.status,
      detail: body,
    })
  }

  return body as T
}

function jsonHeaders(): HeadersInit {
  return { 'Content-Type': 'application/json' }
}

export function resolveBackendUrl(urlOrPath: string): string {
  if (/^https?:\/\//i.test(urlOrPath)) {
    return urlOrPath
  }
  const normalized = urlOrPath.startsWith('/') ? urlOrPath : `/${urlOrPath}`
  return `${API_BASE_URL}${normalized}`
}

export const apiClient = {
  getHealth(): Promise<HealthResponse> {
    return requestJson<HealthResponse>('/health')
  },

  getSampleEvent(): Promise<SampleEventResponse> {
    return requestJson<SampleEventResponse>('/api/v1/demo/sample-event')
  },

  validateVenue(venue: Venue, guests?: Guest[]): Promise<VenueValidateResponse> {
    return requestJson<VenueValidateResponse>('/api/v1/venues/validate', {
      method: 'POST',
      headers: jsonHeaders(),
      body: JSON.stringify(guests ? { venue, guests } : { venue }),
    })
  },

  optimizeSeating(params: {
    venue: Venue
    guests: Guest[]
    time_limit_seconds?: number
    num_workers?: number
  }): Promise<OptimizationResult> {
    return requestJson<OptimizationResult>('/api/v1/seating/optimize', {
      method: 'POST',
      headers: jsonHeaders(),
      body: JSON.stringify(params),
    })
  },

  createPlan(params: {
    plan_id?: string
    venue: Venue
    guests: Guest[]
    time_limit_seconds?: number
    num_workers?: number
  }): Promise<StoredSeatingPlan> {
    return requestJson<StoredSeatingPlan>('/api/v1/seating/plans', {
      method: 'POST',
      headers: jsonHeaders(),
      body: JSON.stringify(params),
    })
  },

  getPlan(planId: string): Promise<StoredSeatingPlan> {
    return requestJson<StoredSeatingPlan>(
      `/api/v1/seating/plans/${encodeURIComponent(planId)}`,
    )
  },

  stageRsvpChanges(
    planId: string,
    changes: RsvpChangeRequest,
    expectedRevision?: number,
  ): Promise<RsvpStageResponse> {
    const query =
      expectedRevision !== undefined
        ? `?${new URLSearchParams({ expected_revision: String(expectedRevision) }).toString()}`
        : ''
    return requestJson<RsvpStageResponse>(
      `/api/v1/seating/plans/${encodeURIComponent(planId)}/rsvp${query}`,
      {
        method: 'POST',
        headers: jsonHeaders(),
        body: JSON.stringify(changes),
      },
    )
  },

  reoptimizePlan(
    planId: string,
    params: ReoptimizePlanRequest,
  ): Promise<ReoptimizationResult> {
    return requestJson<ReoptimizationResult>(
      `/api/v1/seating/plans/${encodeURIComponent(planId)}/reoptimize`,
      {
        method: 'POST',
        headers: jsonHeaders(),
        body: JSON.stringify({
          minimize_movement: params.minimize_movement ?? true,
          ...(params.rsvp_changes ? { rsvp_changes: params.rsvp_changes } : {}),
          ...(params.expected_revision !== undefined
            ? { expected_revision: params.expected_revision }
            : {}),
          ...(params.time_limit_seconds !== undefined
            ? { time_limit_seconds: params.time_limit_seconds }
            : {}),
          ...(params.num_workers !== undefined
            ? { num_workers: params.num_workers }
            : {}),
        }),
      },
    )
  },

  proposeColdWave(
    planId: string,
    request: ColdWaveProposeRequest,
  ): Promise<ColdWaveProposalResponse> {
    return requestJson<ColdWaveProposalResponse>(
      `/api/v1/seating/plans/${encodeURIComponent(planId)}/cold-wave/propose`,
      {
        method: 'POST',
        headers: jsonHeaders(),
        body: JSON.stringify(request),
      },
    )
  },

  getPendingColdWaveProposal(planId: string): Promise<ColdWaveProposal> {
    return requestJson<ColdWaveProposal>(
      `/api/v1/seating/plans/${encodeURIComponent(planId)}/cold-wave/proposal`,
    )
  },

  approveColdWaveProposal(
    planId: string,
    request: ColdWaveDecisionRequest,
  ): Promise<StoredSeatingPlan> {
    return requestJson<StoredSeatingPlan>(
      `/api/v1/seating/plans/${encodeURIComponent(planId)}/cold-wave/approve`,
      {
        method: 'POST',
        headers: jsonHeaders(),
        body: JSON.stringify(request),
      },
    )
  },

  rejectColdWaveProposal(
    planId: string,
    request: ColdWaveDecisionRequest,
  ): Promise<StoredSeatingPlan> {
    return requestJson<StoredSeatingPlan>(
      `/api/v1/seating/plans/${encodeURIComponent(planId)}/cold-wave/reject`,
      {
        method: 'POST',
        headers: jsonHeaders(),
        body: JSON.stringify(request),
      },
    )
  },

  async uploadGuestCsv(file: File): Promise<CsvUploadResponse> {
    const formData = new FormData()
    formData.append('file', file)
    return requestJson<CsvUploadResponse>('/api/v1/guests/upload-csv', {
      method: 'POST',
      body: formData,
    })
  },

  importGuests(params: {
    s3_key?: string
    csv_content?: string
    venue?: Venue
  }): Promise<CsvImportResponse> {
    return requestJson<CsvImportResponse>('/api/v1/guests/import', {
      method: 'POST',
      headers: jsonHeaders(),
      body: JSON.stringify(params),
    })
  },

  exportPlan(
    planId: string,
    params: { format: 'csv' | 'json'; include_presigned_url?: boolean },
  ): Promise<PlanExportResponse> {
    return requestJson<PlanExportResponse>(
      `/api/v1/seating/plans/${encodeURIComponent(planId)}/export`,
      {
        method: 'POST',
        headers: jsonHeaders(),
        body: JSON.stringify({
          format: params.format,
          include_presigned_url: params.include_presigned_url ?? true,
        }),
      },
    )
  },

  getStreamDownloadUrl(planId: string, s3Key: string): string {
    const query = new URLSearchParams({
      s3_key: s3Key,
      mode: 'stream',
    })
    return `${API_BASE_URL}/api/v1/seating/plans/${encodeURIComponent(planId)}/exports/download?${query.toString()}`
  },

  async downloadExportFile(urlOrPath: string): Promise<Blob> {
    if (!urlOrPath || urlOrPath.startsWith('//')) {
      throw new ApiError(
        'Protocol-relative download URLs are not permitted.',
        { status: 400 },
      )
    }
    const resolvedUrl = resolveBackendUrl(urlOrPath)
    const attachBearer =
      isBackendApiUrl(resolvedUrl) && Boolean(apiAuthBridge?.isAuthEnabled())

    let fetchInit: RequestInit | undefined
    if (attachBearer) {
      const token = await apiAuthBridge!.getAccessToken()
      if (!token) {
        await apiAuthBridge!.onUnauthorized(
          'Your session has expired. Please sign in again.',
        )
        throw new ApiError('Authentication required. Please sign in.', {
          status: 401,
        })
      }
      fetchInit = {
        headers: {
          Authorization: `Bearer ${token}`,
        },
      }
    }

    const response = await fetch(resolvedUrl, fetchInit)
    if (!response.ok) {
      if (attachBearer && response.status === 401) {
        await apiAuthBridge!.onUnauthorized(
          'Your session has expired. Please sign in again.',
        )
      }
      throw new ApiError(`Download failed with HTTP ${response.status}`, {
        status: response.status,
      })
    }
    return response.blob()
  },
}
