# Emergency Assistance Funding MCP Server

Headless TypeScript MCP server (`stdio`) enabling nonprofit staff to look up participants and grant funds, submit emergency assistance requests, atomically approve/reject requests, record simulated payments, and inspect funding summaries with strict multi-tenant isolation.

## Architecture & Key Decisions
- **Exact USD Cents**: All amounts and fund balances are stored and validated as safe integers in USD cents (`amount_cents > 0`), with SQLite `CHECK (committed_cents + paid_cents <= allocated_cents)`.
- **Atomic Concurrency Control**: Mutating operations run in SQLite `WAL` mode inside `BEGIN IMMEDIATE` transactions with guarded conditional `UPDATE` predicates (`version`, `status`, and available balance checks).
- **Fail-Closed Identity & Tenant Isolation**: Caller identity is resolved server-side from `--staff-id` or `BRIDGE_STAFF_ID` against `staff_identities`. Tool schemas use Zod `.strict()` to reject injected identity/role arguments, and every query enforces `nonprofit_id`.
- **Protocol Hygiene**: MCP JSON-RPC runs exclusively on `stdout`; structured JSON logs write exclusively to `stderr`.

## Setup, Seed/Reset & Run Instructions

**Prerequisites**: Node.js `>= 20.0.0` (verified on Node `v20.14.0`, npm `10.7.0`). Dependencies are pinned via `package-lock.json`.

```bash
# 1. Install dependencies & compile TypeScript
npm install
npm run build

# 2. Seed / reset the local SQLite database (creates ./data/bonterra.db)
npm run db:reset

# 3. Run all automated tests (unit, security, multi-process concurrency, MCP E2E)
npm test

# 4. Run the reproducible end-to-end MCP client demonstration
npm run demo
```

To launch the stdio MCP server directly for a specific staff fixture:
```bash
BRIDGE_STAFF_ID=staff_cb_case BRIDGE_DB_PATH=./data/bonterra.db npm start
# or using CLI flags:
node dist/index.js --staff-id staff_cb_mgr --db ./data/bonterra.db --strict-startup
```
See [`mcp-config.example.json`](./mcp-config.example.json) for sample MCP client launcher entries.

## Synthetic Fixture Identities (`npm run db:reset`)

| Nonprofit | Staff ID | Name | Role | Notes |
| :--- | :--- | :--- | :--- | :--- |
| `np_community_bridge` (Community Bridge) | `staff_cb_case` | Maya Lin | `case_worker` | Funds: `$10,000.00` Housing, `$2,500.00` Transit |
| `np_community_bridge` | `staff_cb_mgr` | Jordan Vance | `program_manager` | Approves/rejects Community Bridge requests |
| `np_community_bridge` | `staff_cb_fin` | Priya Nair | `finance_staff` | Records payments for Community Bridge |
| `np_community_bridge` | `staff_cb_inactive` | Former Staff | `program_manager` | Inactive (`active=0`) for auth rejection tests |
| `np_harbor_hope` (Harbor Hope Alliance) | `staff_hh_case` | David Chen | `case_worker` | Fund: `$5,000.00` Family Stabilization |
| `np_harbor_hope` | `staff_hh_mgr` | Sofia Alvarez | `program_manager` | Approves/rejects Harbor Hope requests |
| `np_harbor_hope` | `staff_hh_fin` | Omar Hassan | `finance_staff` | Records payments for Harbor Hope |

## Documentation Index
- [Technical Specification](./docs/SPECIFICATION.md)
- [Implementation Plan & AI Review Methodology](./docs/IMPLEMENTATION_PLAN.md)
- [Specification & Implementation Revision Log](./docs/REVISIONS.md)
- [Requirement Traceability, Concurrency Proof & AI Workflow Evidence](./docs/TRACEABILITY_AND_AI_EVIDENCE.md)

## Actual Time Spent, Known Limitations & Next Priorities
- **Actual Time Spent**: ~1.5 hours (within the 3-hour cap): ~25 min specification & architecture, ~35 min core DB/domain/MCP implementation, ~30 min concurrency/E2E testing, demo script, and documentation.
- **Known Limitations**:
  - Single-node SQLite persistence (`stdio` local transport); horizontal scaling requires migrating the storage layer to PostgreSQL (`SELECT ... FOR UPDATE` / Row-Level Security) behind the same domain service interface.
  - Static fixture identities via `--staff-id` / `BRIDGE_STAFF_ID` rather than live OAuth 2.1 JWT validation.
  - Amounts require integer USD cents (`amount_cents`) rather than decimal dollar strings.
- **Next Priorities**:
  1. Add Streamable HTTP MCP transport with OAuth 2.1 JWT middleware (`iss`/`aud`/`exp` validation + `sub`/`org_id` mapping).
  2. Port SQLite adapter to PostgreSQL with connection pooling and RLS policies.
  3. Add audit-event query tooling and cursor pagination for high-volume nonprofits.
