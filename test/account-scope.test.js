import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import crypto from "node:crypto";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { promisify } from "node:util";

import {
  GATEWAY_DESCRIPTOR_TTL_MS,
  accountScopeMatchesAccount,
  grokBotGatewayDescriptorPath,
  hasGrokBotAppCredentialsForScope,
  inspectGrokBotGatewaySession,
  loadGrokBotAppCredentialsForScope,
  loadGrokBotGatewaySession,
  resolveEffectiveAccountScope,
} from "../src/core/app-session.js";
import { connectGateway, hasGatewayAuth, listAgents, probeGateway } from "../src/core/gateway.js";

const execFileAsync = promisify(execFile);
const CLI = fileURLToPath(new URL("../dist/bin/gbot.mjs", import.meta.url));

function encryptLinuxV10(clear) {
  const key = crypto.pbkdf2Sync("peanuts", "saltysalt", 1, 16, "sha1");
  const cipher = crypto.createCipheriv("aes-128-cbc", key, Buffer.alloc(16, 32));
  return Buffer.concat([Buffer.from("v10", "latin1"), cipher.update(clear, "utf8"), cipher.final()]).toString("base64");
}

function encDescriptor(baseUrl, token, headers = undefined, extra = undefined) {
  return encryptLinuxV10(JSON.stringify({ baseUrl, token, ...(headers ? { headers } : {}), ...(extra ?? {}) }));
}

async function withEnv(values, fn) {
  const prev = {};
  for (const key of Object.keys(values)) {
    prev[key] = process.env[key];
    const v = values[key];
    if (v == null) delete process.env[key];
    else process.env[key] = v;
  }
  try {
    return await fn();
  } finally {
    for (const key of Object.keys(values)) {
      if (prev[key] === undefined) delete process.env[key];
      else process.env[key] = prev[key];
    }
  }
}

async function startMockBox(t, { label, expectedToken, bots, groups = [], skills = [], transcriptEntries = [] }) {
  const calls = [];
  const agents = [...bots, ...groups];
  const server = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const body = raw ? JSON.parse(raw) : {};
    calls.push({
      method: req.method,
      url: req.url,
      authorization: req.headers.authorization,
      body,
    });
    res.setHeader("content-type", "application/json");
    if (req.url === "/health") {
      res.end(JSON.stringify({ status: "ok", label }));
      return;
    }
    if (expectedToken && req.headers.authorization !== `Bearer ${expectedToken}`) {
      res.writeHead(401);
      res.end(JSON.stringify({ error: "unauthorized" }));
      return;
    }
    if (req.url === "/api/listAgents") {
      res.end(JSON.stringify({ agents }));
      return;
    }
    if (req.url === "/api/getAgentTranscriptTail") {
      res.end(JSON.stringify({ entries: transcriptEntries, nextBeforeSeq: 0 }));
      return;
    }
    if (req.url === "/api/getAgentTranscriptPage") {
      res.end(JSON.stringify({ entries: transcriptEntries, nextBeforeSeq: 0 }));
      return;
    }
    if (req.url === "/api/sendPrompt") {
      res.end(JSON.stringify({ messageId: `msg-${label}-1` }));
      return;
    }
    if (req.url === "/api/searchConversation") {
      res.end(JSON.stringify({
        matches: [{ entryId: `e-${label}-1`, role: "assistant", snippet: `hit-${label}`, seq: 1 }],
        complete: true,
      }));
      return;
    }
    if (req.url === "/api/interruptAgentRun") {
      res.end(JSON.stringify({ hadActiveRun: true }));
      return;
    }
    if (req.url === "/api/startFreshConversation") {
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    if (req.url === "/api/rollBackConversation") {
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    if (req.url === "/api/resolveAutoReviewApproval") {
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    if (req.url === "/api/getAgentWorkflows") {
      res.end(JSON.stringify({ workflows: skills }));
      return;
    }
    res.writeHead(404);
    res.end(JSON.stringify({ error: `unexpected ${req.url}` }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return {
    calls,
    url: `http://127.0.0.1:${server.address().port}`,
  };
}

function writeMultiAccountFixture(t, { entries, activeAccount = "acct-b", accounts = undefined } = {}) {
  const home = mkdtempSync(join(tmpdir(), "gbot-account-scope-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const env = { XDG_CONFIG_HOME: join(home, ".config") };
  const descriptorPath = grokBotGatewayDescriptorPath(home, "linux", env);
  const appDir = dirname(descriptorPath);
  mkdirSync(appDir, { recursive: true });
  writeFileSync(descriptorPath, JSON.stringify({ version: 4, entries }));
  if (accounts !== null) {
    const acctMap = accounts ?? {
      "acct-a": { "cursor-access-token": encryptLinuxV10("secret-access-a") },
      "acct-b": { "cursor-access-token": encryptLinuxV10("secret-access-b") },
    };
    writeFileSync(
      join(appDir, "sand-secrets.json"),
      JSON.stringify({
        version: 1,
        "cursor-accounts": JSON.stringify({
          active: activeAccount,
          accounts: acctMap,
        }),
      }),
    );
  }
  return { home, appDir, descriptorPath, env };
}

test("resolveEffectiveAccountScope prioritizes explicit scope over GROK_BOT_ACCOUNT_SCOPE and ignores blank values", () => {
  assert.equal(resolveEffectiveAccountScope({ env: {} }), undefined);
  assert.equal(resolveEffectiveAccountScope({ env: { GROK_BOT_ACCOUNT_SCOPE: "   " } }), undefined);
  assert.equal(resolveEffectiveAccountScope({ env: { GROK_BOT_ACCOUNT_SCOPE: " acct-env " } }), "acct-env");
  assert.equal(
    resolveEffectiveAccountScope({ accountScope: " acct-cli ", env: { GROK_BOT_ACCOUNT_SCOPE: "acct-env" } }),
    "acct-cli",
  );
  assert.equal(
    resolveEffectiveAccountScope({ accountScope: "   ", env: { GROK_BOT_ACCOUNT_SCOPE: "acct-env" } }),
    "acct-env",
  );
});

test("app-session strict accountScope selects exact entry, honors env, fails closed on missing/v1/empty/proto, and exposes non-sensitive summary", (t) => {
  const nowMs = Date.now();
  const savedA = nowMs - 120_000;
  const savedB = nowMs - 30_000;
  const fixture = writeMultiAccountFixture(t, {
    activeAccount: "acct-b",
    entries: {
      "acct-a": {
        encrypted: encDescriptor("http://127.0.0.1:4101", "secret-token-a", { "x-route": "secret-hdr-a" }),
        savedAtMs: savedA,
      },
      "acct-b": {
        encrypted: encDescriptor("http://127.0.0.1:4102", "secret-token-b", { "x-route": "secret-hdr-b" }),
        savedAtMs: savedB,
      },
    },
  });

  // Default (no scope) auto-matches GUI active account (acct-b).
  const auto = loadGrokBotGatewaySession({ platform: "linux", home: fixture.home, env: fixture.env, nowMs });
  assert.equal(auto.gatewayUrl, "http://127.0.0.1:4102");
  assert.equal(auto.gatewayToken, "secret-token-b");

  // Explicit accountScope selects acct-a even though acct-b is active.
  const explicit = loadGrokBotGatewaySession({
    platform: "linux",
    home: fixture.home,
    env: fixture.env,
    nowMs,
    accountScope: "acct-a",
  });
  assert.equal(explicit.gatewayUrl, "http://127.0.0.1:4101");
  assert.equal(explicit.gatewayToken, "secret-token-a");

  // GROK_BOT_ACCOUNT_SCOPE selects acct-a; explicit accountScope overrides env.
  const fromEnv = loadGrokBotGatewaySession({
    platform: "linux",
    home: fixture.home,
    env: { ...fixture.env, GROK_BOT_ACCOUNT_SCOPE: "acct-a" },
    nowMs,
  });
  assert.equal(fromEnv.gatewayUrl, "http://127.0.0.1:4101");

  const overrideEnv = loadGrokBotGatewaySession({
    platform: "linux",
    home: fixture.home,
    env: { ...fixture.env, GROK_BOT_ACCOUNT_SCOPE: "acct-a" },
    nowMs,
    accountScope: "acct-b",
  });
  assert.equal(overrideEnv.gatewayUrl, "http://127.0.0.1:4102");

  // Missing or prototype-polluting scopes fail closed with ACCOUNT_SCOPE_NOT_FOUND.
  for (const badScope of ["acct-missing", "__proto__", "constructor", "toString"]) {
    assert.throws(
      () => loadGrokBotGatewaySession({
        platform: "linux",
        home: fixture.home,
        env: fixture.env,
        nowMs,
        accountScope: badScope,
      }),
      { name: "GrokBotGatewaySessionError", code: "ACCOUNT_SCOPE_NOT_FOUND" },
    );
  }

  // inspectGrokBotGatewaySession exposes non-sensitive entry summaries only.
  const inspected = inspectGrokBotGatewaySession({
    platform: "linux",
    home: fixture.home,
    env: fixture.env,
    nowMs,
  });
  assert.equal(inspected.usable, true);
  assert.equal(inspected.accountScope, "acct-b");
  assert.deepEqual(inspected.entries, [
    { scope: "acct-a", savedAtMs: savedA, savedAt: new Date(savedA).toISOString(), active: false },
    { scope: "acct-b", savedAtMs: savedB, savedAt: new Date(savedB).toISOString(), active: true },
  ]);
  const serialized = JSON.stringify(inspected);
  for (const secret of ["secret-token-a", "secret-token-b", "secret-hdr-a", "secret-hdr-b", "4101", "4102", "secret-access-a", "secret-access-b"]) {
    assert.equal(serialized.includes(secret), false, `must not leak ${secret}`);
  }

  // Empty entries, flat v1 descriptor, and missing descriptor all fail closed with ACCOUNT_SCOPE_NOT_FOUND when scope is explicit.
  writeFileSync(fixture.descriptorPath, JSON.stringify({ version: 4, entries: {} }));
  assert.throws(
    () => loadGrokBotGatewaySession({ platform: "linux", home: fixture.home, env: fixture.env, nowMs, accountScope: "acct-a" }),
    { code: "ACCOUNT_SCOPE_NOT_FOUND" },
  );

  writeFileSync(fixture.descriptorPath, JSON.stringify({
    version: 1,
    encrypted: encDescriptor("http://127.0.0.1:4199", "v1-token"),
    savedAtMs: nowMs,
  }));
  assert.throws(
    () => loadGrokBotGatewaySession({ platform: "linux", home: fixture.home, env: fixture.env, nowMs, accountScope: "acct-a" }),
    { code: "ACCOUNT_SCOPE_NOT_FOUND" },
  );

  const emptyHome = mkdtempSync(join(tmpdir(), "gbot-missing-scope-"));
  t.after(() => rmSync(emptyHome, { recursive: true, force: true }));
  assert.throws(
    () => loadGrokBotGatewaySession({
      platform: "linux",
      home: emptyHome,
      env: { XDG_CONFIG_HOME: join(emptyHome, ".config") },
      accountScope: "acct-a",
    }),
    { code: "ACCOUNT_SCOPE_NOT_FOUND" },
  );
});

test("connectGateway strict accountScope forbids fallback to env overrides, CURSOR_ACCESS_TOKEN, GUI active account, or other entries", async (t) => {
  if (process.platform !== "linux") {
    t.skip("Linux basic_text v10 fixture");
    return;
  }
  const boxA = await startMockBox(t, {
    label: "A",
    expectedToken: "tok-a",
    bots: [{ id: "bot-a", name: "Alpha", isGroup: false, harness: "box" }],
  });
  const boxB = await startMockBox(t, {
    label: "B",
    expectedToken: "tok-b",
    bots: [{ id: "bot-b", name: "Beta", isGroup: false, harness: "box" }],
  });
  const boxOverride = await startMockBox(t, {
    label: "OVR",
    expectedToken: "tok-override",
    bots: [{ id: "bot-ovr", name: "OverrideBot", isGroup: false, harness: "box" }],
  });

  const backendCalls = [];
  const backendServer = createServer(async (req, res) => {
    backendCalls.push({ url: req.url, authorization: req.headers.authorization });
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ agents: [] }));
  });
  backendServer.listen(0, "127.0.0.1");
  await once(backendServer, "listening");
  t.after(() => new Promise((resolve) => backendServer.close(resolve)));

  const nowMs = Date.now();
  const fixture = writeMultiAccountFixture(t, {
    activeAccount: "acct-b",
    entries: {
      "acct-a": { encrypted: encDescriptor(boxA.url, "tok-a"), savedAtMs: nowMs },
      "acct-b": { encrypted: encDescriptor(boxB.url, "tok-b"), savedAtMs: nowMs },
      "acct-expired": {
        encrypted: encDescriptor(boxA.url, "tok-expired"),
        savedAtMs: nowMs - GATEWAY_DESCRIPTOR_TTL_MS - 60_000,
      },
    },
  });

  await withEnv(
    {
      GROK_BOT_TEST: "1",
      HOME: fixture.home,
      USERPROFILE: fixture.home,
      XDG_CONFIG_HOME: fixture.env.XDG_CONFIG_HOME,
      GROK_BOT_ALLOW_LOCAL_GATEWAY: "1",
      GROK_BOT_GATEWAY_URL: boxOverride.url,
      GROK_BOT_GATEWAY_TOKEN: "tok-override",
      CURSOR_ACCESS_TOKEN: "env-cursor-access-token",
      CURSOR_API_BASE_URL: `http://127.0.0.1:${backendServer.address().port}`,
      GROK_BOT_ACCOUNT_SCOPE: null,
    },
    async () => {
      // 1. Strict scope "acct-a" ignores GROK_BOT_GATEWAY_URL/TOKEN, CURSOR_ACCESS_TOKEN, and GUI active "acct-b".
      const sessA = await connectGateway({ accountScope: "acct-a" });
      assert.equal(sessA.gatewayUrl, boxA.url);
      assert.equal(sessA.gatewayToken, "tok-a");
      const agentsA = await listAgents(sessA, { fallbackToBackend: true });
      assert.deepEqual(agentsA.map((a) => a.name), ["Alpha"]);
      assert.equal(boxOverride.calls.length, 0);
      assert.equal(boxB.calls.length, 0);
      assert.equal(backendCalls.length, 0, "strict non-active scope must not call backend with CURSOR_ACCESS_TOKEN or acct-b credentials");

      // 2. Non-existent scope fails closed with ACCOUNT_SCOPE_NOT_FOUND and zero fallback calls.
      await assert.rejects(
        connectGateway({ accountScope: "acct-missing" }),
        (error) => {
          assert.equal(error.name, "GatewayError");
          assert.equal(error.code, "ACCOUNT_SCOPE_NOT_FOUND");
          assert.equal(error.reason, "account-scope-not-found");
          assert.match(error.hint, /strict mode forbids fallback/i);
          return true;
        },
      );
      assert.equal(boxOverride.calls.length, 0);
      assert.equal(boxB.calls.length, 0);
      assert.equal(backendCalls.length, 0);

      // 3. Expired entry under strict scope fails closed with EXPIRED_DESCRIPTOR (no CURSOR_ACCESS_TOKEN / sand-secrets fallback).
      await assert.rejects(
        connectGateway({ accountScope: "acct-expired" }),
        (error) => {
          assert.equal(error.name, "GatewayError");
          assert.equal(error.code, "EXPIRED_DESCRIPTOR");
          assert.equal(error.reason, "descriptor-expired");
          return true;
        },
      );
      assert.equal(backendCalls.length, 0);

      // 4. probeGateway passes accountScope through and fails closed on missing scope.
      const probedA = await probeGateway({ accountScope: "acct-a" });
      assert.equal(probedA.ok, true);
      assert.equal(probedA.listAgents.bots, 1);
      const probedMissing = await probeGateway({ accountScope: "acct-missing" });
      assert.equal(probedMissing.ok, false);
      assert.equal(probedMissing.connected, false);
      assert.equal(probedMissing.code, "ACCOUNT_SCOPE_NOT_FOUND");

      // 5. Default (no accountScope) still preserves env override behavior unchanged.
      const defaultSess = await connectGateway();
      assert.equal(defaultSess.gatewayUrl, boxOverride.url);
      assert.equal(defaultSess.gatewayToken, "tok-override");
      assert.equal(hasGatewayAuth(), true);
    },
  );
});

test("CLI commands honor --account-scope and GROK_BOT_ACCOUNT_SCOPE strictly with fail-closed errors and unchanged default", async (t) => {
  if (process.platform !== "linux") {
    t.skip("Linux basic_text v10 fixture");
    return;
  }

  const approvalEntries = [
    {
      id: "ent-a-1",
      kind: "send-message",
      role: "assistant",
      message: {
        type: "auto-review-approval",
        approval: { status: "pending", requestId: "req-a-1", summary: "Run check" },
      },
      timestampMs: 1_700_000_000_000,
    },
    {
      id: "ent-a-2",
      kind: "send-message",
      role: "assistant",
      message: { type: "text", content: "reply from A" },
      timestampMs: 1_700_000_001_000,
    },
  ];
  const boxA = await startMockBox(t, {
    label: "A",
    expectedToken: "cli-secret-tok-a",
    bots: [{ id: "bot-a", name: "BotA", isGroup: false, harness: "box" }],
    groups: [{ id: "grp-a", name: "GroupA", isGroup: true, memberIds: ["bot-a"] }],
    skills: [{ id: "sk-a", name: "SkillA", description: "from A", source: "user" }],
    transcriptEntries: approvalEntries,
  });
  const boxB = await startMockBox(t, {
    label: "B",
    expectedToken: "cli-secret-tok-b",
    bots: [{ id: "bot-b", name: "BotB", isGroup: false, harness: "box" }],
    groups: [{ id: "grp-b", name: "GroupB", isGroup: true, memberIds: ["bot-b"] }],
    skills: [{ id: "sk-b", name: "SkillB", description: "from B", source: "user" }],
    transcriptEntries: [
      { id: "ent-b-1", kind: "send-message", role: "assistant", message: { type: "text", content: "reply from B" }, timestampMs: 1_700_000_002_000 },
    ],
  });
  const boxOverride = await startMockBox(t, {
    label: "OVR",
    expectedToken: "cli-secret-tok-ovr",
    bots: [{ id: "bot-ovr", name: "OverrideBot", isGroup: false, harness: "box" }],
  });

  const nowMs = Date.now();
  const savedA = nowMs - 90_000;
  const savedB = nowMs - 15_000;
  const fixture = writeMultiAccountFixture(t, {
    activeAccount: "acct-b",
    entries: {
      "acct-a": { encrypted: encDescriptor(boxA.url, "cli-secret-tok-a"), savedAtMs: savedA },
      "acct-b": { encrypted: encDescriptor(boxB.url, "cli-secret-tok-b"), savedAtMs: savedB },
    },
  });

  const baseEnv = { ...process.env, HOME: fixture.home, USERPROFILE: fixture.home, XDG_CONFIG_HOME: fixture.env.XDG_CONFIG_HOME };
  for (const key of Object.keys(baseEnv)) {
    if (/^(GROK_BOT_|CURSOR_|SAND_)/.test(key)) delete baseEnv[key];
  }
  const runCli = (args, extraEnv = {}) => {
    const env = {
      ...baseEnv,
      GROK_BOT_TEST: "1",
      GROK_BOT_ALLOW_LOCAL_GATEWAY: "1",
      ...extraEnv,
    };
    for (const [k, v] of Object.entries(env)) {
      if (v === null || v === undefined) delete env[k];
    }
    return execFileAsync(process.execPath, [CLI, ...args], { env, timeout: 20_000 });
  };

  // 1. Default doctor --json exposes non-sensitive entry summaries without leaking secrets/urls.
  const docDefault = JSON.parse((await runCli(["doctor", "--json"])).stdout);
  assert.equal(docDefault.authSources.active, "app-session");
  assert.equal(docDefault.grokBotAppSession.accountScope, "acct-b");
  assert.deepEqual(docDefault.grokBotAppSession.entries, [
    { scope: "acct-a", savedAtMs: savedA, savedAt: new Date(savedA).toISOString(), active: false },
    { scope: "acct-b", savedAtMs: savedB, savedAt: new Date(savedB).toISOString(), active: true },
  ]);
  const docText = JSON.stringify(docDefault);
  for (const secret of ["cli-secret-tok-a", "cli-secret-tok-b", boxA.url, boxB.url, "secret-access-a", "secret-access-b"]) {
    assert.equal(docText.includes(secret), false, `doctor --json must not leak ${secret}`);
  }

  // 2. Default bots list (no flag, no env) selects GUI active account acct-b.
  const defaultBots = JSON.parse((await runCli(["bots", "list", "--json"])).stdout);
  assert.deepEqual(defaultBots.map((b) => b.name), ["BotB"]);

  // 3. --account-scope acct-a selects boxA even when GROK_BOT_GATEWAY_URL/TOKEN, CURSOR_ACCESS_TOKEN, and GROK_BOT_ACCOUNT_SCOPE=acct-b are set!
  const hostileEnv = {
    GROK_BOT_GATEWAY_URL: boxOverride.url,
    GROK_BOT_GATEWAY_TOKEN: "cli-secret-tok-ovr",
    CURSOR_ACCESS_TOKEN: "hostile-env-cursor-token",
    GROK_BOT_ACCOUNT_SCOPE: "acct-b",
  };
  const scopedBots = JSON.parse((await runCli(["bots", "list", "--account-scope", "acct-a", "--json"], hostileEnv)).stdout);
  assert.deepEqual(scopedBots.map((b) => b.name), ["BotA"]);
  assert.equal(boxOverride.calls.length, 0);

  // 4. GROK_BOT_ACCOUNT_SCOPE selects acct-a when CLI flag is omitted.
  const envScopedBots = JSON.parse((await runCli(["bots", "list", "--json"], { GROK_BOT_ACCOUNT_SCOPE: "acct-a" })).stdout);
  assert.deepEqual(envScopedBots.map((b) => b.name), ["BotA"]);

  // 5. doctor --account-scope acct-a --probe & missing scope fail-closed in doctor --json.
  const docScoped = JSON.parse((await runCli(["doctor", "--account-scope", "acct-a", "--probe", "--json"], hostileEnv)).stdout);
  assert.equal(docScoped.accountScope, "acct-a");
  assert.equal(docScoped.authSources.active, "app-session");
  assert.equal(docScoped.grokBotAppSession.accountScope, "acct-a");
  assert.equal(docScoped.probe.ok, true);
  assert.equal(docScoped.probe.listAgents.bots, 1);

  const docMissing = JSON.parse((await runCli(["doctor", "--account-scope", "no-such-scope", "--json"], hostileEnv)).stdout);
  assert.equal(docMissing.accountScope, "no-such-scope");
  assert.equal(docMissing.gatewayAuthPresent, false);
  assert.equal(docMissing.authSources.active, "none");
  assert.equal(docMissing.grokBotAppSession.usable, false);
  assert.equal(docMissing.grokBotAppSession.code, "ACCOUNT_SCOPE_NOT_FOUND");
  assert.equal(docMissing.grokBotAppSession.entries.length, 2);

  // 6. Sweep all session-resolving CLI commands with --account-scope acct-a (hitting boxA, never boxOverride).
  const groupsA = JSON.parse((await runCli(["groups", "list", "--account-scope", "acct-a", "--json"], hostileEnv)).stdout);
  assert.deepEqual(groupsA.map((g) => g.name), ["GroupA"]);

  const threadA = JSON.parse((await runCli(["thread", "BotA", "--account-scope", "acct-a", "--json"], hostileEnv)).stdout);
  assert.equal(threadA.target.id, "bot-a");

  const sendA = JSON.parse((await runCli(["send", "BotA", "hello-A", "--account-scope", "acct-a", "--json"], hostileEnv)).stdout);
  assert.equal(sendA.exitCode, 0);
  assert.equal(sendA.id, "bot-a");
  assert.equal(sendA.messageId, "msg-A-1");

  const waitA = JSON.parse((await runCli(["wait", "BotA", "--after", "ent-a-1", "--timeout-ms", "1500", "--interval-ms", "50", "--account-scope", "acct-a", "--json"], hostileEnv)).stdout);
  assert.equal(waitA.exitCode, 0);
  assert.equal(waitA.status, "replied");
  assert.equal(waitA.target.id, "bot-a");

  const exportA = JSON.parse((await runCli(["export", "BotA", "--format", "json", "--account-scope", "acct-a", "--json"], hostileEnv)).stdout);
  assert.equal(exportA.exitCode, 0);
  assert.equal(exportA.target.id, "bot-a");

  const searchA = JSON.parse((await runCli(["search", "hit", "BotA", "--account-scope", "acct-a", "--json"], hostileEnv)).stdout);
  assert.equal(searchA.exitCode, 0);
  assert.equal(searchA.matches[0].entryId, "e-A-1");

  for (const cmd of ["interrupt", "fresh", "rollback"]) {
    const res = JSON.parse((await runCli([cmd, "BotA", "--account-scope", "acct-a", "--json"], hostileEnv)).stdout);
    assert.equal(res.exitCode, 0, `${cmd} failed`);
    assert.equal(res.target.id, "bot-a");
  }

  const approvalsA = JSON.parse((await runCli(["approvals", "list", "BotA", "--account-scope", "acct-a", "--json"], hostileEnv)).stdout);
  assert.equal(approvalsA.approvals.length, 1);
  assert.equal(approvalsA.approvals[0].requestId, "req-a-1");

  const respondedA = JSON.parse((await runCli([
    "approvals", "respond",
    "--target", "BotA",
    "--entry-id", "ent-a-1",
    "--request-id", "req-a-1",
    "--decision", "accept",
    "--account-scope", "acct-a",
    "--json",
  ], hostileEnv)).stdout);
  assert.equal(respondedA.delivery, "accepted");

  const skillsA = JSON.parse((await runCli(["skills", "list", "--account-scope", "acct-a", "--json"], hostileEnv)).stdout);
  assert.deepEqual(skillsA.map((s) => s.name), ["SkillA"]);

  assert.equal(boxOverride.calls.length, 0, "override server must never be touched in strict scope mode");

  // 7. Missing scope on CLI send fails closed with structured ACCOUNT_SCOPE_NOT_FOUND and zero HTTP calls.
  const boxACountBefore = boxA.calls.length;
  const boxBCountBefore = boxB.calls.length;
  let failedSendErr;
  try {
    await runCli(["send", "BotA", "should-not-send", "--account-scope", "no-such-scope", "--json"], hostileEnv);
    assert.fail("expected send with unknown account-scope to fail");
  } catch (err) {
    failedSendErr = err;
  }
  assert.equal(failedSendErr.code, 1);
  const failedPayload = JSON.parse(failedSendErr.stdout);
  assert.equal(failedPayload.exitCode, 1);
  assert.equal(failedPayload.delivery, "rejected");
  assert.equal(failedPayload.code, "ACCOUNT_SCOPE_NOT_FOUND");
  assert.equal(failedPayload.reason, "account-scope-not-found");
  assert.equal(boxA.calls.length, boxACountBefore);
  assert.equal(boxB.calls.length, boxBCountBefore);
  assert.equal(boxOverride.calls.length, 0);

  // 8. --files combined with --account-scope fails with usage conflict.
  await assert.rejects(
    runCli(["bots", "list", "--files", "--account-scope", "acct-a", "--json"]),
    (err) => {
      assert.match(`${err.stdout ?? ""}\n${err.stderr ?? ""}`, /--dir\/--files or --account-scope/i);
      return true;
    },
  );
});

test("accountScopeMatchesAccount and scoped app-credential helpers match exact/team/personal scopes and fail closed on mismatch or missing scope", (t) => {
  assert.equal(accountScopeMatchesAccount("acct-b", "acct-b"), true);
  assert.equal(accountScopeMatchesAccount("acct-b:personal", "acct-b"), true);
  assert.equal(accountScopeMatchesAccount("acct-b::default", "acct-b"), true);
  assert.equal(accountScopeMatchesAccount("acct-b:42", "acct-b", "42"), true);
  assert.equal(accountScopeMatchesAccount("acct-b::42", "acct-b", "42"), true);
  assert.equal(accountScopeMatchesAccount("acct-b", "acct-b", "42"), true);

  // Mismatches and missing scope info must return false.
  assert.equal(accountScopeMatchesAccount("acct-a", "acct-b"), false);
  assert.equal(accountScopeMatchesAccount("acct-b:10", "acct-b", "42"), false);
  assert.equal(accountScopeMatchesAccount("acct-b:personal", "acct-b", "42"), false);
  assert.equal(accountScopeMatchesAccount("acct-b:42", "acct-b"), false);
  assert.equal(accountScopeMatchesAccount("acct-b", ""), false);
  assert.equal(accountScopeMatchesAccount("acct-b", "   "), false);
  assert.equal(accountScopeMatchesAccount("acct-b", undefined), false);
  assert.equal(accountScopeMatchesAccount("", "acct-b"), false);

  const nowMs = Date.now();
  const teamFixture = writeMultiAccountFixture(t, {
    activeAccount: "acct-b",
    accounts: {
      "acct-a": { "cursor-access-token": encryptLinuxV10("tok-a") },
      "acct-b": {
        "cursor-access-token": encryptLinuxV10("tok-b-team42"),
        "cursor-selected-team-id": encryptLinuxV10("42"),
      },
    },
    entries: {
      "acct-b:42": { encrypted: encDescriptor("http://127.0.0.1:4102", "stale-tok"), savedAtMs: nowMs },
    },
  });

  const baseOpts = { platform: "linux", home: teamFixture.home, env: teamFixture.env };
  assert.equal(hasGrokBotAppCredentialsForScope({ ...baseOpts, accountScope: "acct-b:42" }), true);
  assert.deepEqual(loadGrokBotAppCredentialsForScope({ ...baseOpts, accountScope: "acct-b:42" }), {
    accessToken: "tok-b-team42",
    accountKey: "acct-b",
    accountScope: "acct-b:42",
    teamId: "42",
  });
  assert.equal(hasGrokBotAppCredentialsForScope({ ...baseOpts, accountScope: "acct-b:10" }), false);
  assert.equal(loadGrokBotAppCredentialsForScope({ ...baseOpts, accountScope: "acct-b:10" }), null);
  assert.equal(hasGrokBotAppCredentialsForScope({ ...baseOpts, accountScope: "acct-b:personal" }), false);
  assert.equal(loadGrokBotAppCredentialsForScope({ ...baseOpts, accountScope: "acct-a" }), null);

  // Blank/missing active account scope info fails closed.
  const noScopeFixture = writeMultiAccountFixture(t, {
    activeAccount: "   ",
    accounts: {
      "   ": { "cursor-access-token": encryptLinuxV10("tok-blank") },
    },
    entries: {
      "acct-b": { encrypted: encDescriptor("http://127.0.0.1:4102", "stale-tok"), savedAtMs: nowMs },
    },
  });
  assert.equal(
    hasGrokBotAppCredentialsForScope({ platform: "linux", home: noScopeFixture.home, env: noScopeFixture.env, accountScope: "acct-b" }),
    false,
  );
  assert.equal(
    loadGrokBotAppCredentialsForScope({ platform: "linux", home: noScopeFixture.home, env: noScopeFixture.env, accountScope: "acct-b" }),
    null,
  );
});

test("strict accountScope + expired descriptor self-heals via EnsureSandBox when sand-secrets scope matches, and fails closed on mismatch or missing credentials", async (t) => {
  if (process.platform !== "linux") {
    t.skip("Linux basic_text v10 fixture");
    return;
  }

  const healedBox = await startMockBox(t, {
    label: "HEALED",
    expectedToken: "healed-gw-token",
    bots: [{ id: "bot-healed", name: "HealedBot", isGroup: false, harness: "box" }],
  });
  const overrideBox = await startMockBox(t, {
    label: "OVR",
    expectedToken: "override-gw-token",
    bots: [{ id: "bot-ovr", name: "OverrideBot", isGroup: false, harness: "box" }],
  });

  const backendCalls = [];
  const backendServer = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    backendCalls.push({
      url: req.url,
      authorization: req.headers.authorization,
      teamId: req.headers["x-cursor-team-id"],
      body: raw,
    });
    res.setHeader("content-type", "application/json");
    if (req.url === "/aiserver.v1.GrokBotService/EnsureSandBox") {
      res.end(JSON.stringify({
        gatewayUrl: healedBox.url,
        gatewayToken: "healed-gw-token",
      }));
      return;
    }
    if (req.url === "/aiserver.v1.GrokBotService/ListGrokBotAgents") {
      res.end(JSON.stringify({ agents: [] }));
      return;
    }
    res.writeHead(404);
    res.end(JSON.stringify({ error: `unexpected ${req.url}` }));
  });
  backendServer.listen(0, "127.0.0.1");
  await once(backendServer, "listening");
  t.after(() => new Promise((resolve) => backendServer.close(resolve)));
  const backendUrl = `http://127.0.0.1:${backendServer.address().port}`;

  const nowMs = Date.now();
  const expiredAuthEntry = () => ({
    savedAtMs: nowMs - 2 * 24 * 60 * 60 * 1000,
    encrypted: encDescriptor("http://127.0.0.1:4199", "stale-tok", undefined, {
      authorizationRefreshAtMs: nowMs - 60_000,
    }),
  });
  const expiredTtlEntry = () => ({
    savedAtMs: nowMs - GATEWAY_DESCRIPTOR_TTL_MS - 60_000,
    encrypted: encDescriptor("http://127.0.0.1:4199", "stale-tok"),
  });

  // 1. Correct scope + expired (both authorizationRefreshAtMs elapsed and savedAtMs TTL) + matching sand-secrets scope -> self-heals via EnsureSandBox.
  for (const scenario of [
    {
      name: "exact accountKey + authorizationRefreshAtMs expired",
      scope: "acct-b",
      activeAccount: "acct-b",
      accounts: {
        "acct-a": { "cursor-access-token": encryptLinuxV10("secret-access-a") },
        "acct-b": { "cursor-access-token": encryptLinuxV10("secret-access-b") },
      },
      entries: {
        "acct-a": expiredAuthEntry(),
        "acct-b": expiredAuthEntry(),
      },
      expectedAuth: "Bearer secret-access-b",
      expectedTeamId: undefined,
    },
    {
      name: "exact accountKey + savedAtMs TTL expired",
      scope: "acct-b",
      activeAccount: "acct-b",
      accounts: {
        "acct-b": { "cursor-access-token": encryptLinuxV10("secret-access-b-ttl") },
      },
      entries: {
        "acct-b": expiredTtlEntry(),
      },
      expectedAuth: "Bearer secret-access-b-ttl",
      expectedTeamId: undefined,
    },
    {
      name: "team-scoped accountKey:teamId + authorizationRefreshAtMs expired",
      scope: "acct-b:42",
      activeAccount: "acct-b",
      accounts: {
        "acct-b": {
          "cursor-access-token": encryptLinuxV10("secret-access-b-team"),
          "cursor-selected-team-id": encryptLinuxV10("42"),
        },
      },
      entries: {
        "acct-b:42": expiredAuthEntry(),
        "acct-b:10": expiredAuthEntry(),
      },
      expectedAuth: "Bearer secret-access-b-team",
      expectedTeamId: "42",
    },
    {
      name: "personal-scoped accountKey:personal + authorizationRefreshAtMs expired",
      scope: "acct-b:personal",
      activeAccount: "acct-b",
      accounts: {
        "acct-b": { "cursor-access-token": encryptLinuxV10("secret-access-b-personal") },
      },
      entries: {
        "acct-b:personal": expiredAuthEntry(),
      },
      expectedAuth: "Bearer secret-access-b-personal",
      expectedTeamId: undefined,
    },
  ]) {
    backendCalls.length = 0;
    const fixture = writeMultiAccountFixture(t, {
      activeAccount: scenario.activeAccount,
      accounts: scenario.accounts,
      entries: scenario.entries,
    });

    await withEnv(
      {
        GROK_BOT_TEST: "1",
        HOME: fixture.home,
        USERPROFILE: fixture.home,
        XDG_CONFIG_HOME: fixture.env.XDG_CONFIG_HOME,
        GROK_BOT_ALLOW_LOCAL_GATEWAY: "1",
        GROK_BOT_GATEWAY_URL: overrideBox.url,
        GROK_BOT_GATEWAY_TOKEN: "override-gw-token",
        CURSOR_ACCESS_TOKEN: "hostile-env-cursor-token",
        CURSOR_API_BASE_URL: backendUrl,
        GROK_BOT_ACCOUNT_SCOPE: null,
      },
      async () => {
        const session = await connectGateway({ accountScope: scenario.scope });
        assert.equal(session.gatewayUrl, healedBox.url, scenario.name);
        assert.equal(session.gatewayToken, "healed-gw-token", scenario.name);
        const ensureCall = backendCalls.find((c) => c.url.endsWith("/EnsureSandBox"));
        assert.ok(ensureCall, `${scenario.name}: must call EnsureSandBox`);
        assert.equal(ensureCall.authorization, scenario.expectedAuth, `${scenario.name}: must use sand-secrets token, never CURSOR_ACCESS_TOKEN`);
        assert.equal(ensureCall.teamId, scenario.expectedTeamId, scenario.name);
        assert.equal(overrideBox.calls.length, 0, `${scenario.name}: must never touch env override box`);

        const agents = await listAgents(session, { includeServerRoster: false });
        assert.deepEqual(agents.map((a) => a.name), ["HealedBot"], scenario.name);

        const probed = await probeGateway({ accountScope: scenario.scope });
        assert.equal(probed.ok, true, scenario.name);
        assert.equal(probed.connected, true, scenario.name);
        assert.equal(probed.listAgents.bots, 1, scenario.name);
      },
    );
  }

  // Also verify CLI doctor --account-scope --probe reports app-credentials and heals cleanly.
  {
    const fixture = writeMultiAccountFixture(t, {
      activeAccount: "acct-b",
      accounts: {
        "acct-b": { "cursor-access-token": encryptLinuxV10("secret-access-b-cli") },
      },
      entries: {
        "acct-b": expiredAuthEntry(),
      },
    });
    const cleanEnv = { ...process.env, HOME: fixture.home, USERPROFILE: fixture.home, XDG_CONFIG_HOME: fixture.env.XDG_CONFIG_HOME };
    for (const key of Object.keys(cleanEnv)) {
      if (/^(GROK_BOT_|CURSOR_|SAND_)/.test(key)) delete cleanEnv[key];
    }
    const { stdout } = await execFileAsync(process.execPath, [CLI, "doctor", "--account-scope", "acct-b", "--probe", "--json"], {
      env: {
        ...cleanEnv,
        GROK_BOT_TEST: "1",
        GROK_BOT_ALLOW_LOCAL_GATEWAY: "1",
        GROK_BOT_GATEWAY_URL: overrideBox.url,
        GROK_BOT_GATEWAY_TOKEN: "override-gw-token",
        CURSOR_ACCESS_TOKEN: "hostile-env-cursor-token",
        CURSOR_API_BASE_URL: backendUrl,
      },
      timeout: 20_000,
    });
    const doc = JSON.parse(stdout);
    assert.equal(doc.accountScope, "acct-b");
    assert.equal(doc.gatewayAuthPresent, true);
    assert.equal(doc.authSources.active, "app-credentials");
    assert.equal(doc.grokBotAppSession.code, "EXPIRED_DESCRIPTOR");
    assert.equal(doc.probe.ok, true);
    assert.equal(doc.probe.connected, true);
    assert.equal(overrideBox.calls.length, 0);
  }

  // 2. Credential scope mismatches, missing scope info, and missing credentials all stay fail-closed with zero fallback.
  for (const failCase of [
    {
      name: "mismatched active account (requested acct-a, active acct-b)",
      scope: "acct-a",
      activeAccount: "acct-b",
      accounts: {
        "acct-a": { "cursor-access-token": encryptLinuxV10("secret-access-a") },
        "acct-b": { "cursor-access-token": encryptLinuxV10("secret-access-b") },
      },
      entries: {
        "acct-a": expiredAuthEntry(),
        "acct-b": expiredAuthEntry(),
      },
    },
    {
      name: "mismatched teamId (requested acct-b:10, active acct-b team 42)",
      scope: "acct-b:10",
      activeAccount: "acct-b",
      accounts: {
        "acct-b": {
          "cursor-access-token": encryptLinuxV10("secret-access-b"),
          "cursor-selected-team-id": encryptLinuxV10("42"),
        },
      },
      entries: {
        "acct-b:10": expiredAuthEntry(),
      },
    },
    {
      name: "personal scope requested while active credentials have teamId 42",
      scope: "acct-b:personal",
      activeAccount: "acct-b",
      accounts: {
        "acct-b": {
          "cursor-access-token": encryptLinuxV10("secret-access-b"),
          "cursor-selected-team-id": encryptLinuxV10("42"),
        },
      },
      entries: {
        "acct-b:personal": expiredAuthEntry(),
      },
    },
    {
      name: "team scope requested while active credentials have no teamId",
      scope: "acct-b:42",
      activeAccount: "acct-b",
      accounts: {
        "acct-b": { "cursor-access-token": encryptLinuxV10("secret-access-b") },
      },
      entries: {
        "acct-b:42": expiredAuthEntry(),
      },
    },
    {
      name: "credentials with no scope info (active is null)",
      scope: "acct-b",
      activeAccount: null,
      accounts: {
        "acct-b": { "cursor-access-token": encryptLinuxV10("secret-access-b") },
      },
      entries: {
        "acct-b": expiredAuthEntry(),
      },
    },
    {
      name: "credentials with blank active scope key",
      scope: "acct-b",
      activeAccount: "   ",
      accounts: {
        "   ": { "cursor-access-token": encryptLinuxV10("secret-access-blank") },
      },
      entries: {
        "acct-b": expiredAuthEntry(),
      },
    },
    {
      name: "no sand-secrets.json file at all",
      scope: "acct-b",
      activeAccount: "acct-b",
      accounts: null,
      entries: {
        "acct-b": expiredAuthEntry(),
      },
    },
    {
      name: "matching active account without cursor-access-token",
      scope: "acct-b",
      activeAccount: "acct-b",
      accounts: {
        "acct-b": {},
      },
      entries: {
        "acct-b": expiredAuthEntry(),
      },
    },
  ]) {
    backendCalls.length = 0;
    const fixture = writeMultiAccountFixture(t, {
      activeAccount: failCase.activeAccount,
      accounts: failCase.accounts,
      entries: failCase.entries,
    });

    await withEnv(
      {
        GROK_BOT_TEST: "1",
        HOME: fixture.home,
        USERPROFILE: fixture.home,
        XDG_CONFIG_HOME: fixture.env.XDG_CONFIG_HOME,
        GROK_BOT_ALLOW_LOCAL_GATEWAY: "1",
        GROK_BOT_GATEWAY_URL: overrideBox.url,
        GROK_BOT_GATEWAY_TOKEN: "override-gw-token",
        CURSOR_ACCESS_TOKEN: "hostile-env-cursor-token",
        CURSOR_API_BASE_URL: backendUrl,
        GROK_BOT_ACCOUNT_SCOPE: null,
      },
      async () => {
        await assert.rejects(
          connectGateway({ accountScope: failCase.scope }),
          (error) => {
            assert.equal(error.name, "GatewayError", failCase.name);
            assert.equal(error.code, "EXPIRED_DESCRIPTOR", failCase.name);
            assert.equal(error.reason, "descriptor-expired", failCase.name);
            return true;
          },
          failCase.name,
        );
        assert.equal(backendCalls.length, 0, `${failCase.name}: must not call EnsureSandBox or backend`);
        assert.equal(overrideBox.calls.length, 0, `${failCase.name}: must not touch env override box`);
      },
    );
  }
});
