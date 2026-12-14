# Agent instructions

This repository (`kikiyou/grok-bot-cli`) maintains the independent fork release
line **`@tea-agent/grok-bot-cli`**.

Publish exclusively through `.github/workflows/release.yml` with GitHub OIDC
Trusted Publishing. After the maintainer's one-time bootstrap registration of
`@tea-agent/grok-bot-cli` on npm, all releases are pure OIDC with zero
long-lived npm tokens. Its package release script is a workflow entrypoint:
never publish locally, never create or request npm publishing tokens/login,
and never troubleshoot local publishing auth. Use the existing Changesets flow
and verify Actions plus the registry (`npm view @tea-agent/grok-bot-cli@<version>`)
before updating installations.

Delete dead code, obsolete scripts, duplicate workarounds, and unused legacy
installs. Check active owners/references first; preserve auth, operator env,
durable data, and intentional duplicate suppression. Prefer existing helpers,
stdlib, and native features over new wrappers or fallback frameworks.
