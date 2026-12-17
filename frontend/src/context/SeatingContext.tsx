import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react'
import { apiClient, ApiError } from '../api/client'
import type {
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

const STORAGE_PLAN_KEY = 'shaadi_active_plan_id'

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
  for (const u of current.update_guests) updateMap.set(u.guest_id, u)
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
        incompatible_guest_ids:
          u.incompatible_guest_ids ?? existingNew.incompatible_guest_ids,
        vip: u.vip ?? existingNew.vip,
        preferences: u.preferences ?? existingNew.preferences,
      })
    } else if (!cancelSet.has(u.guest_id)) {
      updateMap.set(u.guest_id, { ...updateMap.get(u.guest_id), ...u })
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
  isDemoEvent: boolean
  busyAction: string | null
  banner: AppBanner | null
  clearBanner: () => void
  setBanner: (banner: AppBanner | null) => void
  loadSampleDemo: (options?: { createPlanImmediately?: boolean }) => Promise<void>
  loadPlanById: (planId: string) => Promise<void>
  resetWorkspace: () => void
  validateCurrentVenue: (
    venueOverride?: Venue,
    guestsOverride?: Guest[],
  ) => Promise<VenueValidateResponse | null>
  generateSeatingPlan: (customPlanId?: string) => Promise<void>
  saveDraftGuest: (guest: Guest, isEdit: boolean) => Promise<boolean>
  cancelOrRemoveGuest: (guestId: string) => Promise<boolean>
  applyImportedGuests: (
    importedGuests: Guest[],
    mode: 'replace_draft' | 'stage_additions',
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

export function SeatingProvider({ children }: { children: ReactNode }) {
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
  const [isDemoEvent, setIsDemoEvent] = useState(false)
  const [busyAction, setBusyAction] = useState<string | null>(null)
  const [banner, setBanner] = useState<AppBanner | null>(null)

  const guests = useMemo(
    () => (plan ? plan.active_guests : draftGuests),
    [plan, draftGuests],
  )

  const clearBanner = useCallback(() => setBanner(null), [])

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
    setBusyAction('loading-plan')
    try {
      const fetched = await apiClient.getPlan(trimmed)
      setPlan(fetched)
      setVenue(fetched.venue)
      setDraftGuests([])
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
      localStorage.setItem(STORAGE_PLAN_KEY, fetched.plan_id)
      const val = await apiClient.validateVenue(
        fetched.venue,
        fetched.active_guests,
      )
      setVenueValidation(val)
      setBanner({
        type: 'success',
        title: `Loaded plan ${fetched.plan_id}`,
        message: `Restored version v${fetched.version} with ${fetched.active_guests.length} active guests.`,
      })
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) {
        localStorage.removeItem(STORAGE_PLAN_KEY)
      }
      setBanner({
        type: 'error',
        title: 'Unable to load seating plan',
        message: formatApiError(err),
      })
    } finally {
      setBusyAction(null)
    }
  }, [])

  // Initial startup: check backend health & restore persisted plan_id if present
  useEffect(() => {
    void refreshHealth()
    const savedId = localStorage.getItem(STORAGE_PLAN_KEY)
    if (savedId) {
      void (async () => {
        try {
          const fetched = await apiClient.getPlan(savedId)
          setPlan(fetched)
          setVenue(fetched.venue)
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
          setVenueValidation(val)
        } catch (err) {
          if (err instanceof ApiError && err.status === 404) {
            localStorage.removeItem(STORAGE_PLAN_KEY)
            setBanner({
              type: 'info',
              title: 'Previous session plan not found',
              message: `Stored plan ID "${savedId}" is no longer in the backend store. Load the sample demo event or import guests to start a new plan.`,
            })
          }
        }
      })()
    }
  }, [refreshHealth])

  const loadSampleDemo = useCallback(
    async (options?: { createPlanImmediately?: boolean }) => {
      setBusyAction('loading-sample')
      setBanner(null)
      try {
        const sample = await apiClient.getSampleEvent()
        setVenue(sample.venue)
        setDraftGuests(sample.guests)
        setPlan(null)
        localStorage.removeItem(STORAGE_PLAN_KEY)
        setLastOptimizationResult(null)
        setLastReoptimizationResult(null)
        setBaselineComparison(null)
        setIsDemoEvent(true)

        const val = await apiClient.validateVenue(sample.venue, sample.guests)
        setVenueValidation(val)

        if (options?.createPlanImmediately) {
          const opt = await apiClient.optimizeSeating({
            venue: sample.venue,
            guests: sample.guests,
          })
          setLastOptimizationResult(opt)

          if (
            opt.validation_status === 'VALID' ||
            opt.validation_status === 'VALID_WITH_SOFT_VIOLATIONS'
          ) {
            const created = await apiClient.createPlan({
              venue: sample.venue,
              guests: sample.guests,
            })
            setPlan(created)
            setDraftGuests([])
            localStorage.setItem(STORAGE_PLAN_KEY, created.plan_id)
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
        setBanner({
          type: 'error',
          title: 'Failed to load sample demo event',
          message: formatApiError(err),
        })
      } finally {
        setBusyAction(null)
      }
    },
    [],
  )

  const resetWorkspace = useCallback(() => {
    localStorage.removeItem(STORAGE_PLAN_KEY)
    setPlan(null)
    setVenue(null)
    setDraftGuests([])
    setVenueValidation(null)
    setLastOptimizationResult(null)
    setLastReoptimizationResult(null)
    setBaselineComparison(null)
    setIsDemoEvent(false)
    setBanner({
      type: 'info',
      title: 'Workspace cleared',
      message: 'Load the sample demo event or another saved plan ID to continue.',
    })
  }, [])

  const generateSeatingPlan = useCallback(
    async (customPlanId?: string) => {
      if (!venue) {
        setBanner({
          type: 'warning',
          title: 'No venue loaded',
          message: 'Load the sample event or a saved plan before optimizing.',
        })
        return
      }
      const targetGuests = plan ? plan.active_guests : draftGuests
      if (targetGuests.length === 0) {
        setBanner({
          type: 'warning',
          title: 'Guest list is empty',
          message: 'Add guests or upload a guest CSV before generating seating.',
        })
        return
      }

      setBusyAction('optimizing')
      setBanner(null)
      try {
        const opt = await apiClient.optimizeSeating({
          venue,
          guests: targetGuests,
        })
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
          return
        }

        const created = await apiClient.createPlan({
          ...(customPlanId?.trim() ? { plan_id: customPlanId.trim() } : {}),
          venue,
          guests: targetGuests,
        })
        setPlan(created)
        setDraftGuests([])
        setLastReoptimizationResult(null)
        setBaselineComparison(null)
        localStorage.setItem(STORAGE_PLAN_KEY, created.plan_id)

        setBanner({
          type:
            opt.validation_status === 'VALID' ? 'success' : 'warning',
          title: `Plan ${created.plan_id} (v${created.version}) saved`,
          message: `Optimized ${created.active_guests.length} guests in ${opt.solve_duration_ms} ms (${opt.validation_status}).`,
        })
      } catch (err) {
        setBanner({
          type: 'error',
          title: 'Optimization request failed',
          message: formatApiError(err),
        })
      } finally {
        setBusyAction(null)
      }
    },
    [venue, plan, draftGuests],
  )

  const stageRsvpChanges = useCallback(
    async (
      changes: RsvpChangeRequest,
      mode: 'merge' | 'replace' = 'merge',
    ): Promise<boolean> => {
      if (!plan) return false
      setBusyAction('staging-rsvp')
      try {
        const payload =
          mode === 'merge'
            ? mergeRsvpChanges(plan.pending_rsvp_changes, changes)
            : changes
        const staged = await apiClient.stageRsvpChanges(plan.plan_id, payload)
        const refreshed = await apiClient.getPlan(plan.plan_id)
        setPlan(refreshed)
        setBanner({
          type: 'info',
          title: 'RSVP changes staged',
          message: `Pending changes on v${staged.current_version}: +${staged.added_count} added, -${staged.cancelled_count} cancelled, ${staged.updated_count} updated (projected active: ${staged.projected_active_guests}).`,
        })
        return true
      } catch (err) {
        setBanner({
          type: 'error',
          title: 'Failed to stage RSVP changes',
          message: formatApiError(err),
        })
        return false
      } finally {
        setBusyAction(null)
      }
    },
    [plan],
  )

  const clearStagedRsvpChanges = useCallback(async (): Promise<boolean> => {
    if (!plan) return false
    return stageRsvpChanges(emptyRsvpChanges(), 'replace')
  }, [plan, stageRsvpChanges])

  const saveDraftGuest = useCallback(
    async (guest: Guest, isEdit: boolean): Promise<boolean> => {
      if (!plan) {
        setDraftGuests((prev) => {
          const exists = prev.some((g) => g.guest_id === guest.guest_id)
          if (isEdit || exists) {
            return prev.map((g) => (g.guest_id === guest.guest_id ? guest : g))
          }
          return [...prev, guest]
        })
        setBanner({
          type: 'success',
          title: isEdit ? 'Guest updated in draft' : 'Guest added to draft',
          message: `${guest.name} (${guest.guest_id}) saved.`,
        })
        return true
      }

      if (isEdit) {
        return stageRsvpChanges(
          {
            add_guests: [],
            cancel_guest_ids: [],
            update_guests: [
              {
                guest_id: guest.guest_id,
                name: guest.name,
                elderly: guest.elderly,
                wheelchair_required: guest.wheelchair_required,
                family_group_id: guest.family_group_id ?? null,
                incompatible_guest_ids: guest.incompatible_guest_ids,
                vip: guest.vip,
                preferences: guest.preferences,
              },
            ],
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
    ): Promise<boolean> => {
      if (mode === 'replace_draft' || !plan) {
        setPlan(null)
        localStorage.removeItem(STORAGE_PLAN_KEY)
        setLastOptimizationResult(null)
        setLastReoptimizationResult(null)
        setBaselineComparison(null)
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
    [plan, venue, stageRsvpChanges],
  )

  const runReoptimization = useCallback(
    async (options?: {
      minimizeMovement?: boolean
      compareWithFullReopt?: boolean
    }): Promise<ReoptimizationResult | null> => {
      if (!plan) return null
      const minimizeMovement = options?.minimizeMovement ?? true
      const compareWithFullReopt = options?.compareWithFullReopt ?? true
      const prevAssignments = plan.assignments

      setBusyAction('reoptimizing')
      setBanner(null)
      try {
        const res = await apiClient.reoptimizePlan(plan.plan_id, {
          minimize_movement: minimizeMovement,
        })
        setLastReoptimizationResult(res)

        if (res.plan && res.movement_report) {
          setPlan(res.plan)
          localStorage.setItem(STORAGE_PLAN_KEY, res.plan.plan_id)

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
              setBaselineComparison(null)
            }
          } else {
            setBaselineComparison(null)
          }

          const val = await apiClient.validateVenue(
            res.plan.venue,
            res.plan.active_guests,
          )
          setVenueValidation(val)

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
        setBanner({
          type: 'error',
          title: 'Reoptimization error',
          message: formatApiError(err),
        })
        return null
      } finally {
        setBusyAction(null)
      }
    },
    [plan],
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
      isDemoEvent,
      busyAction,
      banner,
      clearBanner,
      setBanner,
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
      isDemoEvent,
      busyAction,
      banner,
      clearBanner,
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
