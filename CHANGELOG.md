# grok-bot-cli

## 0.14.1

### Patch Changes

- 39f4255: Absorb upstream dependency and CI workflow pin updates for 0.14.1:
  
  - Update `@modelcontextprotocol/server` from `2.5.0` to `2.6.0` and rebuild the bundled MCP channel artifact and complete source snapshot manifest (including `demo/`).
  - Update `@rstest/core` from `0.12.6` to `1.0.0`, `typescript` from `7.0.2` to `7.1.2`, `@types/react` to `^19.3.4`, and `@types/node` to `^26.6.12`, with refreshed `package-lock.json`.
  - Update `changesets/action` in `.github/workflows/release.yml` to `v2.2.0` (`8e7ff653316c02f4d48119ea3c54515d9625d65a`).

## 0.14.0

### Minor Changes

- d0aa179: Add explicit multi-account selector (`--account-scope` / `GROK_BOT_ACCOUNT_SCOPE` / MCP `accountScope`) with strict fail-closed semantics:
  
  - Wire `--account-scope <scope>` (overriding `GROK_BOT_ACCOUNT_SCOPE`) across all gateway-resolving CLI commands (`doctor`, `bots/*`, `groups/*`, `thread`, `send`, `wait`, `export`, `search`, `interrupt`, `fresh`, `rollback`, `approvals/*`, `skills/*`) and add `accountScope` to the Grok MCP tools (`gbot_doctor`, `gbot_bots_list`, `gbot_thread`, `gbot_send`, `gbot_wait`, `gbot_grok_approvals`, `gbot_grok_respond`).
  - Enforce strict fail-closed semantics when an explicit account scope is set: select only the exact matching `gateway-descriptor.json` entry and fail closed with structured `ACCOUNT_SCOPE_NOT_FOUND` (reason `account-scope-not-found`) without falling back to `GROK_BOT_GATEWAY_URL`/`GROK_BOT_GATEWAY_TOKEN`, `CURSOR_ACCESS_TOKEN`, an unmatched active GUI account in `sand-secrets.json`, or any other entry. When the matching entry is expired, allow `EnsureSandBox` self-healing only if the active `sand-secrets.json` credentials match the requested account scope (otherwise remain fail-closed with `EXPIRED_DESCRIPTOR`).
  - Preserve existing default auto-matching behavior when no scope is specified.
  - Expose a non-sensitive descriptor entry summary list (`scope`, `savedAtMs`, `savedAt`, `active`) in `doctor --json` without leaking tokens, URLs, or encrypted payloads.

## 0.13.2

### Patch Changes

- 2504a78: Fix dual-source roster merging and full Temporal room lifecycle for Grok Bot 1.11+:
  
  - Merge `ListGrokBotAgents` with box `listAgents` in parallel when backend credentials are available (`mergeAgentRosters`), inserting server-only Temporal rooms/agents and aligning conflict field precedence with Grok Bot Desktop while preserving box client-state fields (`notifyOnAgentUpdates`, `hiddenFromSidebar`), `GROK_BOT_GATEWAY_*` override isolation, and the default 417 error contract; route `resolveRef` and CLI `resolve` through the merged roster.
  - Consume `CreateGrokBotRoom` responses directly via `asServerAgentRecord(data.agent)` in `backendCreateRoom`, removing the obsolete 20-second box mirror polling loop and synthetic fallback record.
  - Wire `deleteAgent` to `DeleteGrokBotAgent({ id })` with best-effort box mirror cleanup for Temporal rooms/bots (and box refusal fallback).
  - Tolerate box write failures after `UpdateGrokBotAgent` succeeds (`whenBoxFailsAfterServerSave` semantics) in `updateAgent` so pure server Temporal rooms support profile edits and `groups create --title/--avatar-*`.
  - Wire `setGroupMembers`, `addGroupMember`, and `removeGroupMember` to `SetGrokBotRoomMembers` for Temporal rooms.

## 0.13.1

### Patch Changes

- 5409e63: Port upstream fixes and dependency update for 0.13.1:
  
  - Strengthen gateway descriptor v4 validation (fail closed with `INVALID_ENTRY` before touching Keychain/DPAPI when `savedAtMs` is missing or non-finite, and validate decrypted `baseUrl`/`token` non-blank strings, string-valued `headers` map, and numeric `authorizationRefreshAtMs`).
  - Save owned cloud bot profile updates via `UpdateGrokBotAgent` (`partialUpdate: true`) before syncing `editedFields`/`serverHeldFields`/`serverSavedAtMs` to the box gateway, and create groups via `CreateGrokBotRoom` with bounded box mirror polling (falling back to box `createGroup` when backend credentials are absent).
  - Upgrade `@modelcontextprotocol/server` from `2.4.0` to `2.5.0` and rebuild bundled artifacts.

## 0.13.0

### Minor Changes

- d5626e8: Improve diagnostics, error classification, delivery confirmation, and JSON consistency across `gbot`:
  
  - `gbot doctor` and `inspectGrokBotGatewaySession` now report descriptor `path`, `version`, `entryCount`, `savedAtMs`/`savedAt`, classified missing/unusable `code` and `hint`, active auth source (`authSources`), `grokBotAppCredentials` status, and installed `appVersion` without exposing secrets.
  - Gateway connection and HTTP failures now classify `descriptor-missing`, `descriptor-unsupported-version`, `descriptor-unusable`, `auth-failed`, `gateway-not-found` (404), `server-bot-unsupported` / `gateway-conflict` (409), `gateway-hibernated` (417), `gateway-rate-limited` (429), and `gateway-unavailable` (5xx) with actionable hints and preserve `status`/`verification` in `gbot send --json` failure documents.
  - `sendPrompt` now polls `getAgentTranscriptTail` with bounded backoff to confirm `{ accepted: true }` acknowledgements by `clientNonce` (including `metadata.clientNonce`) without ever resending `sendPrompt`; `gbot send --verify` extends read-only thread confirmation to unconfirmed 200 and uncertain 5xx/transport failures, and human output now warns explicitly on `delivery: "unknown"`.
  - `gbot thread --json` now consistently includes `cursor`, `entryCount`, and `gapReset` on initial reads (and `cursor`/`entryCount` on `--root` reads), matching `--after` and `gbot_thread`.
- 5363766: Add thread pagination/export/cloud search, reuse relay gateway sessions, sanitize terminal output, and expand CLI route regression tests:
  
  - Support backward history pagination (`--before-seq`, `--since`, `--until`, and `nextBeforeSeq` output) on `gbot thread` via `getAgentTranscriptTail` and `getAgentTranscriptPage`.
  - Add `gbot export <target>` (markdown, json, jsonl, multi-page `beforeSeq` pagination with loop/dedup guards and optional `--out <path>`).
  - Add `gbot search <query> [target]` routing through box `searchConversation` and backend `aiserver.v1.GrokBotService/SearchGrokBotTranscripts` (`MESSAGES`), including `continuation` and `nextBeforeSeq` pagination.
  - Sanitize terminal escape/control sequences in `formatTranscript` and `formatRecord`, and remove redundant `listAgents` calls in `addGroupMember`/`removeGroupMember`.
  - Reuse a cached gateway session in `src/core/relay/engine.js` (`createRelayGateway`), preserving in-memory `EnsureSandBox` route refreshes across ticks and invalidating on `gateway-descriptor.json` mtime changes or 401/403 auth errors.
  - Add end-to-end CLI regression tests covering `bots/*`, `groups/*`, `skills/*`, `approvals/*`, `thread` pagination, `export`, `search`, and relay session reuse.
- 8b01c53: Expand Grok Bot MCP tool surface and add bounded read-only `gbot wait`:
  
  - Add `gbot_bots_list`, `gbot_doctor` (with optional read-only `probe`), and `gbot_wait` MCP tools (sharing core doctor and wait helpers with CLI).
  - Align `gbot_send` (`clientNonce`, `replyTo`, `verify`) and `gbot_thread` (`root`, `beforeSeq`, `cursor` alias, `nextBeforeSeq`) parameters with the CLI.
  - Add `gbot wait <target>` CLI command for read-only bounded polling of thread replies (supporting `--after`, `--client-nonce`, `--timeout-ms`, `--interval-ms`, `--limit`, `--full`, and consistent `--json` output, including pending approval detection).
- 2afe424: Harden gateway routing, fallback handling, error diagnostics, and release tooling before 0.13.0:
  
  - Map `EnsureSandBox` `gatewayPortToken` (and `gateway_port_token` / `anyrunPortToken` / `anyrun_port_token` aliases) to the `x-anyrun-port-token` request header while merging with `gatewayHeaders` and `x-anyrun-network-token`, and expand `redactSecrets` to redact port/network token fields and headers.
  - Raise the response size cap for `listAgents` alone to 32 MiB (`LIST_AGENTS_MAX_RESPONSE_BYTES`) while keeping the 2 MiB cap for all other gateway endpoints, and prevent explicit `GROK_BOT_GATEWAY_URL` + `GROK_BOT_GATEWAY_TOKEN` overrides from borrowing `CURSOR_ACCESS_TOKEN`.
  - Fall back to `SendGrokBotUserMessage` with the same `clientNonce` when a non-temporal/unmarked bot receives an explicit HTTP 502 sandbox session refusal (`Sand box session is not permitted` / `Sandbox session may not make this request`), while keeping generic 5xx failures as `delivery: "unknown"` with no automatic resend; reconnect read-only gateway calls once via `EnsureSandBox` on HTTP 404 `pod_not_found`.
  - Wrap `fetch failed` network errors across `EnsureSandBox`, `gatewayCall`, `backendCall`, and `probeGateway` to preserve `err.cause`, step name, host, `reason: "network-error"`, and redacted `causeSummary` while keeping `sendPrompt` transport errors as `delivery: "unknown"`.
  - Upgrade `@changesets/cli` to `3.2.0`, update `actions/setup-node` workflow digests to `8fccf15`, and update `@types/node` (`26.6.12`) and `@types/react` (`19.3.3`) in `package-lock.json`.
- 9e28772: Improve send reliability/idempotency and gateway auth/descriptor self-healing with live diagnostics:
  
  - Forward `--reply-to` as `replyToId` on both box and temporal `SendGrokBotUserMessage` send paths, add `--client-nonce` input (defaulting to `envelopeId`, never auto-resending), and surface `clientNonce` in send receipts, human output, and error documents.
  - Prioritize `GetGrokBotSendStatus` in temporal `verifySendDelivery` with bounded read-only polling for `PENDING`, explicit `delivery: "rejected"` failure with `rejectionCode` on `REJECTED`, and transcript-tail fallback on `NOT_FOUND`/unavailable with expanded 50/100 tail limits.
  - Auto-recover from `EMPTY_ENTRIES` and expired (`savedAtMs` 7-day TTL or `authorizationRefreshAtMs`) gateway descriptors via active `sand-secrets.json` credentials + `EnsureSandBox`, match multi-account descriptors by `accountScope` (account key and optional team id), cache keychain reads across token/team decryptions, and add 5s timeouts to all `execFileSync` keychain/DPAPI/PlistBuddy calls (`KEYCHAIN_TIMEOUT`).
  - Stop `send`, `thread`, and `skills` from silently falling back to `--files` when gateway auth is absent; report missing gateway auth with `gbot doctor` guidance instead.
  - Add read-only `gbot doctor --probe` (`/health`, `listAgents`, latency, and harness breakdown), expose `harness` in `bots list`/`bots get`, and sync Desktop 1.11.1 avatar shapes and colors.
- 60afb57: Add Temporal backend routing for approvals/client-state settings/roster fallback and session controls:
  
  - Route temporal bot approval resolutions (`ResolveGrokBotAutoReviewApproval`, `ResolveGrokBotLocalToolPermission`) and client-state settings (`SetGrokBotAgentClientState` for `notifyOnAgentUpdates` and `hiddenFromSidebar`) directly to `aiserver.v1.GrokBotService` (with HTTP 409 `server-bot-unsupported` fallback).
  - Add `listServerAgents` (`ListGrokBotAgents`) and opt-in `fallbackToBackend` roster recovery when the box gateway is hibernated or unavailable.
  - Add `gbot interrupt`, `gbot fresh`, and `gbot rollback` CLI commands and dual-routed gateway helpers (`interruptAgentRun`/`InterruptGrokBotAgentRun`, `startFreshConversation`/`StartFreshGrokBotConversation`, `rollBackConversation`/`RollBackGrokBotConversation`).

### Patch Changes

- 3ca5bae: Read version 4 Grok Bot gateway descriptors (Grok Bot 1.11), which keep the version 2/3 entries layout.

## 0.12.5

### Patch Changes

- 0f29266: Reconnect from the active encrypted Grok Bot account when the cached gateway descriptor is absent, and use the installed desktop app version for backend requests.
- d344c45: Read version 3 Grok Bot gateway descriptors (Grok Bot 0.77), which keep the version 2 entries layout.
- a86461d: Pass Desktop startup configuration, sign-out, and CLI help/version requests through to the real Codex CLI instead of the interactive daemon bridge.

  Allow fallback when the bridge reaches EOF without consuming input or committing output. Existing shim users must re-run `gbot codex desktop-shim install` after upgrading, then fully quit and relaunch ChatGPT.
- e533e32: Read Grok Bot gateway descriptor version 3 (same `entries` layout as version 2), which current Grok Bot desktop builds write. The multiple-entries safety check is unchanged.
- e76b5a0: Reconnect allowlisted read-only gateway calls once when the AnyRun proxy explicitly reports a hibernated pod. Use the selected desktop account's Safe Storage credentials and installed app version to obtain fresh routing credentials, coalesce concurrent refreshes, and retain the new route in memory without rewriting desktop-owned files. Refuse account changes, preserve explicit gateway overrides and credential host checks, and never automatically replay mutations or generic transport failures.
- 43499fa: Update the bundled MCP server dependency to 2.3.1.
- 3cf043b: Update bundled MCP server, React and Zod dependencies and refresh the development tooling and generated distribution.
- 842e98c: Preserve unknown delivery and the target when a prompt send times out with a DOMException. Keep the original exception as the annotated error's cause.
- 92bdd62: Confirm `{ accepted: true }` send acknowledgements by finding the request's clientNonce in the transcript tail, so delivered messages report `delivery: "accepted"` with a messageId instead of `unknown`.

## 0.12.4

### Patch Changes

- def7ad4: `gbot-install install grokbot` uses agent-bundle 0.4.0 (bf98f04, agent-bundle #876): the sideload reuses Grok Bot's existing `scriptedalchemy/plugins` marketplace clone commit, adds gbot to that clone's `marketplace.json`, writes `plugins/cache/scriptedalchemy-plugins/gbot/<commit>/` with `.cache-complete`, and records every written path in the install receipt so `uninstall grokbot` removes exactly those paths. `--json` output carries a `sideload` field. Retarget or disable it with `--sideload-repo`, `--sideload-slug`, `--no-sideload` (or `GROK_BOT_SIDELOAD_REPO`, `GROK_BOT_SIDELOAD_SLUG`, `GROK_BOT_SIDELOAD=0`; `GROK_BOT_AGENT_DATA_DIR` and `GROK_BOT_HOME` locate Grok Bot's data). `GROK_BOT_SIDELOAD_MARKETPLACE` must now name a single repository. The next install retires the 0.12.3 sideload record, and `gbot-install doctor --host grokbot` reports the sideload state as `AB7335`.

## 0.12.3

### Patch Changes

- eb93aaf: `gbot-install install grokbot` now sideloads gbot into the ScriptedAlchemy/plugins marketplace snapshot Grok Bot already syncs on its computer (plugin folder + marketplace.json entry + `plugins/cache/scriptedalchemy-plugins/gbot/<commit>/` with `.cache-complete`, the same layout as pstack), via agent-bundle 0bbc7c3. Re-running restores a pruned sideload; `GROK_BOT_SIDELOAD=0` disables it.

## 0.12.2

### Patch Changes

- 7fa32e1: `gbot codex new --cwd DIR "message"` and `codex_new` with a first message work on Codex 0.160 daemons: a thread created by `thread/start` has no rollout until its first turn exists, so the follow-up `thread/resume` answered "no rollout found" and the first message was rejected as `unknown-thread`. The first send now treats the just-created thread as idle and starts its turn directly.

## 0.12.1

### Patch Changes

- efe5e4b: Codex delivery failures are now explained instead of reported as a bare "Delivery rejected": managed-relay receipts carry a `detail` field (the Codex daemon's own error text), `gbot codex send --reply-to-grok` / `codex_send` print the reason, the detail and the next step (busy thread, `systemError`, queue unavailable), a failed Codex turn returns its error to Grok instead of "no final text", and `--when-busy queue` on a managed send says to omit it (guarded steer is the default) or use `steer`/`reject`. The macOS daemon login script (`gbot codex desktop-shim`) now raises the open-file limit before starting the Codex daemon: launchd's 256-file soft limit made a busy daemon fail turns with "Too many open files" and put threads into `systemError`.

## 0.12.0

### Minor Changes

- c11781b: Codex → Grok Bot messages now carry a sender prefix, `[from Codex thread <id> @ <machine>, cwd <cwd>; reply: codex_send({threadId:"<id>", message:"..."}) via MCP on <machine> (or CLI: gbot codex send <id> "...")]`, on the managed relay path, the plain `gbot_send` path with a known native thread, and `gbot send` inside a Codex terminal (`$CODEX_THREAD_ID`); unknown fields are omitted. Relay return messages use the same prefix. `codex_threads` / `gbot codex list-threads` now sort by recent activity (`updatedAt`) by default (`sort`: `updated` | `created` | `recency`, `order`), and add `query` (case-insensitive name/title, preview or id prefix, scanning every page), `activeWithin` / `since`, `cwd`, `modelProvider`, `sourceKind` and `archived` filters, so old-but-active threads are no longer hidden past the first 100.

## 0.11.3

### Patch Changes

- 026c9fa: Add Codex desktop guidance for discovering and messaging the Dot assistant through native host-aware tools, and update MCP server and Node type dependencies.

## 0.11.2

### Patch Changes

- 3e4b05a: Update agent-bundle to the merged main preview (ae3473c36b) and rebuild the plugin artifact.
- 3ff286e: Update `@modelcontextprotocol/server` to 2.2.0 and rebuild the bundled Claude channel MCP artifact.

## 0.11.1

### Patch Changes

- ddfdc9d: Update agent-bundle to the 0.3.2 release preview (854e79f16e) and rebuild the plugin artifact, so `gbot-install install grokbot`, `uninstall grokbot`, and `doctor --host grokbot` stage the Cursor projection as a Grok Bot marketplace repository.
- 2c84000: Add `description` frontmatter to the `codex-send`, `codex-threads`, and `codex-wait` plugin commands so `claude plugin validate --strict` and `gbot-install doctor` no longer report AB6020 "No frontmatter block found".

## 0.11.0

### Minor Changes

- f581d51: Scaffold ChatGPT Desktop CDP adapter and MCP/CLI tools (`chatgpt_desktop_*`). List/search keep separate `host` / `modelProvider` filters; `list_hosts` discovers hosts and providers. Codex list-threads always passes `modelProviders: []`, pages via `nextCursor`, and falls back from `useStateDbOnly` when empty. Codex send/read/wait strip Desktop `local:` ids; remote-control "thread not loaded" maps to `REMOTE_THREAD_NOT_LOADED` with host. Thread reads use `thread/read` metadata + `thread/turns/list` (never deprecated `includeTurns`).
  
  Keep CDP loopback-only across discovery, bound and close sessions, serialize UI operations, distinguish partial replies and uncertain sends, and preserve dynamic remote/provider filtering and ordered empty-safe history reads.

### Patch Changes

- f581d51: Fix ChatGPT Desktop host discovery, bounded thread reads and searches, list pagination, CDP navigation and project clicks, status reachability, and result provenance. Add complete MCP and skill guidance, project filters, archived-thread reads and explicit unarchive-on-send support.
  
  Keep MCP Desktop results below the Agent Bundle document cap with resumable, lossless read fragments and byte-bounded list/search pages. Compact display titles while matching search against full titles, and align remote host counts with filtered inventory.
- f581d51: Page ChatGPT Desktop threads from a stable, sorted merged inventory so CDP and remote rows appear once in their timestamp range and requested page sizes are filled. Resolve project labels from Desktop assignments and workspace roots. Verify new-chat navigation and project scope before sending, and report unavailable project roots promptly.

## 0.10.2

### Patch Changes

- e746891: Explain local Codex socket placement, CODEX_APP_SERVER_SOCK, and machine-targeted Grok Bot Shell use in missing-socket errors.
- e746891: Support model and reasoning effort overrides for Codex sends and add local new-thread CLI and MCP routes.
- e746891: Add Claude Code and Cursor slash commands for sending to, listing, and waiting on Codex threads.
- e746891: Update Codex queue guidance and API pin for 0.158.0, with clear experimental-gate and unsupported-method errors.
- e746891: Keep Codex wait observing through notification floods, reconcile completion from turn history, and allow two-hour caller timeouts.
- 09e977c: Bump `@rstest/core` to 0.12.2.

## 0.10.1

### Patch Changes

- 3508def: Tell Grok Bot agents that Codex/Claude tools use local sockets only: on the box, do not call them — run `gbot` on the user's machine via Grok Bot Shell with a machineId after `codex app-server daemon start` / bootstrap. No remote transport.

## 0.10.0

### Minor Changes

- a619538: Add an opt-in native Claude Code channel, with private local messaging and correlated replies through `gbot claude send` and `claude_send`.

### Patch Changes

- 75521df: Update agent-bundle to the 0.3.1 release preview (899755dc6d) and rebuild the plugin artifact.
- 3f64ac2: Update agent-bundle to b4e38409f4 so generated executables no longer ship bundled dependencies' comments.
- 872eb61: Reduce the messaging skill's default context by loading bridge administration and diagnostic procedures only when needed.
- 657ed43: Update the Claude channel MCP server SDK to 2.1.0.

## 0.9.1

### Patch Changes

- f2482eb: Build the plugin with the agent-bundle 0.3.0 pkg.pr.new preview (4f62216f30).
- c49a0b8: Ship generated host marketplaces and the complete Agent Bundle artifact in the GitHub repository so Codex, Claude Code, and Cursor can install it without a local build.

## 0.9.0

### Minor Changes

- a1031eb: Add `gbot skills list|add|remove` for the account-wide Grok Bot skill library over the gateway (`getAgentWorkflows`, `importAgentWorkflowText`, `deleteAgentWorkflow`). Grok Bot has no per-bot skill attach: `add` makes a `SKILL.md` visible to every bot, `remove` deletes a `workflow` skill for every bot and refuses `managed`, `plugin`, and `automation` entries. Skills have no `--files` mode.

### Patch Changes

- fde32cd: Preserve nested Codex MCP overrides when the generated installer replaces an enabled plugin. Refuse replacement when plugin-level enablement is disabled or unknown.

## 0.8.0

### Minor Changes

- e5b5c87: Expose cross-host MCP messaging tools: hide Codex tools in Codex and Grok tools in truthfully identified Grok Bot clients, while retaining shared bridge controls.

## 0.7.0

### Minor Changes

- 8dd8d3d: Forward pending Grok auto-review and local-tool approval cards as Codex notices without treating chat replies as authorization. Add CLI and MCP commands to inspect requests and explicitly accept once or decline an exact current request.

### Patch Changes

- a31df6f: Allow automatic messaging to establish a checkpoint over older bot outputs without run IDs while continuing to reject new outputs without correlation IDs.
- 27966e6: Pin the Agent Bundle compiler and runtime to the same immutable preview commit so rebuilds do not depend on mutable pull-request tarballs.
- f2b08fb: Tighten Desktop private-stdio detection so probe-shell cmdlines that only mention ChatGPT.app + app-server + codex-app-tools no longer false-positive; keep the Resources/codex path match.
- 1e68988: Isolate relay workers by their desktop keyring environment so headless MCP callers cannot replace the authenticated worker used by desktop CLI callers.

## 0.6.0

### Minor Changes

- 0f86d73: Add Codex conversation tools to generated plugins and MCP: bounded thread discovery, guarded sends, completion waits, and event watching. Add CLI wait/watch and send --wait while preserving immediate send receipts.
- ae51078: Add managed Grok/Codex conversation delivery with native Codex reply routing, explicit durable links, scoped operator responses, background worker lifecycle controls, and packaged foreground service entry. Preserve manual sends when native identity is unavailable and distinguish accepted submissions from execution and return delivery.

## 0.5.0

### Minor Changes

- aeb5ebf: Use `gbot thread`, `GROK_BOT_GATEWAY_URL` with `GROK_BOT_GATEWAY_TOKEN`,
  `CURSOR_ACCESS_TOKEN`, `CURSOR_API_BASE_URL`, `GROK_BOT_AGENTS_DIR`, and `entries`
  transcript containers; remove the `chat` alias, the `GROK_BOT_ACCESS_TOKEN` and
  `SAND_ACCESS_TOKEN`, `SAND_BACKEND_URL`, `SAND_HOST_GATEWAY_*`, `SAND_GATEWAY_TOKEN`,
  `SAND_HOST_PORT`, `SAND_AGENTS_DIR`, and `SAND_DATA_ROOT` compatibility variables,
  implicit localhost gateway routing, and fallback transcript and entry-id shapes (#69).

## 0.4.5

### Patch Changes

- f7fbeea: Report Desktop shim configuration separately from attachment evidence. `gbot codex status` now includes `desktopShimConfigured` and no longer emits `attached-shim` merely because the wrapper is installed and selected. Preserve observed private-stdio processes and report managed attachment as unverified, including when the daemon is unreachable.
- 5395aa7: Refuse every non-loopback gateway or backend URL when `GROK_BOT_TEST=1` or `NODE_ENV=test`, ignoring `GROK_BOT_ALLOW_ANY_GATEWAY`, so the test suites can never send a prompt to a live thread. The unit and route-unit runners set `GROK_BOT_TEST=1`.

## 0.4.4

### Patch Changes

- 4563466: Report `attached-shim` from `gbot codex status` when the desktop-shim is active (installed wrapper that the Desktop-facing `CODEX_CLI_PATH` points at), outranking a stale-looking private-stdio process list.

## 0.4.3

### Patch Changes

- 53cfbee: Stack the must-fix set from the Codex reject of the Act-On-PR bridge and the unfinished follow-up accept bar: commit stdout BEFORE writing (dirty stdout never exits 1 / never fail-opens to stock Codex) with bounded stdout writes and termination, keep healthy idle reads untimed (separate absolute handshake/first-RPC deadline from mid-session write/lock budgets), clear the init timer only on the matching initialize response/error (notifications never satisfy it), stay silent on foreign serverRequest approvals (deferring turn-scoped ones until the turn id is known), require strict HTTP/1.1 101 plus accept, flush EOF-tail data before the WS Close, and keep the wrapper hardening (self-fallback refusal, bridge+python3+preflight gating, uninstall reporting, Linux status wording with shell-quoted path).

## 0.4.2

### Patch Changes

- f874c4e: Add `gbot codex desktop-shim install|uninstall|status`: installs a fail-open `CODEX_CLI_PATH` wrapper plus stdio-to-WebSocket bridge under `~/.codex/bin/` so ChatGPT Desktop shares the managed Codex app-server daemon (stock `app-server proxy` hangs for Desktop stdio). The wrapper preflights the socket and runs the bridge as a fallible child (no daemon start on the hot path), exports the `CODEX_HOME`-derived socket, the bridge handshake and first RPC run under absolute deadlines with accept validation and continuation assembly, the stdin commit point is byte-precise, `status` reads the macOS GUI-domain env, and `send` no longer answers another client's approvals outside its own turn. macOS persists the GUI env via LaunchAgent; uninstall restores stock Desktop/Codex behavior.

## 0.4.1

### Patch Changes

- 409e5c8: Update the development Node.js type definitions to v24. (#51)

## 0.4.0

### Minor Changes

- 1dc6d34: Ship `gbot` as one generated Agent Bundle CLI at the package root and add `gbot-install install|uninstall <cursor|codex|claude>` / `gbot-install doctor` for the bundled `grok-bot` MCP tools and `talk-to-grok-bot` skill; delete the nested `plugin/` project and the hand-written dispatcher. Breaking (pre-1.0): Node.js 22.19.0 or newer is required; options are command-local (`gbot send --history-dir DIR …`, no leading globals); `--json` is reserved anywhere before `--`, so put `--` before flag-like message text; `send` and every `codex` command write one JSON document to stdout with `exitCode` (failures keep `error`, `delivery`, `reason`, `mode` and exit 1), other commands print failures on stderr and exit 1; argument and schema errors exit 2; `--instructions` is gone (use `--description`) and `--notify`/`--hidden` take `on|off` only; `chat` records history rows as `event: "thread"`; the installed bundle is named `gbot` (uninstall an earlier source-built `grok-bot` plugin first). (#50)

### Patch Changes

- 4b3cd78: Make `gbot codex` dependable for automation and safe for agent relays: `codex status --json` reports `socketState`, a stable failure `mode` (`socket-absent`, `permission-denied`, `not-a-socket`, `connect-failed`, `handshake-failed`, `bad-response`, `windows-unsupported`), `schema.compatibility` separate from reachability, a bounded `codex --version` probe (`cliVersionProbe`), and `desktopAttached: "unknown"`; `codex list-threads` adds `--cursor`, bounds `--limit` to 1–200, rejects unknown arguments, validates the response shape, and strips terminal controls from every text field in JSON too. `codex send` and `send` accept `--correlation-id`, `--reply-to`, `--hop`, and `--envelope`, return receipts with `messageId` (sent as Codex's `clientUserMessageId`), `correlationId`, `replyTo`, `hop`, and `maxHops`, refuse relays at `GROK_BOT_MAX_HOPS` (default 4) with `reason: "hop-limit"`, honor the operator allowlist `GROK_BOT_CODEX_THREADS`, refuse `active` threads with `reason: "busy"` instead of steering a running turn (or, with `--when-busy queue` and `GROK_BOT_CODEX_EXPERIMENTAL=1`, hand them to Codex's experimental `thread/queue/add` and report `delivery: "queued"`; `codex queue <threadId>` lists that queue), and emit `reason`/`mode` in every `--json` send failure. Fixes #37, #38, #39.
- bf64783: Add `gbot thread --after ID` for exclusive client-side filtering of the bounded gateway tail, including no-op cursors and explicit gap-reset snapshots.

## 0.3.1

### Patch Changes

- HOLD-fix follow-up for the P1 bridge work: gateway reads count true bytes through a streaming reader that cancels on overflow; Codex transport uses an absolute handshake deadline, caps terminated headers and complete frames before decoding, guarantees socket destruction on close, and routes malformed RPC through failure handling; CLI `--json` failures emit structured errors with delivery and IDs; sends stay `unknown` without a confirmed receipt; MCP full reads add aggregate budgets with truncation metadata and a CLI continuation path.

## 0.3.0

### Minor Changes

- 82badce: Add `gbot codex status`, `gbot codex list-threads [--limit N]`, and `gbot codex send <threadId> <message...>`: attach to the local Codex app-server daemon socket (`$CODEX_HOME/app-server-control/app-server-control.sock`) with a built-in WebSocket client, list threads, and start a turn with documented JSON-RPC (`thread/resume` + `turn/start`). Reports an absent socket (no daemon or ChatGPT Desktop private mode), unknown threads, threads owned by another client, and refuses server approval requests instead of approving them. Method names are pinned to Codex 0.154.0.

### Patch Changes

- 93cb28e: Parse global `gbot` flags only before the command so `gbot codex send` keeps `--json` / `--dir` inside the message; refuse native Windows for `gbot codex` with a clear error; strip terminal controls from thread listings; run unit tests through `scripts/run-unit-tests.mjs` so Windows and Node 18 work without shell globs.
- ef6ce79: Send the gateway bearer only to `https` hosts on `*.cursor.sh`, `*.cursor.com`, or `*.cursorvm.com`, and the EnsureSandBox / Cursor access token only to `*.cursor.sh` / `*.cursor.com`; refuse cross-origin fetch redirects; redact Authorization (any scheme), Cookie, and named token fields from error output. `GROK_BOT_ALLOW_LOCAL_GATEWAY=1` admits loopback gateways and `GROK_BOT_ALLOW_ANY_GATEWAY=1` disables the host check; both warn once on stderr.
- d59fa95: Add opt-in local JSONL thread history (`GROK_BOT_HISTORY=on`) with offline `gbot history` search.
- a7415d7: P1 bridge follow-ups: preserve send receipts with rejected/accepted/unknown delivery states (Codex `CodexSendError` keeps thread/turn IDs, gateway `sendPrompt` returns `delivery` + `messageId` and marks post-write loss unknown); bound the Codex WebSocket transport (idempotent close settling pending requests, socket destroy on every failure, exact handshake validation, fragmentation/UTF-8/opcode handling, header/frame/message/buffer budgets); make `gbot_thread` bounded without losing replies (truncation metadata, `full` bounded full-read in tool and `--full` in CLI, safe string normalization, 1–200 limit consistency, gateway deadline and response-byte cap).
- 9b034ce: Validate group membership in gateway mode before sending mutations: deduplicate member references, enforce one to six bot members, reject nested groups, and reject bots as group targets.
- ab70a00: Strip C0/C1 controls (including CR, backspace, and BEL) from `gbot codex list-threads` text output, not only ESC sequences.
- 93cb28e: Fix `gbot thread` so bot replies (`send-message` entries) show their text instead of empty lines, by sharing transcript parsing with the grok-bot plugin.
- 3fe1287: Use the signed-in Grok Bot app session on Windows (`%APPDATA%\\Grok Bot`, DPAPI Safe Storage).

## 0.2.3

### Patch Changes

- 5519136: Use the signed-in Grok Bot app session on Linux: read `~/.config/Grok Bot/gateway-descriptor.json` (honouring `XDG_CONFIG_HOME`), decrypt Chromium `v11` payloads with the Secret Service password via `secret-tool` and `v10` payloads with the basic-text key, and apply Linux's single PBKDF2 round instead of the macOS 1003.

## 0.2.2

### Patch Changes

- ce452cd: Support version 2 Grok Bot gateway descriptors and report unusable app sessions clearly in `gbot doctor`.

## 0.2.1

### Patch Changes

- 13f6858: Remove redundant group-member normalization branches.

## 0.2.0

### Minor Changes

- 9691ea3: Add complete bot and group profile creation and update fields, including instructions, titles, avatar shape and color, notifications, and sidebar visibility.
