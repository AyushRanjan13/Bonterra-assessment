import { z } from 'zod';
import { MAX_REQUEST_AMOUNT_CENTS } from '../domain/money.js';

export const StaffRoleSchema = z.enum(['case_worker', 'program_manager', 'finance_staff']);
export const RequestStatusSchema = z.enum(['Pending', 'Approved', 'Rejected', 'Paid']);
export const RequestCategorySchema = z.enum([
  'rent',
  'utilities',
  'transportation',
  'food',
  'medical',
  'other',
]);
export const ParticipantStatusSchema = z.enum(['active', 'inactive']);

export const EmptyInputSchema = z.object({}).strict();

export const ListParticipantsInputSchema = z
  .object({
    search: z
      .string()
      .trim()
      .max(100)
      .optional()
      .describe('Optional case-insensitive filter matching participant full name or case reference.'),
    status: ParticipantStatusSchema.optional().describe('Optional filter: active or inactive.'),
  })
  .strict();

export const ListRequestsInputSchema = z
  .object({
    status: RequestStatusSchema.optional().describe('Filter by request status.'),
    participant_id: z.string().trim().min(1).max(100).optional().describe('Filter by participant ID.'),
    fund_id: z.string().trim().min(1).max(100).optional().describe('Filter by fund ID.'),
  })
  .strict();

export const GetRequestInputSchema = z
  .object({
    request_id: z.string().trim().min(1).max(100).describe('Assistance request ID.'),
  })
  .strict();

export const CreateRequestInputSchema = z
  .object({
    participant_id: z
      .string()
      .trim()
      .min(1)
      .max(100)
      .describe('Existing active participant ID within your nonprofit.'),
    fund_id: z.string().trim().min(1).max(100).describe('Funding source ID within your nonprofit.'),
    category: RequestCategorySchema.describe('Expense category.'),
    purpose: z
      .string()
      .trim()
      .min(1)
      .max(500)
      .describe('Clear description of the participant assistance purpose (1-500 chars).'),
    amount_cents: z
      .number()
      .int()
      .positive()
      .max(MAX_REQUEST_AMOUNT_CENTS)
      .describe('Positive integer amount in USD cents (e.g., 30000 for $300.00).'),
    client_request_id: z
      .string()
      .trim()
      .min(1)
      .max(128)
      .optional()
      .describe('Optional caller-supplied idempotency key for safe request creation retries.'),
  })
  .strict();

export const ApproveOrRejectInputSchema = z
  .object({
    request_id: z.string().trim().min(1).max(100).describe('Pending assistance request ID.'),
    decision_reason: z
      .string()
      .trim()
      .min(1)
      .max(500)
      .optional()
      .describe('Optional rationale recorded in the audit log.'),
  })
  .strict();

export const RecordPaymentInputSchema = z
  .object({
    request_id: z.string().trim().min(1).max(100).describe('Approved assistance request ID.'),
    payment_note: z
      .string()
      .trim()
      .min(1)
      .max(500)
      .optional()
      .describe('Optional note attached to the simulated payment audit event.'),
  })
  .strict();

export const ParticipantOutputSchema = z.object({
  id: z.string(),
  nonprofit_id: z.string(),
  full_name: z.string(),
  case_reference: z.string(),
  status: ParticipantStatusSchema,
  created_at: z.string(),
});

export const FundViewOutputSchema = z.object({
  id: z.string(),
  nonprofit_id: z.string(),
  name: z.string(),
  fiscal_year: z.number().int(),
  allocated_cents: z.number().int(),
  committed_cents: z.number().int(),
  paid_cents: z.number().int(),
  available_cents: z.number().int(),
  created_at: z.string(),
  formatted: z.object({
    allocated_usd: z.string(),
    committed_usd: z.string(),
    paid_usd: z.string(),
    available_usd: z.string(),
  }),
});

export const AssistanceRequestViewOutputSchema = z.object({
  id: z.string(),
  nonprofit_id: z.string(),
  participant_id: z.string(),
  fund_id: z.string(),
  created_by_staff_id: z.string(),
  purpose: z.string(),
  category: RequestCategorySchema,
  amount_cents: z.number().int(),
  amount_usd: z.string(),
  status: RequestStatusSchema,
  client_request_id: z.string().nullable(),
  decision_by_staff_id: z.string().nullable(),
  decision_reason: z.string().nullable(),
  decided_at: z.string().nullable(),
  paid_by_staff_id: z.string().nullable(),
  payment_reference: z.string().nullable(),
  paid_at: z.string().nullable(),
  version: z.number().int(),
  created_at: z.string(),
  updated_at: z.string(),
  participant_name: z.string().optional(),
  fund_name: z.string().optional(),
});

export const WhoAmIOutputSchema = z.object({
  staff_id: z.string(),
  display_name: z.string(),
  email: z.string(),
  role: StaffRoleSchema,
  nonprofit_id: z.string(),
  nonprofit_name: z.string(),
});

export const ListParticipantsOutputSchema = z.object({
  nonprofit_id: z.string(),
  participants: z.array(ParticipantOutputSchema),
});

export const ListFundsOutputSchema = z.object({
  nonprofit_id: z.string(),
  funds: z.array(FundViewOutputSchema),
});

export const FundingSummaryOutputSchema = z.object({
  nonprofit_id: z.string(),
  nonprofit_name: z.string(),
  totals: z.object({
    allocated_cents: z.number().int(),
    committed_cents: z.number().int(),
    paid_cents: z.number().int(),
    available_cents: z.number().int(),
    formatted: z.object({
      allocated_usd: z.string(),
      committed_usd: z.string(),
      paid_usd: z.string(),
      available_usd: z.string(),
    }),
  }),
  request_counts: z.object({
    Pending: z.number().int(),
    Approved: z.number().int(),
    Rejected: z.number().int(),
    Paid: z.number().int(),
    total: z.number().int(),
  }),
  funds: z.array(FundViewOutputSchema),
});

export const ListRequestsOutputSchema = z.object({
  nonprofit_id: z.string(),
  requests: z.array(AssistanceRequestViewOutputSchema),
});

export const GetRequestOutputSchema = z.object({
  request: AssistanceRequestViewOutputSchema,
});

export const CreateRequestOutputSchema = z.object({
  request: AssistanceRequestViewOutputSchema,
  idempotent_replay: z.boolean(),
});

export const ApproveRequestOutputSchema = z.object({
  request: AssistanceRequestViewOutputSchema,
  fund: FundViewOutputSchema,
});

export const RejectRequestOutputSchema = z.object({
  request: AssistanceRequestViewOutputSchema,
});

export const RecordPaymentOutputSchema = z.object({
  request: AssistanceRequestViewOutputSchema,
  fund: FundViewOutputSchema,
});
