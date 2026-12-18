import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SEED_FIXTURES } from '../src/db/seed.js';
import { createTempSeededDb, type TempDbHandle } from './helpers/test-db.js';

const SERVER_ENTRY = path.resolve(process.cwd(), 'dist/index.js');

async function withMcpClient<T>(
  dbPath: string,
  staffId: string | undefined,
  fn: (client: Client, stderrLogs: string[]) => Promise<T>
): Promise<T> {
  const env: Record<string, string> = {};
  for (const [key, val] of Object.entries(process.env)) {
    if (val !== undefined) {
      env[key] = val;
    }
  }
  env.BRIDGE_DB_PATH = dbPath;
  if (staffId !== undefined) {
    env.BRIDGE_STAFF_ID = staffId;
  } else {
    delete env.BRIDGE_STAFF_ID;
  }

  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [SERVER_ENTRY],
    env,
    stderr: 'pipe',
  });

  const stderrLogs: string[] = [];
  transport.stderr?.on('data', (chunk) => {
    stderrLogs.push(String(chunk));
  });

  const client = new Client(
    { name: 'bonterra-e2e-test-client', version: '1.0.0' },
    { capabilities: {} }
  );

  await client.connect(transport);
  try {
    return await fn(client, stderrLogs);
  } finally {
    await client.close();
  }
}

function parseToolJson(result: { content?: unknown[]; structuredContent?: unknown }): Record<string, unknown> {
  if (result.structuredContent && typeof result.structuredContent === 'object') {
    return result.structuredContent as Record<string, unknown>;
  }
  const first = Array.isArray(result.content)
    ? (result.content[0] as { type?: string; text?: string } | undefined)
    : undefined;
  if (first?.type === 'text' && typeof first.text === 'string') {
    return JSON.parse(first.text) as Record<string, unknown>;
  }
  throw new Error('Unexpected tool result payload');
}

describe('MCP End-to-End Stdio Protocol Verification', () => {
  let handle: TempDbHandle;

  beforeEach(() => {
    handle = createTempSeededDb();
  });

  afterEach(() => {
    handle.cleanup();
  });

  it('discovers all 10 tools and completes full create -> approve -> pay -> summary lifecycle over stdio MCP', async () => {
    let createdRequestId = '';

    // 1. Case Worker session: discover tools, verify whoami, lookup participant/fund, create $300 request
    await withMcpClient(handle.dbPath, SEED_FIXTURES.staff.cbCaseWorker, async (client, stderrLogs) => {
      const listed = await client.listTools();
      const toolNames = listed.tools.map((t) => t.name).sort();
      expect(toolNames).toEqual([
        'approve_assistance_request',
        'create_assistance_request',
        'get_assistance_request',
        'get_funding_summary',
        'list_assistance_requests',
        'list_funds',
        'list_participants',
        'record_payment',
        'reject_assistance_request',
        'whoami',
      ]);

      // Verify schemas forbid extra properties (e.g. caller cannot pass staff_id/role)
      const createTool = listed.tools.find((t) => t.name === 'create_assistance_request')!;
      expect(createTool.inputSchema.additionalProperties).toBe(false);

      const whoamiRes = await client.callTool({ name: 'whoami', arguments: {} });
      expect(whoamiRes.isError).toBeFalsy();
      expect(parseToolJson(whoamiRes as never)).toMatchObject({
        staff_id: SEED_FIXTURES.staff.cbCaseWorker,
        role: 'case_worker',
        nonprofit_id: SEED_FIXTURES.nonprofits.communityBridge,
      });

      const createRes = await client.callTool({
        name: 'create_assistance_request',
        arguments: {
          participant_id: SEED_FIXTURES.participants.cbElena,
          fund_id: SEED_FIXTURES.funds.cbHousing,
          category: 'rent',
          purpose: 'E2E MCP rent assistance',
          amount_cents: 30_000,
        },
      });
      expect(createRes.isError).toBeFalsy();
      const createPayload = parseToolJson(createRes as never) as {
        request: { id: string; status: string; amount_cents: number };
      };
      expect(createPayload.request.status).toBe('Pending');
      expect(createPayload.request.amount_cents).toBe(30_000);
      createdRequestId = createPayload.request.id;

      // Case worker cannot approve
      const unauthApprove = await client.callTool({
        name: 'approve_assistance_request',
        arguments: { request_id: createdRequestId },
      });
      expect(unauthApprove.isError).toBe(true);
      expect(parseToolJson(unauthApprove as never)).toMatchObject({
        ok: false,
        error: { code: 'FORBIDDEN' },
      });

      // Logs went to stderr (never stdout, which carried clean JSON-RPC)
      expect(stderrLogs.join('')).toContain('server_starting');
    });

    // 2. Program Manager session: approve request, verify repeated approval fails
    await withMcpClient(handle.dbPath, SEED_FIXTURES.staff.cbManager, async (client) => {
      const approveRes = await client.callTool({
        name: 'approve_assistance_request',
        arguments: {
          request_id: createdRequestId,
          decision_reason: 'Approved via E2E MCP client',
        },
      });
      expect(approveRes.isError).toBeFalsy();
      expect(parseToolJson(approveRes as never)).toMatchObject({
        request: { id: createdRequestId, status: 'Approved' },
        fund: {
          id: SEED_FIXTURES.funds.cbHousing,
          committed_cents: 30_000,
          paid_cents: 0,
          available_cents: 970_000,
        },
      });

      // Repeated approval must fail without reserving again
      const repeatApprove = await client.callTool({
        name: 'approve_assistance_request',
        arguments: { request_id: createdRequestId },
      });
      expect(repeatApprove.isError).toBe(true);
      expect(parseToolJson(repeatApprove as never)).toMatchObject({
        ok: false,
        error: { code: 'INVALID_STATE_TRANSITION' },
      });
    });

    // 3. Finance Staff session: record payment, verify retry fails, verify final funding summary
    await withMcpClient(handle.dbPath, SEED_FIXTURES.staff.cbFinance, async (client) => {
      const payRes = await client.callTool({
        name: 'record_payment',
        arguments: {
          request_id: createdRequestId,
          payment_note: 'Simulated disbursement',
        },
      });
      expect(payRes.isError).toBeFalsy();
      expect(parseToolJson(payRes as never)).toMatchObject({
        request: { id: createdRequestId, status: 'Paid' },
        fund: {
          id: SEED_FIXTURES.funds.cbHousing,
          committed_cents: 0,
          paid_cents: 30_000,
          available_cents: 970_000,
        },
      });

      // Payment retry must fail with ALREADY_PAID
      const retryPay = await client.callTool({
        name: 'record_payment',
        arguments: { request_id: createdRequestId },
      });
      expect(retryPay.isError).toBe(true);
      expect(parseToolJson(retryPay as never)).toMatchObject({
        ok: false,
        error: { code: 'ALREADY_PAID' },
      });

      const summaryRes = await client.callTool({
        name: 'get_funding_summary',
        arguments: {},
      });
      expect(summaryRes.isError).toBeFalsy();
      expect(parseToolJson(summaryRes as never)).toMatchObject({
        nonprofit_id: SEED_FIXTURES.nonprofits.communityBridge,
        totals: {
          allocated_cents: 1_250_000,
          committed_cents: 0,
          paid_cents: 30_000,
          available_cents: 1_220_000,
        },
      });
    });
  });

  it('rejects missing identity, unknown identity, cross-tenant access, and injected extra args over MCP', async () => {
    // Missing identity (with listTools active so outputSchema validator is exercised on errors)
    await withMcpClient(handle.dbPath, undefined, async (client) => {
      await client.listTools();
      const res = await client.callTool({ name: 'list_funds', arguments: {} });
      expect(res.isError).toBe(true);
      expect(parseToolJson(res as never)).toMatchObject({
        ok: false,
        error: { code: 'MISSING_IDENTITY' },
      });
    });

    // Unknown identity
    await withMcpClient(handle.dbPath, 'staff_does_not_exist', async (client) => {
      await client.listTools();
      const res = await client.callTool({ name: 'list_funds', arguments: {} });
      expect(res.isError).toBe(true);
      expect(parseToolJson(res as never)).toMatchObject({
        ok: false,
        error: { code: 'UNKNOWN_IDENTITY' },
      });
    });

    // Cross-nonprofit access & invalid/injected inputs
    await withMcpClient(handle.dbPath, SEED_FIXTURES.staff.cbCaseWorker, async (client) => {
      await client.listTools();
      const crossTenant = await client.callTool({
        name: 'get_assistance_request',
        arguments: { request_id: SEED_FIXTURES.requests.hhPendingStabilization },
      });
      expect(crossTenant.isError).toBe(true);
      expect(parseToolJson(crossTenant as never)).toMatchObject({
        ok: false,
        error: { code: 'FORBIDDEN' },
      });

      // Attempt to inject role/staff_id in tool arguments -> rejected by strict schema
      const injectedArgs = await client.callTool({
        name: 'whoami',
        arguments: { staff_id: SEED_FIXTURES.staff.hhManager, role: 'program_manager' },
      });
      expect(injectedArgs.isError).toBe(true);

      // Invalid negative float amount_cents -> rejected
      const badAmount = await client.callTool({
        name: 'create_assistance_request',
        arguments: {
          participant_id: SEED_FIXTURES.participants.cbElena,
          fund_id: SEED_FIXTURES.funds.cbHousing,
          category: 'rent',
          purpose: 'Invalid amount test',
          amount_cents: -50.5,
        },
      });
      expect(badAmount.isError).toBe(true);
    });
  });

  it('supports --staff-id CLI override and fails fast with exit code 1 under --strict-startup', async () => {
    const { spawn } = await import('node:child_process');

    // 1. --strict-startup with missing identity exits non-zero immediately
    const strictExitCode = await new Promise<number | null>((resolve, reject) => {
      const child = spawn(
        process.execPath,
        [SERVER_ENTRY, '--db', handle.dbPath, '--strict-startup'],
        {
          env: { ...process.env, BRIDGE_STAFF_ID: '' },
          stdio: ['pipe', 'pipe', 'pipe'],
        }
      );
      child.on('error', reject);
      child.on('close', resolve);
    });
    expect(strictExitCode).toBe(1);

    // 2. --staff-id CLI flag works without BRIDGE_STAFF_ID env var
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [SERVER_ENTRY, '--db', handle.dbPath, '--staff-id', SEED_FIXTURES.staff.hhManager],
      env: { PATH: process.env.PATH ?? '' },
      stderr: 'pipe',
    });
    const client = new Client(
      { name: 'cli-flag-test-client', version: '1.0.0' },
      { capabilities: {} }
    );
    await client.connect(transport);
    try {
      const res = await client.callTool({ name: 'whoami', arguments: {} });
      expect(res.isError).toBeFalsy();
      expect(parseToolJson(res as never)).toMatchObject({
        staff_id: SEED_FIXTURES.staff.hhManager,
        role: 'program_manager',
        nonprofit_id: SEED_FIXTURES.nonprofits.harborHope,
      });
    } finally {
      await client.close();
    }
  });
});
