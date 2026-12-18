import crypto from 'node:crypto';
import type Database from 'better-sqlite3';
import { requireRole } from './auth.js';
import { AppError } from './errors.js';
import { assertValidPositiveCents, computeAvailableCents, formatUsd } from './money.js';
import type {
  AssistanceRequest,
  AssistanceRequestView,
  CallerContext,
  Fund,
  FundingSummary,
  FundView,
  Participant,
  ParticipantStatus,
  RequestCategory,
  RequestStatus,
} from './types.js';

function escapeLikePattern(term: string): string {
  return term.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

function toFundView(fund: Fund): FundView {
  const available = computeAvailableCents(
    fund.allocated_cents,
    fund.committed_cents,
    fund.paid_cents
  );
  return {
    ...fund,
    available_cents: available,
    formatted: {
      allocated_usd: formatUsd(fund.allocated_cents),
      committed_usd: formatUsd(fund.committed_cents),
      paid_usd: formatUsd(fund.paid_cents),
      available_usd: formatUsd(available),
    },
  };
}

interface RequestJoinRow extends AssistanceRequest {
  participant_name: string;
  fund_name: string;
}

function toRequestView(row: RequestJoinRow): AssistanceRequestView {
  return {
    id: row.id,
    nonprofit_id: row.nonprofit_id,
    participant_id: row.participant_id,
    fund_id: row.fund_id,
    created_by_staff_id: row.created_by_staff_id,
    purpose: row.purpose,
    category: row.category,
    amount_cents: row.amount_cents,
    amount_usd: formatUsd(row.amount_cents),
    status: row.status,
    client_request_id: row.client_request_id,
    decision_by_staff_id: row.decision_by_staff_id,
    decision_reason: row.decision_reason,
    decided_at: row.decided_at,
    paid_by_staff_id: row.paid_by_staff_id,
    payment_reference: row.payment_reference,
    paid_at: row.paid_at,
    version: row.version,
    created_at: row.created_at,
    updated_at: row.updated_at,
    participant_name: row.participant_name,
    fund_name: row.fund_name,
  };
}

function fetchRequestViewById(
  db: Database.Database,
  requestId: string
): RequestJoinRow | undefined {
  return db
    .prepare(
      `
      SELECT r.*, p.full_name AS participant_name, f.name AS fund_name
      FROM assistance_requests r
      JOIN participants p ON p.id = r.participant_id
      JOIN funds f ON f.id = r.fund_id
      WHERE r.id = ?
      `
    )
    .get(requestId) as RequestJoinRow | undefined;
}

function insertAuditEvent(
  db: Database.Database,
  params: {
    nonprofitId: string;
    requestId: string | null;
    fundId: string | null;
    caller: CallerContext;
    action: string;
    amountCents: number | null;
    details: Record<string, unknown>;
    createdAt: string;
  }
): void {
  db.prepare(
    `
    INSERT INTO audit_events (
      nonprofit_id, request_id, fund_id, actor_staff_id, actor_role, action, amount_cents, details_json, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `
  ).run(
    params.nonprofitId,
    params.requestId,
    params.fundId,
    params.caller.staffId,
    params.caller.role,
    params.action,
    params.amountCents,
    JSON.stringify(params.details),
    params.createdAt
  );
}

function assertTenantOwnership(
  recordNonprofitId: string,
  callerNonprofitId: string,
  entityLabel: string
): void {
  if (recordNonprofitId !== callerNonprofitId) {
    throw new AppError(
      'FORBIDDEN',
      `Access denied: ${entityLabel} does not belong to your nonprofit.`
    );
  }
}

export function listParticipants(
  db: Database.Database,
  caller: CallerContext,
  filters?: { search?: string; status?: ParticipantStatus }
): Participant[] {
  const conditions: string[] = ['nonprofit_id = ?'];
  const params: unknown[] = [caller.nonprofitId];

  if (filters?.status) {
    conditions.push('status = ?');
    params.push(filters.status);
  }

  if (filters?.search && filters.search.trim().length > 0) {
    const escaped = `%${escapeLikePattern(filters.search.trim().toLowerCase())}%`;
    conditions.push("(LOWER(full_name) LIKE ? ESCAPE '\\' OR LOWER(case_reference) LIKE ? ESCAPE '\\')");
    params.push(escaped, escaped);
  }

  return db
    .prepare(
      `
      SELECT id, nonprofit_id, full_name, case_reference, status, created_at
      FROM participants
      WHERE ${conditions.join(' AND ')}
      ORDER BY id ASC
      `
    )
    .all(...params) as Participant[];
}

export function listFunds(db: Database.Database, caller: CallerContext): FundView[] {
  const rows = db
    .prepare(
      `
      SELECT id, nonprofit_id, name, fiscal_year, allocated_cents, committed_cents, paid_cents, created_at
      FROM funds
      WHERE nonprofit_id = ?
      ORDER BY id ASC
      `
    )
    .all(caller.nonprofitId) as Fund[];

  return rows.map(toFundView);
}

export function getFundingSummary(db: Database.Database, caller: CallerContext): FundingSummary {
  const funds = listFunds(db, caller);

  let allocatedCents = 0;
  let committedCents = 0;
  let paidCents = 0;
  for (const fund of funds) {
    allocatedCents += fund.allocated_cents;
    committedCents += fund.committed_cents;
    paidCents += fund.paid_cents;
  }
  const availableCents = computeAvailableCents(allocatedCents, committedCents, paidCents);

  const countRows = db
    .prepare(
      `
      SELECT status, COUNT(*) AS cnt
      FROM assistance_requests
      WHERE nonprofit_id = ?
      GROUP BY status
      `
    )
    .all(caller.nonprofitId) as Array<{ status: RequestStatus; cnt: number }>;

  const counts = {
    Pending: 0,
    Approved: 0,
    Rejected: 0,
    Paid: 0,
    total: 0,
  };
  for (const row of countRows) {
    counts[row.status] = row.cnt;
    counts.total += row.cnt;
  }

  return {
    nonprofit_id: caller.nonprofitId,
    nonprofit_name: caller.nonprofitName,
    totals: {
      allocated_cents: allocatedCents,
      committed_cents: committedCents,
      paid_cents: paidCents,
      available_cents: availableCents,
      formatted: {
        allocated_usd: formatUsd(allocatedCents),
        committed_usd: formatUsd(committedCents),
        paid_usd: formatUsd(paidCents),
        available_usd: formatUsd(availableCents),
      },
    },
    request_counts: counts,
    funds,
  };
}

export function listAssistanceRequests(
  db: Database.Database,
  caller: CallerContext,
  filters?: { status?: RequestStatus; participant_id?: string; fund_id?: string }
): AssistanceRequestView[] {
  if (filters?.participant_id) {
    const p = db
      .prepare('SELECT id, nonprofit_id FROM participants WHERE id = ?')
      .get(filters.participant_id) as { id: string; nonprofit_id: string } | undefined;
    if (p) {
      assertTenantOwnership(p.nonprofit_id, caller.nonprofitId, 'participant');
    }
  }

  if (filters?.fund_id) {
    const f = db
      .prepare('SELECT id, nonprofit_id FROM funds WHERE id = ?')
      .get(filters.fund_id) as { id: string; nonprofit_id: string } | undefined;
    if (f) {
      assertTenantOwnership(f.nonprofit_id, caller.nonprofitId, 'fund');
    }
  }

  const conditions: string[] = ['r.nonprofit_id = ?'];
  const params: unknown[] = [caller.nonprofitId];

  if (filters?.status) {
    conditions.push('r.status = ?');
    params.push(filters.status);
  }
  if (filters?.participant_id) {
    conditions.push('r.participant_id = ?');
    params.push(filters.participant_id);
  }
  if (filters?.fund_id) {
    conditions.push('r.fund_id = ?');
    params.push(filters.fund_id);
  }

  const rows = db
    .prepare(
      `
      SELECT r.*, p.full_name AS participant_name, f.name AS fund_name
      FROM assistance_requests r
      JOIN participants p ON p.id = r.participant_id
      JOIN funds f ON f.id = r.fund_id
      WHERE ${conditions.join(' AND ')}
      ORDER BY r.created_at DESC, r.id ASC
      `
    )
    .all(...params) as RequestJoinRow[];

  return rows.map(toRequestView);
}

export function getAssistanceRequest(
  db: Database.Database,
  caller: CallerContext,
  requestId: string
): AssistanceRequestView {
  const normalizedId = requestId.trim();
  if (!normalizedId) {
    throw new AppError('VALIDATION_ERROR', 'request_id is required.');
  }

  const row = fetchRequestViewById(db, normalizedId);
  if (!row) {
    throw new AppError('NOT_FOUND', `Assistance request '${normalizedId}' was not found.`);
  }

  assertTenantOwnership(row.nonprofit_id, caller.nonprofitId, 'assistance request');
  return toRequestView(row);
}

export interface CreateRequestInput {
  participant_id: string;
  fund_id: string;
  category: RequestCategory;
  purpose: string;
  amount_cents: number;
  client_request_id?: string;
}

const VALID_CATEGORIES = new Set<RequestCategory>([
  'rent',
  'utilities',
  'transportation',
  'food',
  'medical',
  'other',
]);

export function createAssistanceRequest(
  db: Database.Database,
  caller: CallerContext,
  input: CreateRequestInput
): { request: AssistanceRequestView; idempotent_replay: boolean } {
  requireRole(caller, ['case_worker'], 'create assistance requests');

  const participantId = input.participant_id.trim();
  const fundId = input.fund_id.trim();
  const purpose = input.purpose.trim();
  const clientRequestId = input.client_request_id?.trim() || null;

  if (!participantId) {
    throw new AppError('VALIDATION_ERROR', 'participant_id is required.');
  }
  if (!fundId) {
    throw new AppError('VALIDATION_ERROR', 'fund_id is required.');
  }
  if (!VALID_CATEGORIES.has(input.category)) {
    throw new AppError('VALIDATION_ERROR', `Invalid category '${String(input.category)}'.`);
  }
  if (purpose.length === 0 || purpose.length > 500) {
    throw new AppError('VALIDATION_ERROR', 'purpose must be between 1 and 500 characters.');
  }
  if (clientRequestId !== null && clientRequestId.length > 128) {
    throw new AppError('VALIDATION_ERROR', 'client_request_id cannot exceed 128 characters.');
  }

  const amountCents = assertValidPositiveCents(input.amount_cents, 'amount_cents');
  const payloadHash = crypto
    .createHash('sha256')
    .update(
      JSON.stringify({
        participant_id: participantId,
        fund_id: fundId,
        category: input.category,
        purpose,
        amount_cents: amountCents,
      })
    )
    .digest('hex');

  const runTx = db.transaction(() => {
    if (clientRequestId !== null) {
      const existing = db
        .prepare(
          `
          SELECT id, request_payload_hash
          FROM assistance_requests
          WHERE nonprofit_id = ? AND created_by_staff_id = ? AND client_request_id = ?
          `
        )
        .get(caller.nonprofitId, caller.staffId, clientRequestId) as
        | { id: string; request_payload_hash: string | null }
        | undefined;

      if (existing) {
        if (existing.request_payload_hash !== payloadHash) {
          throw new AppError(
            'IDEMPOTENCY_CONFLICT',
            `client_request_id '${clientRequestId}' was already used with different parameters.`
          );
        }
        const existingView = fetchRequestViewById(db, existing.id);
        if (!existingView) {
          throw new AppError('INTERNAL_ERROR', 'Failed to reload idempotent request.');
        }
        return { request: toRequestView(existingView), idempotent_replay: true };
      }
    }

    const participant = db
      .prepare('SELECT id, nonprofit_id, status FROM participants WHERE id = ?')
      .get(participantId) as { id: string; nonprofit_id: string; status: ParticipantStatus } | undefined;

    if (!participant) {
      throw new AppError('NOT_FOUND', `Participant '${participantId}' was not found.`);
    }
    assertTenantOwnership(participant.nonprofit_id, caller.nonprofitId, 'participant');
    if (participant.status !== 'active') {
      throw new AppError(
        'PARTICIPANT_INACTIVE',
        `Participant '${participantId}' is inactive and cannot receive new assistance requests.`
      );
    }

    const fund = db
      .prepare('SELECT id, nonprofit_id FROM funds WHERE id = ?')
      .get(fundId) as { id: string; nonprofit_id: string } | undefined;

    if (!fund) {
      throw new AppError('NOT_FOUND', `Fund '${fundId}' was not found.`);
    }
    assertTenantOwnership(fund.nonprofit_id, caller.nonprofitId, 'fund');

    const now = new Date().toISOString();
    const requestId = `req_${crypto.randomUUID()}`;

    db.prepare(
      `
      INSERT INTO assistance_requests (
        id, nonprofit_id, participant_id, fund_id, created_by_staff_id,
        purpose, category, amount_cents, status,
        client_request_id, request_payload_hash,
        version, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'Pending', ?, ?, 1, ?, ?)
      `
    ).run(
      requestId,
      caller.nonprofitId,
      participantId,
      fundId,
      caller.staffId,
      purpose,
      input.category,
      amountCents,
      clientRequestId,
      payloadHash,
      now,
      now
    );

    insertAuditEvent(db, {
      nonprofitId: caller.nonprofitId,
      requestId,
      fundId,
      caller,
      action: 'REQUEST_CREATED',
      amountCents,
      details: {
        participant_id: participantId,
        category: input.category,
        client_request_id: clientRequestId,
      },
      createdAt: now,
    });

    const created = fetchRequestViewById(db, requestId);
    if (!created) {
      throw new AppError('INTERNAL_ERROR', 'Failed to load created assistance request.');
    }
    return { request: toRequestView(created), idempotent_replay: false };
  });

  return runTx.immediate();
}

export function approveAssistanceRequest(
  db: Database.Database,
  caller: CallerContext,
  input: { request_id: string; decision_reason?: string }
): { request: AssistanceRequestView; fund: FundView } {
  requireRole(caller, ['program_manager'], 'approve assistance requests');

  const requestId = input.request_id.trim();
  if (!requestId) {
    throw new AppError('VALIDATION_ERROR', 'request_id is required.');
  }
  const decisionReason = input.decision_reason?.trim() || null;
  if (decisionReason !== null && decisionReason.length > 500) {
    throw new AppError('VALIDATION_ERROR', 'decision_reason cannot exceed 500 characters.');
  }

  const runTx = db.transaction(() => {
    const req = db
      .prepare('SELECT * FROM assistance_requests WHERE id = ?')
      .get(requestId) as AssistanceRequest | undefined;

    if (!req) {
      throw new AppError('NOT_FOUND', `Assistance request '${requestId}' was not found.`);
    }
    assertTenantOwnership(req.nonprofit_id, caller.nonprofitId, 'assistance request');

    if (req.status !== 'Pending') {
      throw new AppError(
        'INVALID_STATE_TRANSITION',
        `Cannot approve request in status '${req.status}'. Only 'Pending' requests can be approved.`,
        {
          request_id: req.id,
          current_status: req.status,
          allowed_from: ['Pending'],
        }
      );
    }

    const fund = db
      .prepare('SELECT * FROM funds WHERE id = ? AND nonprofit_id = ?')
      .get(req.fund_id, caller.nonprofitId) as Fund | undefined;

    if (!fund) {
      throw new AppError('NOT_FOUND', `Associated fund '${req.fund_id}' was not found.`);
    }

    const availableCents = computeAvailableCents(
      fund.allocated_cents,
      fund.committed_cents,
      fund.paid_cents
    );

    if (availableCents < req.amount_cents) {
      throw new AppError(
        'INSUFFICIENT_FUNDS',
        `Insufficient available funds in '${fund.name}': requested ${formatUsd(req.amount_cents)}, available ${formatUsd(availableCents)}.`,
        {
          fund_id: fund.id,
          requested_cents: req.amount_cents,
          available_cents: availableCents,
        }
      );
    }

    const fundUpdate = db
      .prepare(
        `
        UPDATE funds
        SET committed_cents = committed_cents + ?
        WHERE id = ? AND nonprofit_id = ? AND (allocated_cents - committed_cents - paid_cents) >= ?
        `
      )
      .run(req.amount_cents, fund.id, caller.nonprofitId, req.amount_cents);

    if (fundUpdate.changes !== 1) {
      throw new AppError(
        'CONCURRENCY_CONFLICT',
        'Fund balance changed concurrently; approval aborted without changes.'
      );
    }

    const now = new Date().toISOString();
    const reqUpdate = db
      .prepare(
        `
        UPDATE assistance_requests
        SET status = 'Approved',
            decision_by_staff_id = ?,
            decision_reason = ?,
            decided_at = ?,
            updated_at = ?,
            version = version + 1
        WHERE id = ? AND nonprofit_id = ? AND status = 'Pending' AND version = ?
        `
      )
      .run(
        caller.staffId,
        decisionReason,
        now,
        now,
        req.id,
        caller.nonprofitId,
        req.version
      );

    if (reqUpdate.changes !== 1) {
      throw new AppError(
        'CONCURRENCY_CONFLICT',
        'Assistance request changed concurrently; approval aborted without changes.'
      );
    }

    insertAuditEvent(db, {
      nonprofitId: caller.nonprofitId,
      requestId: req.id,
      fundId: fund.id,
      caller,
      action: 'REQUEST_APPROVED',
      amountCents: req.amount_cents,
      details: {
        decision_reason: decisionReason,
        previous_available_cents: availableCents,
        new_available_cents: availableCents - req.amount_cents,
      },
      createdAt: now,
    });

    const updatedReq = fetchRequestViewById(db, req.id);
    const updatedFund = db
      .prepare('SELECT * FROM funds WHERE id = ? AND nonprofit_id = ?')
      .get(fund.id, caller.nonprofitId) as Fund | undefined;

    if (!updatedReq || !updatedFund) {
      throw new AppError('INTERNAL_ERROR', 'Failed to reload approved request or fund.');
    }

    return {
      request: toRequestView(updatedReq),
      fund: toFundView(updatedFund),
    };
  });

  return runTx.immediate();
}

export function rejectAssistanceRequest(
  db: Database.Database,
  caller: CallerContext,
  input: { request_id: string; decision_reason?: string }
): { request: AssistanceRequestView } {
  requireRole(caller, ['program_manager'], 'reject assistance requests');

  const requestId = input.request_id.trim();
  if (!requestId) {
    throw new AppError('VALIDATION_ERROR', 'request_id is required.');
  }
  const decisionReason = input.decision_reason?.trim() || null;
  if (decisionReason !== null && decisionReason.length > 500) {
    throw new AppError('VALIDATION_ERROR', 'decision_reason cannot exceed 500 characters.');
  }

  const runTx = db.transaction(() => {
    const req = db
      .prepare('SELECT * FROM assistance_requests WHERE id = ?')
      .get(requestId) as AssistanceRequest | undefined;

    if (!req) {
      throw new AppError('NOT_FOUND', `Assistance request '${requestId}' was not found.`);
    }
    assertTenantOwnership(req.nonprofit_id, caller.nonprofitId, 'assistance request');

    if (req.status !== 'Pending') {
      throw new AppError(
        'INVALID_STATE_TRANSITION',
        `Cannot reject request in status '${req.status}'. Only 'Pending' requests can be rejected.`,
        {
          request_id: req.id,
          current_status: req.status,
          allowed_from: ['Pending'],
        }
      );
    }

    const now = new Date().toISOString();
    const reqUpdate = db
      .prepare(
        `
        UPDATE assistance_requests
        SET status = 'Rejected',
            decision_by_staff_id = ?,
            decision_reason = ?,
            decided_at = ?,
            updated_at = ?,
            version = version + 1
        WHERE id = ? AND nonprofit_id = ? AND status = 'Pending' AND version = ?
        `
      )
      .run(
        caller.staffId,
        decisionReason,
        now,
        now,
        req.id,
        caller.nonprofitId,
        req.version
      );

    if (reqUpdate.changes !== 1) {
      throw new AppError(
        'CONCURRENCY_CONFLICT',
        'Assistance request changed concurrently; rejection aborted.'
      );
    }

    insertAuditEvent(db, {
      nonprofitId: caller.nonprofitId,
      requestId: req.id,
      fundId: req.fund_id,
      caller,
      action: 'REQUEST_REJECTED',
      amountCents: req.amount_cents,
      details: {
        decision_reason: decisionReason,
      },
      createdAt: now,
    });

    const updatedReq = fetchRequestViewById(db, req.id);
    if (!updatedReq) {
      throw new AppError('INTERNAL_ERROR', 'Failed to reload rejected request.');
    }

    return { request: toRequestView(updatedReq) };
  });

  return runTx.immediate();
}

export function recordPayment(
  db: Database.Database,
  caller: CallerContext,
  input: { request_id: string; payment_note?: string }
): { request: AssistanceRequestView; fund: FundView } {
  requireRole(caller, ['finance_staff'], 'record payments');

  const requestId = input.request_id.trim();
  if (!requestId) {
    throw new AppError('VALIDATION_ERROR', 'request_id is required.');
  }
  const paymentNote = input.payment_note?.trim() || null;
  if (paymentNote !== null && paymentNote.length > 500) {
    throw new AppError('VALIDATION_ERROR', 'payment_note cannot exceed 500 characters.');
  }

  const runTx = db.transaction(() => {
    const req = db
      .prepare('SELECT * FROM assistance_requests WHERE id = ?')
      .get(requestId) as AssistanceRequest | undefined;

    if (!req) {
      throw new AppError('NOT_FOUND', `Assistance request '${requestId}' was not found.`);
    }
    assertTenantOwnership(req.nonprofit_id, caller.nonprofitId, 'assistance request');

    if (req.status === 'Paid') {
      throw new AppError(
        'ALREADY_PAID',
        `Payment has already been recorded for request '${req.id}' (reference: ${req.payment_reference}).`,
        {
          request_id: req.id,
          current_status: 'Paid',
          payment_reference: req.payment_reference,
          paid_at: req.paid_at,
        }
      );
    }

    if (req.status !== 'Approved') {
      throw new AppError(
        'INVALID_STATE_TRANSITION',
        `Cannot record payment for request in status '${req.status}'. Only 'Approved' requests can be paid.`,
        {
          request_id: req.id,
          current_status: req.status,
          allowed_from: ['Approved'],
        }
      );
    }

    const fundUpdate = db
      .prepare(
        `
        UPDATE funds
        SET committed_cents = committed_cents - ?,
            paid_cents = paid_cents + ?
        WHERE id = ? AND nonprofit_id = ? AND committed_cents >= ?
        `
      )
      .run(req.amount_cents, req.amount_cents, req.fund_id, caller.nonprofitId, req.amount_cents);

    if (fundUpdate.changes !== 1) {
      throw new AppError(
        'CONCURRENCY_CONFLICT',
        'Committed fund balance check failed during payment.'
      );
    }

    const now = new Date().toISOString();
    const paymentReference = `SIM-PAY-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;

    const reqUpdate = db
      .prepare(
        `
        UPDATE assistance_requests
        SET status = 'Paid',
            paid_by_staff_id = ?,
            payment_reference = ?,
            paid_at = ?,
            updated_at = ?,
            version = version + 1
        WHERE id = ? AND nonprofit_id = ? AND status = 'Approved' AND version = ?
        `
      )
      .run(
        caller.staffId,
        paymentReference,
        now,
        now,
        req.id,
        caller.nonprofitId,
        req.version
      );

    if (reqUpdate.changes !== 1) {
      throw new AppError(
        'CONCURRENCY_CONFLICT',
        'Assistance request changed concurrently; payment aborted.'
      );
    }

    insertAuditEvent(db, {
      nonprofitId: caller.nonprofitId,
      requestId: req.id,
      fundId: req.fund_id,
      caller,
      action: 'PAYMENT_RECORDED',
      amountCents: req.amount_cents,
      details: {
        payment_reference: paymentReference,
        payment_note: paymentNote,
      },
      createdAt: now,
    });

    const updatedReq = fetchRequestViewById(db, req.id);
    const updatedFund = db
      .prepare('SELECT * FROM funds WHERE id = ? AND nonprofit_id = ?')
      .get(req.fund_id, caller.nonprofitId) as Fund | undefined;

    if (!updatedReq || !updatedFund) {
      throw new AppError('INTERNAL_ERROR', 'Failed to reload paid request or fund.');
    }

    return {
      request: toRequestView(updatedReq),
      fund: toFundView(updatedFund),
    };
  });

  return runTx.immediate();
}
