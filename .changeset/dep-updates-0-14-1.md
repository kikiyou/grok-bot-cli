---
"@tea-agent/grok-bot-cli": patch
---

Absorb upstream dependency and CI workflow pin updates for 0.14.1:

- Update `@modelcontextprotocol/server` from `2.5.0` to `2.6.0` and rebuild the bundled MCP channel artifact and complete source snapshot manifest (including `demo/`).
- Update `@rstest/core` from `0.12.6` to `1.0.0`, `typescript` from `7.0.2` to `7.1.2`, `@types/react` to `^19.3.4`, and `@types/node` to `^26.6.12`, with refreshed `package-lock.json`.
- Update `changesets/action` in `.github/workflows/release.yml` to `v2.2.0` (`8e7ff653316c02f4d48119ea3c54515d9625d65a`).
