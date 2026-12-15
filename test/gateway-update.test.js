import test from "node:test";
import assert from "node:assert/strict";
import { connectGateway, createGroup, deleteAgent, updateAgent } from "../src/core/gateway.js";

const session = { gatewayUrl: "http://127.0.0.1:1340", gatewayToken: "test-token" };
const bot = { id: "bot-1", name: "Reader", title: "", description: "old", isGroup: false };

function withEnv(t, overrides) {
  const keys = Object.keys(overrides);
  const prev = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  for (const [k, v] of Object.entries(overrides)) {
    if (v === null || v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  t.after(() => {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });
}

function mockGateway(t) {
  withEnv(t, {
    CURSOR_ACCESS_TOKEN: null,
    GROK_BOT_GATEWAY_URL: null,
    GROK_BOT_GATEWAY_TOKEN: null,
  });
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    const method = new URL(url).pathname.split("/").pop();
    calls.push({ method, body: JSON.parse(options.body) });
    return new Response(JSON.stringify(method === "listAgents" ? { agents: [bot] } : {}), { status: 200 });
  });
  return calls;
}

test("update lists the changed profile fields in editedFields so Grok Bot saves them", async (t) => {
  const calls = mockGateway(t);
  await updateAgent(session, "Reader", { description: "new", avatarColor: "orange" });
  const update = calls.find((c) => c.method === "updateAgent");
  assert.deepEqual(update.body.editedFields, ["description", "avatarColor"]);
  assert.equal(update.body.profile.description, "new");
  assert.equal(update.body.profile.name, "Reader");
  assert.equal(update.body.serverHeldFields, undefined);
  assert.equal(update.body.serverSavedAtMs, undefined);
});

test("update with only notify skips the profile call", async (t) => {
  const calls = mockGateway(t);
  await updateAgent(session, "Reader", { notifyOnAgentUpdates: false });
  assert.ok(!calls.some((c) => c.method === "updateAgent"));
  assert.ok(calls.some((c) => c.method === "setAgentNotifyOnUpdates"));
});

test("update saves a cloud bot's edited fields on the backend first, then marks them server-held on the box", async (t) => {
  withEnv(t, {
    CURSOR_ACCESS_TOKEN: "test-access",
    CURSOR_API_BASE_URL: "http://127.0.0.1:1341",
    GROK_BOT_GATEWAY_URL: null,
    GROK_BOT_GATEWAY_TOKEN: null,
  });
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    const method = new URL(url).pathname.split("/").pop();
    const body = JSON.parse(options.body);
    calls.push({ method, url: String(url), body, headers: options.headers });
    const data = {
      EnsureSandBox: { gatewayUrl: "http://127.0.0.1:1340", gatewayToken: "gw" },
      ListGrokBotAgents: { agents: [{ id: "555", agentId: bot.id, harness: "temporal", viewerIsOwner: true }] },
      UpdateGrokBotAgent: { agent: { id: "555", updatedAtMs: "1700000000000" } },
      listAgents: { agents: [bot] },
    }[method] ?? {};
    return new Response(JSON.stringify(data), { status: 200 });
  });
  const live = await connectGateway({ appSessionOptions: { home: "/nonexistent-home" } });
  await updateAgent(live, "Reader", { description: "new" });

  const order = calls.map((c) => c.method).filter((m) => ["ListGrokBotAgents", "UpdateGrokBotAgent", "updateAgent"].includes(m));
  assert.deepEqual(order, ["ListGrokBotAgents", "UpdateGrokBotAgent", "updateAgent"]);
  const updateCall = calls.find((c) => c.method === "UpdateGrokBotAgent");
  assert.match(updateCall.url, /\/aiserver\.v1\.GrokBotService\/UpdateGrokBotAgent$/);
  assert.equal(updateCall.headers.authorization, "Bearer test-access");
  assert.deepEqual(updateCall.body, { id: "555", description: "new", partialUpdate: true });
  const box = calls.find((c) => c.method === "updateAgent").body;
  assert.deepEqual(box.editedFields, ["description"]);
  assert.deepEqual(box.serverHeldFields, ["description"]);
  assert.equal(box.serverSavedAtMs, 1700000000000);
});

test("update skips backend UpdateGrokBotAgent for non-owned or box-harness agents", async (t) => {
  for (const [label, serverAgent] of [
    ["not owner", { id: "555", agentId: bot.id, harness: "temporal", viewerIsOwner: false }],
    ["box harness", { id: "555", agentId: bot.id, harness: "box", viewerIsOwner: true }],
  ]) {
    withEnv(t, {
      CURSOR_ACCESS_TOKEN: "test-access",
      CURSOR_API_BASE_URL: "http://127.0.0.1:1341",
      GROK_BOT_GATEWAY_URL: null,
      GROK_BOT_GATEWAY_TOKEN: null,
    });
    const calls = [];
    t.mock.method(globalThis, "fetch", async (url, options) => {
      const method = new URL(url).pathname.split("/").pop();
      const body = JSON.parse(options.body);
      calls.push({ method, body });
      const data = {
        EnsureSandBox: { gatewayUrl: "http://127.0.0.1:1340", gatewayToken: "gw" },
        ListGrokBotAgents: { agents: [serverAgent] },
        listAgents: { agents: [bot] },
      }[method] ?? {};
      return new Response(JSON.stringify(data), { status: 200 });
    });
    const live = await connectGateway({ appSessionOptions: { home: "/nonexistent-home" } });
    await updateAgent(live, "Reader", { description: "local-only" });

    assert.equal(calls.some((c) => c.method === "UpdateGrokBotAgent"), false, label);
    const box = calls.find((c) => c.method === "updateAgent").body;
    assert.deepEqual(box.editedFields, ["description"], label);
    assert.equal(box.serverHeldFields, undefined, label);
    assert.equal(box.serverSavedAtMs, undefined, label);
  }
});

test("create group consumes CreateGrokBotRoom response directly with zero box mirror polls and tolerates box 404 on follow-up profile update", async (t) => {
  withEnv(t, {
    CURSOR_ACCESS_TOKEN: "test-access",
    CURSOR_API_BASE_URL: "http://127.0.0.1:1341",
    GROK_BOT_GATEWAY_URL: null,
    GROK_BOT_GATEWAY_TOKEN: null,
  });
  const calls = [];
  let created = false;
  let boxListCallsAfterCreate = 0;
  t.mock.method(globalThis, "fetch", async (url, options) => {
    const method = new URL(url).pathname.split("/").pop();
    const body = JSON.parse(options.body);
    calls.push({ method, url: String(url), body, headers: options.headers });
    if (method === "CreateGrokBotRoom") {
      created = true;
      return new Response(JSON.stringify({
        agent: {
          id: "9001",
          agentId: body.agentId,
          name: body.name,
          description: body.description,
          kind: "GROK_BOT_AGENT_KIND_ROOM",
          harness: "temporal",
          viewerIsOwner: true,
          memberAgentIds: body.memberAgentIds,
        },
      }), { status: 200 });
    }
    if (method === "listAgents" && created) {
      boxListCallsAfterCreate += 1;
      return new Response(JSON.stringify({ agents: [bot] }), { status: 200 });
    }
    if (method === "UpdateGrokBotAgent") {
      return new Response(JSON.stringify({
        agent: {
          id: body.id,
          agentId: calls.find((c) => c.method === "CreateGrokBotRoom").body.agentId,
          title: body.title,
          avatarColor: body.avatarColor,
          updatedAtMs: "1700000000500",
        },
      }), { status: 200 });
    }
    if (method === "updateAgent") {
      return new Response(JSON.stringify({ message: "Agent not found" }), { status: 404 });
    }
    const data = {
      EnsureSandBox: { gatewayUrl: "http://127.0.0.1:1340", gatewayToken: "gw", gatewayPortToken: "pt" },
      ListGrokBotAgents: { agents: [] },
      listAgents: { agents: [bot] },
    }[method] ?? {};
    return new Response(JSON.stringify(data), { status: 200 });
  });
  const live = await connectGateway({ appSessionOptions: { home: "/nonexistent-home" } });
  const rec = await createGroup(
    live,
    { name: "Team", description: "d", memberIds: ["Reader"], title: "Crew", avatarColor: "blue" },
  );

  const create = calls.find((c) => c.method === "CreateGrokBotRoom");
  assert.match(create.url, /\/aiserver\.v1\.GrokBotService\/CreateGrokBotRoom$/);
  assert.equal(create.body.name, "Team");
  assert.equal(create.body.description, "d");
  assert.deepEqual(create.body.memberAgentIds, ["bot-1"]);
  assert.deepEqual(create.body.humanMemberUserIds, []);
  assert.match(create.body.agentId, /^[0-9a-f-]{36}$/);
  assert.equal(boxListCallsAfterCreate, 0, "must not poll box listAgents after CreateGrokBotRoom");
  assert.ok(!calls.some((c) => c.method === "createGroup"), "no gateway createGroup when the backend created it");
  const serverUpdate = calls.find((c) => c.method === "UpdateGrokBotAgent");
  assert.deepEqual(serverUpdate.body, { id: "9001", title: "Crew", avatarColor: "blue", partialUpdate: true });
  assert.equal(rec.id, create.body.agentId);
  assert.equal(rec.serverId, "9001");
  assert.equal(rec.harness, "temporal");
  assert.equal(rec.isGroup, true);
  assert.equal(rec.title, "Crew");
  assert.equal(rec.avatarColor, "blue");
  assert.deepEqual(rec.memberIds, ["bot-1"]);
});

test("create group returns full server agent record without box polling when no follow-up edits are requested", async (t) => {
  withEnv(t, {
    CURSOR_ACCESS_TOKEN: "test-access",
    CURSOR_API_BASE_URL: "http://127.0.0.1:1341",
    GROK_BOT_GATEWAY_URL: null,
    GROK_BOT_GATEWAY_TOKEN: null,
  });
  let createdId = null;
  let listCalls = 0;
  t.mock.method(globalThis, "fetch", async (url, options) => {
    const method = new URL(url).pathname.split("/").pop();
    const body = JSON.parse(options.body);
    if (method === "listAgents") listCalls += 1;
    if (method === "CreateGrokBotRoom") createdId = body.agentId;
    const data = {
      EnsureSandBox: { gatewayUrl: "http://127.0.0.1:1340", gatewayToken: "gw" },
      CreateGrokBotRoom: {
        agent: {
          id: "9002",
          agentId: body.agentId,
          kind: "GROK_BOT_AGENT_KIND_ROOM",
          harness: "temporal",
          viewerIsOwner: true,
          name: body.name,
          description: body.description,
          memberAgentIds: body.memberAgentIds,
        },
      },
      ListGrokBotAgents: { agents: [] },
      listAgents: { agents: [bot] },
    }[method] ?? {};
    return new Response(JSON.stringify(data), { status: 200 });
  });
  const live = await connectGateway({ appSessionOptions: { home: "/nonexistent-home" } });
  const rec = await createGroup(live, { name: "PureServer", description: "desc", memberIds: ["Reader"] });
  assert.equal(listCalls, 1, "only initial member resolution should call box listAgents");
  assert.equal(rec.id, createdId);
  assert.equal(rec.serverId, "9002");
  assert.equal(rec.harness, "temporal");
  assert.equal(rec.viewerIsOwner, true);
  assert.equal(rec.name, "PureServer");
  assert.equal(rec.description, "desc");
  assert.equal(rec.isGroup, true);
  assert.deepEqual(rec.memberIds, ["bot-1"]);
});

test("create group throws when CreateGrokBotRoom does not confirm the generated room id or returns refusal", async (t) => {
  withEnv(t, {
    CURSOR_ACCESS_TOKEN: "test-access",
    CURSOR_API_BASE_URL: "http://127.0.0.1:1341",
    GROK_BOT_GATEWAY_URL: null,
    GROK_BOT_GATEWAY_TOKEN: null,
  });
  let mode = "wrong-id";
  t.mock.method(globalThis, "fetch", async (url) => {
    const method = new URL(url).pathname.split("/").pop();
    const data = {
      EnsureSandBox: { gatewayUrl: "http://127.0.0.1:1340", gatewayToken: "gw" },
      CreateGrokBotRoom: mode === "wrong-id"
        ? { agent: { agentId: "wrong-id" } }
        : { refusal: { failureCode: "room/limit", message: "room quota exceeded" } },
      ListGrokBotAgents: { agents: [] },
      listAgents: { agents: [bot] },
    }[method] ?? {};
    return new Response(JSON.stringify(data), { status: 200 });
  });
  const live = await connectGateway({ appSessionOptions: { home: "/nonexistent-home" } });
  await assert.rejects(
    createGroup(live, { name: "Team", memberIds: ["Reader"] }),
    { name: "GatewayError", method: "CreateGrokBotRoom", message: /did not confirm/i },
  );
  mode = "refusal";
  await assert.rejects(
    createGroup(live, { name: "Team", memberIds: ["Reader"] }),
    (err) => err.name === "GatewayError" && err.method === "CreateGrokBotRoom" && err.code === "room/limit" && err.delivery === "rejected",
  );
});

test("updateAgent tolerates box failure after UpdateGrokBotAgent succeeds on a pure server room (whenBoxFailsAfterServerSave)", async (t) => {
  for (const [label, boxStatus, boxBody, boxHeaders] of [
    ["box 404 not found", 404, { message: "Agent not found" }, {}],
    ["box 409 server bot", 409, { message: "This Bot runs on the server, update the app." }, {}],
    ["box 502 sand refusal", 502, { message: "A Sand box session is not permitted" }, {}],
    ["box 417 hibernated", 417, {}, { "x-anyrun-error-source": "anyrun-proxy", "x-anyrun-failure-reason": "pod_hibernated" }],
    ["box 500 unavailable", 500, { message: "internal error" }, {}],
  ]) {
    withEnv(t, {
      CURSOR_ACCESS_TOKEN: "test-access",
      CURSOR_API_BASE_URL: "http://127.0.0.1:1341",
      GROK_BOT_GATEWAY_URL: null,
      GROK_BOT_GATEWAY_TOKEN: null,
    });
    const serverRoom = {
      id: "9100",
      agentId: "room-srv-1",
      name: "CloudRoom",
      description: "before",
      kind: "GROK_BOT_AGENT_KIND_ROOM",
      harness: "temporal",
      viewerIsOwner: true,
      memberAgentIds: [bot.id],
    };
    const calls = [];
    t.mock.method(globalThis, "fetch", async (url, options) => {
      const method = new URL(url).pathname.split("/").pop();
      const body = JSON.parse(options.body);
      calls.push({ method, body });
      if (method === "EnsureSandBox") {
        return new Response(JSON.stringify({ gatewayUrl: "http://127.0.0.1:1340", gatewayToken: "gw" }), { status: 200 });
      }
      if (method === "listAgents") {
        return new Response(JSON.stringify({ agents: [bot] }), { status: 200 });
      }
      if (method === "ListGrokBotAgents") {
        return new Response(JSON.stringify({ agents: [serverRoom] }), { status: 200 });
      }
      if (method === "UpdateGrokBotAgent") {
        return new Response(JSON.stringify({ agent: { id: "9100", updatedAtMs: "1700000001000" } }), { status: 200 });
      }
      if (method === "updateAgent") {
        return new Response(JSON.stringify(boxBody), { status: boxStatus, headers: boxHeaders });
      }
      return new Response("{}", { status: 200 });
    });
    const live = await connectGateway({ appSessionOptions: { home: "/nonexistent-home" } });
    const updated = await updateAgent(live, "CloudRoom", { description: "after", title: "Ops" });
    assert.equal(updated.id, "room-srv-1", label);
    assert.equal(updated.description, "after", label);
    assert.equal(updated.title, "Ops", label);
    assert.equal(updated.isGroup, true, label);
    assert.equal(updated.harness, "temporal", label);
    assert.equal(calls.some((c) => c.method === "UpdateGrokBotAgent"), true, label);
  }
});

test("updateAgent does not swallow box 401 auth errors even after server save, nor box 404 for box-only bots", async (t) => {
  withEnv(t, {
    CURSOR_ACCESS_TOKEN: "test-access",
    CURSOR_API_BASE_URL: "http://127.0.0.1:1341",
    GROK_BOT_GATEWAY_URL: null,
    GROK_BOT_GATEWAY_TOKEN: null,
  });
  t.mock.method(globalThis, "fetch", async (url) => {
    const method = new URL(url).pathname.split("/").pop();
    if (method === "EnsureSandBox") return new Response(JSON.stringify({ gatewayUrl: "http://127.0.0.1:1340", gatewayToken: "gw" }), { status: 200 });
    if (method === "listAgents") return new Response(JSON.stringify({ agents: [bot] }), { status: 200 });
    if (method === "ListGrokBotAgents") {
      return new Response(JSON.stringify({ agents: [{ id: "555", agentId: bot.id, harness: "temporal", viewerIsOwner: true }] }), { status: 200 });
    }
    if (method === "UpdateGrokBotAgent") return new Response(JSON.stringify({ agent: { id: "555" } }), { status: 200 });
    if (method === "updateAgent") return new Response(JSON.stringify({ message: "unauthorized" }), { status: 401 });
    return new Response("{}", { status: 200 });
  });
  const live = await connectGateway({ appSessionOptions: { home: "/nonexistent-home" } });
  await assert.rejects(updateAgent(live, "Reader", { description: "new" }), { status: 401, reason: "auth-failed" });

  // Box-only bot (no backend creds) must still surface box 404.
  withEnv(t, { CURSOR_ACCESS_TOKEN: null, GROK_BOT_GATEWAY_URL: null, GROK_BOT_GATEWAY_TOKEN: null });
  t.mock.method(globalThis, "fetch", async (url) => {
    const method = new URL(url).pathname.split("/").pop();
    if (method === "listAgents") return new Response(JSON.stringify({ agents: [bot] }), { status: 200 });
    if (method === "updateAgent") return new Response(JSON.stringify({ message: "not found" }), { status: 404 });
    return new Response("{}", { status: 200 });
  });
  await assert.rejects(updateAgent(session, "Reader", { description: "new" }), { status: 404, reason: "gateway-not-found" });
});

test("deleteAgent deletes temporal rooms via DeleteGrokBotAgent({id}) with best-effort box cleanup and keeps box bots on box", async (t) => {
  withEnv(t, {
    CURSOR_ACCESS_TOKEN: "test-access",
    CURSOR_API_BASE_URL: "http://127.0.0.1:1341",
    GROK_BOT_GATEWAY_URL: null,
    GROK_BOT_GATEWAY_TOKEN: null,
  });
  const boxBot = { id: "bot-box-1", name: "LocalBox", harness: "box", isGroup: false };
  const serverRoom = {
    id: "9200",
    agentId: "b944fc25-6395-4504-a079-9c5e6afc631d",
    name: "tmp-0131-probe",
    kind: "GROK_BOT_AGENT_KIND_ROOM",
    harness: "temporal",
    viewerIsOwner: true,
    memberAgentIds: [boxBot.id],
  };
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    const method = new URL(url).pathname.split("/").pop();
    const body = JSON.parse(options.body);
    calls.push({ method, url: String(url), body });
    if (method === "EnsureSandBox") return new Response(JSON.stringify({ gatewayUrl: "http://127.0.0.1:1340", gatewayToken: "gw" }), { status: 200 });
    if (method === "listAgents") return new Response(JSON.stringify({ agents: [boxBot] }), { status: 200 });
    if (method === "ListGrokBotAgents") return new Response(JSON.stringify({ agents: [serverRoom] }), { status: 200 });
    if (method === "DeleteGrokBotAgent") return new Response(JSON.stringify({ id: body.id }), { status: 200 });
    if (method === "deleteAgent") {
      // Pure server room is absent in box (404), box bot deletes cleanly (200).
      return body.id === serverRoom.agentId
        ? new Response(JSON.stringify({ message: "not found" }), { status: 404 })
        : new Response("{}", { status: 200 });
    }
    return new Response("{}", { status: 200 });
  });
  const live = await connectGateway({ appSessionOptions: { home: "/nonexistent-home" } });

  // Deleting temporal pure-server room uses DeleteGrokBotAgent with UUID agentId (not serverId "9200") and ignores box 404.
  const deletedRoom = await deleteAgent(live, "tmp-0131-probe");
  assert.equal(deletedRoom.id, serverRoom.agentId);
  assert.equal(deletedRoom.isGroup, true);
  const delServerCall = calls.find((c) => c.method === "DeleteGrokBotAgent");
  assert.match(delServerCall.url, /\/aiserver\.v1\.GrokBotService\/DeleteGrokBotAgent$/);
  assert.deepEqual(delServerCall.body, { id: serverRoom.agentId });
  assert.ok(calls.some((c) => c.method === "deleteAgent" && c.body.id === serverRoom.agentId), "attempts best-effort box cleanup");

  // Deleting box-harness bot calls box deleteAgent only, never DeleteGrokBotAgent.
  const serverDeletesBefore = calls.filter((c) => c.method === "DeleteGrokBotAgent").length;
  const deletedBot = await deleteAgent(live, "LocalBox");
  assert.equal(deletedBot.id, boxBot.id);
  assert.equal(calls.filter((c) => c.method === "DeleteGrokBotAgent").length, serverDeletesBefore);
  assert.ok(calls.some((c) => c.method === "deleteAgent" && c.body.id === boxBot.id));
});

test("deleteAgent falls back to DeleteGrokBotAgent when box rejects delete with 409/502 refusal", async (t) => {
  withEnv(t, {
    CURSOR_ACCESS_TOKEN: "test-access",
    CURSOR_API_BASE_URL: "http://127.0.0.1:1341",
    GROK_BOT_GATEWAY_URL: null,
    GROK_BOT_GATEWAY_TOKEN: null,
  });
  const mystery = { id: "bot-m1", name: "Mystery", isGroup: false };
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    const method = new URL(url).pathname.split("/").pop();
    const body = JSON.parse(options.body);
    calls.push({ method, body });
    if (method === "EnsureSandBox") return new Response(JSON.stringify({ gatewayUrl: "http://127.0.0.1:1340", gatewayToken: "gw" }), { status: 200 });
    if (method === "listAgents") return new Response(JSON.stringify({ agents: [mystery] }), { status: 200 });
    if (method === "ListGrokBotAgents") return new Response(JSON.stringify({ agents: [] }), { status: 200 });
    if (method === "deleteAgent") return new Response(JSON.stringify({ message: "A Sand box session is not permitted" }), { status: 502 });
    if (method === "DeleteGrokBotAgent") return new Response(JSON.stringify({ id: body.id }), { status: 200 });
    return new Response("{}", { status: 200 });
  });
  const live = await connectGateway({ appSessionOptions: { home: "/nonexistent-home" } });
  const deleted = await deleteAgent(live, "Mystery");
  assert.equal(deleted.id, "bot-m1");
  assert.deepEqual(calls.find((c) => c.method === "DeleteGrokBotAgent").body, { id: "bot-m1" });
});

test("gateway override sessions keep updateAgent, createGroup, and deleteAgent on box gateway without borrowing CURSOR_ACCESS_TOKEN", async (t) => {
  withEnv(t, {
    CURSOR_ACCESS_TOKEN: "should-not-be-used",
    CURSOR_API_BASE_URL: "http://127.0.0.1:1341",
    GROK_BOT_GATEWAY_URL: "http://127.0.0.1:1340",
    GROK_BOT_GATEWAY_TOKEN: "override-token",
  });
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    const method = new URL(url).pathname.split("/").pop();
    const body = JSON.parse(options.body);
    calls.push({ method, url: String(url), body });
    const data = {
      listAgents: { agents: [bot] },
      createGroup: { agent: { id: "grp-box", name: body.name, description: body.description, isGroup: true, memberIds: body.memberAgentIds } },
    }[method] ?? {};
    return new Response(JSON.stringify(data), { status: 200 });
  });
  const overrideSession = await connectGateway();
  await updateAgent(overrideSession, "Reader", { description: "override-desc" });
  const grp = await createGroup(overrideSession, { name: "BoxGroup", description: "d", memberIds: ["Reader"] });
  const deleted = await deleteAgent(overrideSession, "Reader");

  assert.equal(grp.id, "grp-box");
  assert.equal(deleted.id, "bot-1");
  assert.equal(calls.some((c) => c.url.includes("GrokBotService")), false);
  assert.equal(calls.some((c) => c.method === "createGroup"), true);
  assert.equal(calls.some((c) => c.method === "deleteAgent"), true);
  assert.deepEqual(calls.find((c) => c.method === "updateAgent").body.editedFields, ["description"]);
});
