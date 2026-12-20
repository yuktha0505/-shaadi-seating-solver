export type ZoneType =
  | 'warm_heated'
  | 'sheltered_neutral'
  | 'cold_draught'
  | 'vip_stage'

export type ZoneOperationalState =
  | 'NORMAL'
  | 'REDUCED_HEATING'
  | 'HEATER_FAILURE'
  | 'UNAVAILABLE'

export type ComfortRequirement =
  | 'REQUIRES_WARM'
  | 'COLD_SENSITIVE'
  | 'PREFERS_SHELTERED'
  | 'STANDARD'

export interface VenueZone {
  zone_id: string
  name: string
  thermal_classification: ZoneType
  operational_state: ZoneOperationalState
}

export type ValidationStatus =
  | 'VALID'
  | 'VALID_WITH_SOFT_VIOLATIONS'
  | 'INVALID_HARD_CONSTRAINTS'
  | 'INFEASIBLE'
  | 'SOLVER_TIMEOUT_OR_UNKNOWN'

export interface HealthResponse {
  status: string
  app_name: string
  version: string
  ortools_version: string
  storage_backend: string
}

export interface SeatingPreference {
  preferred_zones: ZoneType[]
  prefer_warm_seating: boolean
  prefer_quiet_zone: boolean
  prefer_with_family: boolean
  pinned_table_id?: string | null
}

export interface Guest {
  guest_id: string
  name: string
  elderly: boolean
  wheelchair_required: boolean
  family_group_id?: string | null
  companion_group_id?: string | null
  comfort_requirement?: ComfortRequirement
  incompatible_guest_ids: string[]
  vip: boolean
  preferences: SeatingPreference
}

export interface Table {
  table_id: string
  label?: string | null
  capacity: number
  zone: ZoneType
  zone_id?: string | null
  wheelchair_accessible: boolean
  max_wheelchairs?: number | null
  has_heating_shelter: boolean
  draught_exposed: boolean
}

export interface Venue {
  venue_id: string
  name: string
  zones?: VenueZone[]
  tables: Table[]
  default_max_wheelchairs_per_accessible_table: number
  notes?: string | null
}

export interface SeatingAssignment {
  guest_id: string
  guest_name: string
  table_id: string
  table_label?: string | null
  zone: ZoneType
  rationale: string[]
}

export interface TableSummary {
  table_id: string
  label?: string | null
  zone: ZoneType
  capacity: number
  assigned_count: number
  wheelchair_count: number
  max_wheelchairs: number
  elderly_count: number
  vip_count: number
  guest_ids: string[]
}

export interface HardViolation {
  code: string
  message: string
  guest_ids: string[]
  table_id?: string | null
}

export interface PreferenceViolation {
  code: string
  message: string
  penalty_weight: number
  guest_ids: string[]
  table_id?: string | null
}

export interface PlanValidationReport {
  status: ValidationStatus
  is_hard_valid: boolean
  hard_violation_count: number
  soft_violation_count: number
  hard_violations: HardViolation[]
  preference_violations: PreferenceViolation[]
  total_guests_checked: number
  total_tables_used: number
}

export interface SeatingPlan {
  venue_id: string
  assignments: SeatingAssignment[]
  table_summaries: TableSummary[]
}

export interface OptimizationResult {
  venue_id: string
  solver_status: string
  validation_status: ValidationStatus
  objective_value?: number | null
  solve_duration_ms: number
  plan?: SeatingPlan | null
  validation_report?: PlanValidationReport | null
  preference_violations: PreferenceViolation[]
  diagnostics: string[]
}

export interface VenueMetrics {
  venue_id: string
  table_count: number
  total_capacity: number
  accessible_table_count: number
  accessible_wheelchair_slots: number
  warm_sheltered_seats: number
  cold_draught_seats: number
  vip_stage_seats: number
}

export interface VenueValidateResponse {
  valid: boolean
  metrics: VenueMetrics
  warnings: string[]
  errors: string[]
}

export interface SampleEventResponse {
  venue: Venue
  guests: Guest[]
  time_limit_seconds: number
  num_workers: number
}

export interface GuestPreferenceUpdate {
  guest_id: string
  name?: string
  elderly?: boolean
  wheelchair_required?: boolean
  family_group_id?: string | null
  companion_group_id?: string | null
  comfort_requirement?: ComfortRequirement
  incompatible_guest_ids?: string[]
  vip?: boolean
  preferences?: SeatingPreference
}

export interface RsvpChangeRequest {
  add_guests: Guest[]
  cancel_guest_ids: string[]
  update_guests: GuestPreferenceUpdate[]
}

export interface ReoptimizePlanRequest {
  rsvp_changes?: RsvpChangeRequest
  minimize_movement?: boolean
  expected_revision?: number
  time_limit_seconds?: number
  num_workers?: number
}

export interface PinOverrideRecord {
  guest_id: string
  guest_name: string
  pinned_table_id: string
  assigned_table_id: string
  reason: string
}

export interface UnprotectedGuestRecord {
  guest_id: string
  guest_name: string
  comfort_requirement: ComfortRequirement
  assigned_table_id: string
  assigned_zone_id: string
  thermal_classification: ZoneType
  zone_operational_state: ZoneOperationalState
}

export interface ColdWaveProposal {
  proposal_id: string
  plan_id: string
  base_version: number
  base_revision: number
  target_zone_id: string
  target_operational_state: ZoneOperationalState
  previous_zones: VenueZone[]
  proposed_zones: VenueZone[]
  allow_pin_override: boolean
  proposed_assignments: SeatingAssignment[]
  proposed_table_summaries: TableSummary[]
  proposed_validation_report: PlanValidationReport
  solver_status: string
  is_optimal_proven: boolean
  stage_statuses: Record<string, string>
  unprotected_count: number
  requires_warm_unprotected_count: number
  cold_sensitive_unprotected_count: number
  pin_override_count: number
  weighted_movement_cost?: number | null
  comfort_objective_value?: number | null
  solve_duration_ms: number
  unprotected_guests: UnprotectedGuestRecord[]
  overridden_pins: PinOverrideRecord[]
  diagnostics: string[]
  created_at: string
}

export interface ColdWaveProposeRequest {
  zone_id: string
  operational_state: ZoneOperationalState
  expected_revision?: number
  allow_pin_override?: boolean
  time_limit_seconds?: number
  num_workers?: number
}

export interface ColdWaveProposalResponse {
  plan_id: string
  proposal_created: boolean
  current_version: number
  current_revision: number
  solver_status: string
  validation_status: ValidationStatus
  is_optimal_proven: boolean
  stage_statuses: Record<string, string>
  proposal?: ColdWaveProposal | null
  diagnostics: string[]
}

export interface ColdWaveDecisionRequest {
  proposal_id: string
  expected_version?: number
  expected_revision?: number
}

export interface StoredSeatingPlan {
  plan_id: string
  owner_id?: string | null
  version: number
  revision?: number
  venue: Venue
  active_guests: Guest[]
  assignments: SeatingAssignment[]
  table_summaries: TableSummary[]
  validation_report: PlanValidationReport
  pending_rsvp_changes?: RsvpChangeRequest | null
  pending_cold_wave_proposal?: ColdWaveProposal | null
  created_at: string
  updated_at: string
}

export interface RsvpStageResponse {
  plan_id: string
  current_version: number
  current_revision?: number
  staged_changes: RsvpChangeRequest
  projected_active_guests: number
  added_count: number
  cancelled_count: number
  updated_count: number
}

export interface GuestMovementRecord {
  guest_id: string
  guest_name: string
  previous_table_id?: string | null
  new_table_id?: string | null
  is_newly_added: boolean
  is_cancelled: boolean
  moved: boolean
  reason: string
}

export interface MovementReport {
  active_guests_before: number
  active_guests_after: number
  added_count: number
  cancelled_count: number
  updated_count: number
  existing_guests_moved: number
  tables_affected_count: number
  affected_table_ids: string[]
  guest_movements: GuestMovementRecord[]
}

export interface ReoptimizationResult {
  plan_id: string
  previous_version: number
  new_version: number
  solver_status: string
  validation_status: ValidationStatus
  objective_value?: number | null
  solve_duration_ms: number
  plan?: StoredSeatingPlan | null
  movement_report?: MovementReport | null
  validation_report?: PlanValidationReport | null
  preference_violations: PreferenceViolation[]
  diagnostics: string[]
  previous_plan_preserved: boolean
}

export interface CsvUploadResponse {
  s3_bucket: string
  s3_key: string
  row_count: number
  guests: Guest[]
  warnings: string[]
}

export interface CsvImportResponse {
  valid: boolean
  guest_count: number
  guests: Guest[]
  warnings: string[]
  errors: string[]
}

export interface PlanExportResponse {
  plan_id: string
  version: number
  revision?: number
  format: 'csv' | 'json'
  s3_bucket: string
  s3_key: string
  byte_size: number
  presigned_url?: string | null
  expires_in_seconds?: number | null
}
