import { spawn } from 'node:child_process';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resolveCallerContext } from '../src/domain/auth.js';
import {
  approveAssistanceRequest,
  createAssistanceRequest,
  getAssistanceRequest,
  listFunds,
} from '../src/domain/service.js';
import { SEED_FIXTURES } from '../src/db/seed.js';
import { createTempSeededDb, type TempDbHandle } from './helpers/test-db.js';

const WORKER_SCRIPT = path.resolve(process.cwd(), 'tests/helpers/concurrency-worker.mjs');

function runWorker(
  action: 'approve' | 'pay',
  dbPath: string,
  staffId: string,
  requestId: string
): Promise<{ ok: boolean; code?: string; status?: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [WORKER_SCRIPT, action, dbPath, staffId, requestId], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += String(chunk);
    });
    child.stderr.on('data', (chunk) => {
      stderr += String(chunk);
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code !== 0 && !stdout.trim()) {
        reject(new Error(`Worker exited ${code}: ${stderr}`));
        return;
      }
      resolve(JSON.parse(stdout.trim()) as { ok: boolean; code?: string; status?: string });
    });
  });
}

describe('Atomic Reservation & Concurrency Protection (REQ-CONC-01)', () => {
  let handle: TempDbHandle;

  beforeEach(() => {
    handle = createTempSeededDb();
  });

  afterEach(() => {
    handle.cleanup();
  });

  it('prevents overspending under parallel in-process approval calls', async () => {
    const cw = resolveCallerContext(handle.db, SEED_FIXTURES.staff.cbCaseWorker);
    const mgr = resolveCallerContext(handle.db, SEED_FIXTURES.staff.cbManager);

    // Transit fund has $2,500.00 (250_000 cents). Create 4 requests of $800.00 (80_000 cents) = $3,200 total.
    const reqIds: string[] = [];
    for (let i = 0; i < 4; i += 1) {
      const created = createAssistanceRequest(handle.db, cw, {
        participant_id: SEED_FIXTURES.participants.cbElena,
        fund_id: SEED_FIXTURES.funds.cbTransit,
        category: 'transportation',
        purpose: `Concurrent transit request #${i + 1}`,
        amount_cents: 80_000,
      });
      reqIds.push(created.request.id);
    }

    const outcomes = await Promise.all(
      reqIds.map(async (id) => {
        try {
          approveAssistanceRequest(handle.db, mgr, { request_id: id });
          return { ok: true as const };
        } catch (err: unknown) {
          return { ok: false as const, code: (err as { code: string }).code };
        }
      })
    );

    const successes = outcomes.filter((o) => o.ok);
    const failures = outcomes.filter((o) => !o.ok);
    expect(successes).toHaveLength(3); // 3 * $800 = $2,400 <= $2,500
    expect(failures).toHaveLength(1);
    expect(failures[0]?.code).toBe('INSUFFICIENT_FUNDS');

    const transit = listFunds(handle.db, mgr).find((f) => f.id === SEED_FIXTURES.funds.cbTransit)!;
    expect(transit.committed_cents).toBe(240_000);
    expect(transit.available_cents).toBe(10_000);
  });

  it('prevents overspending across competing OS processes sharing the same SQLite DB', async () => {
    const cw = resolveCallerContext(handle.db, SEED_FIXTURES.staff.cbCaseWorker);

    // Housing fund has $10,000.00 (1,000,000 cents). Create 4 pending requests of $4,000.00 (400_000 cents).
    // At most 2 can be approved ($8,000 <= $10,000).
    const reqIds: string[] = [];
    for (let i = 0; i < 4; i += 1) {
      const created = createAssistanceRequest(handle.db, cw, {
        participant_id: SEED_FIXTURES.participants.cbElena,
        fund_id: SEED_FIXTURES.funds.cbHousing,
        category: 'rent',
        purpose: `Multi-process competing rent request #${i + 1}`,
        amount_cents: 400_000,
      });
      reqIds.push(created.request.id);
    }

    const results = await Promise.all(
      reqIds.map((id) => runWorker('approve', handle.dbPath, SEED_FIXTURES.staff.cbManager, id))
    );

    const successes = results.filter((r) => r.ok);
    const failures = results.filter((r) => !r.ok);

    expect(successes).toHaveLength(2);
    expect(failures).toHaveLength(2);
    for (const fail of failures) {
      expect(fail.code).toBe('INSUFFICIENT_FUNDS');
    }

    const housing = listFunds(handle.db, cw).find((f) => f.id === SEED_FIXTURES.funds.cbHousing)!;
    expect(housing.committed_cents).toBe(800_000);
    expect(housing.paid_cents).toBe(0);
    expect(housing.available_cents).toBe(200_000);
    expect(housing.committed_cents + housing.paid_cents).toBeLessThanOrEqual(housing.allocated_cents);
  });

  it('prevents duplicate payment across competing OS processes targeting the same Approved request', async () => {
    const cw = resolveCallerContext(handle.db, SEED_FIXTURES.staff.cbCaseWorker);
    const mgr = resolveCallerContext(handle.db, SEED_FIXTURES.staff.cbManager);

    const created = createAssistanceRequest(handle.db, cw, {
      participant_id: SEED_FIXTURES.participants.cbElena,
      fund_id: SEED_FIXTURES.funds.cbHousing,
      category: 'rent',
      purpose: 'Payment race test',
      amount_cents: 30_000,
    });
    approveAssistanceRequest(handle.db, mgr, { request_id: created.request.id });

    const [p1, p2] = await Promise.all([
      runWorker('pay', handle.dbPath, SEED_FIXTURES.staff.cbFinance, created.request.id),
      runWorker('pay', handle.dbPath, SEED_FIXTURES.staff.cbFinance, created.request.id),
    ]);

    const outcomes = [p1, p2];
    expect(outcomes.filter((o) => o.ok)).toHaveLength(1);
    const failed = outcomes.filter((o) => !o.ok);
    expect(failed).toHaveLength(1);
    expect(failed[0]?.code).toBe('ALREADY_PAID');

    const finalReq = getAssistanceRequest(handle.db, mgr, created.request.id);
    expect(finalReq.status).toBe('Paid');

    const housing = listFunds(handle.db, mgr).find((f) => f.id === SEED_FIXTURES.funds.cbHousing)!;
    expect(housing.committed_cents).toBe(0);
    expect(housing.paid_cents).toBe(30_000);
    expect(housing.available_cents).toBe(970_000);
  });
});
