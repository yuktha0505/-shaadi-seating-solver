import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { apiClient, ApiError } from '../api/client'
import { useOptionalAuth } from './AuthContext'
import type {
  ColdWaveDecisionRequest,
  ColdWaveProposal,
  ColdWaveProposalResponse,
  ColdWaveProposeRequest,
  Guest,
  GuestPreferenceUpdate,
  HealthResponse,
  OptimizationResult,
  ReoptimizationResult,
  RsvpChangeRequest,
  SeatingAssignment,
  StoredSeatingPlan,
  Venue,
  VenueValidateResponse,
} from '../types/api'

export type NavPage =
  | 'dashboard'
  | 'venue'
  | 'guests'
  | 'chart'
  | 'results'
  | 'rsvp'
  | 'cold-wave'
  | 'export'

export interface AppBanner {
  type: 'success' | 'error' | 'warning' | 'info'
  title: string
  message: string
}

export interface BaselineComparison {
  fullMoved: number
  fullTablesAffected: number
  fullSolveDurationMs: number
  fullSolverStatus: string
  minimalMoved: number
  minimalTablesAffected: number
  guestsMovedSaved: number
  reductionPercent: number | null
}

export const LEGACY_STORAGE_PLAN_KEY = 'shaadi_active_plan_id'

export function resolvePlanStorageKey(params: {
  authEnabled: boolean
  userSub: string | null | undefined
}): string | null {
  if (!params.authEnabled) {
    return LEGACY_STORAGE_PLAN_KEY
  }
  const trimmedSub = params.userSub?.trim()
  if (!trimmedSub) {
    return null
  }
  return `${LEGACY_STORAGE_PLAN_KEY}:${trimmedSub}`
}

export function emptyRsvpChanges(): RsvpChangeRequest {
  return {
    add_guests: [],
    cancel_guest_ids: [],
    update_guests: [],
  }
}

export function mergeRsvpChanges(
  base: RsvpChangeRequest | null | undefined,
  incoming: Partial<RsvpChangeRequest>,
): RsvpChangeRequest {
  const current = base ?? emptyRsvpChanges()

  const addMap = new Map<string, Guest>()
  for (const g of current.add_guests) addMap.set(g.guest_id, g)
  for (const g of incoming.add_guests ?? []) addMap.set(g.guest_id, g)

  const cancelSet = new Set<string>(current.cancel_guest_ids)
  for (const id of incoming.cancel_guest_ids ?? []) {
    if (addMap.has(id)) {
      addMap.delete(id)
    } else {
      cancelSet.add(id)
    }
  }

  const updateMap = new Map<string, GuestPreferenceUpdate>()
  for (const u of current.update_guests) {
    if (!cancelSet.has(u.guest_id)) {
      updateMap.set(u.guest_id, u)
    }
  }
  for (const u of incoming.update_guests ?? []) {
    if (addMap.has(u.guest_id)) {
      const existingNew = addMap.get(u.guest_id)!
      addMap.set(u.guest_id, {
        ...existingNew,
        name: u.name ?? existingNew.name,
        elderly: u.elderly ?? existingNew.elderly,
        wheelchair_required:
          u.wheelchair_required ?? existingNew.wheelchair_required,
        family_group_id:
          u.family_group_id !== undefined
            ? u.family_group_id
            : existingNew.family_group_id,
        companion_group_id:
          u.companion_group_id !== undefined
            ? u.companion_group_id
            : existingNew.companion_group_id,
        comfort_requirement:
          u.comfort_requirement ?? existingNew.comfort_requirement,
        incompatible_guest_ids:
          u.incompatible_guest_ids ?? existingNew.incompatible_guest_ids,
        vip: u.vip ?? existingNew.vip,
        preferences: u.preferences ?? existingNew.preferences,
      })
    } else if (!cancelSet.has(u.guest_id)) {
      const prevUpd = updateMap.get(u.guest_id)
      const mergedUpd: GuestPreferenceUpdate = {
        ...(prevUpd ?? { guest_id: u.guest_id }),
        guest_id: u.guest_id,
      }
      if (u.name !== undefined) mergedUpd.name = u.name
      if (u.elderly !== undefined) mergedUpd.elderly = u.elderly
      if (u.wheelchair_required !== undefined) {
        mergedUpd.wheelchair_required = u.wheelchair_required
      }
      if (u.family_group_id !== undefined) {
        mergedUpd.family_group_id = u.family_group_id
      }
      if (u.companion_group_id !== undefined) {
        mergedUpd.companion_group_id = u.companion_group_id
      }
      if (u.comfort_requirement !== undefined) {
        mergedUpd.comfort_requirement = u.comfort_requirement
      }
      if (u.incompatible_guest_ids !== undefined) {
        mergedUpd.incompatible_guest_ids = u.incompatible_guest_ids
      }
      if (u.vip !== undefined) mergedUpd.vip = u.vip
      if (u.preferences !== undefined) mergedUpd.preferences = u.preferences
      updateMap.set(u.guest_id, mergedUpd)
    }
  }

  return {
    add_guests: Array.from(addMap.values()),
    cancel_guest_ids: Array.from(cancelSet.values()),
    update_guests: Array.from(updateMap.values()),
  }
}

export function computeBaselineComparison(params: {
  previousAssignments: SeatingAssignment[]
  newActiveGuests: Guest[]
  fullOptAssignments: SeatingAssignment[]
  fullSolveDurationMs: number
  fullSolverStatus: string
  minimalMoved: number
  minimalTablesAffected: number
}): BaselineComparison {
  const prevMap = new Map(
    params.previousAssignments.map((a) => [a.guest_id, a.table_id]),
  )
  const fullMap = new Map(
    params.fullOptAssignments.map((a) => [a.guest_id, a.table_id]),
  )

  let fullMoved = 0
  const affectedTables = new Set<string>()
  const activeIds = new Set(params.newActiveGuests.map((g) => g.guest_id))

  for (const [guestId, prevTable] of prevMap.entries()) {
    if (!activeIds.has(guestId)) {
      affectedTables.add(prevTable)
      continue
    }
    const fullTable = fullMap.get(guestId)
    if (fullTable && fullTable !== prevTable) {
      fullMoved += 1
      affectedTables.add(prevTable)
      affectedTables.add(fullTable)
    }
  }
  for (const [guestId, fullTable] of fullMap.entries()) {
    if (!prevMap.has(guestId)) {
      affectedTables.add(fullTable)
    }
  }

  const guestsMovedSaved = fullMoved - params.minimalMoved
  const reductionPercent =
    fullMoved > 0
      ? Math.round(((fullMoved - params.minimalMoved) / fullMoved) * 1000) / 10
      : null

  return {
    fullMoved,
    fullTablesAffected: affectedTables.size,
    fullSolveDurationMs: params.fullSolveDurationMs,
    fullSolverStatus: params.fullSolverStatus,
    minimalMoved: params.minimalMoved,
    minimalTablesAffected: params.minimalTablesAffected,
    guestsMovedSaved,
    reductionPercent,
  }
}

interface SeatingContextValue {
  activePage: NavPage
  setActivePage: (page: NavPage) => void
  health: HealthResponse | null
  healthError: string | null
  refreshHealth: () => Promise<void>
  venue: Venue | null
  guests: Guest[]
  plan: StoredSeatingPlan | null
  venueValidation: VenueValidateResponse | null
  lastOptimizationResult: OptimizationResult | null
  lastReoptimizationResult: ReoptimizationResult | null
  baselineComparison: BaselineComparison | null
  pendingColdWaveProposal: ColdWaveProposal | null
  lastColdWaveProposalResponse: ColdWaveProposalResponse | null
  isDemoEvent: boolean
  busyAction: string | null
  isPlanTransitioning: boolean
  persistedPlanId: string | null
  banner: AppBanner | null
  clearBanner: () => void
  setBanner: (banner: AppBanner | null) => void
  clearColdWaveDiagnostics: () => void
  loadSampleDemo: (options?: { createPlanImmediately?: boolean }) => Promise<void>
  loadPlanById: (planId: string) => Promise<void>
  resetWorkspace: () => void
  validateCurrentVenue: (
    venueOverride?: Venue,
    guestsOverride?: Guest[],
  ) => Promise<VenueValidateResponse | null>
  generateSeatingPlan: (customPlanId?: string) => Promise<boolean>
  saveDraftGuest: (guest: Guest, isEdit: boolean) => Promise<boolean>
  cancelOrRemoveGuest: (guestId: string) => Promise<boolean>
  applyImportedGuests: (
    importedGuests: Guest[],
    mode: 'replace_draft' | 'stage_additions',
    options?: {
      confirmReplacePlan?: boolean
      confirmUnresolvedPersistedWorkspace?: boolean
    },
  ) => Promise<boolean>
  stageRsvpChanges: (
    changes: RsvpChangeRequest,
    mode?: 'merge' | 'replace',
  ) => Promise<boolean>
  clearStagedRsvpChanges: () => Promise<boolean>
  runReoptimization: (options?: {
    minimizeMovement?: boolean
    compareWithFullReopt?: boolean
  }) => Promise<ReoptimizationResult | null>
  proposeColdWave: (
    request: Omit<ColdWaveProposeRequest, 'expected_revision'>,
  ) => Promise<ColdWaveProposalResponse | null>
  refreshPendingColdWaveProposal: () => Promise<ColdWaveProposal | null>
  approveColdWaveProposal: () => Promise<StoredSeatingPlan | null>
  rejectColdWaveProposal: () => Promise<StoredSeatingPlan | null>
}

const SeatingContext = createContext<SeatingContextValue | undefined>(undefined)

function formatApiError(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.isConflict) {
      return `Concurrency conflict (HTTP 409): ${err.message}. Reload the latest plan version and retry.`
    }
    return err.message
  }
  return err instanceof Error ? err.message : 'Unexpected error occurred'
}

interface ColdWaveInFlightLock {
  token: number
  action: 'propose' | 'refresh' | 'approve' | 'reject'
  epoch: number
  planId: string
}

function isOlderPlanSnapshot(
  candidate: StoredSeatingPlan,
  current: StoredSeatingPlan | null,
): boolean {
  if (!current || current.plan_id !== candidate.plan_id) return false
  if (candidate.version < current.version) return true
  if (
    candidate.version === current.version &&
    candidate.revision !== undefined &&
    current.revision !== undefined &&
    candidate.revision < current.revision
  ) {
    return true
  }
  return false
}

export function SeatingProvider({ children }: { children: ReactNode }) {
  const { authEnabled, authReady, isAuthenticated, user } = useOptionalAuth()
  const activeStorageKey = useMemo(
    () =>
      resolvePlanStorageKey({
        authEnabled,
        userSub: user?.sub ?? null,
      }),
    [authEnabled, user?.sub],
  )
  const identityScopeKey = !authEnabled
    ? '__dev_anonymous__'
    : authReady && isAuthenticated && user?.sub
      ? `user:${user.sub}`
      : '__unauthenticated__'

  const [activePage, setActivePage] = useState<NavPage>('dashboard')
  const [health, setHealth] = useState<HealthResponse | null>(null)
  const [healthError, setHealthError] = useState<string | null>(null)
  const [venue, setVenue] = useState<Venue | null>(null)
  const [draftGuests, setDraftGuests] = useState<Guest[]>([])
  const [plan, setPlan] = useState<StoredSeatingPlan | null>(null)
  const [venueValidation, setVenueValidation] =
    useState<VenueValidateResponse | null>(null)
  const [lastOptimizationResult, setLastOptimizationResult] =
    useState<OptimizationResult | null>(null)
  const [lastReoptimizationResult, setLastReoptimizationResult] =
    useState<ReoptimizationResult | null>(null)
  const [baselineComparison, setBaselineComparison] =
    useState<BaselineComparison | null>(null)
  const [pendingColdWaveProposal, setPendingColdWaveProposal] =
    useState<ColdWaveProposal | null>(null)
  const [lastColdWaveProposalResponse, setLastColdWaveProposalResponse] =
    useState<ColdWaveProposalResponse | null>(null)
  const [isDemoEvent, setIsDemoEvent] = useState(false)
  const [busyAction, setBusyAction] = useState<string | null>(null)
  const [isPlanTransitioning, setIsPlanTransitioning] = useState(() =>
    Boolean(activeStorageKey && localStorage.getItem(activeStorageKey)?.trim()),
  )
  const [persistedPlanId, setPersistedPlanId] = useState<string | null>(() => {
    if (!activeStorageKey) return null
    const saved = localStorage.getItem(activeStorageKey)?.trim()
    return saved ? saved : null
  })
  const [banner, setBanner] = useState<AppBanner | null>(null)

  const planEpochRef = useRef(0)
  const planTransitionSeqRef = useRef(0)
  const activePlanTransitionRef = useRef<number | null>(null)
  const latestPlanRef = useRef<StoredSeatingPlan | null>(null)
  const coldWaveLockSeqRef = useRef(0)
  const coldWaveInFlightRef = useRef<ColdWaveInFlightLock | null>(null)
  const activeStorageKeyRef = useRef<string | null>(activeStorageKey)
  const prevIdentityScopeRef = useRef<string>(identityScopeKey)

  useEffect(() => {
    latestPlanRef.current = plan
  }, [plan])

  useEffect(() => {
    activeStorageKeyRef.current = activeStorageKey
  }, [activeStorageKey])

  const clearInMemoryWorkspace = useCallback(() => {
    planEpochRef.current += 1
    activePlanTransitionRef.current = null
    coldWaveInFlightRef.current = null
    setIsPlanTransitioning(false)
    setBusyAction(null)
    setPersistedPlanId(null)
    latestPlanRef.current = null
    setPlan(null)
    setVenue(null)
    setDraftGuests([])
    setVenueValidation(null)
    setLastOptimizationResult(null)
    setLastReoptimizationResult(null)
    setBaselineComparison(null)
    setPendingColdWaveProposal(null)
    setLastColdWaveProposalResponse(null)
    setIsDemoEvent(false)
    setActivePage('dashboard')
    setBanner(null)
  }, [])

  const beginPlanTransition = useCallback((): number => {
    const token = ++planTransitionSeqRef.current
    activePlanTransitionRef.current = token
    setIsPlanTransitioning(true)
    return token
  }, [])

  const endPlanTransition = useCallback((token: number) => {
    if (activePlanTransitionRef.current === token) {
      activePlanTransitionRef.current = null
      setIsPlanTransitioning(false)
    }
  }, [])

  const isContextStillTarget = useCallback(
    (epoch: number, targetPlanId: string): boolean =>
      planEpochRef.current === epoch &&
      latestPlanRef.current?.plan_id === targetPlanId,
    [],
  )

  const acquireColdWaveLock = useCallback(
    (
      action: ColdWaveInFlightLock['action'],
      epoch: number,
      planId: string,
    ): number | null => {
      const existing = coldWaveInFlightRef.current
      if (existing && existing.epoch === epoch && existing.planId === planId) {
        return null
      }
      const token = ++coldWaveLockSeqRef.current
      coldWaveInFlightRef.current = { token, action, epoch, planId }
      return token
    },
    [],
  )

  const releaseColdWaveLock = useCallback((token: number) => {
    if (coldWaveInFlightRef.current?.token === token) {
      coldWaveInFlightRef.current = null
    }
  }, [])

  const guests = useMemo(
    () => (plan ? plan.active_guests : draftGuests),
    [plan, draftGuests],
  )

  const clearBanner = useCallback(() => setBanner(null), [])
  const clearColdWaveDiagnostics = useCallback(
    () => setLastColdWaveProposalResponse(null),
    [],
  )

  const syncPendingProposalIntoPlan = useCallback(
    (targetPlanId: string, proposal: ColdWaveProposal | null) => {
      if (latestPlanRef.current?.plan_id !== targetPlanId) return
      latestPlanRef.current = {
        ...latestPlanRef.current,
        pending_cold_wave_proposal: proposal,
      }
      setPendingColdWaveProposal(proposal)
      setPlan((prev) =>
        prev && prev.plan_id === targetPlanId
          ? { ...prev, pending_cold_wave_proposal: proposal }
          : prev,
      )
    },
    [],
  )

  const syncPlanAfterConflict = useCallback(
    async (targetPlanId: string, epoch: number) => {
      try {
        const refreshedPlan = await apiClient.getPlan(targetPlanId)
        if (!isContextStillTarget(epoch, targetPlanId)) return
        if (refreshedPlan.plan_id !== targetPlanId) return
        if (isOlderPlanSnapshot(refreshedPlan, latestPlanRef.current)) return

        let effectivePlan: StoredSeatingPlan = refreshedPlan
        let syncedProposal: ColdWaveProposal | null =
          refreshedPlan.pending_cold_wave_proposal ?? null
        try {
          const fetchedProposal =
            await apiClient.getPendingColdWaveProposal(targetPlanId)
          if (!isContextStillTarget(epoch, targetPlanId)) return
          if (fetchedProposal.plan_id !== targetPlanId) return
          syncedProposal = fetchedProposal
        } catch (proposalErr) {
          if (!isContextStillTarget(epoch, targetPlanId)) return
          if (isOlderPlanSnapshot(refreshedPlan, latestPlanRef.current)) return

          if (proposalErr instanceof ApiError && proposalErr.status === 404) {
            if (!refreshedPlan.pending_cold_wave_proposal) {
              syncedProposal = null
            } else {
              try {
                const latestRemotePlan = await apiClient.getPlan(targetPlanId)
                if (!isContextStillTarget(epoch, targetPlanId)) return
                if (latestRemotePlan.plan_id !== targetPlanId) return
                if (isOlderPlanSnapshot(latestRemotePlan, latestPlanRef.current)) {
                  return
                }
                if (
                  isOlderPlanSnapshot(refreshedPlan, latestRemotePlan) &&
                  !latestRemotePlan.pending_cold_wave_proposal
                ) {
                  effectivePlan = latestRemotePlan
                  syncedProposal = null
                } else {
                  effectivePlan = latestRemotePlan
                  syncedProposal =
                    latestRemotePlan.pending_cold_wave_proposal ?? null
                  if (latestRemotePlan.pending_cold_wave_proposal) {
                    setBanner((prev) =>
                      prev && prev.type === 'error'
                        ? {
                            ...prev,
                            message: `${prev.message} Refreshed plan reported a pending proposal, but proposal lookup returned 404; reload the plan to verify state.`,
                          }
                        : {
                            type: 'error',
                            title: 'Pending proposal state mismatch',
                            message:
                              'Refreshed plan reported a pending proposal, but proposal lookup returned 404; reload the plan to verify state.',
                          },
                    )
                  }
                }
              } catch (recheckErr) {
                if (!isContextStillTarget(epoch, targetPlanId)) return
                if (isOlderPlanSnapshot(refreshedPlan, latestPlanRef.current)) {
                  return
                }
                setBanner((prev) =>
                  prev && prev.type === 'error'
                    ? {
                        ...prev,
                        message: `${prev.message} Automatic plan refresh failed (${formatApiError(recheckErr)}); reload the plan before retrying.`,
                      }
                    : {
                        type: 'error',
                        title: 'Plan synchronization failed after conflict',
                        message: `${formatApiError(recheckErr)}. Reload the plan before retrying.`,
                      },
                )
                return
              }
            }
          } else {
            setBanner((prev) =>
              prev && prev.type === 'error'
                ? {
                    ...prev,
                    message: `${prev.message} Plan revision refreshed, but pending proposal lookup failed (${formatApiError(proposalErr)}).`,
                  }
                : {
                    type: 'error',
                    title: 'Pending proposal refresh failed',
                    message: formatApiError(proposalErr),
                  },
            )
          }
        }

        if (!isContextStillTarget(epoch, targetPlanId)) return
        const current = latestPlanRef.current
        if (isOlderPlanSnapshot(effectivePlan, current)) return

        const syncedPlan: StoredSeatingPlan = {
          ...effectivePlan,
          pending_cold_wave_proposal: syncedProposal,
        }
        latestPlanRef.current = syncedPlan
        setPlan((prev) =>
          isOlderPlanSnapshot(syncedPlan, prev) ? prev : syncedPlan,
        )
        setVenue(syncedPlan.venue)
        setPendingColdWaveProposal(syncedProposal)
        const versionChanged = Boolean(
          current && syncedPlan.version !== current.version,
        )
        const revisionChanged = Boolean(
          current && syncedPlan.revision !== current.revision,
        )

        if (versionChanged) {
          setVenueValidation(null)
          setLastReoptimizationResult(null)
          setBaselineComparison(null)
          setLastOptimizationResult({
            venue_id: syncedPlan.venue.venue_id,
            solver_status: 'SYNCED_FROM_STORE',
            validation_status: syncedPlan.validation_report.status,
            objective_value: null,
            solve_duration_ms: 0,
            plan: {
              venue_id: syncedPlan.venue.venue_id,
              assignments: syncedPlan.assignments,
              table_summaries: syncedPlan.table_summaries,
            },
            validation_report: syncedPlan.validation_report,
            preference_violations:
              syncedPlan.validation_report.preference_violations,
            diagnostics: [],
          })
        } else if (revisionChanged) {
          setVenueValidation(null)
          setLastOptimizationResult(null)
        }

        if (versionChanged || revisionChanged) {
          try {
            const val = await apiClient.validateVenue(
              syncedPlan.venue,
              syncedPlan.active_guests,
            )
            if (
              isContextStillTarget(epoch, targetPlanId) &&
              latestPlanRef.current?.version === syncedPlan.version &&
              latestPlanRef.current?.revision === syncedPlan.revision
            ) {
              setVenueValidation(val)
            }
          } catch {
            if (
              isContextStillTarget(epoch, targetPlanId) &&
              latestPlanRef.current?.version === syncedPlan.version &&
              latestPlanRef.current?.revision === syncedPlan.revision
            ) {
              setVenueValidation(null)
            }
          }
        }
      } catch (syncErr) {
        if (!isContextStillTarget(epoch, targetPlanId)) return
        setBanner((prev) =>
          prev && prev.type === 'error'
            ? {
                ...prev,
                message: `${prev.message} Automatic plan refresh failed (${formatApiError(syncErr)}); reload the plan before retrying.`,
              }
            : {
                type: 'error',
                title: 'Plan synchronization failed after conflict',
                message: `${formatApiError(syncErr)}. Reload the plan before retrying.`,
              },
        )
      }
    },
    [isContextStillTarget],
  )

  const refreshHealth = useCallback(async () => {
    try {
      const h = await apiClient.getHealth()
      setHealth(h)
      setHealthError(null)
    } catch (err) {
      setHealthError(formatApiError(err))
    }
  }, [])

  const validateCurrentVenue = useCallback(
    async (venueOverride?: Venue, guestsOverride?: Guest[]) => {
      const targetVenue = venueOverride ?? venue
      const targetGuests = guestsOverride ?? guests
      if (!targetVenue) return null
      try {
        const res = await apiClient.validateVenue(
          targetVenue,
          targetGuests.length > 0 ? targetGuests : undefined,
        )
        setVenueValidation(res)
        return res
      } catch (err) {
        setBanner({
          type: 'error',
          title: 'Venue validation failed',
          message: formatApiError(err),
        })
        return null
      }
    },
    [venue, guests],
  )

  const loadPlanById = useCallback(async (planId: string) => {
    const trimmed = planId.trim()
    if (!trimmed) return
    const storageKey = activeStorageKeyRef.current
    const epoch = ++planEpochRef.current
    const transitionToken = beginPlanTransition()
    setBusyAction('loading-plan')
    try {
      const fetched = await apiClient.getPlan(trimmed)
      if (planEpochRef.current !== epoch) return
      latestPlanRef.current = fetched
      setPlan(fetched)
      setVenue(fetched.venue)
      setDraftGuests([])
      setPendingColdWaveProposal(fetched.pending_cold_wave_proposal ?? null)
      setLastColdWaveProposalResponse(null)
      setLastReoptimizationResult(null)
      setBaselineComparison(null)
      setLastOptimizationResult({
        venue_id: fetched.venue.venue_id,
        solver_status: 'LOADED_FROM_STORE',
        validation_status: fetched.validation_report.status,
        objective_value: null,
        solve_duration_ms: 0,
        plan: {
          venue_id: fetched.venue.venue_id,
          assignments: fetched.assignments,
          table_summaries: fetched.table_summaries,
        },
        validation_report: fetched.validation_report,
        preference_violations: fetched.validation_report.preference_violations,
        diagnostics: [],
      })
      if (storageKey && activeStorageKeyRef.current === storageKey) {
        localStorage.setItem(storageKey, fetched.plan_id)
        setPersistedPlanId(fetched.plan_id)
      }
      const val = await apiClient.validateVenue(
        fetched.venue,
        fetched.active_guests,
      )
      if (planEpochRef.current !== epoch) return
      setVenueValidation(val)
      setBanner({
        type: 'success',
        title: `Loaded plan ${fetched.plan_id}`,
        message: `Restored version v${fetched.version} with ${fetched.active_guests.length} active guests.`,
      })
    } catch (err) {
      if (planEpochRef.current !== epoch) return
      if (
        err instanceof ApiError &&
        err.status === 404 &&
        storageKey &&
        activeStorageKeyRef.current === storageKey
      ) {
        localStorage.removeItem(storageKey)
        setPersistedPlanId(null)
      }
      setBanner({
        type: 'error',
        title: 'Unable to load seating plan',
        message: formatApiError(err),
      })
    } finally {
      endPlanTransition(transitionToken)
      if (planEpochRef.current === epoch) {
        setBusyAction(null)
      }
    }
  }, [beginPlanTransition, endPlanTransition])

  // Initial startup & identity transition: health check, workspace isolation, and auth-gated hydration
  useEffect(() => {
    void refreshHealth()

    const prevScope = prevIdentityScopeRef.current
    if (prevScope !== identityScopeKey) {
      prevIdentityScopeRef.current = identityScopeKey
      if (prevScope !== '__unauthenticated__') {
        clearInMemoryWorkspace()
      }
    }

    if (authEnabled && (!authReady || !isAuthenticated || !activeStorageKey)) {
      setIsPlanTransitioning(false)
      setPersistedPlanId(null)
      return
    }

    const hydrationStorageKey = activeStorageKey
    if (!hydrationStorageKey) {
      setIsPlanTransitioning(false)
      setPersistedPlanId(null)
      return
    }

    let cancelled = false
    const savedId = localStorage.getItem(hydrationStorageKey)?.trim()
    if (savedId) {
      const startupEpoch = ++planEpochRef.current
      const transitionToken = beginPlanTransition()
      setPersistedPlanId(savedId)
      void (async () => {
        try {
          const fetched = await apiClient.getPlan(savedId)
          if (
            cancelled ||
            planEpochRef.current !== startupEpoch ||
            activeStorageKeyRef.current !== hydrationStorageKey
          ) {
            return
          }
          latestPlanRef.current = fetched
          setPlan(fetched)
          setVenue(fetched.venue)
          setPersistedPlanId(fetched.plan_id)
          setPendingColdWaveProposal(fetched.pending_cold_wave_proposal ?? null)
          setLastColdWaveProposalResponse(null)
          setLastOptimizationResult({
            venue_id: fetched.venue.venue_id,
            solver_status: 'RESTORED',
            validation_status: fetched.validation_report.status,
            objective_value: null,
            solve_duration_ms: 0,
            plan: {
              venue_id: fetched.venue.venue_id,
              assignments: fetched.assignments,
              table_summaries: fetched.table_summaries,
            },
            validation_report: fetched.validation_report,
            preference_violations:
              fetched.validation_report.preference_violations,
            diagnostics: [],
          })
          const val = await apiClient.validateVenue(
            fetched.venue,
            fetched.active_guests,
          )
          if (
            cancelled ||
            planEpochRef.current !== startupEpoch ||
            activeStorageKeyRef.current !== hydrationStorageKey
          ) {
            return
          }
          setVenueValidation(val)
        } catch (err) {
          if (
            cancelled ||
            planEpochRef.current !== startupEpoch ||
            activeStorageKeyRef.current !== hydrationStorageKey
          ) {
            return
          }
          if (err instanceof ApiError && err.status === 404) {
            localStorage.removeItem(hydrationStorageKey)
            setPersistedPlanId(null)
            setBanner({
              type: 'info',
              title: 'Previous session plan not found',
              message: `Stored plan ID "${savedId}" is not available for this account. Load the sample demo event or import guests to start a new plan.`,
            })
          } else if (err instanceof ApiError && err.status === 401) {
            // AuthContext handles 401 logout / re-auth transition without leaving an error loop
            setPersistedPlanId(null)
          } else {
            const currentStored =
              localStorage.getItem(hydrationStorageKey)?.trim() || null
            setPersistedPlanId(currentStored)
            setBanner({
              type: 'error',
              title: 'Unable to restore persisted seating plan',
              message: `${formatApiError(err)}. Saved plan reference "${savedId}" was preserved in browser storage.`,
            })
          }
        } finally {
          endPlanTransition(transitionToken)
        }
      })()
    } else {
      setIsPlanTransitioning(false)
      setPersistedPlanId(null)
    }

    return () => {
      cancelled = true
    }
  }, [
    activeStorageKey,
    authEnabled,
    authReady,
    beginPlanTransition,
    clearInMemoryWorkspace,
    endPlanTransition,
    identityScopeKey,
    isAuthenticated,
    refreshHealth,
  ])

  const loadSampleDemo = useCallback(
    async (options?: { createPlanImmediately?: boolean }) => {
      const storageKey = activeStorageKeyRef.current
      const epoch = ++planEpochRef.current
      const transitionToken = beginPlanTransition()
      setBusyAction('loading-sample')
      setBanner(null)
      try {
        const sample = await apiClient.getSampleEvent()
        if (planEpochRef.current !== epoch) return
        setVenue(sample.venue)
        setDraftGuests(sample.guests)
        latestPlanRef.current = null
        setPlan(null)
        setPendingColdWaveProposal(null)
        setLastColdWaveProposalResponse(null)
        if (storageKey && activeStorageKeyRef.current === storageKey) {
          localStorage.removeItem(storageKey)
        }
        setPersistedPlanId(null)
        setLastOptimizationResult(null)
        setLastReoptimizationResult(null)
        setBaselineComparison(null)
        setIsDemoEvent(true)

        const val = await apiClient.validateVenue(sample.venue, sample.guests)
        if (planEpochRef.current !== epoch) return
        setVenueValidation(val)

        if (options?.createPlanImmediately) {
          const opt = await apiClient.optimizeSeating({
            venue: sample.venue,
            guests: sample.guests,
          })
          if (planEpochRef.current !== epoch) return
          setLastOptimizationResult(opt)

          if (
            opt.validation_status === 'VALID' ||
            opt.validation_status === 'VALID_WITH_SOFT_VIOLATIONS'
          ) {
            const created = await apiClient.createPlan({
              venue: sample.venue,
              guests: sample.guests,
            })
            if (planEpochRef.current !== epoch) return
            latestPlanRef.current = created
            setPlan(created)
            setDraftGuests([])
            setPendingColdWaveProposal(created.pending_cold_wave_proposal ?? null)
            if (storageKey && activeStorageKeyRef.current === storageKey) {
              localStorage.setItem(storageKey, created.plan_id)
              setPersistedPlanId(created.plan_id)
            }
            setBanner({
              type: 'success',
              title: 'Demo wedding loaded & optimized',
              message: `Created plan ${created.plan_id} (v${created.version}) for ${created.active_guests.length} guests in ${opt.solve_duration_ms} ms.`,
            })
          } else {
            setBanner({
              type: 'error',
              title: `Optimization status: ${opt.validation_status}`,
              message:
                opt.diagnostics.join(' ') ||
                'Solver could not produce a valid seating plan.',
            })
          }
        } else {
          setBanner({
            type: 'info',
            title: 'Sample demo event loaded (Royal Winter Sangeet)',
            message: `Loaded ${sample.venue.name} with ${sample.venue.tables.length} tables and ${sample.guests.length} guests as an editable draft.`,
          })
        }
      } catch (err) {
        if (planEpochRef.current !== epoch) return
        setBanner({
          type: 'error',
          title: 'Failed to load sample demo event',
          message: formatApiError(err),
        })
      } finally {
        endPlanTransition(transitionToken)
        if (planEpochRef.current === epoch) {
          setBusyAction(null)
        }
      }
    },
    [beginPlanTransition, endPlanTransition],
  )

  const resetWorkspace = useCallback(() => {
    const storageKey = activeStorageKeyRef.current
    if (storageKey) {
      localStorage.removeItem(storageKey)
    }
    clearInMemoryWorkspace()
    setBanner({
      type: 'info',
      title: 'Workspace cleared',
      message: 'Load the sample demo event or another saved plan ID to continue.',
    })
  }, [clearInMemoryWorkspace])

  const generateSeatingPlan = useCallback(
    async (customPlanId?: string): Promise<boolean> => {
      if (plan && (pendingColdWaveProposal ?? plan.pending_cold_wave_proposal)) {
        setBanner({
          type: 'warning',
          title: 'New plan generation paused — Cold Wave proposal pending',
          message:
            'Approve or reject the pending Cold Wave proposal before generating a replacement seating plan.',
        })
        return false
      }
      if (!venue) {
        setBanner({
          type: 'warning',
          title: 'No venue loaded',
          message: 'Load the sample event or a saved plan before optimizing.',
        })
        return false
      }
      const targetGuests = plan ? plan.active_guests : draftGuests
      if (targetGuests.length === 0) {
        setBanner({
          type: 'warning',
          title: 'Guest list is empty',
          message: 'Add guests or upload a guest CSV before generating seating.',
        })
        return false
      }

      const storageKey = activeStorageKeyRef.current
      const epoch = ++planEpochRef.current
      const transitionToken = beginPlanTransition()
      setBusyAction('optimizing')
      setBanner(null)
      try {
        const opt = await apiClient.optimizeSeating({
          venue,
          guests: targetGuests,
        })
        if (planEpochRef.current !== epoch) return false
        setLastOptimizationResult(opt)

        if (
          opt.validation_status !== 'VALID' &&
          opt.validation_status !== 'VALID_WITH_SOFT_VIOLATIONS'
        ) {
          setBanner({
            type: 'error',
            title: `Seating could not be finalized (${opt.validation_status})`,
            message:
              opt.diagnostics[0] ||
              'Hard constraints could not be satisfied or the solver timed out. Inspect Optimization Results for diagnostics.',
          })
          return false
        }

        const created = await apiClient.createPlan({
          ...(customPlanId?.trim() && !authEnabled
            ? { plan_id: customPlanId.trim() }
            : {}),
          venue,
          guests: targetGuests,
        })
        if (planEpochRef.current !== epoch) return false
        latestPlanRef.current = created
        setPlan(created)
        setDraftGuests([])
        setPendingColdWaveProposal(created.pending_cold_wave_proposal ?? null)
        setLastColdWaveProposalResponse(null)
        setLastReoptimizationResult(null)
        setBaselineComparison(null)
        if (storageKey && activeStorageKeyRef.current === storageKey) {
          localStorage.setItem(storageKey, created.plan_id)
          setPersistedPlanId(created.plan_id)
        }

        setBanner({
          type:
            opt.validation_status === 'VALID' ? 'success' : 'warning',
          title: `Plan ${created.plan_id} (v${created.version}) saved`,
          message: `Optimized ${created.active_guests.length} guests in ${opt.solve_duration_ms} ms (${opt.validation_status}).`,
        })
        return true
      } catch (err) {
        if (planEpochRef.current !== epoch) return false
        setBanner({
          type: 'error',
          title: 'Optimization request failed',
          message: formatApiError(err),
        })
        return false
      } finally {
        endPlanTransition(transitionToken)
        if (planEpochRef.current === epoch) {
          setBusyAction(null)
        }
      }
    },
    [
      authEnabled,
      venue,
      plan,
      pendingColdWaveProposal,
      draftGuests,
      beginPlanTransition,
      endPlanTransition,
    ],
  )

  const stageRsvpChanges = useCallback(
    async (
      changes: RsvpChangeRequest,
      mode: 'merge' | 'replace' = 'merge',
    ): Promise<boolean> => {
      if (!plan) return false
      if (activePlanTransitionRef.current !== null) {
        setBanner({
          type: 'info',
          title: 'Plan change in progress',
          message:
            'Wait for the current plan load or generation to finish before modifying RSVP changes.',
        })
        return false
      }
      if (pendingColdWaveProposal ?? plan.pending_cold_wave_proposal) {
        setBanner({
          type: 'warning',
          title: 'RSVP staging paused — Cold Wave proposal pending',
          message:
            'Approve or reject the pending Cold Wave proposal before staging RSVP changes.',
        })
        return false
      }
      const targetPlanId = plan.plan_id
      const epoch = planEpochRef.current
      setBusyAction('staging-rsvp')
      try {
        const payload =
          mode === 'merge'
            ? mergeRsvpChanges(plan.pending_rsvp_changes, changes)
            : changes
        const staged = await apiClient.stageRsvpChanges(
          targetPlanId,
          payload,
          plan.revision,
        )
        const refreshed = await apiClient.getPlan(targetPlanId)
        if (!isContextStillTarget(epoch, targetPlanId)) return false
        latestPlanRef.current = refreshed
        setPlan(refreshed)
        setPendingColdWaveProposal(refreshed.pending_cold_wave_proposal ?? null)
        setBanner({
          type: 'info',
          title: 'RSVP changes staged',
          message: `Pending changes on v${staged.current_version}: +${staged.added_count} added, -${staged.cancelled_count} cancelled, ${staged.updated_count} updated (projected active: ${staged.projected_active_guests}).`,
        })
        return true
      } catch (err) {
        if (!isContextStillTarget(epoch, targetPlanId)) return false
        setBanner({
          type: 'error',
          title: 'Failed to stage RSVP changes',
          message: formatApiError(err),
        })
        if (err instanceof ApiError && err.isConflict) {
          void syncPlanAfterConflict(targetPlanId, epoch)
        }
        return false
      } finally {
        if (isContextStillTarget(epoch, targetPlanId)) {
          setBusyAction(null)
        }
      }
    },
    [
      plan,
      pendingColdWaveProposal,
      isContextStillTarget,
      syncPlanAfterConflict,
    ],
  )

  const clearStagedRsvpChanges = useCallback(async (): Promise<boolean> => {
    if (!plan) return false
    return stageRsvpChanges(emptyRsvpChanges(), 'replace')
  }, [plan, stageRsvpChanges])

  const saveDraftGuest = useCallback(
    async (guest: Guest, isEdit: boolean): Promise<boolean> => {
      if (!plan) {
        setDraftGuests((prev) => {
          const existing = prev.find((g) => g.guest_id === guest.guest_id)
          const mergedGuest: Guest = existing
            ? {
                ...guest,
                companion_group_id:
                  guest.companion_group_id !== undefined
                    ? guest.companion_group_id
                    : existing.companion_group_id,
                comfort_requirement:
                  guest.comfort_requirement ?? existing.comfort_requirement,
              }
            : guest
          if (isEdit || existing) {
            return prev.map((g) =>
              g.guest_id === guest.guest_id ? mergedGuest : g,
            )
          }
          return [...prev, mergedGuest]
        })
        setBanner({
          type: 'success',
          title: isEdit ? 'Guest updated in draft' : 'Guest added to draft',
          message: `${guest.name} (${guest.guest_id}) saved.`,
        })
        return true
      }

      if (isEdit) {
        const existingActive = plan.active_guests.find(
          (g) => g.guest_id === guest.guest_id,
        )
        const existingStagedAdd =
          plan.pending_rsvp_changes?.add_guests.find(
            (g) => g.guest_id === guest.guest_id,
          )
        const priorUpdate = plan.pending_rsvp_changes?.update_guests.find(
          (u) => u.guest_id === guest.guest_id,
        )
        const baseGuest = existingActive ?? existingStagedAdd

        const resolvedCompanionGroupId =
          guest.companion_group_id !== undefined
            ? guest.companion_group_id
            : priorUpdate?.companion_group_id !== undefined
              ? priorUpdate.companion_group_id
              : baseGuest?.companion_group_id

        const resolvedComfortRequirement =
          guest.comfort_requirement ??
          priorUpdate?.comfort_requirement ??
          baseGuest?.comfort_requirement

        const updatePayload: GuestPreferenceUpdate = {
          guest_id: guest.guest_id,
          name: guest.name,
          elderly: guest.elderly,
          wheelchair_required: guest.wheelchair_required,
          family_group_id: guest.family_group_id ?? null,
          ...(resolvedCompanionGroupId !== undefined
            ? { companion_group_id: resolvedCompanionGroupId }
            : {}),
          ...(resolvedComfortRequirement !== undefined
            ? { comfort_requirement: resolvedComfortRequirement }
            : {}),
          incompatible_guest_ids: guest.incompatible_guest_ids,
          vip: guest.vip,
          preferences: guest.preferences,
        }

        return stageRsvpChanges(
          {
            add_guests: [],
            cancel_guest_ids: [],
            update_guests: [updatePayload],
          },
          'merge',
        )
      }

      return stageRsvpChanges(
        {
          add_guests: [guest],
          cancel_guest_ids: [],
          update_guests: [],
        },
        'merge',
      )
    },
    [plan, stageRsvpChanges],
  )

  const cancelOrRemoveGuest = useCallback(
    async (guestId: string): Promise<boolean> => {
      if (!plan) {
        setDraftGuests((prev) => prev.filter((g) => g.guest_id !== guestId))
        setBanner({
          type: 'info',
          title: 'Guest removed from draft',
          message: `Removed ${guestId} from the draft guest list.`,
        })
        return true
      }
      return stageRsvpChanges(
        {
          add_guests: [],
          cancel_guest_ids: [guestId],
          update_guests: [],
        },
        'merge',
      )
    },
    [plan, stageRsvpChanges],
  )

  const applyImportedGuests = useCallback(
    async (
      importedGuests: Guest[],
      mode: 'replace_draft' | 'stage_additions',
      options?: {
        confirmReplacePlan?: boolean
        confirmUnresolvedPersistedWorkspace?: boolean
      },
    ): Promise<boolean> => {
      if (mode === 'replace_draft') {
        if (activePlanTransitionRef.current !== null) {
          setBanner({
            type: 'info',
            title: 'Active plan loading in progress',
            message:
              'Wait for the active seating plan to finish loading before replacing the guest draft.',
          })
          return false
        }

        const storageKey = activeStorageKeyRef.current
        const storedPlanId = storageKey
          ? localStorage.getItem(storageKey)?.trim() || null
          : null

        if (plan) {
          const activePending =
            pendingColdWaveProposal ?? plan.pending_cold_wave_proposal ?? null
          if (activePending) {
            setBanner({
              type: 'warning',
              title: 'Draft replacement blocked — Cold Wave proposal pending',
              message: `Approve or reject pending Cold Wave proposal ${activePending.proposal_id} before replacing active plan ${plan.plan_id} with a draft guest list.`,
            })
            return false
          }
          if (!options?.confirmReplacePlan) {
            setBanner({
              type: 'warning',
              title: 'Confirmation required to replace active plan workspace',
              message: `Confirm before switching away from saved plan ${plan.plan_id} (v${plan.version}).`,
            })
            return false
          }
        } else if (storedPlanId) {
          if (!options?.confirmUnresolvedPersistedWorkspace) {
            setBanner({
              type: 'warning',
              title: 'Confirmation required — saved plan could not be inspected',
              message: `Saved plan reference "${storedPlanId}" is persisted in this browser, but its server state could not be inspected and may contain a pending Cold Wave proposal. Confirm explicitly to replace only your local workspace reference (the backend plan will not be deleted).`,
            })
            return false
          }
        }

        planEpochRef.current += 1
        latestPlanRef.current = null
        setPlan(null)
        if (storageKey && activeStorageKeyRef.current === storageKey) {
          localStorage.removeItem(storageKey)
        }
        setPersistedPlanId(null)
        setLastOptimizationResult(null)
        setLastReoptimizationResult(null)
        setBaselineComparison(null)
        setPendingColdWaveProposal(null)
        setLastColdWaveProposalResponse(null)
        setDraftGuests(importedGuests)
        if (venue) {
          const val = await apiClient.validateVenue(venue, importedGuests)
          setVenueValidation(val)
        }
        setBanner({
          type: 'success',
          title: 'Guest list loaded into draft',
          message: `Loaded ${importedGuests.length} validated guests from CSV. Generate a seating plan when ready.`,
        })
        return true
      }

      if (!plan) {
        setBanner({
          type: 'warning',
          title: 'No loaded seating plan',
          message:
            'Wait for the saved seating plan to load or create a plan before staging CSV guests as RSVP additions.',
        })
        return false
      }

      const existingIds = new Set(plan.active_guests.map((g) => g.guest_id))
      const toAdd = importedGuests.filter((g) => !existingIds.has(g.guest_id))
      if (toAdd.length === 0) {
        setBanner({
          type: 'warning',
          title: 'No new guests to stage',
          message:
            'All guest IDs in the imported CSV already exist in the active plan.',
        })
        return false
      }
      return stageRsvpChanges(
        {
          add_guests: toAdd,
          cancel_guest_ids: [],
          update_guests: [],
        },
        'merge',
      )
    },
    [plan, pendingColdWaveProposal, venue, stageRsvpChanges],
  )

  const runReoptimization = useCallback(
    async (options?: {
      minimizeMovement?: boolean
      compareWithFullReopt?: boolean
    }): Promise<ReoptimizationResult | null> => {
      if (!plan) return null
      if (activePlanTransitionRef.current !== null) {
        setBanner({
          type: 'info',
          title: 'Plan change in progress',
          message:
            'Wait for the current plan load or generation to finish before running RSVP reoptimization.',
        })
        return null
      }
      if (pendingColdWaveProposal ?? plan.pending_cold_wave_proposal) {
        setBanner({
          type: 'warning',
          title: 'RSVP reoptimization paused — Cold Wave proposal pending',
          message:
            'Approve or reject the pending Cold Wave proposal before running RSVP reoptimization.',
        })
        return null
      }
      const targetPlanId = plan.plan_id
      const epoch = planEpochRef.current
      const minimizeMovement = options?.minimizeMovement ?? true
      const compareWithFullReopt = options?.compareWithFullReopt ?? true
      const prevAssignments = plan.assignments

      setBusyAction('reoptimizing')
      setBanner(null)
      try {
        const res = await apiClient.reoptimizePlan(targetPlanId, {
          minimize_movement: minimizeMovement,
          ...(plan.revision !== undefined ? { expected_revision: plan.revision } : {}),
        })
        if (!isContextStillTarget(epoch, targetPlanId)) return null
        setLastReoptimizationResult(res)

        if (res.plan && res.movement_report) {
          latestPlanRef.current = res.plan
          setPlan(res.plan)
          setVenue(res.plan.venue)
          setPendingColdWaveProposal(res.plan.pending_cold_wave_proposal ?? null)
          setLastColdWaveProposalResponse(null)
          if (activeStorageKeyRef.current) {
            localStorage.setItem(activeStorageKeyRef.current, res.plan.plan_id)
            setPersistedPlanId(res.plan.plan_id)
          }

          if (res.validation_report) {
            setLastOptimizationResult({
              venue_id: res.plan.venue.venue_id,
              solver_status: res.solver_status,
              validation_status: res.validation_status,
              objective_value: res.objective_value,
              solve_duration_ms: res.solve_duration_ms,
              plan: {
                venue_id: res.plan.venue.venue_id,
                assignments: res.plan.assignments,
                table_summaries: res.plan.table_summaries,
              },
              validation_report: res.validation_report,
              preference_violations: res.preference_violations,
              diagnostics: res.diagnostics,
            })
          }

          if (compareWithFullReopt && minimizeMovement) {
            try {
              const fullOpt = await apiClient.optimizeSeating({
                venue: res.plan.venue,
                guests: res.plan.active_guests,
              })
              if (!isContextStillTarget(epoch, targetPlanId)) return null
              if (fullOpt.plan) {
                setBaselineComparison(
                  computeBaselineComparison({
                    previousAssignments: prevAssignments,
                    newActiveGuests: res.plan.active_guests,
                    fullOptAssignments: fullOpt.plan.assignments,
                    fullSolveDurationMs: fullOpt.solve_duration_ms,
                    fullSolverStatus: fullOpt.solver_status,
                    minimalMoved: res.movement_report.existing_guests_moved,
                    minimalTablesAffected:
                      res.movement_report.tables_affected_count,
                  }),
                )
              } else {
                setBaselineComparison(null)
              }
            } catch {
              if (!isContextStillTarget(epoch, targetPlanId)) return null
              setBaselineComparison(null)
            }
          } else {
            setBaselineComparison(null)
          }

          try {
            const val = await apiClient.validateVenue(
              res.plan.venue,
              res.plan.active_guests,
            )
            if (!isContextStillTarget(epoch, targetPlanId)) return null
            setVenueValidation(val)
          } catch {
            if (!isContextStillTarget(epoch, targetPlanId)) return null
            setVenueValidation(null)
          }

          setBanner({
            type:
              res.validation_status === 'VALID' ? 'success' : 'warning',
            title: `Reoptimized to v${res.new_version} (${res.validation_status})`,
            message: `${res.movement_report.existing_guests_moved} existing guest(s) moved across ${res.movement_report.tables_affected_count} affected table(s) in ${res.solve_duration_ms} ms.`,
          })
        } else {
          setBaselineComparison(null)
          setBanner({
            type: 'error',
            title: `Reoptimization failed (${res.validation_status})`,
            message: res.previous_plan_preserved
              ? `Previous valid plan v${res.previous_version} was preserved safely. ${res.diagnostics.join(' ')}`
              : res.diagnostics.join(' '),
          })
        }

        return res
      } catch (err) {
        if (!isContextStillTarget(epoch, targetPlanId)) return null
        setBanner({
          type: 'error',
          title: 'Reoptimization error',
          message: formatApiError(err),
        })
        if (err instanceof ApiError && err.isConflict) {
          void syncPlanAfterConflict(targetPlanId, epoch)
        }
        return null
      } finally {
        if (isContextStillTarget(epoch, targetPlanId)) {
          setBusyAction(null)
        }
      }
    },
    [
      plan,
      pendingColdWaveProposal,
      isContextStillTarget,
      syncPlanAfterConflict,
    ],
  )

  const refreshPendingColdWaveProposal = useCallback(async (): Promise<ColdWaveProposal | null> => {
    if (!plan) return null
    if (activePlanTransitionRef.current !== null) {
      setBanner({
        type: 'info',
        title: 'Plan change in progress',
        message:
          'Wait for the current plan load or generation to finish before refreshing the Cold Wave proposal.',
      })
      return null
    }
    const targetPlanId = plan.plan_id
    const epoch = planEpochRef.current
    const lockToken = acquireColdWaveLock('refresh', epoch, targetPlanId)
    if (lockToken === null) return null
    setBusyAction('cold-wave-refresh')
    try {
      const proposal = await apiClient.getPendingColdWaveProposal(targetPlanId)
      if (!isContextStillTarget(epoch, targetPlanId)) return null
      if (proposal.plan_id !== targetPlanId) return null
      syncPendingProposalIntoPlan(targetPlanId, proposal)
      return proposal
    } catch (err) {
      if (!isContextStillTarget(epoch, targetPlanId)) return null
      if (err instanceof ApiError && err.status === 404) {
        syncPendingProposalIntoPlan(targetPlanId, null)
        return null
      }
      setBanner({
        type: 'error',
        title: 'Failed to refresh Cold Wave proposal',
        message: formatApiError(err),
      })
      return null
    } finally {
      releaseColdWaveLock(lockToken)
      if (isContextStillTarget(epoch, targetPlanId)) {
        setBusyAction(null)
      }
    }
  }, [
    plan,
    acquireColdWaveLock,
    releaseColdWaveLock,
    isContextStillTarget,
    syncPendingProposalIntoPlan,
  ])

  const proposeColdWave = useCallback(
    async (
      request: Omit<ColdWaveProposeRequest, 'expected_revision'>,
    ): Promise<ColdWaveProposalResponse | null> => {
      if (!plan) {
        setBanner({
          type: 'warning',
          title: 'No saved seating plan',
          message: 'Generate or load a persisted seating plan before reporting a Cold Wave incident.',
        })
        return null
      }
      if (activePlanTransitionRef.current !== null) {
        setBanner({
          type: 'info',
          title: 'Plan change in progress',
          message:
            'Wait for the current plan load or generation to finish before reporting a Cold Wave incident.',
        })
        return null
      }
      const targetPlanId = plan.plan_id
      const epoch = planEpochRef.current
      const lockToken = acquireColdWaveLock('propose', epoch, targetPlanId)
      if (lockToken === null) return null
      setBusyAction('cold-wave-propose')
      setBanner(null)
      setLastColdWaveProposalResponse(null)
      try {
        const payload: ColdWaveProposeRequest = {
          zone_id: request.zone_id,
          operational_state: request.operational_state,
          ...(request.allow_pin_override !== undefined
            ? { allow_pin_override: request.allow_pin_override }
            : {}),
          ...(request.time_limit_seconds !== undefined
            ? { time_limit_seconds: request.time_limit_seconds }
            : {}),
          ...(request.num_workers !== undefined
            ? { num_workers: request.num_workers }
            : {}),
          expected_revision: plan.revision ?? 1,
        }
        const res = await apiClient.proposeColdWave(targetPlanId, payload)
        if (!isContextStillTarget(epoch, targetPlanId)) return null
        if (res.plan_id !== targetPlanId) return null
        setLastColdWaveProposalResponse(res)

        if (res.proposal_created && res.proposal) {
          const proposal = res.proposal
          if (
            latestPlanRef.current &&
            latestPlanRef.current.plan_id === targetPlanId
          ) {
            latestPlanRef.current = {
              ...latestPlanRef.current,
              revision: res.current_revision,
              pending_cold_wave_proposal: proposal,
            }
          }
          setPendingColdWaveProposal(proposal)
          setPlan((prev) =>
            prev && prev.plan_id === targetPlanId
              ? {
                  ...prev,
                  revision: res.current_revision,
                  pending_cold_wave_proposal: proposal,
                }
              : prev,
          )
          setBanner({
            type: 'info',
            title: 'Cold Wave proposal ready for review',
            message: `Proposal ${proposal.proposal_id} (${res.solver_status}) generated on rev ${res.current_revision}. Active seating v${res.current_version} remains unchanged until approved.`,
          })
        } else {
          setBanner({
            type: 'error',
            title: `Cold Wave proposal could not be created (${res.validation_status})`,
            message:
              res.diagnostics.join(' ') ||
              'No valid Cold Wave proposal was persisted; active seating remains intact.',
          })
        }
        return res
      } catch (err) {
        if (!isContextStillTarget(epoch, targetPlanId)) return null
        setBanner({
          type: 'error',
          title: 'Cold Wave proposal request failed',
          message: formatApiError(err),
        })
        if (err instanceof ApiError && err.isConflict) {
          void syncPlanAfterConflict(targetPlanId, epoch)
        }
        return null
      } finally {
        releaseColdWaveLock(lockToken)
        if (isContextStillTarget(epoch, targetPlanId)) {
          setBusyAction(null)
        }
      }
    },
    [
      plan,
      acquireColdWaveLock,
      releaseColdWaveLock,
      isContextStillTarget,
      syncPlanAfterConflict,
    ],
  )

  const approveColdWaveProposal = useCallback(
    async (): Promise<StoredSeatingPlan | null> => {
      if (!plan) return null
      if (activePlanTransitionRef.current !== null) {
        setBanner({
          type: 'info',
          title: 'Plan change in progress',
          message:
            'Wait for the current plan load or generation to finish before approving a Cold Wave proposal.',
        })
        return null
      }
      const activeProposal =
        pendingColdWaveProposal ?? plan.pending_cold_wave_proposal ?? null
      if (!activeProposal) {
        setBanner({
          type: 'warning',
          title: 'No pending Cold Wave proposal',
          message: 'Generate a Cold Wave proposal before approving.',
        })
        return null
      }
      const targetPlanId = plan.plan_id
      const previousVersion = plan.version
      const epoch = planEpochRef.current
      const lockToken = acquireColdWaveLock('approve', epoch, targetPlanId)
      if (lockToken === null) return null
      setBusyAction('cold-wave-approve')
      setBanner(null)
      try {
        const payload: ColdWaveDecisionRequest = {
          proposal_id: activeProposal.proposal_id,
          expected_version: plan.version,
          expected_revision: plan.revision ?? 1,
        }
        const updated = await apiClient.approveColdWaveProposal(
          targetPlanId,
          payload,
        )
        if (!isContextStillTarget(epoch, targetPlanId)) return null
        if (updated.plan_id !== targetPlanId) return null

        latestPlanRef.current = updated
        setPlan(updated)
        setVenue(updated.venue)
        setVenueValidation(null)
        setPendingColdWaveProposal(updated.pending_cold_wave_proposal ?? null)
        setLastColdWaveProposalResponse(null)
        setLastReoptimizationResult(null)
        setBaselineComparison(null)
        if (activeStorageKeyRef.current) {
          localStorage.setItem(activeStorageKeyRef.current, updated.plan_id)
          setPersistedPlanId(updated.plan_id)
        }

        setLastOptimizationResult({
          venue_id: updated.venue.venue_id,
          solver_status: 'COLD_WAVE_APPROVED',
          validation_status: updated.validation_report.status,
          objective_value: activeProposal.comfort_objective_value ?? null,
          solve_duration_ms: activeProposal.solve_duration_ms,
          plan: {
            venue_id: updated.venue.venue_id,
            assignments: updated.assignments,
            table_summaries: updated.table_summaries,
          },
          validation_report: updated.validation_report,
          preference_violations: updated.validation_report.preference_violations,
          diagnostics: activeProposal.diagnostics,
        })

        try {
          const val = await apiClient.validateVenue(
            updated.venue,
            updated.active_guests,
          )
          if (isContextStillTarget(epoch, targetPlanId)) {
            setVenueValidation(val)
          }
        } catch {
          if (isContextStillTarget(epoch, targetPlanId)) {
            setVenueValidation(null)
          }
        }

        const versionNote =
          updated.version > previousVersion
            ? `updated seating to v${updated.version}`
            : `updated zone states with 0 guest moves (v${updated.version})`
        const approvedRevisionLabel =
          updated.revision !== undefined ? `r${updated.revision}` : 'r—'
        setBanner({
          type:
            updated.validation_report.status === 'VALID'
              ? 'success'
              : 'warning',
          title: `Cold Wave proposal approved (${updated.validation_report.status})`,
          message: `Proposal ${activeProposal.proposal_id} applied: ${versionNote}, revision ${approvedRevisionLabel}.`,
        })
        return updated
      } catch (err) {
        if (!isContextStillTarget(epoch, targetPlanId)) return null
        setBanner({
          type: 'error',
          title: 'Failed to approve Cold Wave proposal',
          message: formatApiError(err),
        })
        if (err instanceof ApiError && err.isConflict) {
          void syncPlanAfterConflict(targetPlanId, epoch)
        }
        return null
      } finally {
        releaseColdWaveLock(lockToken)
        if (isContextStillTarget(epoch, targetPlanId)) {
          setBusyAction(null)
        }
      }
    },
    [
      plan,
      pendingColdWaveProposal,
      acquireColdWaveLock,
      releaseColdWaveLock,
      isContextStillTarget,
      syncPlanAfterConflict,
    ],
  )

  const rejectColdWaveProposal = useCallback(
    async (): Promise<StoredSeatingPlan | null> => {
      if (!plan) return null
      if (activePlanTransitionRef.current !== null) {
        setBanner({
          type: 'info',
          title: 'Plan change in progress',
          message:
            'Wait for the current plan load or generation to finish before rejecting a Cold Wave proposal.',
        })
        return null
      }
      const activeProposal =
        pendingColdWaveProposal ?? plan.pending_cold_wave_proposal ?? null
      if (!activeProposal) {
        setBanner({
          type: 'warning',
          title: 'No pending Cold Wave proposal',
          message: 'There is no pending Cold Wave proposal to reject.',
        })
        return null
      }
      const targetPlanId = plan.plan_id
      const epoch = planEpochRef.current
      const lockToken = acquireColdWaveLock('reject', epoch, targetPlanId)
      if (lockToken === null) return null
      setBusyAction('cold-wave-reject')
      setBanner(null)
      try {
        const payload: ColdWaveDecisionRequest = {
          proposal_id: activeProposal.proposal_id,
          expected_version: plan.version,
          expected_revision: plan.revision ?? 1,
        }
        const updated = await apiClient.rejectColdWaveProposal(
          targetPlanId,
          payload,
        )
        if (!isContextStillTarget(epoch, targetPlanId)) return null
        if (updated.plan_id !== targetPlanId) return null

        latestPlanRef.current = updated
        setPlan(updated)
        setVenue(updated.venue)
        setPendingColdWaveProposal(updated.pending_cold_wave_proposal ?? null)
        setLastColdWaveProposalResponse(null)
        const rejectedRevisionLabel =
          updated.revision !== undefined ? `r${updated.revision}` : 'r—'
        setBanner({
          type: 'info',
          title: 'Cold Wave proposal rejected',
          message: `Proposal ${activeProposal.proposal_id} cleared (${rejectedRevisionLabel}). Active seating v${updated.version} and venue zones remain unchanged.`,
        })
        return updated
      } catch (err) {
        if (!isContextStillTarget(epoch, targetPlanId)) return null
        setBanner({
          type: 'error',
          title: 'Failed to reject Cold Wave proposal',
          message: formatApiError(err),
        })
        if (err instanceof ApiError && err.isConflict) {
          void syncPlanAfterConflict(targetPlanId, epoch)
        }
        return null
      } finally {
        releaseColdWaveLock(lockToken)
        if (isContextStillTarget(epoch, targetPlanId)) {
          setBusyAction(null)
        }
      }
    },
    [
      plan,
      pendingColdWaveProposal,
      acquireColdWaveLock,
      releaseColdWaveLock,
      isContextStillTarget,
      syncPlanAfterConflict,
    ],
  )

  const value = useMemo<SeatingContextValue>(
    () => ({
      activePage,
      setActivePage,
      health,
      healthError,
      refreshHealth,
      venue,
      guests,
      plan,
      venueValidation,
      lastOptimizationResult,
      lastReoptimizationResult,
      baselineComparison,
      pendingColdWaveProposal,
      lastColdWaveProposalResponse,
      isDemoEvent,
      busyAction,
      isPlanTransitioning,
      persistedPlanId,
      banner,
      clearBanner,
      setBanner,
      clearColdWaveDiagnostics,
      loadSampleDemo,
      loadPlanById,
      resetWorkspace,
      validateCurrentVenue,
      generateSeatingPlan,
      saveDraftGuest,
      cancelOrRemoveGuest,
      applyImportedGuests,
      stageRsvpChanges,
      clearStagedRsvpChanges,
      runReoptimization,
      proposeColdWave,
      refreshPendingColdWaveProposal,
      approveColdWaveProposal,
      rejectColdWaveProposal,
    }),
    [
      activePage,
      health,
      healthError,
      refreshHealth,
      venue,
      guests,
      plan,
      venueValidation,
      lastOptimizationResult,
      lastReoptimizationResult,
      baselineComparison,
      pendingColdWaveProposal,
      lastColdWaveProposalResponse,
      isDemoEvent,
      busyAction,
      isPlanTransitioning,
      persistedPlanId,
      banner,
      clearBanner,
      clearColdWaveDiagnostics,
      loadSampleDemo,
      loadPlanById,
      resetWorkspace,
      validateCurrentVenue,
      generateSeatingPlan,
      saveDraftGuest,
      cancelOrRemoveGuest,
      applyImportedGuests,
      stageRsvpChanges,
      clearStagedRsvpChanges,
      runReoptimization,
      proposeColdWave,
      refreshPendingColdWaveProposal,
      approveColdWaveProposal,
      rejectColdWaveProposal,
    ],
  )

  return (
    <SeatingContext.Provider value={value}>{children}</SeatingContext.Provider>
  )
}

export function useSeating(): SeatingContextValue {
  const ctx = useContext(SeatingContext)
  if (!ctx) {
    throw new Error('useSeating must be used inside SeatingProvider')
  }
  return ctx
}
