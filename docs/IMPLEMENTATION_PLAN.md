# Implementation Plan & Verification Gates

## 1. Ordered Tasks & Dependencies

| Phase | Task | Depends On | Completion Criteria | Verification Gate |
| :--- | :--- | :--- | :--- | :--- |
| **P1** | Initialize TypeScript project, pin dependencies (`@modelcontextprotocol/sdk`, `zod`, `better-sqlite3`, `vitest`, `typescript`, `tsx`), configure `tsconfig.json` & `vitest.config.ts` | Spec v1.0 | `npm run typecheck` succeeds cleanly | `npx tsc --noEmit` exits 0 |
| **P2** | Implement SQLite schema, connection manager (`WAL`, `foreign_keys=ON`, `busy_timeout=5000`), and exact USD cents formatter/validator | P1 | Schema enforces `CHECK (committed_cents + paid_cents <= allocated_cents)` & FK integrity | Unit tests verify DB constraints reject negative or overspent balances |
| **P3** | Implement repeatable seed/reset CLI (`src/db/seed.ts`) for 2 nonprofits (`np_community_bridge`, `np_harbor_hope`), staff, participants, funds, and initial requests | P2 | `npm run db:reset` cleanly recreates DB; separate from server startup | CLI reset runs idempotently and populates expected rows |
| **P4** | Implement Auth/RBAC resolver (`src/domain/auth.ts`) and Domain Service (`src/domain/service.ts`) using `BEGIN IMMEDIATE` transactions and `audit_events` | P2, P3 | All business invariants, state machine, RBAC, tenant isolation, and error codes implemented | Unit + multi-process concurrency tests pass 100% |
| **P5** | Implement stdio MCP server (`src/mcp/server.ts`, `src/index.ts`) with strict Zod schemas, output schemas, `structuredContent`, and `stderr`-only logging | P4 | All 10 MCP tools discoverable; `stdout` contains exclusively MCP JSON-RPC frames | E2E MCP client test (`StdioClientTransport`) passes all workflows & failure cases |
| **P6** | Build reproducible MCP client demonstration script (`scripts/demo.ts`), update traceability matrix, AI workflow evidence, and final documentation | P5 | Demo executes create -> approve -> pay -> summary across fixture identities | Demo script runs end-to-end on clean seeded DB and exits 0 |

---

## 2. Scoping & Reviewing AI Coding Agent Work

When delegating tasks to an AI coding agent in a real engineering workflow:
1. **Context & Boundary Scoping**: Provide the approved `SPECIFICATION.md` and restrict each delegation to one cohesive module (e.g., *"Implement `src/domain/service.ts` only, adhering strictly to `REQ-FIN-01..02` and `REQ-CONC-01`; do not modify schema or MCP transport"*).
2. **Explicit Negative Constraints**: Require strict input schemas (`.strict()`), parameterized SQL only, integer cents only, no `console.log` on `stdout`, and explicit `nonprofit_id` filtering on every query.
3. **Independent Verification Gates**:
   - **Static**: `tsc --noEmit` + code review of SQL predicates (confirm every query is tenant-scoped and uses `BEGIN IMMEDIATE` for mutations).
   - **Behavioral**: Run deterministic unit tests, negative authorization tests, and multi-process concurrency stress tests against a real SQLite file.
   - **Protocol**: Run an actual MCP SDK `Client` over `StdioClientTransport` to confirm wire-level JSON-RPC compliance, schema discovery, and `stdout` cleanliness.
