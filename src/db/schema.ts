import type Database from 'better-sqlite3';

export const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS nonprofits (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS staff_identities (
  id TEXT PRIMARY KEY,
  nonprofit_id TEXT NOT NULL REFERENCES nonprofits(id) ON DELETE RESTRICT,
  display_name TEXT NOT NULL,
  email TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('case_worker', 'program_manager', 'finance_staff')),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1))
);

CREATE TABLE IF NOT EXISTS participants (
  id TEXT PRIMARY KEY,
  nonprofit_id TEXT NOT NULL REFERENCES nonprofits(id) ON DELETE RESTRICT,
  full_name TEXT NOT NULL,
  case_reference TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('active', 'inactive')),
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS funds (
  id TEXT PRIMARY KEY,
  nonprofit_id TEXT NOT NULL REFERENCES nonprofits(id) ON DELETE RESTRICT,
  name TEXT NOT NULL,
  fiscal_year INTEGER NOT NULL,
  allocated_cents INTEGER NOT NULL CHECK (allocated_cents >= 0),
  committed_cents INTEGER NOT NULL DEFAULT 0 CHECK (committed_cents >= 0),
  paid_cents INTEGER NOT NULL DEFAULT 0 CHECK (paid_cents >= 0),
  created_at TEXT NOT NULL,
  CHECK (committed_cents + paid_cents <= allocated_cents)
);

CREATE TABLE IF NOT EXISTS assistance_requests (
  id TEXT PRIMARY KEY,
  nonprofit_id TEXT NOT NULL REFERENCES nonprofits(id) ON DELETE RESTRICT,
  participant_id TEXT NOT NULL REFERENCES participants(id) ON DELETE RESTRICT,
  fund_id TEXT NOT NULL REFERENCES funds(id) ON DELETE RESTRICT,
  created_by_staff_id TEXT NOT NULL REFERENCES staff_identities(id) ON DELETE RESTRICT,
  purpose TEXT NOT NULL CHECK (length(trim(purpose)) > 0 AND length(purpose) <= 500),
  category TEXT NOT NULL CHECK (category IN ('rent', 'utilities', 'transportation', 'food', 'medical', 'other')),
  amount_cents INTEGER NOT NULL CHECK (amount_cents > 0 AND amount_cents <= 100000000),
  status TEXT NOT NULL CHECK (status IN ('Pending', 'Approved', 'Rejected', 'Paid')),
  client_request_id TEXT NULL,
  request_payload_hash TEXT NULL,
  decision_by_staff_id TEXT NULL REFERENCES staff_identities(id) ON DELETE RESTRICT,
  decision_reason TEXT NULL,
  decided_at TEXT NULL,
  paid_by_staff_id TEXT NULL REFERENCES staff_identities(id) ON DELETE RESTRICT,
  payment_reference TEXT NULL,
  paid_at TEXT NULL,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (nonprofit_id, created_by_staff_id, client_request_id)
);

CREATE TABLE IF NOT EXISTS audit_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nonprofit_id TEXT NOT NULL REFERENCES nonprofits(id) ON DELETE RESTRICT,
  request_id TEXT NULL REFERENCES assistance_requests(id) ON DELETE RESTRICT,
  fund_id TEXT NULL REFERENCES funds(id) ON DELETE RESTRICT,
  actor_staff_id TEXT NOT NULL REFERENCES staff_identities(id) ON DELETE RESTRICT,
  actor_role TEXT NOT NULL,
  action TEXT NOT NULL,
  amount_cents INTEGER NULL,
  details_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_staff_nonprofit ON staff_identities(nonprofit_id);
CREATE INDEX IF NOT EXISTS idx_participants_nonprofit ON participants(nonprofit_id);
CREATE INDEX IF NOT EXISTS idx_funds_nonprofit ON funds(nonprofit_id);
CREATE INDEX IF NOT EXISTS idx_requests_nonprofit_status ON assistance_requests(nonprofit_id, status);
CREATE INDEX IF NOT EXISTS idx_requests_fund ON assistance_requests(fund_id);
CREATE INDEX IF NOT EXISTS idx_requests_participant ON assistance_requests(participant_id);
CREATE INDEX IF NOT EXISTS idx_audit_nonprofit ON audit_events(nonprofit_id, created_at);
`;

export function initializeSchema(db: Database.Database): void {
  db.exec(SCHEMA_SQL);
}
