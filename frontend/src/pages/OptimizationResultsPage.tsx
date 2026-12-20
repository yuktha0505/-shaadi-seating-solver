import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  ShieldAlert,
  Sparkles,
  XCircle,
} from 'lucide-react'
import { ValidationStatusBadge } from '../components/ZoneBadge'
import { useSeating } from '../context/SeatingContext'

export function OptimizationResultsPage() {
  const {
    venue,
    guests,
    plan,
    pendingColdWaveProposal,
    lastOptimizationResult,
    busyAction,
    generateSeatingPlan,
    setActivePage,
  } = useSeating()

  const activePendingProposal = plan
    ? (pendingColdWaveProposal ?? plan.pending_cold_wave_proposal ?? null)
    : null

  const report =
    lastOptimizationResult?.validation_report ?? plan?.validation_report ?? null
  const validationStatus =
    lastOptimizationResult?.validation_status ??
    plan?.validation_report.status ??
    null
  const solverStatus =
    lastOptimizationResult?.solver_status ?? (plan ? 'STORED_PLAN' : 'NOT_RUN')
  const solveDurationMs = lastOptimizationResult?.solve_duration_ms ?? 0
  const objectiveValue = lastOptimizationResult?.objective_value
  const totalAssignments =
    lastOptimizationResult?.plan?.assignments.length ??
    plan?.assignments.length ??
    0
  const diagnostics = lastOptimizationResult?.diagnostics ?? []
  const softViolations =
    lastOptimizationResult?.preference_violations ??
    report?.preference_violations ??
    []
  const hardViolations = report?.hard_violations ?? []

  if (!venue) {
    return (
      <div className="rounded-2xl border border-[#E2D7C5] bg-white p-8 text-center">
        <p className="font-serif text-xl font-bold text-[#241E1C]">
          No Event Loaded
        </p>
        <p className="mt-2 text-sm text-[#635854]">
          Load an event from the Organizer Dashboard before running the CP-SAT
          optimizer.
        </p>
        <button
          type="button"
          onClick={() => setActivePage('dashboard')}
          className="mt-5 rounded-xl bg-[#6B1D2F] px-4 py-2.5 text-sm font-semibold text-white hover:bg-[#4F1321]"
        >
          Go to Dashboard
        </button>
      </div>
    )
  }

  if (!report || !validationStatus) {
    return (
      <div className="rounded-2xl border border-[#E2D7C5] bg-white p-8 text-center space-y-4">
        <p className="font-serif text-xl font-bold text-[#241E1C]">
          Optimization Has Not Been Run Yet
        </p>
        <p className="text-sm text-[#635854]">
          Run the CP-SAT solver on {venue.name} ({guests.length} guests) to
          inspect constraint validation, solve duration, and preference trade-offs.
        </p>
        <button
          type="button"
          disabled={busyAction !== null || guests.length === 0}
          onClick={() => void generateSeatingPlan()}
          className="inline-flex items-center gap-2 rounded-xl bg-[#6B1D2F] px-5 py-2.5 text-sm font-semibold text-white hover:bg-[#4F1321] disabled:opacity-60"
        >
          <Sparkles className="h-4 w-4" />
          Generate &amp; Validate Seating Plan
        </button>
      </div>
    )
  }

  const isFailure =
    validationStatus === 'INFEASIBLE' ||
    validationStatus === 'SOLVER_TIMEOUT_OR_UNKNOWN' ||
    validationStatus === 'INVALID_HARD_CONSTRAINTS' ||
    !report.is_hard_valid

  return (
    <div className="space-y-6">
      {/* Prominent Hard-Constraint Validity Hero */}
      <section
        className={`rounded-2xl border p-6 shadow-xs ${
          isFailure
            ? 'border-red-300 bg-red-50'
            : validationStatus === 'VALID'
              ? 'border-emerald-300 bg-emerald-50/80'
              : 'border-amber-300 bg-amber-50/80'
        }`}
      >
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
          <div className="flex items-start gap-3">
            {isFailure ? (
              <XCircle className="h-7 w-7 text-red-700 shrink-0 mt-0.5" />
            ) : validationStatus === 'VALID' ? (
              <CheckCircle2 className="h-7 w-7 text-emerald-700 shrink-0 mt-0.5" />
            ) : (
              <AlertTriangle className="h-7 w-7 text-amber-700 shrink-0 mt-0.5" />
            )}
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="font-serif text-2xl font-bold text-[#241E1C]">
                  {isFailure
                    ? 'Seating Requirements Could Not Be Satisfied'
                    : 'All Hard Constraints Independently Verified'}
                </h2>
                <ValidationStatusBadge status={validationStatus} />
              </div>
              <p className="mt-1.5 text-sm text-[#241E1C]/85">
                {isFailure
                  ? validationStatus === 'SOLVER_TIMEOUT_OR_UNKNOWN'
                    ? 'The CP-SAT solver reached its time limit or returned UNKNOWN without a verified feasible plan.'
                    : 'No valid seating arrangement satisfies physical capacities, wheelchair accessibility, and guest incompatibility rules.'
                  : validationStatus === 'VALID_WITH_SOFT_VIOLATIONS'
                    ? `100% of hard constraints passed across ${totalAssignments} guests. ${report.soft_violation_count} soft preference trade-off(s) were made to satisfy physical constraints.`
                    : `100% of hard constraints and soft preferences were satisfied across ${totalAssignments} guests.`}
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={busyAction !== null || activePendingProposal !== null}
            onClick={() => void generateSeatingPlan()}
            className="inline-flex items-center gap-2 rounded-xl bg-[#6B1D2F] px-4 py-2.5 text-sm font-semibold text-white hover:bg-[#4F1321] disabled:opacity-60 disabled:cursor-not-allowed shrink-0 self-start lg:self-auto"
          >
            <Sparkles className="h-4 w-4" />
            Re-run Optimizer
          </button>
        </div>
        {activePendingProposal && plan && (
          <div
            data-testid="results-pending-cold-wave-notice"
            className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-xs text-amber-950"
          >
            <span>
              Re-running the optimizer is locked while Cold Wave proposal{' '}
              <span className="font-mono font-semibold">
                {activePendingProposal.proposal_id}
              </span>{' '}
              is pending on plan{' '}
              <span className="font-mono font-semibold">{plan.plan_id}</span>.
              Approve or reject it before generating a new plan.
            </span>
            <button
              type="button"
              onClick={() => setActivePage('cold-wave')}
              className="rounded-lg border border-amber-400 bg-white px-3 py-1.5 font-semibold text-amber-950 hover:bg-amber-100"
            >
              Open Cold Wave Mode
            </button>
          </div>
        )}
      </section>

      {/* Solver & Validation Metrics */}
      <section className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
        <div className="rounded-2xl border border-[#E2D7C5] bg-white p-4">
          <p className="text-xs font-semibold uppercase tracking-wide text-[#635854]">
            Solver Status
          </p>
          <p className="mt-1.5 font-mono text-base font-bold text-[#241E1C]">
            {solverStatus}
          </p>
        </div>

        <div className="rounded-2xl border border-[#E2D7C5] bg-white p-4">
          <p className="text-xs font-semibold uppercase tracking-wide text-[#635854]">
            Independent Validator
          </p>
          <p className="mt-1.5 text-base font-bold text-[#241E1C]">
            {report.is_hard_valid ? 'PASSED' : 'FAILED'}
          </p>
        </div>

        <div className="rounded-2xl border border-[#E2D7C5] bg-white p-4">
          <p className="text-xs font-semibold uppercase tracking-wide text-[#635854] flex items-center gap-1">
            <Clock className="h-3.5 w-3.5" />
            Solve Duration
          </p>
          <p className="mt-1.5 text-xl font-bold tabular-nums text-[#241E1C]">
            {solveDurationMs} ms
          </p>
        </div>

        <div className="rounded-2xl border border-[#E2D7C5] bg-white p-4">
          <p className="text-xs font-semibold uppercase tracking-wide text-[#635854]">
            Total Assignments
          </p>
          <p className="mt-1.5 text-xl font-bold tabular-nums text-[#241E1C]">
            {totalAssignments}
          </p>
        </div>

        <div className="rounded-2xl border border-[#E2D7C5] bg-white p-4">
          <p className="text-xs font-semibold uppercase tracking-wide text-[#635854]">
            Hard Violations
          </p>
          <p
            className={`mt-1.5 text-xl font-bold tabular-nums ${
              report.hard_violation_count === 0
                ? 'text-emerald-700'
                : 'text-red-700'
            }`}
          >
            {report.hard_violation_count}
          </p>
        </div>

        <div className="rounded-2xl border border-[#E2D7C5] bg-white p-4">
          <p className="text-xs font-semibold uppercase tracking-wide text-[#635854]">
            Objective Value
          </p>
          <p className="mt-1.5 text-xl font-bold tabular-nums text-[#241E1C]">
            {objectiveValue !== null && objectiveValue !== undefined
              ? objectiveValue
              : '—'}
          </p>
        </div>
      </section>

      {/* Diagnostics */}
      {diagnostics.length > 0 && (
        <section className="rounded-2xl border border-[#E2D7C5] bg-white p-5 space-y-2">
          <h3 className="font-serif text-lg font-bold text-[#241E1C] flex items-center gap-2">
            <ShieldAlert className="h-5 w-5 text-[#6B1D2F]" />
            Solver Diagnostics
          </h3>
          <ul className="space-y-1.5 text-sm text-[#241E1C]">
            {diagnostics.map((d, i) => (
              <li
                key={i}
                className="rounded-xl border border-[#E2D7C5] bg-[#FAF7F2] px-3.5 py-2"
              >
                {d}
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* Hard Constraint Violations */}
      {hardViolations.length > 0 && (
        <section className="rounded-2xl border border-red-300 bg-white p-5 space-y-3">
          <h3 className="font-serif text-lg font-bold text-red-900">
            Hard Constraint Violations ({hardViolations.length})
          </h3>
          <div className="space-y-2">
            {hardViolations.map((hv, idx) => (
              <div
                key={idx}
                className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-950"
              >
                <span className="font-mono text-xs font-bold uppercase mr-2">
                  [{hv.code}]
                </span>
                {hv.message}
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Soft Preference Violations */}
      <section className="rounded-2xl border border-[#E2D7C5] bg-white p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="font-serif text-lg font-bold text-[#241E1C]">
              Soft Preference Trade-offs ({softViolations.length})
            </h3>
            <p className="text-xs text-[#635854]">
              Soft preferences are weighted penalties never permitted to override
              capacity, wheelchair, or incompatibility constraints.
            </p>
          </div>
        </div>

        {softViolations.length === 0 ? (
          <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-4 text-sm text-emerald-900">
            Zero soft-preference violations — every elderly warm-seating, family
            cohesion, quiet-zone, and VIP preference was satisfied.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="bg-[#FAF7F2] text-xs font-semibold uppercase tracking-wide text-[#635854] border-b border-[#E2D7C5]">
                <tr>
                  <th className="px-4 py-2.5">Rule Code</th>
                  <th className="px-4 py-2.5">Explanation</th>
                  <th className="px-4 py-2.5">Guests</th>
                  <th className="px-4 py-2.5">Table</th>
                  <th className="px-4 py-2.5 text-right">Penalty Weight</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E2D7C5]/70">
                {softViolations.map((sv, idx) => (
                  <tr key={idx}>
                    <td className="px-4 py-3 font-mono text-xs font-semibold text-[#6B1D2F]">
                      {sv.code}
                    </td>
                    <td className="px-4 py-3 text-xs text-[#241E1C]">
                      {sv.message}
                    </td>
                    <td className="px-4 py-3 font-mono text-xs text-[#635854]">
                      {sv.guest_ids.join(', ') || '—'}
                    </td>
                    <td className="px-4 py-3 font-mono text-xs text-[#635854]">
                      {sv.table_id ?? '—'}
                    </td>
                    <td className="px-4 py-3 text-right font-mono text-xs font-bold tabular-nums">
                      {sv.penalty_weight}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  )
}
