# Traceability Matrix, Concurrency Verification & AI Workflow Evidence

## 1. Requirement-to-Implementation-to-Test Traceability

| Req ID | Implementation | Automated Tests | Result |
| :--- | :--- | :--- | :--- |
| `REQ-FUNC-01` | `src/domain/service.ts` (`listParticipants`, `listFunds`, `getFundingSummary`, `listAssistanceRequests`, `getAssistanceRequest`), `src/mcp/server.ts` | `tests/security.test.ts` (all 3 roles read), `tests/mcp-e2e.test.ts` (`listTools`, `get_funding_summary`) | Verified (Pass) |
| `REQ-FUNC-02` | `src/domain/service.ts` (`createAssistanceRequest`) | `tests/domain.test.ts` (happy path, inactive participant), `tests/mcp-e2e.test.ts` | Verified (Pass) |
| `REQ-FUNC-03` | `src/domain/service.ts` (`approveAssistanceRequest`) | `tests/domain.test.ts` (`$10,000 -> $9,700`, 1-cent insufficient funds), `tests/mcp-e2e.test.ts` | Verified (Pass) |
| `REQ-FUNC-04` | `src/domain/service.ts` (`rejectAssistanceRequest`) | `tests/domain.test.ts` (`leaves funding unchanged when rejecting`) | Verified (Pass) |
| `REQ-FUNC-05` | `src/domain/service.ts` (`recordPayment`) | `tests/domain.test.ts` (`$300 paid, $0 committed, $9,700 available`), `tests/mcp-e2e.test.ts` | Verified (Pass) |
| `REQ-FUNC-06` | `src/mcp/server.ts` (no edit/update tool exposed), `src/domain/service.ts` | `tests/mcp-e2e.test.ts` (discovered tool list excludes edit tools) | Verified (Pass) |
| `REQ-FIN-01` | `src/domain/money.ts` (`assertValidPositiveCents`, `formatUsd`), `src/mcp/schemas.ts` (`z.number().int().positive()`) | `tests/domain.test.ts` (`Monetary Arithmetic & Formatting`), `tests/mcp-e2e.test.ts` (`-50.5` rejected) | Verified (Pass) |
| `REQ-FIN-02` | `src/db/schema.ts` (`CHECK (committed_cents + paid_cents <= allocated_cents)`), `src/domain/money.ts` (`computeAvailableCents`) | `tests/domain.test.ts` (`enforces fund conservation invariant at computation and SQLite CHECK constraint levels`) | Verified (Pass) |
| `REQ-CONC-01` | `src/domain/service.ts` (`runTx.immediate()` + guarded SQL `UPDATE`s), `src/db/connection.ts` (`WAL`, `busy_timeout=5000`) | `tests/concurrency.test.ts` (parallel in-process + 4-process OS child race + 2-process payment race) | Verified (Pass) |
| `REQ-IDEM-01` | `src/domain/service.ts` (status guards, `ALREADY_PAID`, `client_request_id` hash check), `src/db/schema.ts` (`UNIQUE` index) | `tests/domain.test.ts` (`rejects all invalid state transitions`, `idempotent creation replay`), `tests/mcp-e2e.test.ts` | Verified (Pass) |
| `REQ-AUTH-01` | `src/domain/auth.ts` (`resolveCallerContext`), `src/index.ts` (`--staff-id` / `BRIDGE_STAFF_ID`), `src/mcp/schemas.ts` (`.strict()`) | `tests/security.test.ts` (`missing, unknown, and inactive`), `tests/mcp-e2e.test.ts` (`MISSING_IDENTITY`, `UNKNOWN_IDENTITY`, injected args) | Verified (Pass) |
| `REQ-AUTH-02` | `src/domain/auth.ts` (`requireRole`), `src/domain/service.ts` | `tests/security.test.ts` (`enforces strict role permissions`), `tests/mcp-e2e.test.ts` (`FORBIDDEN`) | Verified (Pass) |
| `REQ-AUTH-03` | `src/domain/service.ts` (`assertTenantOwnership`, `WHERE nonprofit_id = ?`) | `tests/security.test.ts` (`cross-nonprofit isolation`), `tests/mcp-e2e.test.ts` (`FORBIDDEN`) | Verified (Pass) |
| `REQ-AUTH-04` | Parameterized SQL (`?`), Zod `.strict()` schemas, `escapeLikePattern` | `tests/security.test.ts` (`prompt-injection and SQL-injection payloads as inert data`) | Verified (Pass) |
| `REQ-OPS-01` | `src/db/seed.ts` (separate CLI), `src/index.ts` / `src/mcp/server.ts` (`stderr` JSON logs only) | `tests/domain.test.ts` (`seed non-destructive without --reset`), `tests/mcp-e2e.test.ts` (`stderrLogs`) | Verified (Pass) |

---

## 2. How Competing Approvals Are Handled & Verified

1. **Database-Level Write Serialization (`BEGIN IMMEDIATE`)**: Every approval runs inside `db.transaction(...).immediate()`. In SQLite WAL mode with `PRAGMA busy_timeout = 5000`, `BEGIN IMMEDIATE` acquires the write lock *before* reading `funds.available_cents`, eliminating read-then-write TOCTOU races and `SQLITE_BUSY` upgrade deadlocks across concurrent connections or processes.
2. **Guarded Conditional SQL & DB `CHECK` Invariant**: Inside the serialized transaction, the server validates `available_cents >= amount_cents`, executes `UPDATE funds SET committed_cents = committed_cents + ? WHERE id = ? AND nonprofit_id = ? AND (allocated_cents - committed_cents - paid_cents) >= ?`, and checks `changes === 1` alongside `WHERE status = 'Pending' AND version = ?`. SQLite's `CHECK (committed_cents + paid_cents <= allocated_cents)` provides a last-line physical guarantee.
3. **Verification**: Verified in `tests/concurrency.test.ts` via (a) 4 concurrent in-process approvals against a `$2,500` fund (`3` succeed for `$2,400`, `1` fails with `INSUFFICIENT_FUNDS`), (b) **4 parallel OS Node processes** (`tests/helpers/concurrency-worker.mjs`) simultaneously approving `$4,000` requests against a `$10,000` fund (`2` succeed, `2` fail with `INSUFFICIENT_FUNDS`), and (c) **2 parallel OS processes** racing `record_payment` on one `Approved` request (`1` succeeds, `1` fails with `ALREADY_PAID`).

---

## 3. AI-Assisted Development Evidence

### Example 1: Specification & Exact Monetary Design
- **Context / Prompt Excerpt**: *"Translate the Emergency Assistance Funding business case into an implementation-ready spec: integer USD cents, atomic state transitions, and strict tenant isolation before writing code."*
- **Resulting Change**: Produced `docs/SPECIFICATION.md` defining `REQ-FUNC-01..06`, `REQ-FIN-01..02`, `REQ-CONC-01`, `REQ-AUTH-01..04`, Zod `.strict()` schemas rejecting caller-supplied `staff_id`/`role`, and SQLite `CHECK (committed_cents + paid_cents <= allocated_cents)`.
- **Independent Verification**: Cross-checked every requirement ID against the assessment rubric and verified `CHECK` constraints directly in `tests/domain.test.ts` via raw SQL constraint-violation assertions.

### Example 2: Implementation Planning & Dependency Compatibility Correction
- **Context / Prompt Excerpt**: *"Initialize TypeScript + MCP SDK + `better-sqlite3` on local Node v20.14.0 Windows and verify native binary installation."*
- **Resulting Suggestion & Correction**: Initial `npm install` with `better-sqlite3@^12.6.2` failed (`node-gyp` could not find Visual Studio C++ Build Tools because v12.6.2 lacked a Node 20 Win32 prebuilt binary). Corrected `package.json` to `better-sqlite3@^11.8.1` and documented the change in `docs/REVISIONS.md` (v1.1).
- **Independent Evidence**: `npm view better-sqlite3@12 engines`, `npm install` exit code 0 with prebuilt native binding, and `npx tsc --noEmit` passing with zero errors.

### Example 3: Debugging & Verification via Real MCP Stdio Client
- **Context / Prompt Excerpt**: *"Write an end-to-end MCP client test over `StdioClientTransport` that calls `listTools()`, executes the create -> approve -> pay workflow, and verifies role/error handling."*
- **Resulting Bug Catch & Correction**: Running `vitest` revealed `McpError: MCP error -32602: Structured content does not match the tool's output schema` when a Case Worker called `approve_assistance_request`. Inspecting `node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js` (lines 486–500) showed `Client.callTool` validates `structuredContent` against cached `outputSchema` even when `isError: true`. Updated `errorResult()` in `src/mcp/server.ts` to omit `structuredContent` on errors while keeping the JSON error envelope in `content[0].text`, and recorded Revision v1.2.
- **Independent Evidence**: Re-ran `npm test` (4 files, 19/19 tests passing) and `npm run demo` (clean end-to-end MCP execution).
