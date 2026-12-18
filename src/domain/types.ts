export type StaffRole = 'case_worker' | 'program_manager' | 'finance_staff';

export type RequestStatus = 'Pending' | 'Approved' | 'Rejected' | 'Paid';

export type RequestCategory =
  | 'rent'
  | 'utilities'
  | 'transportation'
  | 'food'
  | 'medical'
  | 'other';

export type ParticipantStatus = 'active' | 'inactive';

export interface Nonprofit {
  id: string;
  name: string;
  created_at: string;
}

export interface StaffIdentity {
  id: string;
  nonprofit_id: string;
  display_name: string;
  email: string;
  role: StaffRole;
  active: boolean;
}

export interface CallerContext {
  staffId: string;
  nonprofitId: string;
  nonprofitName: string;
  displayName: string;
  email: string;
  role: StaffRole;
}

export interface Participant {
  id: string;
  nonprofit_id: string;
  full_name: string;
  case_reference: string;
  status: ParticipantStatus;
  created_at: string;
}

export interface Fund {
  id: string;
  nonprofit_id: string;
  name: string;
  fiscal_year: number;
  allocated_cents: number;
  committed_cents: number;
  paid_cents: number;
  created_at: string;
}

export interface FundView extends Fund {
  available_cents: number;
  formatted: {
    allocated_usd: string;
    committed_usd: string;
    paid_usd: string;
    available_usd: string;
  };
}

export interface AssistanceRequest {
  id: string;
  nonprofit_id: string;
  participant_id: string;
  fund_id: string;
  created_by_staff_id: string;
  purpose: string;
  category: RequestCategory;
  amount_cents: number;
  status: RequestStatus;
  client_request_id: string | null;
  decision_by_staff_id: string | null;
  decision_reason: string | null;
  decided_at: string | null;
  paid_by_staff_id: string | null;
  payment_reference: string | null;
  paid_at: string | null;
  version: number;
  created_at: string;
  updated_at: string;
}

export interface AssistanceRequestView extends AssistanceRequest {
  amount_usd: string;
  participant_name?: string;
  fund_name?: string;
}

export interface FundingSummary {
  nonprofit_id: string;
  nonprofit_name: string;
  totals: {
    allocated_cents: number;
    committed_cents: number;
    paid_cents: number;
    available_cents: number;
    formatted: {
      allocated_usd: string;
      committed_usd: string;
      paid_usd: string;
      available_usd: string;
    };
  };
  request_counts: {
    Pending: number;
    Approved: number;
    Rejected: number;
    Paid: number;
    total: number;
  };
  funds: FundView[];
}

export interface AuditEvent {
  id: number;
  nonprofit_id: string;
  request_id: string | null;
  fund_id: string | null;
  actor_staff_id: string;
  actor_role: StaffRole;
  action: string;
  amount_cents: number | null;
  details_json: string;
  created_at: string;
}
