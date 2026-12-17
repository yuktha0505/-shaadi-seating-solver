import {
  Accessibility,
  AlertTriangle,
  Crown,
  Edit3,
  FileSpreadsheet,
  HeartHandshake,
  Plus,
  Search,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react'
import { useMemo, useState, type ChangeEvent, type FormEvent } from 'react'
import { apiClient, ApiError } from '../api/client'
import { useSeating } from '../context/SeatingContext'
import type {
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

function emptyGuestForm(): Guest {
  return {
    guest_id: '',
    name: '',
    elderly: false,
    wheelchair_required: false,
    family_group_id: '',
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
    busyAction,
    saveDraftGuest,
    cancelOrRemoveGuest,
    applyImportedGuests,
    generateSeatingPlan,
    setActivePage,
  } = useSeating()

  const [search, setSearch] = useState('')
  const [filterTag, setFilterTag] = useState<
    'all' | 'elderly' | 'wheelchair' | 'vip' | 'incompatible'
  >('all')

  // Guest Modal State
  const [modalOpen, setModalOpen] = useState(false)
  const [isEditing, setIsEditing] = useState(false)
  const [formGuest, setFormGuest] = useState<Guest>(emptyGuestForm)
  const [formError, setFormError] = useState<string | null>(null)

  // CSV Import State
  const [csvPanelOpen, setCsvPanelOpen] = useState(false)
  const [csvBusy, setCsvBusy] = useState(false)
  const [csvError, setCsvError] = useState<string | null>(null)
  const [csvUploadRes, setCsvUploadRes] = useState<CsvUploadResponse | null>(null)
  const [csvImportRes, setCsvImportRes] = useState<CsvImportResponse | null>(null)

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
        (g.family_group_id ?? '').toLowerCase().includes(q)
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
    setModalOpen(true)
  }

  const openEditModal = (guest: Guest) => {
    setIsEditing(true)
    setFormGuest({
      ...guest,
      family_group_id: guest.family_group_id ?? '',
      incompatible_guest_ids: [...guest.incompatible_guest_ids],
      preferences: {
        ...guest.preferences,
        preferred_zones: [...guest.preferences.preferred_zones],
      },
    })
    setFormError(null)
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
      preferences: {
        ...formGuest.preferences,
        pinned_table_id: formGuest.preferences.pinned_table_id || null,
      },
    }

    const ok = await saveDraftGuest(payload, isEditing)
    if (ok) {
      setModalOpen(false)
    }
  }

  const handleCsvFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    setCsvBusy(true)
    setCsvError(null)
    setCsvUploadRes(null)
    setCsvImportRes(null)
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

  const handleApplyCsv = async (mode: 'replace_draft' | 'stage_additions') => {
    if (!csvImportRes || !csvImportRes.valid) return
    const ok = await applyImportedGuests(csvImportRes.guests, mode)
    if (ok) {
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
        <div>
          <h2 className="font-serif text-2xl font-bold text-[#241E1C]">
            Guest Management &amp; RSVP Roster
          </h2>
          <p className="mt-1 text-sm text-[#635854]">
            {guests.length} active guest(s)
            {plan
              ? ` · Edits & cancellations stage into RSVP queue for Plan ${plan.plan_id} (v${plan.version}).`
              : ' · Editing draft list prior to generating a seating plan.'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={() => setCsvPanelOpen((o) => !o)}
            className="inline-flex items-center gap-2 rounded-xl border border-[#E2D7C5] bg-[#FAF7F2] px-4 py-2.5 text-sm font-semibold text-[#241E1C] hover:bg-[#F3EDE2]"
          >
            <Upload className="h-4 w-4 text-[#B68D40]" />
            Upload Guest CSV
          </button>

          <button
            type="button"
            onClick={openAddModal}
            className="inline-flex items-center gap-2 rounded-xl bg-[#6B1D2F] px-4 py-2.5 text-sm font-semibold text-white hover:bg-[#4F1321]"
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
                  incompatible_guest_ids, vip, prefer_warm_seating,
                  prefer_quiet_zone, prefer_with_family, preferred_zones
                </code>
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

          <label className="flex flex-col items-center justify-center rounded-xl border-2 border-dashed border-[#D8C5A0] bg-white px-6 py-6 cursor-pointer hover:border-[#6B1D2F] transition-colors">
            <Upload className="h-6 w-6 text-[#6B1D2F]" />
            <span className="mt-2 text-sm font-semibold text-[#241E1C]">
              {csvBusy
                ? 'Uploading to storage & validating records...'
                : 'Choose a .csv guest file to upload'}
            </span>
            <input
              type="file"
              accept=".csv,text/csv"
              disabled={csvBusy}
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
                <div className="flex flex-wrap gap-2.5 pt-1">
                  <button
                    type="button"
                    onClick={() => void handleApplyCsv('replace_draft')}
                    className="rounded-xl bg-[#6B1D2F] px-4 py-2 text-xs font-semibold text-white hover:bg-[#4F1321]"
                  >
                    Load as New Draft ({csvImportRes.guest_count} guests)
                  </button>
                  {plan && (
                    <button
                      type="button"
                      onClick={() => void handleApplyCsv('stage_additions')}
                      className="rounded-xl border border-[#D8B4BC] bg-[#F7ECEE] px-4 py-2 text-xs font-semibold text-[#6B1D2F] hover:bg-[#efdce0]"
                    >
                      Stage New Guests as RSVP Additions
                    </button>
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
              placeholder="Search guest name, ID, or family..."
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
                  <th className="px-4 py-3">Profile Tags</th>
                  <th className="px-4 py-3">Family Group</th>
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
                          {!g.elderly && !g.wheelchair_required && !g.vip && (
                            <span className="text-xs text-[#635854]">Standard</span>
                          )}
                        </div>
                      </td>

                      <td className="px-4 py-3.5 text-xs">
                        {g.family_group_id ? (
                          <span className="inline-flex items-center gap-1 rounded-lg bg-[#FAF7F2] border border-[#E2D7C5] px-2 py-1 font-medium text-[#241E1C]">
                            <HeartHandshake className="h-3 w-3 text-[#B68D40]" />
                            {g.family_group_id}
                          </span>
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
                            disabled={isPendingCancel}
                            title="Edit guest preferences"
                            className="rounded-lg border border-[#E2D7C5] p-1.5 text-[#241E1C] hover:bg-[#F3EDE2] disabled:opacity-40"
                          >
                            <Edit3 className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => void cancelOrRemoveGuest(g.guest_id)}
                            disabled={isPendingCancel}
                            title={plan ? 'Cancel RSVP' : 'Remove guest'}
                            className="rounded-lg border border-red-200 p-1.5 text-red-700 hover:bg-red-50 disabled:opacity-40"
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
              {formError && (
                <div className="rounded-xl border border-red-300 bg-red-50 p-3 text-xs text-red-900">
                  {formError}
                </div>
              )}

              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <label className="block text-xs font-semibold text-[#635854]">
                    Guest ID *
                  </label>
                  <input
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
                  <label className="block text-xs font-semibold text-[#635854]">
                    Full Name *
                  </label>
                  <input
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
                  <label className="block text-xs font-semibold text-[#635854]">
                    Family / Companion Group ID
                  </label>
                  <input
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
                </div>

                <div>
                  <label className="block text-xs font-semibold text-[#635854]">
                    Pinned Table (Optional)
                  </label>
                  <select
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
                  className="rounded-xl bg-[#6B1D2F] px-5 py-2 text-sm font-semibold text-white hover:bg-[#4F1321]"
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
