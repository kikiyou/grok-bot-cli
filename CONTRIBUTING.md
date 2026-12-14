# Contributing to `@tea-agent/grok-bot-cli`

Thank you for helping maintain `@tea-agent/grok-bot-cli`!

## Development & Verification Gates

Before opening a PR, run the full verification suite and confirm everything passes cleanly:

```sh
npm ci
npm run check
npx --yes publint@0.3.24
```

`npm run check` runs `validate`, `build`, `validate:artifact`, `typecheck`, `test:unit`, and `test:routes`. Any source or package metadata change that affects `artifact/` or repository marketplace manifests must commit the rebuilt `artifact/` output so `npm run validate:artifact` and `test/release-config.test.js` pass.

## Changesets

Any PR that changes shipped package files (`src/**`, `package.json`, `agent-bundle.config.ts`, `tsconfig.json`, `README.md`, `CHANGELOG.md`, `LICENSE`) must include a `.changeset/<slug>.md` file targeting `"@tea-agent/grok-bot-cli"`:

```markdown
---
"@tea-agent/grok-bot-cli": patch
---

Concise summary of the user-facing change.
```

Releases are published exclusively by `.github/workflows/release.yml` via GitHub OIDC Trusted Publishing — never publish locally.

## Engineering Guardrails

1. **No protocol guesswork without wire or live evidence**: Do not invent undocumented Grok Bot / Cursor RPCs or field schemas without concrete evidence from a live desktop version or verified wire trace.
2. **Never auto-resend on `delivery: "unknown"`**: Ambiguous delivery outcomes must surface `delivery: "unknown"` (with optional read-only verification) rather than risking duplicate messages.
3. **Preserve URL allowlists and secret redaction**: All gateway/backend requests must stay within `src/core/url-policy.js` host rules and redact sensitive headers/tokens through `redactSecrets()`.
4. **Keep local state compatible**: Do not break `~/.grok-bot-cli/` storage layouts (`history.jsonl`, `relay/`, `claude/`).
