import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { promisify } from "node:util";

import {
  connectGateway,
  interruptAgentRun,
  listAgents,
  listServerAgents,
  mergeAgentRosters,
  resolveRef,
  respondGrokApproval,
  rollBackConversation,
  startFreshConversation,
  updateAgent,
} from "../src/core/gateway.js";

const exec = promisify(execFile);
const CLI = fileURLToPath(new URL("../dist/bin/gbot.mjs", import.meta.url));

async function withDualServers(t, boxHandler, backendHandler) {
  const calls = [];
  const boxServer = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const body = raw ? JSON.parse(raw) : {};
    calls.push({ plane: "box", url: req.url, body });
    const [status, payload, headers = {}] = boxHandler(req.url, body, calls);
    res.writeHead(status, { "content-type": "application/json", ...headers });
    res.end(JSON.stringify(payload));
  });
  const backendServer = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const body = raw ? JSON.parse(raw) : {};
    calls.push({ plane: "backend", url: req.url, body, auth: req.headers.authorization });
    const [status, payload, headers = {}] = backendHandler(req.url, body, calls);
    res.writeHead(status, { "content-type": "application/json", ...headers });
    res.end(JSON.stringify(payload));
  });
  boxServer.listen(0, "127.0.0.1");
  backendServer.listen(0, "127.0.0.1");
  await Promise.all([once(boxServer, "listening"), once(backendServer, "listening")]);
  t.after(() => Promise.all([
    new Promise((resolve) => boxServer.close(resolve)),
    new Promise((resolve) => backendServer.close(resolve)),
  ]));

  const boxUrl = `http://127.0.0.1:${boxServer.address().port}`;
  const backendUrl = `http://127.0.0.1:${backendServer.address().port}`;
  const saved = {
    GROK_BOT_TEST: process.env.GROK_BOT_TEST,
    CURSOR_API_BASE_URL: process.env.CURSOR_API_BASE_URL,
    CURSOR_ACCESS_TOKEN: process.env.CURSOR_ACCESS_TOKEN,
  };
  process.env.GROK_BOT_TEST = "1";
  process.env.CURSOR_API_BASE_URL = backendUrl;
  process.env.CURSOR_ACCESS_TOKEN = "backend-test-token";
  t.after(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });
  return {
    calls,
    boxUrl,
    backendUrl,
    session: { gatewayUrl: boxUrl, gatewayToken: "box-test-token" },
  };
}

test("respondGrokApproval routes temporal auto-review and local-tool approvals to backend GrokBotService", async (t) => {
  const temporalBot = { id: "bot-t1", name: "Temporal", harness: "temporal" };
  const entries = [
    {
      id: "e-auto",
      kind: "send-message",
      message: {
        type: "auto-review-approval",
        approval: { requestId: "req-auto-1", status: "pending", command: "git status" },
      },
    },
    {
      id: "e-local",
      kind: "send-message",
      message: {
        type: "local-tool-permission",
        ask: { requestId: "req-local-1", status: "pending", action: "run-command", target: "npm test", machineId: "m1" },
      },
    },
  ];
  const f = await withDualServers(
    t,
    (url) => {
      if (url === "/api/listAgents") return [200, { agents: [temporalBot] }];
      if (url === "/api/getAgentTranscriptTail") return [200, { entries }];
      return [500, { error: "box should not be called for temporal approvals" }];
    },
    (url) => {
      if (url === "/aiserver.v1.GrokBotService/ResolveGrokBotAutoReviewApproval") {
        return [200, { dispatched: true, workflowId: "wf-auto" }];
      }
      if (url === "/aiserver.v1.GrokBotService/ResolveGrokBotLocalToolPermission") {
        return [200, { dispatched: true, workflowId: "wf-local" }];
      }
      return [404, { error: "unexpected" }];
    },
  );

  const autoOut = await respondGrokApproval(f.session, "Temporal", {
    entryId: "e-auto",
    requestId: "req-auto-1",
    decision: "accept",
  });
  assert.equal(autoOut.route, "server");
  assert.equal(autoOut.delivery, "accepted");
  const autoCall = f.calls.find((c) => c.url === "/aiserver.v1.GrokBotService/ResolveGrokBotAutoReviewApproval");
  assert.deepEqual(autoCall.body, {
    agentId: "bot-t1",
    requestId: "req-auto-1",
    resolution: 1,
    approvalPlatform: "desktop",
  });

  const localOut = await respondGrokApproval(f.session, "Temporal", {
    entryId: "e-local",
    requestId: "req-local-1",
    decision: "decline",
  });
  assert.equal(localOut.route, "server");
  const localCall = f.calls.find((c) => c.url === "/aiserver.v1.GrokBotService/ResolveGrokBotLocalToolPermission");
  assert.deepEqual(localCall.body, {
    agentId: "bot-t1",
    entryId: "e-local",
    requestId: "req-local-1",
    resolution: 2,
  });
  assert.equal(f.calls.filter((c) => c.plane === "box" && c.url.includes("resolve")).length, 0);
});

test("respondGrokApproval surfaces backend refusal on ResolveGrokBotLocalToolPermission", async (t) => {
  const temporalBot = { id: "bot-t1", name: "Temporal", harness: "temporal" };
  const entries = [
    {
      id: "e-local",
      kind: "send-message",
      message: {
        type: "local-tool-permission",
        ask: { requestId: "req-local-2", status: "pending", action: "run-command", target: "ls", machineId: "m1" },
      },
    },
  ];
  const f = await withDualServers(
    t,
    (url) => {
      if (url === "/api/listAgents") return [200, { agents: [temporalBot] }];
      if (url === "/api/getAgentTranscriptTail") return [200, { entries }];
      return [404, { error: "unexpected" }];
    },
    (url) => {
      if (url === "/aiserver.v1.GrokBotService/ResolveGrokBotLocalToolPermission") {
        return [200, { refusal: { failureCode: "approval/expired", message: "request expired" } }];
      }
      return [404, { error: "unexpected" }];
    },
  );

  await assert.rejects(
    () => respondGrokApproval(f.session, "Temporal", { entryId: "e-local", requestId: "req-local-2", decision: "accept" }),
    (err) => err.code === "approval/expired" && err.delivery === "rejected",
  );
});

test("updateAgent routes temporal notify/hidden settings to SetGrokBotAgentClientState without touching box updateAgent", async (t) => {
  const temporalBot = { id: "bot-t1", name: "Temporal", harness: "temporal" };
  const f = await withDualServers(
    t,
    (url) => {
      if (url === "/api/listAgents") return [200, { agents: [temporalBot] }];
      return [500, { error: "box write should not be invoked for temporal client state" }];
    },
    (url) => {
      if (url === "/aiserver.v1.GrokBotService/SetGrokBotAgentClientState") {
        return [200, { state: { updatedAtMs: "1700000000000" } }];
      }
      return [404, { error: "unexpected" }];
    },
  );

  const updated = await updateAgent(f.session, "Temporal", {
    notifyOnAgentUpdates: false,
    hiddenFromSidebar: true,
  });
  assert.equal(updated.notifyOnAgentUpdates, false);
  assert.equal(updated.hiddenFromSidebar, true);
  const stateCall = f.calls.find((c) => c.url === "/aiserver.v1.GrokBotService/SetGrokBotAgentClientState");
  assert.deepEqual(stateCall.body, {
    agentId: "bot-t1",
    notifyOnUpdatesEnabled: false,
    hiddenFromSidebar: true,
  });
  assert.equal(f.calls.filter((c) => c.url === "/api/updateAgent").length, 0);
});

test("listServerAgents and listAgents fallbackToBackend recover roster via ListGrokBotAgents when box is hibernated", async (t) => {
  const f = await withDualServers(
    t,
    () => [417, {}, {
      "x-anyrun-error-source": "anyrun-proxy",
      "x-anyrun-failure-reason": "pod_hibernated",
    }],
    (url) => {
      if (url === "/aiserver.v1.GrokBotService/ListGrokBotAgents") {
        return [200, {
          agents: [
            { id: "srv-uuid-1", agentId: "bot-t1", name: "CloudBot", harness: "temporal", kind: 1 },
            { id: "srv-uuid-2", agentId: "room-1", name: "TeamRoom", harness: "temporal", kind: "GROK_BOT_AGENT_KIND_ROOM", memberAgentIds: ["bot-t1"] },
          ],
        }];
      }
      return [404, { error: "unexpected" }];
    },
  );

  const direct = await listServerAgents(f.session);
  assert.equal(direct.length, 2);
  assert.equal(direct[0].id, "bot-t1");
  assert.equal(direct[0].isGroup, false);
  assert.equal(direct[0].harness, "temporal");
  assert.equal(direct[1].id, "room-1");
  assert.equal(direct[1].isGroup, true);
  assert.deepEqual(direct[1].memberIds, ["bot-t1"]);

  // Default listAgents preserves 417 error contract; opt-in fallbackToBackend uses ListGrokBotAgents.
  await assert.rejects(() => listAgents(f.session), { status: 417 });
  const recovered = await listAgents(f.session, { fallbackToBackend: true });
  assert.equal(recovered.length, 2);
  assert.equal(recovered[0].id, "bot-t1");
  const resolvedRoom = await resolveRef(f.session, "TeamRoom", { fallbackToBackend: true });
  assert.equal(resolvedRoom.id, "room-1");
  assert.equal(resolvedRoom.isGroup, true);
});

test("listAgents and resolveRef merge box listAgents with ListGrokBotAgents in parallel while preserving client state and override isolation", async (t) => {
  const boxBot = {
    id: "bot-migrated",
    name: "OldBotName",
    title: "OldTitle",
    description: "stale box desc",
    avatarShape: "circle",
    avatarColor: "red",
    harness: "box",
    notifyOnAgentUpdates: false,
    hiddenFromSidebar: true,
    isGroup: false,
  };
  const localBoxBot = {
    id: "bot-local",
    name: "LocalOnly",
    description: "box authoritative",
    harness: "box",
    isGroup: false,
  };
  const serverMigrated = {
    id: "501",
    agentId: "bot-migrated",
    name: "NewBotName",
    title: "NewTitle",
    description: "fresh server desc",
    avatarShape: "hex",
    avatarColor: "blue",
    harness: "temporal",
    viewerIsOwner: true,
    kind: "GROK_BOT_AGENT_KIND_AGENT",
  };
  const serverLocalRow = {
    id: "502",
    agentId: "bot-local",
    name: "StaleServerName",
    description: "stale server desc",
    harness: "box",
    viewerIsOwner: true,
    kind: "GROK_BOT_AGENT_KIND_AGENT",
  };
  const serverOnlyRoom = {
    id: "503",
    agentId: "b944fc25-6395-4504-a079-9c5e6afc631d",
    name: "tmp-0131-probe",
    description: "pure server room",
    harness: "temporal",
    viewerIsOwner: true,
    kind: "GROK_BOT_AGENT_KIND_ROOM",
    memberAgentIds: ["bot-migrated"],
  };

  let backendStatus = 200;
  const f = await withDualServers(
    t,
    (url) => {
      if (url === "/api/listAgents") return [200, { agents: [boxBot, localBoxBot] }];
      return [404, { error: "unexpected" }];
    },
    (url) => {
      if (url === "/aiserver.v1.GrokBotService/ListGrokBotAgents") {
        if (backendStatus !== 200) return [backendStatus, { message: "backend unavailable" }];
        return [200, { agents: [serverMigrated, serverLocalRow, serverOnlyRoom] }];
      }
      return [404, { error: "unexpected" }];
    },
  );

  // 1. Parallel merge: server-only room added, migrated bot takes server profile/harness while keeping box client state, box-harness keeps box profile.
  const merged = await listAgents(f.session);
  assert.equal(merged.length, 3);

  const migrated = merged.find((r) => r.id === "bot-migrated");
  assert.equal(migrated.name, "NewBotName");
  assert.equal(migrated.title, "NewTitle");
  assert.equal(migrated.description, "fresh server desc");
  assert.equal(migrated.avatarShape, "hex");
  assert.equal(migrated.avatarColor, "blue");
  assert.equal(migrated.harness, "temporal");
  assert.equal(migrated.serverId, "501");
  assert.equal(migrated.viewerIsOwner, true);
  assert.equal(migrated.notifyOnAgentUpdates, false);
  assert.equal(migrated.hiddenFromSidebar, true);

  const local = merged.find((r) => r.id === "bot-local");
  assert.equal(local.name, "LocalOnly");
  assert.equal(local.description, "box authoritative");
  assert.equal(local.harness, "box");
  assert.equal(local.serverId, "502");

  const room = merged.find((r) => r.id === serverOnlyRoom.agentId);
  assert.equal(room.name, "tmp-0131-probe");
  assert.equal(room.isGroup, true);
  assert.equal(room.harness, "temporal");
  assert.equal(room.serverId, "503");
  assert.deepEqual(room.memberIds, ["bot-migrated"]);

  // 2. resolveRef finds server-only room by both name and UUID.
  assert.equal((await resolveRef(f.session, "tmp-0131-probe")).id, serverOnlyRoom.agentId);
  assert.equal((await resolveRef(f.session, serverOnlyRoom.agentId)).name, "tmp-0131-probe");

  // 3. Backend ListGrokBotAgents 500 degrades gracefully to box roster without throwing.
  backendStatus = 500;
  const degraded = await listAgents(f.session);
  assert.equal(degraded.length, 2);
  assert.equal(degraded.find((r) => r.id === "bot-migrated").name, "OldBotName");

  // 4. GROK_BOT_GATEWAY_* override session never calls ListGrokBotAgents even with CURSOR_ACCESS_TOKEN set.
  backendStatus = 200;
  const backendCallsBefore = f.calls.filter((c) => c.plane === "backend").length;
  const prevUrl = process.env.GROK_BOT_GATEWAY_URL;
  const prevTok = process.env.GROK_BOT_GATEWAY_TOKEN;
  process.env.GROK_BOT_GATEWAY_URL = f.boxUrl;
  process.env.GROK_BOT_GATEWAY_TOKEN = "override-only-token";
  t.after(() => {
    if (prevUrl === undefined) delete process.env.GROK_BOT_GATEWAY_URL;
    else process.env.GROK_BOT_GATEWAY_URL = prevUrl;
    if (prevTok === undefined) delete process.env.GROK_BOT_GATEWAY_TOKEN;
    else process.env.GROK_BOT_GATEWAY_TOKEN = prevTok;
  });
  const overrideSession = await connectGateway();
  const overrideList = await listAgents(overrideSession);
  assert.equal(overrideList.length, 2);
  assert.equal(f.calls.filter((c) => c.plane === "backend").length, backendCallsBefore);

  // 5. Pure mergeAgentRosters never deletes box records when serverRows is empty.
  const boxOnly = mergeAgentRosters([{ id: "b1", name: "KeepMe", isGroup: false, memberIds: [] }], []);
  assert.equal(boxOnly.length, 1);
  assert.equal(boxOnly[0].id, "b1");
});

test("session controls interrupt, fresh, rollback route by harness and fall back from box 409 to backend", async (t) => {
  const boxBot = { id: "bot-b1", name: "BoxBot", harness: "box" };
  const tempBot = { id: "bot-t1", name: "TempBot", harness: "temporal" };
  const mysteryBot = { id: "bot-m1", name: "MysteryBot" };
  const f = await withDualServers(
    t,
    (url, body) => {
      if (url === "/api/listAgents") return [200, { agents: [boxBot, tempBot, mysteryBot] }];
      if (body.id === "bot-m1") {
        return [409, { message: "This Bot runs on the server, and this version of the app can't message it." }];
      }
      if (url === "/api/interruptAgentRun") return [200, { hadActiveRun: true }];
      if (url === "/api/startFreshConversation") return [200, null];
      if (url === "/api/rollBackConversation") return [200, null];
      return [404, { error: "unexpected" }];
    },
    (url) => {
      if (url === "/aiserver.v1.GrokBotService/InterruptGrokBotAgentRun") return [200, { hadActiveRun: false }];
      if (url === "/aiserver.v1.GrokBotService/StartFreshGrokBotConversation") return [200, {}];
      if (url === "/aiserver.v1.GrokBotService/RollBackGrokBotConversation") return [200, {}];
      return [404, { error: "unexpected" }];
    },
  );

  // Box bot -> box gateway
  const boxInt = await interruptAgentRun(f.session, "BoxBot", { sessionId: "sess-1" });
  assert.equal(boxInt.route, "box");
  assert.equal(boxInt.hadActiveRun, true);
  assert.deepEqual(f.calls.at(-1).body, { id: "bot-b1", sessionId: "sess-1" });

  // Temporal bot -> backend directly
  const srvInt = await interruptAgentRun(f.session, "TempBot", { sessionId: "sess-2" });
  assert.equal(srvInt.route, "server");
  assert.equal(srvInt.hadActiveRun, false);
  assert.equal(f.calls.at(-1).url, "/aiserver.v1.GrokBotService/InterruptGrokBotAgentRun");
  assert.deepEqual(f.calls.at(-1).body, { agentId: "bot-t1", reason: "user_interrupt", sessionId: "sess-2" });

  const srvFresh = await startFreshConversation(f.session, "TempBot");
  assert.equal(srvFresh.route, "server");
  assert.equal(f.calls.at(-1).url, "/aiserver.v1.GrokBotService/StartFreshGrokBotConversation");
  assert.deepEqual(f.calls.at(-1).body, { agentId: "bot-t1" });

  // Box 409 server-bot-unsupported -> backend fallback
  const fallbackRollback = await rollBackConversation(f.session, "MysteryBot");
  assert.equal(fallbackRollback.route, "server");
  assert.equal(f.calls.at(-1).url, "/aiserver.v1.GrokBotService/RollBackGrokBotConversation");
  assert.deepEqual(f.calls.at(-1).body, { agentId: "bot-m1" });
});

test("CLI interrupt, fresh, and rollback commands return consistent --json receipts", async (t) => {
  const home = mkdtempSync(join(tmpdir(), "gbot-session-ctrl-cli-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const temporalBot = { id: "bot-t1", name: "TempBot", harness: "temporal" };
  const f = await withDualServers(
    t,
    (url) => {
      if (url === "/api/listAgents") return [200, { agents: [temporalBot] }];
      return [404, { error: "unexpected" }];
    },
    (url) => {
      if (url === "/aiserver.v1.GrokBotService/EnsureSandBox") {
        return [200, { gatewayUrl: f.boxUrl, gatewayToken: "box-test-token" }];
      }
      if (url === "/aiserver.v1.GrokBotService/InterruptGrokBotAgentRun") return [200, { hadActiveRun: true }];
      if (url === "/aiserver.v1.GrokBotService/StartFreshGrokBotConversation") return [200, {}];
      if (url === "/aiserver.v1.GrokBotService/RollBackGrokBotConversation") return [200, {}];
      return [404, { error: "unexpected" }];
    },
  );
  const env = {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    GROK_BOT_TEST: "1",
    GROK_BOT_ALLOW_LOCAL_GATEWAY: "1",
    CURSOR_API_BASE_URL: f.backendUrl,
    CURSOR_ACCESS_TOKEN: "backend-test-token",
  };
  delete env.GROK_BOT_GATEWAY_URL;
  delete env.GROK_BOT_GATEWAY_TOKEN;

  const intDoc = JSON.parse((await exec(process.execPath, [CLI, "interrupt", "TempBot", "--session-id", "s-9", "--json"], { env })).stdout);
  assert.equal(intDoc.action, "interrupt");
  assert.equal(intDoc.exitCode, 0);
  assert.equal(intDoc.route, "server");
  assert.equal(intDoc.hadActiveRun, true);
  assert.equal(intDoc.sessionId, "s-9");

  const freshDoc = JSON.parse((await exec(process.execPath, [CLI, "fresh", "TempBot", "--json"], { env })).stdout);
  assert.equal(freshDoc.action, "fresh");
  assert.equal(freshDoc.exitCode, 0);
  assert.equal(freshDoc.route, "server");

  const rbDoc = JSON.parse((await exec(process.execPath, [CLI, "rollback", "TempBot", "--json"], { env })).stdout);
  assert.equal(rbDoc.action, "rollback");
  assert.equal(rbDoc.exitCode, 0);
  assert.equal(rbDoc.route, "server");
});
