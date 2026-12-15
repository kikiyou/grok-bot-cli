---
"@tea-agent/grok-bot-cli": patch
---

Fix dual-source roster merging and full Temporal room lifecycle for Grok Bot 1.11+:

- Merge `ListGrokBotAgents` with box `listAgents` in parallel when backend credentials are available (`mergeAgentRosters`), inserting server-only Temporal rooms/agents and aligning conflict field precedence with Grok Bot Desktop while preserving box client-state fields (`notifyOnAgentUpdates`, `hiddenFromSidebar`), `GROK_BOT_GATEWAY_*` override isolation, and the default 417 error contract; route `resolveRef` and CLI `resolve` through the merged roster.
- Consume `CreateGrokBotRoom` responses directly via `asServerAgentRecord(data.agent)` in `backendCreateRoom`, removing the obsolete 20-second box mirror polling loop and synthetic fallback record.
- Wire `deleteAgent` to `DeleteGrokBotAgent({ id })` with best-effort box mirror cleanup for Temporal rooms/bots (and box refusal fallback).
- Tolerate box write failures after `UpdateGrokBotAgent` succeeds (`whenBoxFailsAfterServerSave` semantics) in `updateAgent` so pure server Temporal rooms support profile edits and `groups create --title/--avatar-*`.
- Wire `setGroupMembers`, `addGroupMember`, and `removeGroupMember` to `SetGrokBotRoomMembers` for Temporal rooms.
