---
"@tea-agent/grok-bot-cli": minor
---

Add explicit multi-account selector (`--account-scope` / `GROK_BOT_ACCOUNT_SCOPE` / MCP `accountScope`) with strict fail-closed semantics:

- Wire `--account-scope <scope>` (overriding `GROK_BOT_ACCOUNT_SCOPE`) across all gateway-resolving CLI commands (`doctor`, `bots/*`, `groups/*`, `thread`, `send`, `wait`, `export`, `search`, `interrupt`, `fresh`, `rollback`, `approvals/*`, `skills/*`) and add `accountScope` to the Grok MCP tools (`gbot_doctor`, `gbot_bots_list`, `gbot_thread`, `gbot_send`, `gbot_wait`, `gbot_grok_approvals`, `gbot_grok_respond`).
- Enforce strict fail-closed semantics when an explicit account scope is set: select only the exact matching `gateway-descriptor.json` entry and fail closed with structured `ACCOUNT_SCOPE_NOT_FOUND` (reason `account-scope-not-found`) without falling back to `GROK_BOT_GATEWAY_URL`/`GROK_BOT_GATEWAY_TOKEN`, `CURSOR_ACCESS_TOKEN`, the active GUI account in `sand-secrets.json`, or any other entry.
- Preserve existing default auto-matching behavior when no scope is specified.
- Expose a non-sensitive descriptor entry summary list (`scope`, `savedAtMs`, `savedAt`, `active`) in `doctor --json` without leaking tokens, URLs, or encrypted payloads.
