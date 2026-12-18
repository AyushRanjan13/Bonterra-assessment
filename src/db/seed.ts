import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type Database from 'better-sqlite3';
import { openDatabase, resolveDbPath } from './connection.js';

export const SEED_FIXTURES = {
  nonprofits: {
    communityBridge: 'np_community_bridge',
    harborHope: 'np_harbor_hope',
  },
  staff: {
    cbCaseWorker: 'staff_cb_case',
    cbManager: 'staff_cb_mgr',
    cbFinance: 'staff_cb_fin',
    cbInactive: 'staff_cb_inactive',
    hhCaseWorker: 'staff_hh_case',
    hhManager: 'staff_hh_mgr',
    hhFinance: 'staff_hh_fin',
  },
  participants: {
    cbElena: 'part_cb_001',
    cbMarcus: 'part_cb_002',
    cbInactive: 'part_cb_003',
    hhClaire: 'part_hh_001',
    hhDevon: 'part_hh_002',
  },
  funds: {
    cbHousing: 'fund_cb_housing',
    cbTransit: 'fund_cb_transit',
    hhStabilization: 'fund_hh_stabilization',
  },
  requests: {
    cbPendingTransit: 'req_cb_seed_001',
    hhPendingStabilization: 'req_hh_seed_001',
  },
} as const;

export function seedDatabase(
  db: Database.Database,
  options: { reset?: boolean } = {}
): { seeded: boolean; reason: string } {
  const tx = db.transaction(() => {
    const countRow = db.prepare('SELECT COUNT(*) AS cnt FROM nonprofits').get() as { cnt: number };

    if (countRow.cnt > 0 && !options.reset) {
      return {
        seeded: false,
        reason: 'Database already contains data. Pass --reset to wipe and re-seed.',
      };
    }

    if (options.reset) {
      db.exec(`
        DELETE FROM audit_events;
        DELETE FROM assistance_requests;
        DELETE FROM funds;
        DELETE FROM participants;
        DELETE FROM staff_identities;
        DELETE FROM nonprofits;
      `);
    }

    const now = '2026-12-18T09:00:00.000Z';

    const insertNonprofit = db.prepare(
      'INSERT INTO nonprofits (id, name, created_at) VALUES (?, ?, ?)'
    );
    insertNonprofit.run(SEED_FIXTURES.nonprofits.communityBridge, 'Community Bridge', now);
    insertNonprofit.run(SEED_FIXTURES.nonprofits.harborHope, 'Harbor Hope Alliance', now);

    const insertStaff = db.prepare(
      'INSERT INTO staff_identities (id, nonprofit_id, display_name, email, role, active) VALUES (?, ?, ?, ?, ?, ?)'
    );
    insertStaff.run(
      SEED_FIXTURES.staff.cbCaseWorker,
      SEED_FIXTURES.nonprofits.communityBridge,
      'Maya Lin',
      'maya@communitybridge.org',
      'case_worker',
      1
    );
    insertStaff.run(
      SEED_FIXTURES.staff.cbManager,
      SEED_FIXTURES.nonprofits.communityBridge,
      'Jordan Vance',
      'jordan@communitybridge.org',
      'program_manager',
      1
    );
    insertStaff.run(
      SEED_FIXTURES.staff.cbFinance,
      SEED_FIXTURES.nonprofits.communityBridge,
      'Priya Nair',
      'priya@communitybridge.org',
      'finance_staff',
      1
    );
    insertStaff.run(
      SEED_FIXTURES.staff.cbInactive,
      SEED_FIXTURES.nonprofits.communityBridge,
      'Former Staff Member',
      'former@communitybridge.org',
      'program_manager',
      0
    );

    insertStaff.run(
      SEED_FIXTURES.staff.hhCaseWorker,
      SEED_FIXTURES.nonprofits.harborHope,
      'David Chen',
      'david@harborhope.org',
      'case_worker',
      1
    );
    insertStaff.run(
      SEED_FIXTURES.staff.hhManager,
      SEED_FIXTURES.nonprofits.harborHope,
      'Sofia Alvarez',
      'sofia@harborhope.org',
      'program_manager',
      1
    );
    insertStaff.run(
      SEED_FIXTURES.staff.hhFinance,
      SEED_FIXTURES.nonprofits.harborHope,
      'Omar Hassan',
      'omar@harborhope.org',
      'finance_staff',
      1
    );

    const insertParticipant = db.prepare(
      'INSERT INTO participants (id, nonprofit_id, full_name, case_reference, status, created_at) VALUES (?, ?, ?, ?, ?, ?)'
    );
    insertParticipant.run(
      SEED_FIXTURES.participants.cbElena,
      SEED_FIXTURES.nonprofits.communityBridge,
      'Elena Rostova',
      'CB-2026-0101',
      'active',
      now
    );
    insertParticipant.run(
      SEED_FIXTURES.participants.cbMarcus,
      SEED_FIXTURES.nonprofits.communityBridge,
      'Marcus Holloway',
      'CB-2026-0102',
      'active',
      now
    );
    insertParticipant.run(
      SEED_FIXTURES.participants.cbInactive,
      SEED_FIXTURES.nonprofits.communityBridge,
      'Samira Patel',
      'CB-2026-0103',
      'inactive',
      now
    );

    insertParticipant.run(
      SEED_FIXTURES.participants.hhClaire,
      SEED_FIXTURES.nonprofits.harborHope,
      'Claire Bennett',
      'HH-2026-0201',
      'active',
      now
    );
    insertParticipant.run(
      SEED_FIXTURES.participants.hhDevon,
      SEED_FIXTURES.nonprofits.harborHope,
      'Devon Brooks',
      'HH-2026-0202',
      'active',
      now
    );

    const insertFund = db.prepare(
      'INSERT INTO funds (id, nonprofit_id, name, fiscal_year, allocated_cents, committed_cents, paid_cents, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    );
    insertFund.run(
      SEED_FIXTURES.funds.cbHousing,
      SEED_FIXTURES.nonprofits.communityBridge,
      'Emergency Housing & Utilities Grant',
      2026,
      1_000_000, // $10,000.00
      0,
      0,
      now
    );
    insertFund.run(
      SEED_FIXTURES.funds.cbTransit,
      SEED_FIXTURES.nonprofits.communityBridge,
      'Transportation & Mobility Fund',
      2026,
      250_000, // $2,500.00
      0,
      0,
      now
    );
    insertFund.run(
      SEED_FIXTURES.funds.hhStabilization,
      SEED_FIXTURES.nonprofits.harborHope,
      'Family Stabilization Grant',
      2026,
      500_000, // $5,000.00
      0,
      0,
      now
    );

    const insertReq = db.prepare(
      `
      INSERT INTO assistance_requests (
        id, nonprofit_id, participant_id, fund_id, created_by_staff_id,
        purpose, category, amount_cents, status, version, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'Pending', 1, ?, ?)
      `
    );
    insertReq.run(
      SEED_FIXTURES.requests.cbPendingTransit,
      SEED_FIXTURES.nonprofits.communityBridge,
      SEED_FIXTURES.participants.cbMarcus,
      SEED_FIXTURES.funds.cbTransit,
      SEED_FIXTURES.staff.cbCaseWorker,
      'Monthly regional bus pass for job interviews',
      'transportation',
      15_000, // $150.00
      now,
      now
    );
    insertReq.run(
      SEED_FIXTURES.requests.hhPendingStabilization,
      SEED_FIXTURES.nonprofits.harborHope,
      SEED_FIXTURES.participants.hhClaire,
      SEED_FIXTURES.funds.hhStabilization,
      SEED_FIXTURES.staff.hhCaseWorker,
      'Past-due winter electric utility bill',
      'utilities',
      40_000, // $400.00
      now,
      now
    );

    return {
      seeded: true,
      reason: options.reset ? 'Database reset and seeded with synthetic fixtures.' : 'Database seeded.',
    };
  });

  return tx.immediate();
}

function parseCliArgs(argv: string[]): { reset: boolean; dbPath?: string } {
  let reset = false;
  let dbPath: string | undefined;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--reset') {
      reset = true;
    } else if (arg === '--db' && i + 1 < argv.length) {
      dbPath = argv[i + 1];
      i += 1;
    }
  }
  return { reset, dbPath };
}

const isEntrypoint =
  process.argv[1] !== undefined &&
  pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;

if (isEntrypoint) {
  const { reset, dbPath } = parseCliArgs(process.argv.slice(2));
  const resolved = resolveDbPath(dbPath);
  const db = openDatabase(resolved);
  try {
    const result = seedDatabase(db, { reset });
    console.error(`[seed] db=${resolved} seeded=${String(result.seeded)} message="${result.reason}"`);
  } finally {
    db.close();
  }
}
