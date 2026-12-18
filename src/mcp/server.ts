import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type Database from 'better-sqlite3';
import { resolveCallerContext } from '../domain/auth.js';
import { toErrorEnvelope } from '../domain/errors.js';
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
} from '../domain/service.js';
import type { CallerContext } from '../domain/types.js';
import {
  ApproveOrRejectInputSchema,
  ApproveRequestOutputSchema,
  CreateRequestInputSchema,
  CreateRequestOutputSchema,
  EmptyInputSchema,
  FundingSummaryOutputSchema,
  GetRequestInputSchema,
  GetRequestOutputSchema,
  ListFundsOutputSchema,
  ListParticipantsInputSchema,
  ListParticipantsOutputSchema,
  ListRequestsInputSchema,
  ListRequestsOutputSchema,
  RecordPaymentInputSchema,
  RecordPaymentOutputSchema,
  RejectRequestOutputSchema,
  WhoAmIOutputSchema,
} from './schemas.js';

export interface ServerConfig {
  db: Database.Database;
  staffId: string | undefined;
  logger?: (message: string) => void;
}

function okResult<T extends object>(payload: T) {
  return {
    content: [
      {
        type: 'text' as const,
        text: JSON.stringify(payload, null, 2),
      },
    ],
    structuredContent: payload as Record<string, unknown>,
  };
}

function errorResult(
  toolName: string,
  err: unknown,
  log: (msg: string) => void
) {
  const envelope = toErrorEnvelope(err);
  log(
    JSON.stringify({
      level: 'warn',
      event: 'tool_error',
      tool: toolName,
      code: envelope.error.code,
      message: envelope.error.message,
    })
  );
  return {
    content: [
      {
        type: 'text' as const,
        text: JSON.stringify(envelope, null, 2),
      },
    ],
    isError: true as const,
  };
}

export function createEmergencyAssistanceMcpServer(config: ServerConfig): McpServer {
  const log = config.logger ?? ((msg: string) => console.error(msg));

  const server = new McpServer({
    name: 'bonterra-emergency-assistance',
    version: '1.0.0',
  });

  const withCaller = <T extends object>(
    toolName: string,
    fn: (caller: CallerContext) => T
  ) => {
    try {
      const caller = resolveCallerContext(config.db, config.staffId);
      const result = fn(caller);
      return okResult(result);
    } catch (err) {
      return errorResult(toolName, err, log);
    }
  };

  server.registerTool(
    'whoami',
    {
      title: 'Resolve Caller Identity',
      description:
        'Returns the server-resolved staff identity, role, and nonprofit tenant for the current MCP session.',
      inputSchema: EmptyInputSchema,
      outputSchema: WhoAmIOutputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
      },
    },
    async () =>
      withCaller('whoami', (caller) => ({
        staff_id: caller.staffId,
        display_name: caller.displayName,
        email: caller.email,
        role: caller.role,
        nonprofit_id: caller.nonprofitId,
        nonprofit_name: caller.nonprofitName,
      }))
  );

  server.registerTool(
    'list_participants',
    {
      title: 'List Nonprofit Participants',
      description:
        'Lists participants belonging to the caller nonprofit, optionally filtered by search term or status.',
      inputSchema: ListParticipantsInputSchema,
      outputSchema: ListParticipantsOutputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
      },
    },
    async (args) =>
      withCaller('list_participants', (caller) => ({
        nonprofit_id: caller.nonprofitId,
        participants: listParticipants(config.db, caller, args),
      }))
  );

  server.registerTool(
    'list_funds',
    {
      title: 'List Nonprofit Funds',
      description:
        'Lists grant funding sources for the caller nonprofit with allocated, committed, paid, and available USD balances.',
      inputSchema: EmptyInputSchema,
      outputSchema: ListFundsOutputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
      },
    },
    async () =>
      withCaller('list_funds', (caller) => ({
        nonprofit_id: caller.nonprofitId,
        funds: listFunds(config.db, caller),
      }))
  );

  server.registerTool(
    'get_funding_summary',
    {
      title: 'Get Funding Summary',
      description:
        'Returns overall nonprofit funding totals (allocated, committed, paid, available), request counts by status, and per-fund breakdown.',
      inputSchema: EmptyInputSchema,
      outputSchema: FundingSummaryOutputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
      },
    },
    async () => withCaller('get_funding_summary', (caller) => getFundingSummary(config.db, caller))
  );

  server.registerTool(
    'list_assistance_requests',
    {
      title: 'List Assistance Requests',
      description:
        'Retrieves assistance requests belonging to the caller nonprofit, optionally filtered by status, participant_id, or fund_id.',
      inputSchema: ListRequestsInputSchema,
      outputSchema: ListRequestsOutputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
      },
    },
    async (args) =>
      withCaller('list_assistance_requests', (caller) => ({
        nonprofit_id: caller.nonprofitId,
        requests: listAssistanceRequests(config.db, caller, args),
      }))
  );

  server.registerTool(
    'get_assistance_request',
    {
      title: 'Get Assistance Request',
      description: 'Retrieves a single assistance request by ID within the caller nonprofit.',
      inputSchema: GetRequestInputSchema,
      outputSchema: GetRequestOutputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
      },
    },
    async (args) =>
      withCaller('get_assistance_request', (caller) => ({
        request: getAssistanceRequest(config.db, caller, args.request_id),
      }))
  );

  server.registerTool(
    'create_assistance_request',
    {
      title: 'Create Assistance Request',
      description:
        'Case worker only: creates a Pending assistance request for an active participant in the caller nonprofit without reserving funds. Amounts are positive integer USD cents.',
      inputSchema: CreateRequestInputSchema,
      outputSchema: CreateRequestOutputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
      },
    },
    async (args) =>
      withCaller('create_assistance_request', (caller) =>
        createAssistanceRequest(config.db, caller, args)
      )
  );

  server.registerTool(
    'approve_assistance_request',
    {
      title: 'Approve Assistance Request',
      description:
        'Program manager only: atomically transitions a Pending request to Approved and reserves the full amount from available into committed funds.',
      inputSchema: ApproveOrRejectInputSchema,
      outputSchema: ApproveRequestOutputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
      },
    },
    async (args) =>
      withCaller('approve_assistance_request', (caller) =>
        approveAssistanceRequest(config.db, caller, args)
      )
  );

  server.registerTool(
    'reject_assistance_request',
    {
      title: 'Reject Assistance Request',
      description:
        'Program manager only: transitions a Pending request to Rejected without modifying fund balances.',
      inputSchema: ApproveOrRejectInputSchema,
      outputSchema: RejectRequestOutputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
      },
    },
    async (args) =>
      withCaller('reject_assistance_request', (caller) =>
        rejectAssistanceRequest(config.db, caller, args)
      )
  );

  server.registerTool(
    'record_payment',
    {
      title: 'Record Simulated Payment',
      description:
        'Finance staff only: records a simulated full payment for an Approved request, moving amount_cents from committed to paid without changing available funding.',
      inputSchema: RecordPaymentInputSchema,
      outputSchema: RecordPaymentOutputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
      },
    },
    async (args) =>
      withCaller('record_payment', (caller) => recordPayment(config.db, caller, args))
  );

  return server;
}
