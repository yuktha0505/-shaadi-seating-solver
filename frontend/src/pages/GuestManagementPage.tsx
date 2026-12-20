import {
  Accessibility,
  AlertTriangle,
  Crown,
  Edit3,
  FileSpreadsheet,
  HeartHandshake,
  Lock,
  Plus,
  Search,
  Snowflake,
  Sparkles,
  Trash2,
  Upload,
  Users,
  X,
} from 'lucide-react'
import { useMemo, useState, type ChangeEvent, type FormEvent } from 'react'
import { apiClient, ApiError } from '../api/client'
import { useSeating } from '../context/SeatingContext'
import type {
  ComfortRequirement,
  CsvImportResponse,
  CsvUploadResponse,
  Guest,
  ZoneType,
} from '../types/api'

const ZONE_OPTIONS: { value: ZoneType; label: string }[] = [
  { value: 'warm_heated', label: 'Warm & Heated' },
  { value: 'vip_stage', label: 'VIP Stage' },
  { value: 'sheltered_neutral', label: 'Sheltered Neutral' },
  { value: 'cold_draught', label: 'Cold / Draught' },
]

const COMFORT_OPTIONS: {
  value: ComfortRequirement
  label: string
  badgeLabel: string
  badgeClass: string
}[] = [
  {
    value: 'STANDARD',
    label: 'Standard (Default — no special winter rule)',
    badgeLabel: 'Standard Comfort',
    badgeClass: 'bg-stone-100 border-stone-300 text-stone-700',
  },
  {
    value: 'PREFERS_SHELTERED',
    label: 'Prefers Sheltered (Avoid cold/draught perimeter)',
    badgeLabel: 'Prefers Sheltered',
    badgeClass: 'bg-sky-50 border-sky-300 text-sky-900',
  },
  {
    value: 'COLD_SENSITIVE',
    label: 'Cold Sensitive (Requires normal heated/sheltered wing)',
    badgeLabel: 'Cold Sensitive',
    badgeClass: 'bg-amber-50 border-amber-300 text-amber-900',
  },
  {
    value: 'REQUIRES_WARM',
    label: 'Requires Warm (Strict warm-zone protection)',
    badgeLabel: 'Requires Warm',
    badgeClass: 'bg-orange-50 border-orange-300 text-orange-950',
  },
]

const COMFORT_BY_VALUE = new Map(COMFORT_OPTIONS.map((o) => [o.value, o]))

function emptyGuestForm(): Guest {
  return {
    guest_id: '',
    name: '',
    elderly: false,
    wheelchair_required: false,
    family_group_id: '',
    companion_group_id: '',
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
  }
}

export function GuestManagementPage() {
  const {
    venue,
    guests,
    plan,
    pendingColdWaveProposal,
    busyAction,
    isPlanTransitioning,
    persistedPlanId,
    banner,
    saveDraftGuest,
    cancelOrRemoveGuest,
    applyImportedGuests,
    generateSeatingPlan,
    setActivePage,
  } = useSeating()

  const activePendingProposal = plan
    ? (pendingColdWaveProposal ?? plan.pending_cold_wave_proposal ?? null)
    : null
  const isWorkspaceTransitioning =
    isPlanTransitioning ||
    busyAction === 'loading-plan' ||
    busyAction === 'loading-sample' ||
    busyAction === 'optimizing'

  const [search, setSearch] = useState('')
  const [filterTag, setFilterTag] = useState<
    'all' | 'elderly' | 'wheelchair' | 'vip' | 'incompatible'
  >('all')

  // Guest Modal State
  const [modalOpen, setModalOpen] = useState(false)
  const [isEditing, setIsEditing] = useState(false)
  const [formGuest, setFormGuest] = useState<Guest>(emptyGuestForm)
  const [formError, setFormError] = useState<string | null>(null)
  const [submitAttemptFailed, setSubmitAttemptFailed] = useState(false)

  // CSV Import State
  const [csvPanelOpen, setCsvPanelOpen] = useState(false)
  const [csvBusy, setCsvBusy] = useState(false)
  const [csvError, setCsvError] = useState<string | null>(null)
  const [csvUploadRes, setCsvUploadRes] = useState<CsvUploadResponse | null>(null)
  const [csvImportRes, setCsvImportRes] = useState<CsvImportResponse | null>(null)
  const [confirmReplaceMode, setConfirmReplaceMode] = useState<
    'none' | 'loaded_plan' | 'unresolved_persisted'
  >('none')

  const assignmentMap = useMemo(() => {
    const map = new Map<string, string>()
    for (const a of plan?.assignments ?? []) {
      map.set(a.guest_id, a.table_id)
    }
    return map
  }, [plan])

  const stagedAddIds = useMemo(
    () =>
      new Set(
        (plan?.pending_rsvp_changes?.add_guests ?? []).map((g) => g.guest_id),
      ),
    [plan],
  )
  const stagedCancelIds = useMemo(
    () => new Set(plan?.pending_rsvp_changes?.cancel_guest_ids ?? []),
    [plan],
  )
  const stagedUpdateIds = useMemo(
    () =>
      new Set(
        (plan?.pending_rsvp_changes?.update_guests ?? []).map((g) => g.guest_id),
      ),
    [plan],
  )

  const displayGuests = useMemo(() => {
    const stagedUpdates = new Map(
      (plan?.pending_rsvp_changes?.update_guests ?? []).map((u) => [
        u.guest_id,
        u,
      ]),
    )
    const activeWithStagedEdits = guests.map((g) => {
      const upd = stagedUpdates.get(g.guest_id)
      if (!upd) return g
      return {
        ...g,
        name: upd.name ?? g.name,
        elderly: upd.elderly ?? g.elderly,
        wheelchair_required: upd.wheelchair_required ?? g.wheelchair_required,
        family_group_id:
          upd.family_group_id !== undefined
            ? upd.family_group_id
            : g.family_group_id,
        companion_group_id:
          upd.companion_group_id !== undefined
            ? upd.companion_group_id
            : (g.companion_group_id ?? null),
        comfort_requirement:
          upd.comfort_requirement ?? g.comfort_requirement ?? 'STANDARD',
        incompatible_guest_ids:
          upd.incompatible_guest_ids ?? g.incompatible_guest_ids,
        vip: upd.vip ?? g.vip,
        preferences: upd.preferences ?? g.preferences,
      }
    })
    const combined = [
      ...activeWithStagedEdits,
      ...(plan?.pending_rsvp_changes?.add_guests ?? []),
    ]
    const q = search.trim().toLowerCase()
    return combined.filter((g) => {
      if (filterTag === 'elderly' && !g.elderly) return false
      if (filterTag === 'wheelchair' && !g.wheelchair_required) return false
      if (filterTag === 'vip' && !g.vip) return false
      if (
        filterTag === 'incompatible' &&
        g.incompatible_guest_ids.length === 0
      ) {
        return false
      }
      if (!q) return true
      return (
        g.name.toLowerCase().includes(q) ||
        g.guest_id.toLowerCase().includes(q) ||
        (g.family_group_id ?? '').toLowerCase().includes(q) ||
        (g.companion_group_id ?? '').toLowerCase().includes(q)
      )
    })
  }, [guests, plan, search, filterTag])

  const openAddModal = () => {
    setIsEditing(false)
    setFormGuest({
      ...emptyGuestForm(),
      guest_id: `G-${String(guests.length + (plan?.pending_rsvp_changes?.add_guests.length ?? 0) + 1).padStart(3, '0')}`,
    })
    setFormError(null)
    setSubmitAttemptFailed(false)
    setModalOpen(true)
  }

  const openEditModal = (guest: Guest) => {
    setIsEditing(true)
    setFormGuest({
      ...guest,
      family_group_id: guest.family_group_id ?? '',
      companion_group_id: guest.companion_group_id ?? '',
      comfort_requirement: guest.comfort_requirement ?? 'STANDARD',
      incompatible_guest_ids: [...guest.incompatible_guest_ids],
      preferences: {
        ...guest.preferences,
        preferred_zones: [...guest.preferences.preferred_zones],
      },
    })
    setFormError(null)
    setSubmitAttemptFailed(false)
    setModalOpen(true)
  }

  const handleToggleZone = (zone: ZoneType) => {
    setFormGuest((prev) => {
      const exists = prev.preferences.preferred_zones.includes(zone)
      return {
        ...prev,
        preferences: {
          ...prev.preferences,
          preferred_zones: exists
            ? prev.preferences.preferred_zones.filter((z) => z !== zone)
            : [...prev.preferences.preferred_zones, zone],
        },
      }
    })
  }

  const handleToggleIncompatible = (otherId: string) => {
    setFormGuest((prev) => {
      const exists = prev.incompatible_guest_ids.includes(otherId)
      return {
        ...prev,
        incompatible_guest_ids: exists
          ? prev.incompatible_guest_ids.filter((id) => id !== otherId)
          : [...prev.incompatible_guest_ids, otherId],
      }
    })
  }

  const handleSubmitGuest = async (e: FormEvent) => {
    e.preventDefault()
    setFormError(null)
    setSubmitAttemptFailed(false)

    if (activePendingProposal) {
      setFormError(
        `Guest mutations are locked while Cold Wave proposal ${activePendingProposal.proposal_id} is pending. Approve or reject it in Cold Wave Mode first.`,
      )
      return
    }

    const cleanId = formGuest.guest_id.trim()
    const cleanName = formGuest.name.trim()
    if (!cleanId) {
      setFormError('Guest ID is required.')
      return
    }
    if (!cleanName) {
      setFormError('Guest full name is required.')
      return
    }
    if (
      !isEditing &&
      (guests.some((g) => g.guest_id === cleanId) || stagedAddIds.has(cleanId))
    ) {
      setFormError(`Guest ID "${cleanId}" already exists.`)
      return
    }
    if (formGuest.incompatible_guest_ids.includes(cleanId)) {
      setFormError('A guest cannot be marked incompatible with themselves.')
      return
    }

    const payload: Guest = {
      ...formGuest,
      guest_id: cleanId,
      name: cleanName,
      family_group_id: formGuest.family_group_id?.trim() || null,
      companion_group_id: formGuest.companion_group_id?.trim() || null,
      comfort_requirement: formGuest.comfort_requirement ?? 'STANDARD',
      preferences: {
        ...formGuest.preferences,
        pinned_table_id: formGuest.preferences.pinned_table_id || null,
      },
    }

    const ok = await saveDraftGuest(payload, isEditing)
    if (ok) {
      setModalOpen(false)
    } else {
      setSubmitAttemptFailed(true)
    }
  }

  const handleCsvFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
    if (activePendingProposal) {
      setCsvError(
        `CSV upload and import are locked while Cold Wave proposal ${activePendingProposal.proposal_id} is pending. Approve or reject it in Cold Wave Mode first.`,
      )
      e.target.value = ''
      return
    }
    const file = e.target.files?.[0]
    if (!file) return
    setCsvBusy(true)
    setCsvError(null)
    setCsvUploadRes(null)
    setCsvImportRes(null)
    setConfirmReplaceMode('none')
    try {
      const uploaded = await apiClient.uploadGuestCsv(file)
      setCsvUploadRes(uploaded)
      const imported = await apiClient.importGuests({
        s3_key: uploaded.s3_key,
        ...(venue ? { venue } : {}),
      })
      setCsvImportRes(imported)
    } catch (err) {
      setCsvError(
        err instanceof ApiError
          ? err.message
          : 'Failed to upload and validate CSV',
      )
    } finally {
      setCsvBusy(false)
      e.target.value = ''
    }
  }

  const handleApplyCsv = async (
    mode: 'replace_draft' | 'stage_additions',
    confirmOptions?: {
      confirmReplacePlan?: boolean
      confirmUnresolvedPersistedWorkspace?: boolean
    },
  ) => {
    if (!csvImportRes || !csvImportRes.valid) return
    if (activePendingProposal) {
      setCsvError(
        `Draft replacement and RSVP staging are locked while Cold Wave proposal ${activePendingProposal.proposal_id} is pending. Approve or reject it in Cold Wave Mode first.`,
      )
      return
    }
    if (mode === 'replace_draft') {
      if (isWorkspaceTransitioning) {
        return
      }
      if (plan && !confirmOptions?.confirmReplacePlan) {
        setConfirmReplaceMode('loaded_plan')
        return
      }
      if (
        !plan &&
        persistedPlanId &&
        !confirmOptions?.confirmUnresolvedPersistedWorkspace
      ) {
        setConfirmReplaceMode('unresolved_persisted')
        return
      }
    }
    const ok = await applyImportedGuests(
      csvImportRes.guests,
      mode,
      confirmOptions,
    )
    if (ok) {
      setConfirmReplaceMode('none')
      setCsvPanelOpen(false)
      setCsvUploadRes(null)
      setCsvImportRes(null)
    }
  }

  const allKnownOtherGuests = guests.filter(
    (g) => g.guest_id !== formGuest.guest_id,
  )

  return (
    <div className="space-y-6">
      {/* Header Toolbar */}
      <section className="rounded-2xl border border-[#E2D7C5] bg-white p-6 shadow-xs flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="font-serif text-2xl font-bold text-[#241E1C]">
              Guest Management &amp; RSVP Roster
            </h2>
            {plan && (
              <span
                data-testid="guest-plan-status-badge"
                className="rounded-full border border-[#E2D7C5] bg-[#FAF7F2] px-2.5 py-0.5 font-mono text-xs font-semibold text-[#6B1D2F]"
              >
                Plan {plan.plan_id} · v{plan.version} ·{' '}
                {plan.revision !== undefined ? `r${plan.revision}` : 'r—'}
              </span>
            )}
            {activePendingProposal && (
              <span className="inline-flex items-center gap-1 rounded-full border border-amber-300 bg-amber-100 px-2.5 py-0.5 text-xs font-semibold text-amber-950">
                <Snowflake className="h-3 w-3 text-amber-800" />
                Cold Wave Pending ({activePendingProposal.proposal_id})
              </span>
            )}
          </div>
          <p className="text-sm text-[#635854]">
            {guests.length} active guest(s)
            {plan
              ? activePendingProposal
                ? ' · Guest mutations are temporarily paused until the pending Cold Wave proposal is resolved.'
                : ' · Edits & cancellations stage into the RSVP queue for this active plan.'
              : ' · Editing draft list prior to generating a seating plan.'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {activePendingProposal && (
            <button
              type="button"
              onClick={() => setActivePage('cold-wave')}
              className="inline-flex items-center gap-1.5 rounded-xl border border-amber-400 bg-amber-50 px-3.5 py-2.5 text-sm font-semibold text-amber-950 hover:bg-amber-100"
            >
              <Snowflake className="h-4 w-4" />
              Open Cold Wave Mode
            </button>
          )}

          <button
            type="button"
            disabled={activePendingProposal !== null}
            title={
              activePendingProposal
                ? 'Locked while Cold Wave proposal is pending'
                : 'Upload a guest CSV file'
            }
            onClick={() => setCsvPanelOpen((o) => !o)}
            className="inline-flex items-center gap-2 rounded-xl border border-[#E2D7C5] bg-[#FAF7F2] px-4 py-2.5 text-sm font-semibold text-[#241E1C] hover:bg-[#F3EDE2] disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Upload className="h-4 w-4 text-[#B68D40]" />
            Upload Guest CSV
          </button>

          <button
            type="button"
            disabled={activePendingProposal !== null}
            onClick={openAddModal}
            className="inline-flex items-center gap-2 rounded-xl bg-[#6B1D2F] px-4 py-2.5 text-sm font-semibold text-white hover:bg-[#4F1321] disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Plus className="h-4 w-4" />
            Add Guest
          </button>

          {!plan && venue && guests.length > 0 && (
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() => void generateSeatingPlan()}
              className="inline-flex items-center gap-2 rounded-xl border border-[#D8B4BC] bg-[#F7ECEE] px-4 py-2.5 text-sm font-semibold text-[#6B1D2F] hover:bg-[#efdce0]"
            >
              <Sparkles className="h-4 w-4" />
              Optimize Seating
            </button>
          )}
        </div>
      </section>

      {activePendingProposal && (
        <section
          data-testid="guest-pending-cold-wave-notice"
          className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-300 bg-amber-50/90 px-5 py-4 text-xs text-amber-950"
        >
          <div className="flex items-start gap-2.5">
            <Lock className="mt-0.5 h-4 w-4 shrink-0 text-amber-800" />
            <div className="space-y-0.5">
              <p className="text-sm font-semibold">
                Guest mutations locked while Cold Wave proposal{' '}
                <span className="font-mono">
                  {activePendingProposal.proposal_id}
                </span>{' '}
                is pending
              </p>
              <p>
                Adding guests, editing preferences, cancelling RSVPs, staging
                CSV additions, and replacing the workspace draft are temporarily
                disabled until you approve or reject the pending Cold Wave
                proposal. Searching, filtering, and viewing remain available.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setActivePage('cold-wave')}
            className="rounded-xl border border-amber-400 bg-white px-3.5 py-2 font-semibold text-amber-950 hover:bg-amber-100"
          >
            Review in Cold Wave Mode
          </button>
        </section>
      )}

      {/* CSV Upload Panel */}
      {csvPanelOpen && (
        <section className="rounded-2xl border border-[#E6D1A5] bg-[#FBF5E8]/60 p-6 space-y-4">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h3 className="font-serif text-lg font-bold text-[#241E1C] flex items-center gap-2">
                <FileSpreadsheet className="h-5 w-5 text-[#B68D40]" />
                Import Guest Roster CSV (S3 + Venue Validation)
              </h3>
              <p className="mt-1 text-xs text-[#635854]">
                Expected CSV columns:{' '}
                <code className="rounded bg-white px-1.5 py-0.5 font-mono">
                  guest_id, name, elderly, wheelchair_required, family_group_id,
                  companion_group_id, comfort_requirement,
                  incompatible_guest_ids, vip, prefer_warm_seating,
                  prefer_quiet_zone, prefer_with_family, preferred_zones
                </code>
              </p>
              <p className="mt-1 text-[11px] text-[#635854]">
                Accepted <code className="font-mono">comfort_requirement</code>{' '}
                values:{' '}
                <code className="font-mono">
                  REQUIRES_WARM, COLD_SENSITIVE, PREFERS_SHELTERED, STANDARD
                </code>{' '}
                (defaults to <code className="font-mono">STANDARD</code>). Leave{' '}
                <code className="font-mono">companion_group_id</code> blank when
                no hard companion co-location is required.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setCsvPanelOpen(false)}
              className="rounded p-1 text-[#635854] hover:bg-white"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          {activePendingProposal && (
            <div
              data-testid="csv-panel-pending-lock"
              className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-950"
            >
              <span>
                CSV upload, draft replacement, and RSVP staging are locked while
                Cold Wave proposal{' '}
                <span className="font-mono font-semibold">
                  {activePendingProposal.proposal_id}
                </span>{' '}
                is pending. Approve or reject it first.
              </span>
              <button
                type="button"
                onClick={() => setActivePage('cold-wave')}
                className="rounded-lg border border-amber-400 bg-white px-2.5 py-1 font-semibold text-amber-950 hover:bg-amber-100"
              >
                Open Cold Wave Mode
              </button>
            </div>
          )}

          <label
            className={`flex flex-col items-center justify-center rounded-xl border-2 border-dashed px-6 py-6 transition-colors ${
              activePendingProposal !== null || csvBusy
                ? 'border-stone-300 bg-stone-50 opacity-60 cursor-not-allowed'
                : 'border-[#D8C5A0] bg-white cursor-pointer hover:border-[#6B1D2F]'
            }`}
          >
            <Upload className="h-6 w-6 text-[#6B1D2F]" />
            <span className="mt-2 text-sm font-semibold text-[#241E1C]">
              {activePendingProposal !== null
                ? 'CSV upload locked while Cold Wave proposal is pending'
                : csvBusy
                  ? 'Uploading to storage & validating records...'
                  : 'Choose a .csv guest file to upload'}
            </span>
            <input
              type="file"
              accept=".csv,text/csv"
              disabled={csvBusy || activePendingProposal !== null}
              onChange={(e) => void handleCsvFileChange(e)}
              className="sr-only"
            />
          </label>

          {csvError && (
            <div className="rounded-xl border border-red-300 bg-red-50 p-3 text-xs text-red-900">
              {csvError}
            </div>
          )}

          {csvUploadRes && csvImportRes && (
            <div className="rounded-xl border border-[#E2D7C5] bg-white p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="font-semibold text-emerald-900">
                  Uploaded {csvUploadRes.row_count} guest(s) to{' '}
                  <code className="font-mono">
                    {csvUploadRes.s3_bucket}/{csvUploadRes.s3_key}
                  </code>
                </span>
                <span
                  className={`rounded-full px-2.5 py-0.5 font-semibold ${
                    csvImportRes.valid
                      ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                      : 'bg-red-50 text-red-800 border border-red-200'
                  }`}
                >
                  {csvImportRes.valid ? 'Import Valid' : 'Import Has Errors'}
                </span>
              </div>

              {csvImportRes.errors.length > 0 && (
                <ul className="list-disc list-inside text-xs text-red-800">
                  {csvImportRes.errors.map((err, i) => (
                    <li key={i}>{err}</li>
                  ))}
                </ul>
              )}

              {csvImportRes.warnings.length > 0 && (
                <ul className="space-y-1 text-xs text-amber-900">
                  {csvImportRes.warnings.map((w, i) => (
                    <li key={i} className="flex items-start gap-1.5">
                      <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-700 mt-0.5" />
                      {w}
                    </li>
                  ))}
                </ul>
              )}

              {csvImportRes.valid && (
                <div className="space-y-3 pt-1">
                  <div className="flex flex-wrap gap-2.5">
                    <button
                      type="button"
                      disabled={
                        activePendingProposal !== null ||
                        isWorkspaceTransitioning
                      }
                      onClick={() => void handleApplyCsv('replace_draft')}
                      className="rounded-xl bg-[#6B1D2F] px-4 py-2 text-xs font-semibold text-white hover:bg-[#4F1321] disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      Load as New Draft ({csvImportRes.guest_count} guests)
                    </button>
                    {plan && (
                      <button
                        type="button"
                        disabled={
                          activePendingProposal !== null ||
                          isWorkspaceTransitioning
                        }
                        onClick={() => void handleApplyCsv('stage_additions')}
                        className="rounded-xl border border-[#D8B4BC] bg-[#F7ECEE] px-4 py-2 text-xs font-semibold text-[#6B1D2F] hover:bg-[#efdce0] disabled:opacity-50 disabled:cursor-not-allowed"
                      >
                        Stage New Guests as RSVP Additions
                      </button>
                    )}
                  </div>

                  {isWorkspaceTransitioning && (
                    <div
                      data-testid="csv-hydrating-warning"
                      className="rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-950"
                    >
                      Active seating plan is loading from the server. Wait for
                      loading to finish before replacing the guest draft.
                    </div>
                  )}

                  {activePendingProposal && !isWorkspaceTransitioning && (
                    <div
                      data-testid="csv-pending-proposal-warning"
                      className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-950"
                    >
                      <span>
                        Draft replacement is blocked while Cold Wave proposal{' '}
                        <span className="font-mono font-semibold">
                          {activePendingProposal.proposal_id}
                        </span>{' '}
                        is pending. Approve or reject it first.
                      </span>
                      <button
                        type="button"
                        onClick={() => setActivePage('cold-wave')}
                        className="rounded-lg border border-amber-400 bg-white px-2.5 py-1 font-semibold text-amber-950 hover:bg-amber-100"
                      >
                        Open Cold Wave Mode
                      </button>
                    </div>
                  )}

                  {confirmReplaceMode === 'loaded_plan' &&
                    plan &&
                    !activePendingProposal &&
                    !isWorkspaceTransitioning && (
                      <div
                        data-testid="confirm-replace-draft-dialog"
                        className="rounded-xl border border-amber-300 bg-amber-50 p-3.5 text-xs text-amber-950 space-y-2.5"
                      >
                        <p className="font-semibold">
                          Replace active workspace with imported draft?
                        </p>
                        <p>
                          Continuing will switch your local workspace away from
                          saved plan{' '}
                          <span className="font-mono font-semibold">
                            {plan.plan_id}
                          </span>{' '}
                          (v{plan.version} ·{' '}
                          {plan.revision !== undefined
                            ? `r${plan.revision}`
                            : 'r—'}
                          ) and clear its
                          active selection from this browser. The saved plan on
                          the server will not be deleted.
                        </p>
                        <div className="flex flex-wrap gap-2">
                          <button
                            type="button"
                            onClick={() =>
                              void handleApplyCsv('replace_draft', {
                                confirmReplacePlan: true,
                              })
                            }
                            className="rounded-lg bg-[#6B1D2F] px-3 py-1.5 font-semibold text-white hover:bg-[#4F1321]"
                          >
                            Confirm Replace Draft
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmReplaceMode('none')}
                            className="rounded-lg border border-stone-300 bg-white px-3 py-1.5 font-semibold text-[#241E1C] hover:bg-stone-50"
                          >
                            Cancel
                          </button>
                        </div>
                      </div>
                    )}

                  {confirmReplaceMode === 'unresolved_persisted' &&
                    !plan &&
                    persistedPlanId &&
                    !isWorkspaceTransitioning && (
                      <div
                        data-testid="confirm-replace-unresolved-dialog"
                        className="rounded-xl border border-amber-300 bg-amber-50 p-3.5 text-xs text-amber-950 space-y-2.5"
                      >
                        <p className="font-semibold">
                          Persisted plan could not be inspected — confirm local
                          draft replacement?
                        </p>
                        <p>
                          Saved plan{' '}
                          <span className="font-mono font-semibold">
                            {persistedPlanId}
                          </span>{' '}
                          is stored in this browser, but its server state could
                          not be inspected and may contain a pending Cold Wave
                          proposal. The backend plan will not be deleted;
                          confirming will only replace the local active
                          workspace reference with this imported draft.
                        </p>
                        <div className="flex flex-wrap gap-2">
                          <button
                            type="button"
                            onClick={() =>
                              void handleApplyCsv('replace_draft', {
                                confirmUnresolvedPersistedWorkspace: true,
                              })
                            }
                            className="rounded-lg bg-[#6B1D2F] px-3 py-1.5 font-semibold text-white hover:bg-[#4F1321]"
                          >
                            Confirm Switch Local Workspace
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmReplaceMode('none')}
                            className="rounded-lg border border-stone-300 bg-white px-3 py-1.5 font-semibold text-[#241E1C] hover:bg-stone-50"
                          >
                            Cancel
                          </button>
                        </div>
                      </div>
                    )}
                </div>
              )}
            </div>
          )}
        </section>
      )}

      {/* Search & Tag Filters */}
      <section className="rounded-2xl border border-[#E2D7C5] bg-white overflow-hidden shadow-xs">
        <div className="border-b border-[#E2D7C5] px-5 py-4 flex flex-col md:flex-row md:items-center md:justify-between gap-3">
          <div className="relative flex-1 max-w-sm">
            <Search className="h-4 w-4 text-[#635854] absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search guest name, ID, family, or companion..."
              className="w-full rounded-xl border border-[#E2D7C5] bg-[#FAF7F2] pl-9 pr-3 py-2 text-sm focus:border-[#6B1D2F] focus:outline-none"
            />
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                ['all', 'All'],
                ['elderly', 'Elderly'],
                ['wheelchair', 'Wheelchair'],
                ['vip', 'VIP'],
                ['incompatible', 'Has Incompatibilities'],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => setFilterTag(id)}
                className={`rounded-lg px-3 py-1.5 text-xs font-semibold ${
                  filterTag === id
                    ? 'bg-[#6B1D2F] text-white'
                    : 'bg-[#FAF7F2] text-[#635854] hover:bg-[#F3EDE2]'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {displayGuests.length === 0 ? (
          <div className="p-8 text-center text-sm text-[#635854]">
            No guests match the current filter. Add a guest, upload a CSV, or{' '}
            <button
              type="button"
              onClick={() => setActivePage('dashboard')}
              className="font-semibold text-[#6B1D2F] underline"
            >
              load the sample wedding
            </button>
            .
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="bg-[#FAF7F2] text-xs font-semibold uppercase tracking-wide text-[#635854] border-b border-[#E2D7C5]">
                <tr>
                  <th className="px-5 py-3">Guest</th>
                  <th className="px-4 py-3">Profile &amp; Comfort</th>
                  <th className="px-4 py-3">Family / Companion</th>
                  <th className="px-4 py-3">Winter &amp; Seating Prefs</th>
                  <th className="px-4 py-3">Incompatibilities</th>
                  <th className="px-4 py-3">Assigned Table</th>
                  <th className="px-5 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E2D7C5]/70">
                {displayGuests.map((g) => {
                  const isPendingAdd = stagedAddIds.has(g.guest_id)
                  const isPendingCancel = stagedCancelIds.has(g.guest_id)
                  const isPendingUpdate = stagedUpdateIds.has(g.guest_id)
                  const tableId = assignmentMap.get(g.guest_id)

                  return (
                    <tr
                      key={g.guest_id}
                      className={`hover:bg-[#FAF7F2]/60 ${
                        isPendingCancel ? 'opacity-55 bg-red-50/40' : ''
                      }`}
                    >
                      <td className="px-5 py-3.5">
                        <div className="flex items-center gap-2">
                          <span
                            className={`font-semibold text-[#241E1C] ${
                              isPendingCancel ? 'line-through' : ''
                            }`}
                          >
                            {g.name}
                          </span>
                          {isPendingAdd && (
                            <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-bold text-emerald-900">
                              Staged +Add
                            </span>
                          )}
                          {isPendingCancel && (
                            <span className="rounded bg-red-100 px-1.5 py-0.5 text-[10px] font-bold text-red-900">
                              Staged -Cancel
                            </span>
                          )}
                          {isPendingUpdate && (
                            <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold text-amber-900">
                              Staged Edit
                            </span>
                          )}
                        </div>
                        <p className="font-mono text-xs text-[#635854]">
                          {g.guest_id}
                        </p>
                      </td>

                      <td className="px-4 py-3.5">
                        <div className="flex flex-wrap gap-1">
                          {(() => {
                            const comfortValue =
                              g.comfort_requirement ?? 'STANDARD'
                            const comfortMeta =
                              COMFORT_BY_VALUE.get(comfortValue)
                            return comfortMeta &&
                              comfortValue !== 'STANDARD' ? (
                              <span
                                className={`rounded-full border px-2 py-0.5 text-[11px] font-medium ${comfortMeta.badgeClass}`}
                              >
                                {comfortMeta.badgeLabel}
                              </span>
                            ) : null
                          })()}
                          {g.elderly && (
                            <span className="rounded-full bg-amber-50 border border-amber-200 px-2 py-0.5 text-[11px] font-medium text-amber-900">
                              Elderly
                            </span>
                          )}
                          {g.wheelchair_required && (
                            <span className="inline-flex items-center gap-1 rounded-full bg-teal-50 border border-teal-200 px-2 py-0.5 text-[11px] font-medium text-teal-900">
                              <Accessibility className="h-3 w-3" />
                              Wheelchair
                            </span>
                          )}
                          {g.vip && (
                            <span className="inline-flex items-center gap-1 rounded-full bg-[#F7ECEE] border border-[#D8B4BC] px-2 py-0.5 text-[11px] font-medium text-[#6B1D2F]">
                              <Crown className="h-3 w-3" />
                              VIP
                            </span>
                          )}
                          {!g.elderly &&
                            !g.wheelchair_required &&
                            !g.vip &&
                            (!g.comfort_requirement ||
                              g.comfort_requirement === 'STANDARD') && (
                              <span className="text-xs text-[#635854]">
                                Standard
                              </span>
                            )}
                        </div>
                      </td>

                      <td className="px-4 py-3.5 text-xs">
                        {g.family_group_id || g.companion_group_id ? (
                          <div className="flex flex-wrap gap-1.5">
                            {g.family_group_id && (
                              <span className="inline-flex items-center gap-1 rounded-lg bg-[#FAF7F2] border border-[#E2D7C5] px-2 py-1 font-medium text-[#241E1C]">
                                <HeartHandshake className="h-3 w-3 text-[#B68D40]" />
                                Family: {g.family_group_id}
                              </span>
                            )}
                            {g.companion_group_id && (
                              <span className="inline-flex items-center gap-1 rounded-lg bg-[#F7ECEE] border border-[#D8B4BC] px-2 py-1 font-medium text-[#6B1D2F]">
                                <Users className="h-3 w-3" />
                                Companion: {g.companion_group_id}
                              </span>
                            )}
                          </div>
                        ) : (
                          <span className="text-[#635854]">—</span>
                        )}
                      </td>

                      <td className="px-4 py-3.5 text-xs text-[#635854]">
                        <div className="flex flex-wrap gap-1">
                          {g.preferences.prefer_warm_seating && (
                            <span className="rounded bg-amber-50 px-1.5 py-0.5 text-amber-900">
                              Warm
                            </span>
                          )}
                          {g.preferences.prefer_quiet_zone && (
                            <span className="rounded bg-stone-100 px-1.5 py-0.5 text-stone-800">
                              Quiet
                            </span>
                          )}
                          {g.preferences.prefer_with_family && (
                            <span className="rounded bg-[#FBF5E8] px-1.5 py-0.5 text-[#8A6620]">
                              With family
                            </span>
                          )}
                          {g.preferences.pinned_table_id && (
                            <span className="rounded bg-[#F7ECEE] px-1.5 py-0.5 font-mono text-[#6B1D2F]">
                              Pin:{g.preferences.pinned_table_id}
                            </span>
                          )}
                        </div>
                      </td>

                      <td className="px-4 py-3.5 text-xs font-mono text-[#635854]">
                        {g.incompatible_guest_ids.length > 0
                          ? g.incompatible_guest_ids.join(', ')
                          : '—'}
                      </td>

                      <td className="px-4 py-3.5 text-xs font-mono font-semibold text-[#241E1C]">
                        {tableId ?? 'Unassigned'}
                      </td>

                      <td className="px-5 py-3.5 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => openEditModal(g)}
                            disabled={
                              isPendingCancel || activePendingProposal !== null
                            }
                            title={
                              activePendingProposal
                                ? 'Locked while Cold Wave proposal is pending'
                                : 'Edit guest preferences'
                            }
                            aria-label={`Edit guest ${g.guest_id}`}
                            className="rounded-lg border border-[#E2D7C5] p-1.5 text-[#241E1C] hover:bg-[#F3EDE2] disabled:opacity-40 disabled:cursor-not-allowed"
                          >
                            <Edit3 className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => void cancelOrRemoveGuest(g.guest_id)}
                            disabled={
                              isPendingCancel || activePendingProposal !== null
                            }
                            title={
                              activePendingProposal
                                ? 'Locked while Cold Wave proposal is pending'
                                : plan
                                  ? 'Cancel RSVP'
                                  : 'Remove guest'
                            }
                            aria-label={
                              plan
                                ? `Cancel RSVP ${g.guest_id}`
                                : `Remove guest ${g.guest_id}`
                            }
                            className="rounded-lg border border-red-200 p-1.5 text-red-700 hover:bg-red-50 disabled:opacity-40 disabled:cursor-not-allowed"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Add / Edit Guest Modal */}
      {modalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-[#E2D7C5] bg-white p-6 shadow-xl">
            <div className="flex items-center justify-between border-b border-[#E2D7C5] pb-3">
              <h3 className="font-serif text-xl font-bold text-[#241E1C]">
                {isEditing ? `Edit Guest (${formGuest.guest_id})` : 'Add Guest'}
              </h3>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="rounded p-1 text-[#635854] hover:bg-[#F3EDE2]"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <form onSubmit={(e) => void handleSubmitGuest(e)} className="mt-4 space-y-4">
              {(formError ||
                (submitAttemptFailed &&
                  banner &&
                  (banner.type === 'error' || banner.type === 'warning'))) && (
                <div
                  role="alert"
                  data-testid="guest-modal-inline-error"
                  className="rounded-xl border border-red-300 bg-red-50 p-3 text-xs text-red-900"
                >
                  {formError ?? `${banner!.title}: ${banner!.message}`}
                </div>
              )}

              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <label
                    htmlFor="guest-modal-id"
                    className="block text-xs font-semibold text-[#635854]"
                  >
                    Guest ID *
                  </label>
                  <input
                    id="guest-modal-id"
                    type="text"
                    disabled={isEditing}
                    value={formGuest.guest_id}
                    onChange={(e) =>
                      setFormGuest((p) => ({ ...p, guest_id: e.target.value }))
                    }
                    className="mt-1 w-full rounded-xl border border-[#E2D7C5] bg-[#FAF7F2] px-3 py-2 text-sm disabled:opacity-60"
                  />
                </div>
                <div>
                  <label
                    htmlFor="guest-modal-name"
                    className="block text-xs font-semibold text-[#635854]"
                  >
                    Full Name *
                  </label>
                  <input
                    id="guest-modal-name"
                    type="text"
                    value={formGuest.name}
                    onChange={(e) =>
                      setFormGuest((p) => ({ ...p, name: e.target.value }))
                    }
                    className="mt-1 w-full rounded-xl border border-[#E2D7C5] bg-[#FAF7F2] px-3 py-2 text-sm"
                  />
                </div>
              </div>

              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <label
                    htmlFor="guest-modal-family-group"
                    className="block text-xs font-semibold text-[#635854]"
                  >
                    Family Group ID
                  </label>
                  <input
                    id="guest-modal-family-group"
                    type="text"
                    value={formGuest.family_group_id ?? ''}
                    onChange={(e) =>
                      setFormGuest((p) => ({
                        ...p,
                        family_group_id: e.target.value,
                      }))
                    }
                    placeholder="e.g. fam_sharma"
                    className="mt-1 w-full rounded-xl border border-[#E2D7C5] bg-[#FAF7F2] px-3 py-2 text-sm"
                  />
                  <p className="mt-1 text-[11px] text-[#635854]">
                    Soft preference to seat family members together.
                  </p>
                </div>

                <div>
                  <label
                    htmlFor="guest-modal-companion-group"
                    className="block text-xs font-semibold text-[#635854]"
                  >
                    Companion Group ID
                  </label>
                  <input
                    id="guest-modal-companion-group"
                    type="text"
                    value={formGuest.companion_group_id ?? ''}
                    onChange={(e) =>
                      setFormGuest((p) => ({
                        ...p,
                        companion_group_id: e.target.value,
                      }))
                    }
                    placeholder="e.g. comp_couple_1"
                    className="mt-1 w-full rounded-xl border border-[#E2D7C5] bg-[#FAF7F2] px-3 py-2 text-sm"
                  />
                  <p className="mt-1 text-[11px] text-[#635854]">
                    Hard co-location constraint: members share one table. Clear
                    to remove companion link.
                  </p>
                </div>
              </div>

              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <label
                    htmlFor="guest-modal-comfort"
                    className="block text-xs font-semibold text-[#635854]"
                  >
                    Winter Comfort Requirement
                  </label>
                  <select
                    id="guest-modal-comfort"
                    value={formGuest.comfort_requirement ?? 'STANDARD'}
                    onChange={(e) =>
                      setFormGuest((p) => ({
                        ...p,
                        comfort_requirement: e.target.value as ComfortRequirement,
                      }))
                    }
                    className="mt-1 w-full rounded-xl border border-[#E2D7C5] bg-[#FAF7F2] px-3 py-2 text-sm"
                  >
                    {COMFORT_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label
                    htmlFor="guest-modal-pinned-table"
                    className="block text-xs font-semibold text-[#635854]"
                  >
                    Pinned Table (Optional)
                  </label>
                  <select
                    id="guest-modal-pinned-table"
                    value={formGuest.preferences.pinned_table_id ?? ''}
                    onChange={(e) =>
                      setFormGuest((p) => ({
                        ...p,
                        preferences: {
                          ...p.preferences,
                          pinned_table_id: e.target.value || null,
                        },
                      }))
                    }
                    className="mt-1 w-full rounded-xl border border-[#E2D7C5] bg-[#FAF7F2] px-3 py-2 text-sm"
                  >
                    <option value="">No table pin</option>
                    {(venue?.tables ?? []).map((t) => (
                      <option key={t.table_id} value={t.table_id}>
                        {t.table_id} {t.label ? `(${t.label})` : ''}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Guest Attributes */}
              <div className="grid gap-2 sm:grid-cols-3 rounded-xl border border-[#E2D7C5] bg-[#FAF7F2] p-3.5 text-sm">
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={formGuest.elderly}
                    onChange={(e) =>
                      setFormGuest((p) => ({
                        ...p,
                        elderly: e.target.checked,
                      }))
                    }
                  />
                  <span>Elderly guest</span>
                </label>
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={formGuest.wheelchair_required}
                    onChange={(e) =>
                      setFormGuest((p) => ({
                        ...p,
                        wheelchair_required: e.target.checked,
                      }))
                    }
                  />
                  <span>Wheelchair required</span>
                </label>
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={formGuest.vip}
                    onChange={(e) =>
                      setFormGuest((p) => ({ ...p, vip: e.target.checked }))
                    }
                  />
                  <span>VIP guest</span>
                </label>
              </div>

              {/* Seating Preferences */}
              <div className="space-y-2 rounded-xl border border-[#E2D7C5] p-3.5">
                <p className="text-xs font-semibold uppercase tracking-wide text-[#635854]">
                  Seating Preferences
                </p>
                <div className="grid gap-2 sm:grid-cols-3 text-sm">
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={formGuest.preferences.prefer_warm_seating}
                      onChange={(e) =>
                        setFormGuest((p) => ({
                          ...p,
                          preferences: {
                            ...p.preferences,
                            prefer_warm_seating: e.target.checked,
                          },
                        }))
                      }
                    />
                    <span>Prefer warm seating</span>
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={formGuest.preferences.prefer_quiet_zone}
                      onChange={(e) =>
                        setFormGuest((p) => ({
                          ...p,
                          preferences: {
                            ...p.preferences,
                            prefer_quiet_zone: e.target.checked,
                          },
                        }))
                      }
                    />
                    <span>Prefer quiet zone</span>
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={formGuest.preferences.prefer_with_family}
                      onChange={(e) =>
                        setFormGuest((p) => ({
                          ...p,
                          preferences: {
                            ...p.preferences,
                            prefer_with_family: e.target.checked,
                          },
                        }))
                      }
                    />
                    <span>Keep with family group</span>
                  </label>
                </div>

                <div className="pt-2">
                  <p className="text-xs font-medium text-[#635854] mb-1.5">
                    Preferred Zones
                  </p>
                  <div className="flex flex-wrap gap-2">
                    {ZONE_OPTIONS.map((z) => {
                      const active =
                        formGuest.preferences.preferred_zones.includes(z.value)
                      return (
                        <button
                          key={z.value}
                          type="button"
                          onClick={() => handleToggleZone(z.value)}
                          className={`rounded-lg px-2.5 py-1 text-xs font-semibold border ${
                            active
                              ? 'border-[#6B1D2F] bg-[#F7ECEE] text-[#6B1D2F]'
                              : 'border-[#E2D7C5] bg-white text-[#635854]'
                          }`}
                        >
                          {z.label}
                        </button>
                      )
                    })}
                  </div>
                </div>
              </div>

              {/* Incompatible Guests Selector */}
              {allKnownOtherGuests.length > 0 && (
                <div className="space-y-2 rounded-xl border border-[#E2D7C5] p-3.5">
                  <p className="text-xs font-semibold uppercase tracking-wide text-[#635854]">
                    Incompatible Guest IDs (Hard Separation Constraint)
                  </p>
                  <div className="max-h-32 overflow-y-auto grid gap-1.5 sm:grid-cols-2 text-xs">
                    {allKnownOtherGuests.map((other) => (
                      <label
                        key={other.guest_id}
                        className="flex items-center gap-2 rounded px-2 py-1 hover:bg-[#FAF7F2] cursor-pointer"
                      >
                        <input
                          type="checkbox"
                          checked={formGuest.incompatible_guest_ids.includes(
                            other.guest_id,
                          )}
                          onChange={() =>
                            handleToggleIncompatible(other.guest_id)
                          }
                        />
                        <span className="truncate">
                          {other.name}{' '}
                          <span className="font-mono text-[#635854]">
                            ({other.guest_id})
                          </span>
                        </span>
                      </label>
                    ))}
                  </div>
                </div>
              )}

              <div className="flex justify-end gap-2.5 pt-2">
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  className="rounded-xl border border-[#E2D7C5] px-4 py-2 text-sm font-semibold text-[#635854] hover:bg-[#F3EDE2]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={busyAction === 'staging-rsvp'}
                  className="rounded-xl bg-[#6B1D2F] px-5 py-2 text-sm font-semibold text-white hover:bg-[#4F1321] disabled:opacity-60"
                >
                  {isEditing ? 'Save Changes' : 'Add Guest'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  )
}
