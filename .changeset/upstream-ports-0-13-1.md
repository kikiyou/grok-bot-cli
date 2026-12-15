---
"@tea-agent/grok-bot-cli": patch
---

Port upstream fixes and dependency update for 0.13.1:

- Strengthen gateway descriptor v4 validation (fail closed with `INVALID_ENTRY` before touching Keychain/DPAPI when `savedAtMs` is missing or non-finite, and validate decrypted `baseUrl`/`token` non-blank strings, string-valued `headers` map, and numeric `authorizationRefreshAtMs`).
- Save owned cloud bot profile updates via `UpdateGrokBotAgent` (`partialUpdate: true`) before syncing `editedFields`/`serverHeldFields`/`serverSavedAtMs` to the box gateway, and create groups via `CreateGrokBotRoom` with bounded box mirror polling (falling back to box `createGroup` when backend credentials are absent).
- Upgrade `@modelcontextprotocol/server` from `2.4.0` to `2.5.0` and rebuild bundled artifacts.
