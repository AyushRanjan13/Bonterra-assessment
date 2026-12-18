import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resolveCallerContext } from '../src/domain/auth.js';
import { AppError } from '../src/domain/errors.js';
import {
  assertValidPositiveCents,
  computeAvailableCents,
  formatUsd,
  MAX_REQUEST_AMOUNT_CENTS,
} from '../src/domain/money.js';
import {
  approveAssistanceRequest,
  createAssistanceRequest,
  getAssistanceRequest,
  getFundingSummary,
  listAssistanceRequests,
  listFunds,
  listParticipants,
  recordPayment,
  rejectAssistanceRequest,
} from '../src/domain/service.js';
import { SEED_FIXTURES, seedDatabase } from '../src/db/seed.js';
import { createTempSeededDb, type TempDbHandle } from './helpers/test-db.js';

describe('Monetary Arithmetic & Formatting (REQ-FIN-01, REQ-FIN-02)', () => {
  it('formats USD cents deterministically without floating-point drift', () => {
    expect(formatUsd(0)).toBe('$0.00');
    expect(formatUsd(1)).toBe('$0.01');
    expect(formatUsd(30_000)).toBe('$300.00');
    expect(formatUsd(970_000)).toBe('$9,700.00');
    expect(formatUsd(1_000_000)).toBe('$10,000.00');
    expect(formatUsd(123_456_789)).toBe('$1,234,567.89');
  });

  it('rejects zero, negative, non-integer, and oversized amounts', () => {
    for (const bad of [0, -1, -30_000, 300.5, 0.1 + 0.2, NaN, Infinity, '30000', null]) {
      expect(() => assertValidPositiveCents(bad)).toThrowError(AppError);
    }
    expect(() => assertValidPositiveCents(MAX_REQUEST_AMOUNT_CENTS + 1)).toThrowError(AppError);
    expect(assertValidPositiveCents(1)).toBe(1);
    expect(assertValidPositiveCents(MAX_REQUEST_AMOUNT_CENTS)).toBe(MAX_REQUEST_AMOUNT_CENTS);
  });

  it('enforces fund conservation invariant at computation and SQLite CHECK constraint levels', () => {
    expect(computeAvailableCents(1_000_000, 30_000, 0)).toBe(970_000);
    expect(() => computeAvailableCents(1_000_000, 600_000, 500_000)).toThrowError(AppError);

    const handle = createTempSeededDb();
    try {
      expect(() =>
        handle.db
          .prepare('UPDATE funds SET committed_cents = allocated_cents + 1 WHERE id = ?')
          .run(SEED_FIXTURES.funds.cbHousing)
      ).toThrow(/CHECK constraint failed/);

      expect(() =>
        handle.db
          .prepare('UPDATE funds SET paid_cents = -1 WHERE id = ?')
          .run(SEED_FIXTURES.funds.cbHousing)
      ).toThrow(/CHECK constraint failed/);
    } finally {
      handle.cleanup();
    }
  });
});

describe('Domain Workflows, State Machine, Retries & Seed Repeatability', () => {
  let handle: TempDbHandle;

  beforeEach(() => {
    handle = createTempSeededDb();
  });

  afterEach(() => {
    handle.cleanup();
  });

  it('executes exact $10,000 -> $300 approve -> $300 pay balance progression (REQ-FUNC-02..05)', () => {
    const cw = resolveCallerContext(handle.db, SEED_FIXTURES.staff.cbCaseWorker);
    const mgr = resolveCallerContext(handle.db, SEED_FIXTURES.staff.cbManager);
    const fin = resolveCallerContext(handle.db, SEED_FIXTURES.staff.cbFinance);

    // 1. Create request ($300.00) -> does NOT reserve money
    const created = createAssistanceRequest(handle.db, cw, {
      participant_id: SEED_FIXTURES.participants.cbElena,
      fund_id: SEED_FIXTURES.funds.cbHousing,
      category: 'rent',
      purpose: 'December emergency rent gap',
      amount_cents: 30_000,
    });
    expect(created.idempotent_replay).toBe(false);
    expect(created.request.status).toBe('Pending');
    expect(created.request.amount_usd).toBe('$300.00');

    let housing = listFunds(handle.db, cw).find((f) => f.id === SEED_FIXTURES.funds.cbHousing)!;
    expect(housing.allocated_cents).toBe(1_000_000);
    expect(housing.committed_cents).toBe(0);
    expect(housing.paid_cents).toBe(0);
    expect(housing.available_cents).toBe(1_000_000);

    // 2. Approve ($300.00) -> committed $300, available $9,700
    const approved = approveAssistanceRequest(handle.db, mgr, {
      request_id: created.request.id,
      decision_reason: 'Verified lease notice',
    });
    expect(approved.request.status).toBe('Approved');
    expect(approved.fund.committed_cents).toBe(30_000);
    expect(approved.fund.paid_cents).toBe(0);
    expect(approved.fund.available_cents).toBe(970_000);

    // 3. Pay ($300.00) -> committed $0, paid $300, available $9,700
    const paid = recordPayment(handle.db, fin, {
      request_id: created.request.id,
      payment_note: 'ACH batch #42 simulated',
    });
    expect(paid.request.status).toBe('Paid');
    expect(paid.request.payment_reference).toMatch(/^SIM-PAY-/);
    expect(paid.fund.committed_cents).toBe(0);
    expect(paid.fund.paid_cents).toBe(30_000);
    expect(paid.fund.available_cents).toBe(970_000);

    // 4. Verify funding summary & audit trail
    const summary = getFundingSummary(handle.db, cw);
    expect(summary.totals.allocated_cents).toBe(1_250_000);
    expect(summary.totals.committed_cents).toBe(0);
    expect(summary.totals.paid_cents).toBe(30_000);
    expect(summary.totals.available_cents).toBe(1_220_000);
    expect(summary.request_counts.Paid).toBe(1);

    const audits = handle.db
      .prepare('SELECT action FROM audit_events WHERE request_id = ? ORDER BY id ASC')
      .all(created.request.id) as Array<{ action: string }>;
    expect(audits.map((a) => a.action)).toEqual([
      'REQUEST_CREATED',
      'REQUEST_APPROVED',
      'PAYMENT_RECORDED',
    ]);
  });

  it('leaves funding unchanged when rejecting a Pending request (REQ-FUNC-04)', () => {
    const mgr = resolveCallerContext(handle.db, SEED_FIXTURES.staff.cbManager);
    const beforeFund = listFunds(handle.db, mgr).find(
      (f) => f.id === SEED_FIXTURES.funds.cbTransit
    )!;

    const rejected = rejectAssistanceRequest(handle.db, mgr, {
      request_id: SEED_FIXTURES.requests.cbPendingTransit,
      decision_reason: 'Duplicate transit voucher already issued',
    });
    expect(rejected.request.status).toBe('Rejected');

    const afterFund = listFunds(handle.db, mgr).find(
      (f) => f.id === SEED_FIXTURES.funds.cbTransit
    )!;
    expect(afterFund).toEqual(beforeFund);
  });

  it('prevents overspending on insufficient funds including 1-cent boundary', () => {
    const cw = resolveCallerContext(handle.db, SEED_FIXTURES.staff.cbCaseWorker);
    const mgr = resolveCallerContext(handle.db, SEED_FIXTURES.staff.cbManager);

    // Transit fund has $2,500.00 (250_000 cents). Create request for 250_001 cents (1 cent over)
    const overReq = createAssistanceRequest(handle.db, cw, {
      participant_id: SEED_FIXTURES.participants.cbElena,
      fund_id: SEED_FIXTURES.funds.cbTransit,
      category: 'transportation',
      purpose: 'Vehicle repair',
      amount_cents: 250_001,
    });

    expect(() =>
      approveAssistanceRequest(handle.db, mgr, { request_id: overReq.request.id })
    ).toThrowError(expect.objectContaining({ code: 'INSUFFICIENT_FUNDS' }));

    expect(getAssistanceRequest(handle.db, mgr, overReq.request.id).status).toBe('Pending');

    // Exact remaining balance (250_000 cents) succeeds leaving 0 available
    const exactReq = createAssistanceRequest(handle.db, cw, {
      participant_id: SEED_FIXTURES.participants.cbElena,
      fund_id: SEED_FIXTURES.funds.cbTransit,
      category: 'transportation',
      purpose: 'Exact balance vehicle repair',
      amount_cents: 250_000,
    });

    const approved = approveAssistanceRequest(handle.db, mgr, { request_id: exactReq.request.id });
    expect(approved.fund.available_cents).toBe(0);
    expect(approved.fund.committed_cents).toBe(250_000);

    // Subsequent seeded $150 request now fails with INSUFFICIENT_FUNDS
    expect(() =>
      approveAssistanceRequest(handle.db, mgr, {
        request_id: SEED_FIXTURES.requests.cbPendingTransit,
      })
    ).toThrowError(expect.objectContaining({ code: 'INSUFFICIENT_FUNDS' }));
  });

  it('rejects all invalid state transitions and repeated approvals/payments (REQ-IDEM-01)', () => {
    const cw = resolveCallerContext(handle.db, SEED_FIXTURES.staff.cbCaseWorker);
    const mgr = resolveCallerContext(handle.db, SEED_FIXTURES.staff.cbManager);
    const fin = resolveCallerContext(handle.db, SEED_FIXTURES.staff.cbFinance);

    const req = createAssistanceRequest(handle.db, cw, {
      participant_id: SEED_FIXTURES.participants.cbElena,
      fund_id: SEED_FIXTURES.funds.cbHousing,
      category: 'utilities',
      purpose: 'Gas bill',
      amount_cents: 50_000,
    }).request;

    // Cannot pay Pending
    expect(() => recordPayment(handle.db, fin, { request_id: req.id })).toThrowError(
      expect.objectContaining({ code: 'INVALID_STATE_TRANSITION' })
    );

    // Approve once -> succeeds
    approveAssistanceRequest(handle.db, mgr, { request_id: req.id });

    // Repeated approval -> fails, committed stays 50_000
    expect(() => approveAssistanceRequest(handle.db, mgr, { request_id: req.id })).toThrowError(
      expect.objectContaining({ code: 'INVALID_STATE_TRANSITION' })
    );
    // Cannot reject Approved
    expect(() => rejectAssistanceRequest(handle.db, mgr, { request_id: req.id })).toThrowError(
      expect.objectContaining({ code: 'INVALID_STATE_TRANSITION' })
    );

    let housing = listFunds(handle.db, mgr).find((f) => f.id === SEED_FIXTURES.funds.cbHousing)!;
    expect(housing.committed_cents).toBe(50_000);

    // Pay once -> succeeds
    recordPayment(handle.db, fin, { request_id: req.id });

    // Payment retry -> fails with ALREADY_PAID, paid stays 50_000
    expect(() => recordPayment(handle.db, fin, { request_id: req.id })).toThrowError(
      expect.objectContaining({ code: 'ALREADY_PAID' })
    );
    // Cannot approve or reject Paid
    expect(() => approveAssistanceRequest(handle.db, mgr, { request_id: req.id })).toThrowError(
      expect.objectContaining({ code: 'INVALID_STATE_TRANSITION' })
    );
    expect(() => rejectAssistanceRequest(handle.db, mgr, { request_id: req.id })).toThrowError(
      expect.objectContaining({ code: 'INVALID_STATE_TRANSITION' })
    );

    housing = listFunds(handle.db, fin).find((f) => f.id === SEED_FIXTURES.funds.cbHousing)!;
    expect(housing.committed_cents).toBe(0);
    expect(housing.paid_cents).toBe(50_000);
    expect(housing.available_cents).toBe(950_000);

    // Reject path: Rejected cannot be approved, rejected again, or paid
    const req2 = createAssistanceRequest(handle.db, cw, {
      participant_id: SEED_FIXTURES.participants.cbMarcus,
      fund_id: SEED_FIXTURES.funds.cbHousing,
      category: 'food',
      purpose: 'Groceries',
      amount_cents: 10_000,
    }).request;
    rejectAssistanceRequest(handle.db, mgr, { request_id: req2.id });

    expect(() => approveAssistanceRequest(handle.db, mgr, { request_id: req2.id })).toThrowError(
      expect.objectContaining({ code: 'INVALID_STATE_TRANSITION' })
    );
    expect(() => rejectAssistanceRequest(handle.db, mgr, { request_id: req2.id })).toThrowError(
      expect.objectContaining({ code: 'INVALID_STATE_TRANSITION' })
    );
    expect(() => recordPayment(handle.db, fin, { request_id: req2.id })).toThrowError(
      expect.objectContaining({ code: 'INVALID_STATE_TRANSITION' })
    );
  });

  it('supports safe idempotent creation replay and detects payload conflicts', () => {
    const cw = resolveCallerContext(handle.db, SEED_FIXTURES.staff.cbCaseWorker);

    const first = createAssistanceRequest(handle.db, cw, {
      participant_id: SEED_FIXTURES.participants.cbElena,
      fund_id: SEED_FIXTURES.funds.cbHousing,
      category: 'rent',
      purpose: 'Idempotent rent request',
      amount_cents: 25_000,
      client_request_id: 'idem-key-001',
    });
    expect(first.idempotent_replay).toBe(false);

    const replay = createAssistanceRequest(handle.db, cw, {
      participant_id: SEED_FIXTURES.participants.cbElena,
      fund_id: SEED_FIXTURES.funds.cbHousing,
      category: 'rent',
      purpose: 'Idempotent rent request',
      amount_cents: 25_000,
      client_request_id: 'idem-key-001',
    });
    expect(replay.idempotent_replay).toBe(true);
    expect(replay.request.id).toBe(first.request.id);

    // Same key with different amount -> conflict
    expect(() =>
      createAssistanceRequest(handle.db, cw, {
        participant_id: SEED_FIXTURES.participants.cbElena,
        fund_id: SEED_FIXTURES.funds.cbHousing,
        category: 'rent',
        purpose: 'Idempotent rent request',
        amount_cents: 26_000,
        client_request_id: 'idem-key-001',
      })
    ).toThrowError(expect.objectContaining({ code: 'IDEMPOTENCY_CONFLICT' }));
  });

  it('rejects creating requests for inactive participants and non-existent entities', () => {
    const cw = resolveCallerContext(handle.db, SEED_FIXTURES.staff.cbCaseWorker);

    expect(() =>
      createAssistanceRequest(handle.db, cw, {
        participant_id: SEED_FIXTURES.participants.cbInactive,
        fund_id: SEED_FIXTURES.funds.cbHousing,
        category: 'rent',
        purpose: 'Attempt for inactive participant',
        amount_cents: 10_000,
      })
    ).toThrowError(expect.objectContaining({ code: 'PARTICIPANT_INACTIVE' }));

    expect(() =>
      createAssistanceRequest(handle.db, cw, {
        participant_id: 'part_does_not_exist',
        fund_id: SEED_FIXTURES.funds.cbHousing,
        category: 'rent',
        purpose: 'Missing participant',
        amount_cents: 10_000,
      })
    ).toThrowError(expect.objectContaining({ code: 'NOT_FOUND' }));

    expect(() => getAssistanceRequest(handle.db, cw, 'req_missing')).toThrowError(
      expect.objectContaining({ code: 'NOT_FOUND' })
    );
  });

  it('keeps seed non-destructive without --reset and restores clean state with --reset', () => {
    const cw = resolveCallerContext(handle.db, SEED_FIXTURES.staff.cbCaseWorker);
    const created = createAssistanceRequest(handle.db, cw, {
      participant_id: SEED_FIXTURES.participants.cbElena,
      fund_id: SEED_FIXTURES.funds.cbHousing,
      category: 'food',
      purpose: 'Temporary request before reset',
      amount_cents: 5_000,
    });

    const noReset = seedDatabase(handle.db, { reset: false });
    expect(noReset.seeded).toBe(false);
    expect(listAssistanceRequests(handle.db, cw).some((r) => r.id === created.request.id)).toBe(true);

    const withReset = seedDatabase(handle.db, { reset: true });
    expect(withReset.seeded).toBe(true);
    expect(listAssistanceRequests(handle.db, cw).map((r) => r.id)).toEqual([
      SEED_FIXTURES.requests.cbPendingTransit,
    ]);
    expect(listParticipants(handle.db, cw)).toHaveLength(3);
  });
});
