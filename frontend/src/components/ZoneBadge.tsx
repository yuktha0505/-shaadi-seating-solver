import {
  Accessibility,
  AlertTriangle,
  Ban,
  CheckCircle2,
  Crown,
  Flame,
  ShieldCheck,
  Thermometer,
  Wind,
  XCircle,
} from 'lucide-react'
import type {
  ValidationStatus,
  ZoneOperationalState,
  ZoneType,
} from '../types/api'
import { OPERATIONAL_STATE_META } from '../utils/physicalZones'

export const ZONE_META: Record<
  ZoneType,
  {
    label: string
    shortLabel: string
    description: string
    badgeClass: string
    cardAccentClass: string
  }
> = {
  warm_heated: {
    label: 'Warm & Heated',
    shortLabel: 'Warm / Heated',
    description: 'Patio heaters & enclosed warmth — ideal for elderly guests.',
    badgeClass:
      'bg-amber-50 text-amber-900 border border-amber-300',
    cardAccentClass: 'border-l-4 border-l-amber-600',
  },
  vip_stage: {
    label: 'VIP Stage',
    shortLabel: 'VIP Stage',
    description: 'Prime stage view & heated pavilion for close family & VIPs.',
    badgeClass:
      'bg-[#F7ECEE] text-[#6B1D2F] border border-[#D8B4BC]',
    cardAccentClass: 'border-l-4 border-l-[#6B1D2F]',
  },
  sheltered_neutral: {
    label: 'Sheltered Neutral',
    shortLabel: 'Sheltered Neutral',
    description: 'Covered tent seating sheltered from night wind.',
    badgeClass:
      'bg-stone-100 text-stone-800 border border-stone-300',
    cardAccentClass: 'border-l-4 border-l-stone-500',
  },
  cold_draught: {
    label: 'Cold / Draught',
    shortLabel: 'Cold / Draught',
    description: 'Open lawn / entrance corridor exposed to winter breeze.',
    badgeClass:
      'bg-sky-50 text-sky-900 border border-sky-300',
    cardAccentClass: 'border-l-4 border-l-sky-600',
  },
}

export function ZoneBadge({ zone }: { zone: ZoneType }) {
  const meta = ZONE_META[zone]
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-medium ${meta.badgeClass}`}
    >
      {zone === 'warm_heated' && <Flame className="h-3 w-3 text-amber-700" />}
      {zone === 'vip_stage' && <Crown className="h-3 w-3 text-[#6B1D2F]" />}
      {zone === 'sheltered_neutral' && (
        <ShieldCheck className="h-3 w-3 text-stone-600" />
      )}
      {zone === 'cold_draught' && <Wind className="h-3 w-3 text-sky-700" />}
      {meta.shortLabel}
    </span>
  )
}

export function OperationalStateBadge({
  state,
  compact = false,
}: {
  state: ZoneOperationalState
  compact?: boolean
}) {
  const meta = OPERATIONAL_STATE_META[state]
  return (
    <span
      title={meta.description}
      className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-semibold ${meta.badgeClass}`}
    >
      {state === 'NORMAL' && (
        <CheckCircle2 className="h-3 w-3 text-emerald-700" />
      )}
      {state === 'REDUCED_HEATING' && (
        <Thermometer className="h-3 w-3 text-amber-700" />
      )}
      {state === 'HEATER_FAILURE' && (
        <AlertTriangle className="h-3 w-3 text-orange-700" />
      )}
      {state === 'UNAVAILABLE' && <Ban className="h-3 w-3 text-red-700" />}
      {compact ? meta.shortLabel : meta.label}
    </span>
  )
}

export function ValidationStatusBadge({
  status,
  compact = false,
}: {
  status: ValidationStatus | 'DRAFT'
  compact?: boolean
}) {
  if (status === 'DRAFT') {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full border border-stone-300 bg-stone-100 px-2.5 py-0.5 text-xs font-medium text-stone-700">
        Draft (Unsaved)
      </span>
    )
  }

  if (status === 'VALID') {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-300 bg-emerald-50 px-2.5 py-0.5 text-xs font-semibold text-emerald-900">
        <CheckCircle2 className="h-3.5 w-3.5 text-emerald-700" />
        {compact ? 'Valid' : 'VALID (All Constraints Met)'}
      </span>
    )
  }

  if (status === 'VALID_WITH_SOFT_VIOLATIONS') {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-300 bg-amber-50 px-2.5 py-0.5 text-xs font-semibold text-amber-900">
        <AlertTriangle className="h-3.5 w-3.5 text-amber-700" />
        {compact ? 'Valid (Soft Trade-offs)' : 'VALID WITH SOFT VIOLATIONS'}
      </span>
    )
  }

  return (
    <span className="inline-flex items-center gap-1.5 rounded-full border border-red-300 bg-red-50 px-2.5 py-0.5 text-xs font-semibold text-red-900">
      <XCircle className="h-3.5 w-3.5 text-red-700" />
      {status}
    </span>
  )
}

export function AccessibilityChip({ slots }: { slots?: number }) {
  return (
    <span className="inline-flex items-center gap-1 rounded-full border border-teal-300 bg-teal-50 px-2 py-0.5 text-xs font-medium text-teal-900">
      <Accessibility className="h-3 w-3 text-teal-700" />
      {slots !== undefined ? `Wheelchair (${slots})` : 'Wheelchair'}
    </span>
  )
}
