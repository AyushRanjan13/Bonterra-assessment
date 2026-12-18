import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { openDatabase } from '../src/db/connection.js';
import { SEED_FIXTURES, seedDatabase } from '../src/db/seed.js';

const SERVER_ENTRY = path.resolve(process.cwd(), 'dist/index.js');
const DEMO_DB_PATH = path.resolve(process.cwd(), 'data/demo.db');

async function runAsStaff<T>(
  staffId: string,
  fn: (client: Client) => Promise<T>
): Promise<T> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined) env[k] = v;
  }
  env.BRIDGE_DB_PATH = DEMO_DB_PATH;
  env.BRIDGE_STAFF_ID = staffId;

  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [SERVER_ENTRY],
    env,
    stderr: 'pipe',
  });

  const client = new Client(
    { name: 'bonterra-demo-client', version: '1.0.0' },
    { capabilities: {} }
  );

  await client.connect(transport);
  try {
    return await fn(client);
  } finally {
    await client.close();
  }
}

function getStructured<T>(res: { structuredContent?: unknown; content?: unknown[] }): T {
  if (res.structuredContent) {
    return res.structuredContent as T;
  }
  const first = res.content?.[0] as { text?: string } | undefined;
  return JSON.parse(first?.text ?? '{}') as T;
}

async function main(): Promise<void> {
  console.log('=== Bonterra Emergency Assistance MCP Client Demo ===\n');

  // 1. Repeatable reset & seed
  const db = openDatabase(DEMO_DB_PATH);
  seedDatabase(db, { reset: true });
  db.close();
  console.log(`[Setup] Reset & seeded demo database at ${DEMO_DB_PATH}\n`);

  // 2. Case Worker: discover tools, inspect participants/funds, submit $300.00 request
  const requestId = await runAsStaff(SEED_FIXTURES.staff.cbCaseWorker, async (client) => {
    const { tools } = await client.listTools();
    console.log(`[MCP Discovery] Discovered ${tools.length} tools: ${tools.map((t) => t.name).join(', ')}`);

    const who = getStructured<{ display_name: string; role: string; nonprofit_name: string }>(
      (await client.callTool({ name: 'whoami', arguments: {} })) as never
    );
    console.log(`[Case Worker] Authenticated as ${who.display_name} (${who.role}) @ ${who.nonprofit_name}`);

    const fundsRes = getStructured<{ funds: Array<{ id: string; name: string; formatted: { available_usd: string } }> }>(
      (await client.callTool({ name: 'list_funds', arguments: {} })) as never
    );
    console.log(
      '[Funds Before]',
      fundsRes.funds.map((f) => `${f.id}: ${f.formatted.available_usd} available`).join(' | ')
    );

    const created = getStructured<{ request: { id: string; status: string; amount_usd: string } }>(
      (await client.callTool({
        name: 'create_assistance_request',
        arguments: {
          participant_id: SEED_FIXTURES.participants.cbElena,
          fund_id: SEED_FIXTURES.funds.cbHousing,
          category: 'rent',
          purpose: 'Emergency December rent assistance (demo)',
          amount_cents: 30_000,
        },
      })) as never
    );
    console.log(
      `[Created] Request ${created.request.id} | status=${created.request.status} | amount=${created.request.amount_usd}\n`
    );
    return created.request.id;
  });

  // 3. Program Manager: approve request ($10,000 -> $300 committed, $9,700 available)
  await runAsStaff(SEED_FIXTURES.staff.cbManager, async (client) => {
    const who = getStructured<{ display_name: string; role: string }>(
      (await client.callTool({ name: 'whoami', arguments: {} })) as never
    );
    console.log(`[Program Manager] Authenticated as ${who.display_name} (${who.role})`);

    const approved = getStructured<{
      request: { id: string; status: string };
      fund: { formatted: { committed_usd: string; paid_usd: string; available_usd: string } };
    }>(
      (await client.callTool({
        name: 'approve_assistance_request',
        arguments: {
          request_id: requestId,
          decision_reason: 'Verified landlord ledger',
        },
      })) as never
    );
    console.log(
      `[Approved] ${approved.request.id} -> status=${approved.request.status} | Housing Fund: committed=${approved.fund.formatted.committed_usd}, paid=${approved.fund.formatted.paid_usd}, available=${approved.fund.formatted.available_usd}\n`
    );
  });

  // 4. Finance Staff: record simulated payment & retrieve final funding summary
  await runAsStaff(SEED_FIXTURES.staff.cbFinance, async (client) => {
    const who = getStructured<{ display_name: string; role: string }>(
      (await client.callTool({ name: 'whoami', arguments: {} })) as never
    );
    console.log(`[Finance Staff] Authenticated as ${who.display_name} (${who.role})`);

    const paid = getStructured<{
      request: { id: string; status: string; payment_reference: string };
      fund: { formatted: { committed_usd: string; paid_usd: string; available_usd: string } };
    }>(
      (await client.callTool({
        name: 'record_payment',
        arguments: {
          request_id: requestId,
          payment_note: 'Simulated EFT disbursement',
        },
      })) as never
    );
    console.log(
      `[Paid] ${paid.request.id} -> status=${paid.request.status}, ref=${paid.request.payment_reference} | Housing Fund: committed=${paid.fund.formatted.committed_usd}, paid=${paid.fund.formatted.paid_usd}, available=${paid.fund.formatted.available_usd}\n`
    );

    const summary = getStructured<Record<string, unknown>>(
      (await client.callTool({ name: 'get_funding_summary', arguments: {} })) as never
    );
    console.log('[Final Funding Summary]');
    console.log(JSON.stringify(summary, null, 2));
  });
}

main().catch((err) => {
  console.error('Demo failed:', err);
  process.exit(1);
});
