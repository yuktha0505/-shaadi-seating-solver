import {
  AlertTriangle,
  CheckCircle2,
  Download,
  ExternalLink,
  FileJson,
  FileSpreadsheet,
  GitCompareArrows,
  Lock,
  Snowflake,
} from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import {
  apiClient,
  ApiError,
  isBackendApiUrl,
  resolveBackendUrl,
} from '../api/client'
import { ValidationStatusBadge } from '../components/ZoneBadge'
import { useOptionalAuth } from '../context/AuthContext'
import { useSeating } from '../context/SeatingContext'
import type { PlanExportResponse } from '../types/api'

export function buildExportFilename(
  item: Pick<PlanExportResponse, 'plan_id' | 'version' | 'revision' | 'format'>,
): string {
  return item.revision !== undefined
    ? `${item.plan_id}-v${item.version}-r${item.revision}.${item.format}`
    : `${item.plan_id}-v${item.version}.${item.format}`
}

export function ExportPage() {
  const { authEnabled } = useOptionalAuth()
  const {
    plan,
    pendingColdWaveProposal,
    busyAction,
    isPlanTransitioning,
    setActivePage,
  } = useSeating()
  const [exportingFormat, setExportingFormat] = useState<'csv' | 'json' | null>(
    null,
  )
  const [errorState, setErrorState] = useState<{
    planId: string
    message: string
  } | null>(null)
  const [exportsHistory, setExportsHistory] = useState<PlanExportResponse[]>([])
  const exportInFlightRef = useRef(false)
  const latestPlanRef = useRef(plan)

  useEffect(() => {
    latestPlanRef.current = plan
  }, [plan])

  if (!plan) {
    return (
      <div className="rounded-2xl border border-[#E2D7C5] bg-white p-8 text-center space-y-4">
        <Download className="h-10 w-10 text-[#6B1D2F] mx-auto" />
        <h2 className="font-serif text-2xl font-bold text-[#241E1C]">
          No Saved Seating Plan to Export
        </h2>
        <p className="text-sm text-[#635854]">
          Optimize and save a seating plan first to export CSV or JSON rosters
          via the backend S3/object storage service.
        </p>
        <button
          type="button"
          onClick={() => setActivePage('dashboard')}
          className="rounded-xl bg-[#6B1D2F] px-4 py-2.5 text-sm font-semibold text-white hover:bg-[#4F1321]"
        >
          Go to Dashboard
        </button>
      </div>
    )
  }

  const activePendingProposal =
    pendingColdWaveProposal ?? plan.pending_cold_wave_proposal ?? null
  const pendingRsvp = plan.pending_rsvp_changes
  const stagedAddCount = pendingRsvp?.add_guests.length ?? 0
  const stagedCancelCount = pendingRsvp?.cancel_guest_ids.length ?? 0
  const stagedUpdateCount = pendingRsvp?.update_guests.length ?? 0
  const hasStagedRsvp =
    stagedAddCount + stagedCancelCount + stagedUpdateCount > 0
  const isExportDisabled =
    exportingFormat !== null || busyAction !== null || isPlanTransitioning
  const revisionLabel =
    plan.revision !== undefined ? `r${plan.revision}` : 'r—'
  const visibleError =
    errorState && errorState.planId === plan.plan_id ? errorState.message : null
  const visibleHistory = exportsHistory.filter(
    (item) => item.plan_id === plan.plan_id,
  )

  const triggerDownload = async (res: PlanExportResponse) => {
    const downloadUrl = res.presigned_url
      ? resolveBackendUrl(res.presigned_url)
      : apiClient.getStreamDownloadUrl(res.plan_id, res.s3_key)

    const blob = await apiClient.downloadExportFile(downloadUrl)
    const objectUrl = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = objectUrl
    link.download = buildExportFilename(res)
    document.body.appendChild(link)
    link.click()
    link.remove()
    URL.revokeObjectURL(objectUrl)
  }

  const handleExport = async (format: 'csv' | 'json') => {
    if (
      exportInFlightRef.current ||
      busyAction !== null ||
      isPlanTransitioning
    ) {
      return
    }
    const targetPlanId = plan.plan_id
    const targetVersion = plan.version
    const targetRevision = plan.revision
    exportInFlightRef.current = true
    setExportingFormat(format)
    setErrorState(null)
    try {
      const res = await apiClient.exportPlan(targetPlanId, {
        format,
        include_presigned_url: true,
      })
      const currentAfterExport = latestPlanRef.current
      if (
        !currentAfterExport ||
        currentAfterExport.plan_id !== targetPlanId ||
        currentAfterExport.version !== targetVersion ||
        currentAfterExport.revision !== targetRevision
      ) {
        return
      }
      await triggerDownload(res)
      const currentAfterDownload = latestPlanRef.current
      if (
        !currentAfterDownload ||
        currentAfterDownload.plan_id !== targetPlanId
      ) {
        return
      }
      setExportsHistory((prev) => [res, ...prev])
    } catch (err) {
      const current = latestPlanRef.current
      if (current && current.plan_id === targetPlanId) {
        setErrorState({
          planId: targetPlanId,
          message:
            err instanceof ApiError
              ? err.message
              : err instanceof Error
                ? err.message
                : 'Export failed',
        })
      }
    } finally {
      exportInFlightRef.current = false
      setExportingFormat(null)
    }
  }

  return (
    <div className="space-y-6">
      <section className="rounded-2xl border border-[#E2D7C5] bg-white p-6 shadow-xs flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="font-serif text-2xl font-bold text-[#241E1C]">
            Export Seating Plan
          </h2>
          <p
            data-testid="export-plan-status"
            className="mt-1 text-sm text-[#635854]"
          >
            Plan <span className="font-mono font-semibold">{plan.plan_id}</span>{' '}
            · Version v{plan.version} ·{' '}
            <span className="font-mono font-semibold text-[#6B1D2F]">
              {revisionLabel}
            </span>{' '}
            · {plan.assignments.length} active guest assignments
          </p>
        </div>
        <ValidationStatusBadge status={plan.validation_report.status} />
      </section>

      {(busyAction !== null || isPlanTransitioning) && exportingFormat === null && (
        <section
          data-testid="export-busy-notice"
          className="flex items-start gap-2.5 rounded-2xl border border-[#E6D1A5] bg-[#FBF5E8] p-4 text-xs text-[#635854]"
        >
          <Lock className="mt-0.5 h-4 w-4 shrink-0 text-[#8A6620]" />
          <div>
            <p className="font-semibold text-[#241E1C]">
              Export temporarily disabled while workspace update completes
            </p>
            <p className="mt-0.5">
              Wait for the active operation or plan transition to finish before
              exporting so files reflect the latest committed plan state.
            </p>
          </div>
        </section>
      )}

      {activePendingProposal && (
        <section
          data-testid="export-pending-cold-wave-notice"
          className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-300 bg-amber-50/90 px-5 py-4 text-xs text-amber-950"
        >
          <div className="flex items-start gap-2.5">
            <Snowflake className="mt-0.5 h-4 w-4 shrink-0 text-amber-800" />
            <div className="space-y-1">
              <p className="text-sm font-semibold">
                Export reflects currently approved active plan only — Cold Wave
                proposal{' '}
                <span className="font-mono">
                  {activePendingProposal.proposal_id}
                </span>{' '}
                is pending
              </p>
              <p>
                Downloaded CSV and JSON files contain only the currently
                approved active plan (v{plan.version} · {revisionLabel}). The
                unapproved Cold Wave proposal assignments and zone state
                changes are excluded until approved.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setActivePage('cold-wave')}
            className="inline-flex items-center gap-1.5 rounded-xl border border-amber-400 bg-white px-3.5 py-2 font-semibold text-amber-950 hover:bg-amber-100"
          >
            <Snowflake className="h-3.5 w-3.5" />
            Open Cold Wave Mode
          </button>
        </section>
      )}

      {hasStagedRsvp && (
        <section
          data-testid="export-pending-rsvp-notice"
          className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#D8B4BC] bg-[#F7ECEE] px-5 py-4 text-xs text-[#4F1321]"
        >
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[#6B1D2F]" />
            <div className="space-y-1">
              <p className="text-sm font-semibold">
                Staged RSVP changes (+{stagedAddCount} added, -
                {stagedCancelCount} cancelled, {stagedUpdateCount} updated) are
                not yet included in this export
              </p>
              <p>
                Active-plan exports exclude uncommitted RSVP additions,
                cancellations, and guest edits until RSVP reoptimization is run.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setActivePage('rsvp')}
            className="inline-flex items-center gap-1.5 rounded-xl border border-[#D8B4BC] bg-white px-3.5 py-2 font-semibold text-[#6B1D2F] hover:bg-[#FAF7F2]"
          >
            <GitCompareArrows className="h-3.5 w-3.5" />
            Open RSVP Reoptimization
          </button>
        </section>
      )}

      {visibleError && (
        <div
          data-testid="export-error-notice"
          role="alert"
          className="rounded-xl border border-red-300 bg-red-50 p-4 text-sm text-red-900"
        >
          {visibleError}
        </div>
      )}

      <div className="grid gap-6 md:grid-cols-2">
        <section className="rounded-2xl border border-[#E2D7C5] bg-white p-6 flex flex-col justify-between space-y-4">
          <div>
            <FileSpreadsheet className="h-8 w-8 text-[#6B1D2F]" />
            <h3 className="mt-3 font-serif text-xl font-bold text-[#241E1C]">
              Seating Plan CSV Export
            </h3>
            <p className="mt-1.5 text-sm text-[#635854]">
              Tabular roster generated by the backend exporter with plan
              version/revision, table assignment, physical zone ID/name and
              operational state, comfort &amp; group metadata, and rationale.
            </p>
          </div>
          <button
            type="button"
            disabled={isExportDisabled}
            onClick={() => void handleExport('csv')}
            className="inline-flex items-center justify-center gap-2 rounded-xl bg-[#6B1D2F] px-5 py-3 text-sm font-semibold text-white hover:bg-[#4F1321] disabled:cursor-not-allowed disabled:opacity-60"
          >
            <Download className="h-4 w-4" />
            {exportingFormat === 'csv'
              ? 'Generating CSV Export...'
              : 'Export & Download CSV'}
          </button>
        </section>

        <section className="rounded-2xl border border-[#E2D7C5] bg-white p-6 flex flex-col justify-between space-y-4">
          <div>
            <FileJson className="h-8 w-8 text-[#B68D40]" />
            <h3 className="mt-3 font-serif text-xl font-bold text-[#241E1C]">
              Seating Plan JSON Export
            </h3>
            <p className="mt-1.5 text-sm text-[#635854]">
              Complete structured snapshot including venue zones and
              operational states, active guests, table summaries, and
              independent validation report.
            </p>
          </div>
          <button
            type="button"
            disabled={isExportDisabled}
            onClick={() => void handleExport('json')}
            className="inline-flex items-center justify-center gap-2 rounded-xl border border-[#D8B4BC] bg-[#F7ECEE] px-5 py-3 text-sm font-semibold text-[#6B1D2F] hover:bg-[#efdce0] disabled:cursor-not-allowed disabled:opacity-60"
          >
            <Download className="h-4 w-4" />
            {exportingFormat === 'json'
              ? 'Generating JSON Export...'
              : 'Export & Download JSON'}
          </button>
        </section>
      </div>

      {/* Download Feedback & Export History */}
      {visibleHistory.length > 0 && (
        <section className="rounded-2xl border border-[#E2D7C5] bg-white p-6 space-y-3">
          <h3 className="font-serif text-lg font-bold text-[#241E1C]">
            Completed Exports
          </h3>
          <ul className="space-y-2.5">
            {visibleHistory.map((item, idx) => {
              const directUrl = item.presigned_url
                ? resolveBackendUrl(item.presigned_url)
                : apiClient.getStreamDownloadUrl(item.plan_id, item.s3_key)
              const requiresAuthStreamFetch =
                authEnabled && isBackendApiUrl(directUrl)
              const historyRevision =
                item.revision !== undefined ? `r${item.revision}` : 'r—'
              return (
                <li
                  key={`${item.s3_key}-${idx}`}
                  className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-4 flex flex-wrap items-center justify-between gap-3 text-xs"
                >
                  <div className="flex items-start gap-2.5">
                    <CheckCircle2 className="h-4 w-4 text-emerald-700 shrink-0 mt-0.5" />
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="font-bold text-emerald-950 uppercase">
                          {item.format} Export Ready · v{item.version} (
                          {item.byte_size.toLocaleString()} bytes)
                        </p>
                        <span
                          data-testid="export-history-revision"
                          className="rounded-full border border-emerald-300 bg-white px-2 py-0.5 font-mono text-[11px] font-semibold text-emerald-900"
                        >
                          {historyRevision}
                        </span>
                      </div>
                      <p className="mt-0.5 font-mono text-emerald-900 break-all">
                        {item.s3_bucket}/{item.s3_key}
                      </p>
                    </div>
                  </div>
                  <a
                    href={requiresAuthStreamFetch ? '#download-export' : directUrl}
                    download={buildExportFilename(item)}
                    onClick={(e) => {
                      if (!requiresAuthStreamFetch) return
                      e.preventDefault()
                      setErrorState(null)
                      void triggerDownload(item).catch((err) => {
                        const current = latestPlanRef.current
                        if (current && current.plan_id === item.plan_id) {
                          setErrorState({
                            planId: item.plan_id,
                            message:
                              err instanceof ApiError || err instanceof Error
                                ? err.message
                                : 'Export download failed',
                          })
                        }
                      })
                    }}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-300 bg-white px-3 py-1.5 font-semibold text-emerald-900 hover:bg-emerald-100"
                  >
                    Download Again
                    <ExternalLink className="h-3.5 w-3.5" />
                  </a>
                </li>
              )
            })}
          </ul>
        </section>
      )}
    </div>
  )
}
