# Specification & Implementation Revision Log

| Date | Version | Change Summary | Reason |
| :--- | :--- | :--- | :--- |
| 2026-12-18 | 1.0 | Initial specification and implementation plan created prior to coding. | Baseline specification deliverable per engineering assessment requirements. |
| 2026-12-18 | 1.1 | Pinned `better-sqlite3` to `^11.8.1` instead of `^12.6.2`. | `better-sqlite3@12.6.2` lacked prebuilt Windows binaries for Node v20.14.0; `11.8.1` installs cleanly with prebuilds. |
| 2026-12-18 | 1.2 | Omit `structuredContent` on `isError: true` MCP tool responses (keep JSON error envelope in `content[0].text`). | `@modelcontextprotocol/sdk@1.32.3` `Client.callTool` validates `structuredContent` against the tool's `outputSchema` whenever `listTools()` cached it, even when `isError: true`. Omitting `structuredContent` on errors aligns with `McpServer.createToolError` and avoids `-32602` client validation errors. |
