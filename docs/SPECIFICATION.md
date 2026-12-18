# Emergency Assistance Funding MCP Server — Technical Specification

**Version:** 1.0 (Initial Specification — Pre-Implementation)  
**Status:** Baseline Approved for Implementation  
**Target Stack:** Node.js v20 LTS, TypeScript 5.x, `@modelcontextprotocol/sdk` (stdio), Zod, SQLite (`better-sqlite3`, WAL mode)

---

## 1. Requirements

### 1.1 Users & Roles
Every caller resolves to a single active staff identity bound to one nonprofit and one role:
- **Case Worker (`case_worker`)**: Looks up participants/funds/requests/summaries; submits new assistance requests.
- **Program Manager (`program_manager`)**: Looks up participants/funds/requests/summaries; approves or rejects `Pending` requests.
- **Finance Staff (`finance_staff`)**: Looks up participants/funds/requests/summaries; records simulated payments against `Approved` requests.

### 1.2 Goals & Non-Goals
- **Goals**: Headless stdio MCP server; atomic budget reservation; strict cent-level USD arithmetic; single-payment enforcement; multi-tenant nonprofit isolation; persistent local storage with repeatable seed/reset; structured schemas and errors.
- **Non-Goals**: Web UI, real banking/ACH integration, live OAuth server implementation, cloud deployment, LLM/agent orchestration inside the server, MCP resources/prompts, participant intake, partial payments, cancellations, refunds, or external payment failure simulation.

### 1.3 Formal Requirement IDs
| ID | Category | Requirement |
| :--- | :--- | :--- |
| `REQ-FUNC-01` | Workflow | All roles can list/get participants, funds, assistance requests, and funding summaries scoped to their nonprofit. |
| `REQ-FUNC-02` | Workflow | Case workers can create `Pending` requests for active participants in their nonprofit against a nonprofit fund; creation does not reserve funds. |
| `REQ-FUNC-03` | Workflow | Program managers can approve a `Pending` request, reserving `amount_cents` from `available_cents` into `committed_cents`. |
| `REQ-FUNC-04` | Workflow | Program managers can reject a `Pending` request with optional reason; funding balances remain unchanged. |
| `REQ-FUNC-05` | Workflow | Finance staff can record full payment against an `Approved` request, moving `amount_cents` from `committed_cents` to `paid_cents` without changing `available_cents`. |
| `REQ-FUNC-06` | Immutability | Requests cannot be edited after submission. |
| `REQ-FIN-01` | Monetary | All monetary amounts are positive integers in USD cents (`amount_cents > 0`), with zero floating-point arithmetic. |
| `REQ-FIN-02` | Invariant | For every fund at all times: `committed_cents >= 0`, `paid_cents >= 0`, `allocated_cents >= 0`, and `committed_cents + paid_cents <= allocated_cents`. |
| `REQ-CONC-01` | Concurrency | Approval and fund reservation are atomic (`BEGIN IMMEDIATE` + guarded SQL update + DB `CHECK` constraint) so competing approvals cannot overspend a fund. |
| `REQ-IDEM-01` | Retries | Repeated approvals, rejections, or payments on already-transitioned requests fail cleanly with zero duplicate financial effects; optional `client_request_id` makes request creation safely retryable. |
| `REQ-AUTH-01` | Identity | Caller identity is resolved server-side from launcher/env configuration (`--staff-id` / `BRIDGE_STAFF_ID`), never from tool arguments; missing, unknown, or inactive identities are rejected fail-closed. |
| `REQ-AUTH-02` | RBAC | Role restrictions are enforced server-side before any state change; unauthorized actions leave business state unchanged. |
| `REQ-AUTH-03` | Isolation | All reads and writes enforce `nonprofit_id` ownership; cross-nonprofit access is rejected without leaking foreign record details. |
| `REQ-AUTH-04` | Hardening | Tool arguments, prompts, and stored text fields are treated as untrusted data and never grant permissions or alter query structure. |
| `REQ-OPS-01` | Operations | Persistent SQLite storage with separate repeatable seed/reset CLI for two synthetic nonprofits; stdio protocol on `stdout`, structured logs exclusively on `stderr`. |

### 1.4 Key Assumptions
1. USD is the sole currency; callers pass integer `amount_cents` (max `100_000_000` cents / `$1,000,000.00` per request) to eliminate IEEE-754 rounding errors at the boundary.
2. Only `active` participants can receive new assistance requests; existing requests for inactive participants remain readable/processable.
3. Database path defaults to `./data/bonterra.db` and is configurable via `BRIDGE_DB_PATH` or `--db`.

---

## 2. Business Behavior

### 2.1 Request State Machine
- **States**: `Pending`, `Approved`, `Rejected`, `Paid`
- **Permitted Transitions**:
  - `Pending -> Approved` (`approve_assistance_request`)
  - `Pending -> Rejected` (`reject_assistance_request`)
  - `Approved -> Paid` (`record_payment`)
- All other transitions (e.g., `Pending -> Paid`, `Approved -> Approved`, `Approved -> Rejected`, `Rejected -> Approved`, `Paid -> Paid`) are **forbidden** and return `INVALID_STATE_TRANSITION` (or `ALREADY_PAID` when paying a `Paid` request).

### 2.2 Budget Calculations
For each fund:
- `available_cents = allocated_cents - committed_cents - paid_cents`
- **Submit (`Pending`)**: `committed_cents` unchanged, `paid_cents` unchanged, `available_cents` unchanged.
- **Approve (`Pending -> Approved`)**: Requires `available_cents >= amount_cents`. Updates `committed_cents += amount_cents`; `available_cents` decreases by `amount_cents`.
- **Reject (`Pending -> Rejected`)**: `committed_cents`, `paid_cents`, `available_cents` unchanged.
- **Pay (`Approved -> Paid`)**: Requires `committed_cents >= amount_cents`. Updates `committed_cents -= amount_cents`, `paid_cents += amount_cents`. `available_cents` remains unchanged.

### 2.3 Validation & Retry Behavior
- Every tool input is validated strictly (unknown fields rejected via Zod `.strict()`, trimmed strings checked for non-empty length, IDs non-empty, `amount_cents` positive safe integer).
- **Approval / Rejection / Payment retries**: Non-reentrant by design. Re-invoking `approve_assistance_request` on an `Approved` request or `record_payment` on a `Paid` request fails with a structured conflict error (`INVALID_STATE_TRANSITION` / `ALREADY_PAID`) and leaves balances unchanged.
- **Creation retries**: Callers may supply an optional `client_request_id` (unique per nonprofit + staff creator). Replaying the exact same payload returns the existing request (`idempotent_replay: true`); reusing the key with different payload parameters fails with `IDEMPOTENCY_CONFLICT`.

---

## 3. Data Model

### 3.1 Entities & Relationships
- `nonprofits` (`id`, `name`, `created_at`) — root tenant boundary.
- `staff_identities` (`id`, `nonprofit_id -> nonprofits.id`, `display_name`, `email`, `role`, `active`) — trusted server-side actors.
- `participants` (`id`, `nonprofit_id -> nonprofits.id`, `full_name`, `case_reference`, `status`, `created_at`).
- `funds` (`id`, `nonprofit_id -> nonprofits.id`, `name`, `fiscal_year`, `allocated_cents`, `committed_cents`, `paid_cents`, `created_at`) with DB constraint `CHECK (committed_cents + paid_cents <= allocated_cents)`.
- `assistance_requests` (`id`, `nonprofit_id`, `participant_id`, `fund_id`, `created_by_staff_id`, `purpose`, `category`, `amount_cents`, `status`, `client_request_id`, `request_payload_hash`, `decision_by_staff_id`, `decision_reason`, `decided_at`, `paid_by_staff_id`, `payment_reference`, `paid_at`, `version`, `created_at`, `updated_at`).
- `audit_events` (`id`, `nonprofit_id`, `request_id`, `fund_id`, `actor_staff_id`, `actor_role`, `action`, `amount_cents`, `details_json`, `created_at`) — immutable append-only audit trail.

### 3.2 Exact Monetary Arithmetic
All monetary fields are 64-bit signed SQLite `INTEGER` values representing USD cents. Formatted strings (e.g., `"$300.00"`) are derived purely for presentation using integer quotient/remainder formatting (`formatUsd(cents)`), never used as inputs to arithmetic.

---

## 4. MCP Interface

All tools communicate over MCP `stdio`. Application logs go exclusively to `stderr`. All tools enforce strict schemas, return both human-readable JSON text content and `structuredContent` on success, and report domain/auth/validation failures with `isError: true` and a machine-readable JSON error envelope in `content[0].text` (`{ ok: false, error: { code, message, details? } }`, omitting `structuredContent` on errors per `@modelcontextprotocol/sdk` client `outputSchema` validation behavior).

| Tool Name | Permitted Roles | Side Effects | Key Inputs | Key Outputs |
| :--- | :--- | :--- | :--- | :--- |
| `whoami` | All 3 roles | None | `{}` | Resolved `staff_id`, `display_name`, `role`, `nonprofit_id`, `nonprofit_name` |
| `list_participants` | All 3 roles | None | `{ search?, status? }` | `{ participants: [...] }` (tenant-filtered) |
| `list_funds` | All 3 roles | None | `{}` | `{ funds: [{ ..., allocated_cents, committed_cents, paid_cents, available_cents, formatted }] }` |
| `get_funding_summary` | All 3 roles | None | `{}` | Nonprofit totals (`allocated`, `committed`, `paid`, `available`), request counts by status, per-fund breakdown |
| `list_assistance_requests` | All 3 roles | None | `{ status?, participant_id?, fund_id? }` | `{ requests: [...] }` (tenant-filtered) |
| `get_assistance_request` | All 3 roles | None | `{ request_id }` | `{ request: {...} }` |
| `create_assistance_request` | `case_worker` | Inserts `Pending` request + audit event | `{ participant_id, fund_id, category, purpose, amount_cents, client_request_id? }` | `{ request, idempotent_replay }` |
| `approve_assistance_request` | `program_manager` | `Pending -> Approved`, reserves funds, audit event | `{ request_id, decision_reason? }` | `{ request, fund }` |
| `reject_assistance_request` | `program_manager` | `Pending -> Rejected`, no fund change, audit event | `{ request_id, decision_reason? }` | `{ request }` |
| `record_payment` | `finance_staff` | `Approved -> Paid`, committed -> paid, audit event | `{ request_id, payment_note? }` | `{ request, fund }` |

**Error Codes**: `UNAUTHORIZED` (`MISSING_IDENTITY`, `UNKNOWN_IDENTITY`, `INACTIVE_IDENTITY`), `FORBIDDEN` (role mismatch or cross-nonprofit access), `NOT_FOUND`, `VALIDATION_ERROR`, `PARTICIPANT_INACTIVE`, `INSUFFICIENT_FUNDS`, `INVALID_STATE_TRANSITION`, `ALREADY_PAID`, `IDEMPOTENCY_CONFLICT`, `CONCURRENCY_CONFLICT`.

---

## 5. Permissions & Tenant Boundary Enforcement

1. **Server-Side Identity Resolution**: On startup/invocation, the server reads `--staff-id` (or `BRIDGE_STAFF_ID`). Tool schemas explicitly forbid identity/tenant override fields (`.strict()`).
2. **Fail-Closed Gate**: Every tool call first calls `resolveCallerContext(db, configuredStaffId)`. If missing, unknown, or inactive, the tool immediately fails with `UNAUTHORIZED` before inspecting or mutating any business records.
3. **Role Check**: Mutating tools verify `caller.role` against the tool's allow-list (`create -> case_worker`, `approve/reject -> program_manager`, `record_payment -> finance_staff`).
4. **Nonprofit Boundary**:
   - All list queries include `WHERE nonprofit_id = ?` bound to `caller.nonprofit_id`.
   - Single-record lookups check existence; if the record exists under another `nonprofit_id`, the server immediately returns `FORBIDDEN` with a generic message (`"Access denied: record does not belong to your nonprofit"`) without exposing any foreign attributes.

---

## 6. Acceptance Criteria (Including Failure Cases)

1. **Happy Path + Balance Conservation**: Fund `$10,000.00` (`1,000,000` cents). Case worker creates `$300.00` (`30_000` cents) request -> fund remains `$10,000.00` available, `$0` committed, `$0` paid. Program manager approves -> `$300.00` committed, `$0` paid, `$9,700.00` available. Finance records payment -> `$0` committed, `$300.00` paid, `$9,700.00` available.
2. **Insufficient Funding**: Fund has `$500.00` available; manager approves `$600.00` request -> fails with `INSUFFICIENT_FUNDS`; request remains `Pending`, fund unchanged.
3. **Competing Approvals**: Fund has `$1,000.00` available; two `Pending` requests for `$700.00` and `$600.00` are approved concurrently (in-process and multi-process) -> exactly one succeeds (`Approved`), the other fails with `INSUFFICIENT_FUNDS`; `committed_cents <= allocated_cents`.
4. **Repeated Approval & Payment Retry**: Approving an already `Approved` request fails with `INVALID_STATE_TRANSITION`; paying an already `Paid` request fails with `ALREADY_PAID`; paying a `Pending` or `Rejected` request fails with `INVALID_STATE_TRANSITION`. Zero double-deductions.
5. **Role Restrictions**: Case worker calling `approve_assistance_request` -> `FORBIDDEN`; Finance calling `create_assistance_request` -> `FORBIDDEN`; Manager calling `record_payment` -> `FORBIDDEN`. State unchanged.
6. **Cross-Nonprofit Isolation**: Staff from `np_community_bridge` querying/approving/paying `req_hh_seed_001` or `part_hh_001` or `fund_hh_stabilization` (belonging to `np_harbor_hope`) -> `FORBIDDEN`, zero data leakage, state unchanged.
7. **Missing/Unknown Identity & Invalid Inputs**: Unset or unknown `BRIDGE_STAFF_ID` -> `UNAUTHORIZED`; negative/zero/float `amount_cents`, empty `purpose`, or unexpected `role` argument -> `VALIDATION_ERROR`, state unchanged.

---

## 7. Implementation Methodology

See [IMPLEMENTATION_PLAN.md](./IMPLEMENTATION_PLAN.md) for ordered tasks, dependencies, completion criteria, verification gates, and AI coding agent scoping/review controls.

---

## 8. Production Security (HTTP-Hosted MCP + OAuth 2.1)

In production over Streamable HTTP:
1. **OAuth 2.1 + MCP Authorization**: The MCP server acts as an OAuth 2.0 Protected Resource (RFC 9728 metadata at `/.well-known/oauth-protected-resource`), advertising its trusted Authorization Server (e.g., Auth0, Okta, Entra ID) and requiring audience-restricted access tokens (`aud` matching the MCP server's canonical resource URI per RFC 8707).
2. **Token Validation Middleware**: On every HTTP request, validate `Authorization: Bearer <jwt>` signature against the IdP's cached JWKS, check `iss`, `aud`, `exp`, `nbf`, and required scopes (e.g., `assistance:read`, `assistance:write`). Reject invalid/expired tokens with HTTP `401` and `WWW-Authenticate` challenge.
3. **Claims-to-Tenant & Role Mapping**: Extract immutable subject `sub` and organization claim (e.g., `org_id`) from the verified token—never from MCP tool parameters—and resolve `(idp_sub, org_id)` against the database's `staff_identities` / membership table to derive `nonprofit_id` and application role (`case_worker`, `program_manager`, `finance_staff`). Enforce defense-in-depth with per-tenant SQL scoping (or Postgres Row-Level Security using `SET LOCAL app.nonprofit_id`) and rate limiting/audit logging.

---

## 9. Open Questions & Documented Assumptions

1. **Q**: Can a single staff member hold multiple roles or belong to multiple nonprofits?  
   **Assumption**: For v1, 1 staff identity = 1 nonprofit + 1 role; production can introduce an explicit `staff_memberships` join table keyed by `(user_id, nonprofit_id)`.
2. **Q**: Should rejected requests allow resubmission or remain immutable?  
   **Assumption**: Requests are immutable once created (`REQ-FUNC-06`); a case worker submits a new request if corrections are needed.
3. **Q**: Should `amount_cents` also accept a dollar string for convenience?  
   **Assumption**: Requiring integer `amount_cents` avoids ambiguous decimal parsing (`"$1,000"` vs `"1000.00"`), and MCP tool descriptions clearly document USD cents.
