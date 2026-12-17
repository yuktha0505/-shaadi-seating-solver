import {
  CheckCircle2,
  Download,
  ExternalLink,
  FileJson,
  FileSpreadsheet,
} from 'lucide-react'
import { useState } from 'react'
import { apiClient, ApiError, resolveBackendUrl } from '../api/client'
import { ValidationStatusBadge } from '../components/ZoneBadge'
import { useSeating } from '../context/SeatingContext'
import type { PlanExportResponse } from '../types/api'

export function ExportPage() {
  const { plan, setActivePage } = useSeating()
  const [exportingFormat, setExportingFormat] = useState<'csv' | 'json' | null>(
    null,
  )
  const [error, setError] = useState<string | null>(null)
  const [exportsHistory, setExportsHistory] = useState<PlanExportResponse[]>([])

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

  const triggerDownload = async (res: PlanExportResponse) => {
    const downloadUrl = res.presigned_url
      ? resolveBackendUrl(res.presigned_url)
      : apiClient.getStreamDownloadUrl(res.plan_id, res.s3_key)

    const response = await fetch(downloadUrl)
    if (!response.ok) {
      throw new Error(`Download failed with HTTP ${response.status}`)
    }
    const blob = await response.blob()
    const objectUrl = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = objectUrl
    link.download = `${res.plan_id}-v${res.version}.${res.format}`
    document.body.appendChild(link)
    link.click()
    link.remove()
    URL.revokeObjectURL(objectUrl)
  }

  const handleExport = async (format: 'csv' | 'json') => {
    setExportingFormat(format)
    setError(null)
    try {
      const res = await apiClient.exportPlan(plan.plan_id, {
        format,
        include_presigned_url: true,
      })
      await triggerDownload(res)
      setExportsHistory((prev) => [res, ...prev])
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : err instanceof Error
            ? err.message
            : 'Export failed',
      )
    } finally {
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
          <p className="mt-1 text-sm text-[#635854]">
            Plan <span className="font-mono font-semibold">{plan.plan_id}</span>{' '}
            · Version v{plan.version} · {plan.assignments.length} guest
            assignments
          </p>
        </div>
        <ValidationStatusBadge status={plan.validation_report.status} />
      </section>

      {error && (
        <div className="rounded-xl border border-red-300 bg-red-50 p-4 text-sm text-red-900">
          {error}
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
              Tabular roster for venue coordinators, check-in desks, and usher
              tablets with guest ID, table assignment, zone, and rationale.
            </p>
          </div>
          <button
            type="button"
            disabled={exportingFormat !== null}
            onClick={() => void handleExport('csv')}
            className="inline-flex items-center justify-center gap-2 rounded-xl bg-[#6B1D2F] px-5 py-3 text-sm font-semibold text-white hover:bg-[#4F1321] disabled:opacity-60"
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
              Complete structured snapshot including venue metadata, active
              guests, table summaries, and independent validation report.
            </p>
          </div>
          <button
            type="button"
            disabled={exportingFormat !== null}
            onClick={() => void handleExport('json')}
            className="inline-flex items-center justify-center gap-2 rounded-xl border border-[#D8B4BC] bg-[#F7ECEE] px-5 py-3 text-sm font-semibold text-[#6B1D2F] hover:bg-[#efdce0] disabled:opacity-60"
          >
            <Download className="h-4 w-4" />
            {exportingFormat === 'json'
              ? 'Generating JSON Export...'
              : 'Export & Download JSON'}
          </button>
        </section>
      </div>

      {/* Download Feedback & Export History */}
      {exportsHistory.length > 0 && (
        <section className="rounded-2xl border border-[#E2D7C5] bg-white p-6 space-y-3">
          <h3 className="font-serif text-lg font-bold text-[#241E1C]">
            Completed Exports
          </h3>
          <ul className="space-y-2.5">
            {exportsHistory.map((item, idx) => {
              const directUrl = item.presigned_url
                ? resolveBackendUrl(item.presigned_url)
                : apiClient.getStreamDownloadUrl(item.plan_id, item.s3_key)
              return (
                <li
                  key={`${item.s3_key}-${idx}`}
                  className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-4 flex flex-wrap items-center justify-between gap-3 text-xs"
                >
                  <div className="flex items-start gap-2.5">
                    <CheckCircle2 className="h-4 w-4 text-emerald-700 shrink-0 mt-0.5" />
                    <div>
                      <p className="font-bold text-emerald-950 uppercase">
                        {item.format} Export Ready · v{item.version} (
                        {item.byte_size.toLocaleString()} bytes)
                      </p>
                      <p className="mt-0.5 font-mono text-emerald-900 break-all">
                        {item.s3_bucket}/{item.s3_key}
                      </p>
                    </div>
                  </div>
                  <a
                    href={directUrl}
                    download={`${item.plan_id}-v${item.version}.${item.format}`}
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
