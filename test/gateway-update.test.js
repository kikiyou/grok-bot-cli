import test from "node:test";
import assert from "node:assert/strict";
import { connectGateway, createGroup, updateAgent } from "../src/core/gateway.js";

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

test("create group goes through the backend CreateGrokBotRoom, polls until mirrored, and skips gateway createGroup", async (t) => {
  withEnv(t, {
    CURSOR_ACCESS_TOKEN: "test-access",
    CURSOR_API_BASE_URL: "http://127.0.0.1:1341",
    GROK_BOT_GATEWAY_URL: null,
    GROK_BOT_GATEWAY_TOKEN: null,
  });
  const calls = [];
  let room = null;
  let pollsAfterCreate = 0;
  t.mock.method(globalThis, "fetch", async (url, options) => {
    const method = new URL(url).pathname.split("/").pop();
    const body = JSON.parse(options.body);
    calls.push({ method, url: String(url), body, headers: options.headers });
    if (method === "CreateGrokBotRoom") {
      room = { id: body.agentId, name: body.name, description: body.description, isGroup: true, memberIds: body.memberAgentIds };
    }
    if (method === "listAgents" && room) {
      pollsAfterCreate += 1;
      // Simulate brief mirror lag: appear on 2nd poll.
      return new Response(JSON.stringify({ agents: pollsAfterCreate >= 2 ? [bot, room] : [bot] }), { status: 200 });
    }
    const data = {
      EnsureSandBox: { gatewayUrl: "http://127.0.0.1:1340", gatewayToken: "gw", gatewayPortToken: "pt" },
      CreateGrokBotRoom: { agent: { agentId: body.agentId } },
      ListGrokBotAgents: { agents: [] },
      listAgents: { agents: [bot] },
    }[method] ?? {};
    return new Response(JSON.stringify(data), { status: 200 });
  });
  const live = await connectGateway({ appSessionOptions: { home: "/nonexistent-home" } });
  const rec = await createGroup(
    live,
    { name: "Team", description: "d", memberIds: ["Reader"], title: "Crew", avatarColor: "blue" },
    { mirrorPollDelayMs: 1 },
  );

  const create = calls.find((c) => c.method === "CreateGrokBotRoom");
  assert.match(create.url, /\/aiserver\.v1\.GrokBotService\/CreateGrokBotRoom$/);
  assert.equal(create.body.name, "Team");
  assert.equal(create.body.description, "d");
  assert.deepEqual(create.body.memberAgentIds, ["bot-1"]);
  assert.deepEqual(create.body.humanMemberUserIds, []);
  assert.match(create.body.agentId, /^[0-9a-f-]{36}$/);
  assert.equal(rec.id, create.body.agentId);
  assert.equal(pollsAfterCreate >= 2, true);
  assert.ok(!calls.some((c) => c.method === "createGroup"), "no gateway createGroup when the backend created it");
  const update = calls.find((c) => c.method === "updateAgent");
  assert.equal(update.body.id, create.body.agentId);
  assert.deepEqual(update.body.editedFields, ["title", "avatarColor"]);
});

test("create group throws when CreateGrokBotRoom does not confirm the generated room id", async (t) => {
  withEnv(t, {
    CURSOR_ACCESS_TOKEN: "test-access",
    CURSOR_API_BASE_URL: "http://127.0.0.1:1341",
    GROK_BOT_GATEWAY_URL: null,
    GROK_BOT_GATEWAY_TOKEN: null,
  });
  t.mock.method(globalThis, "fetch", async (url) => {
    const method = new URL(url).pathname.split("/").pop();
    const data = {
      EnsureSandBox: { gatewayUrl: "http://127.0.0.1:1340", gatewayToken: "gw" },
      CreateGrokBotRoom: { agent: { agentId: "wrong-id" } },
      listAgents: { agents: [bot] },
    }[method] ?? {};
    return new Response(JSON.stringify(data), { status: 200 });
  });
  const live = await connectGateway({ appSessionOptions: { home: "/nonexistent-home" } });
  await assert.rejects(
    createGroup(live, { name: "Team", memberIds: ["Reader"] }, { mirrorPollAttempts: 1, mirrorPollDelayMs: 1 }),
    { name: "GatewayError", method: "CreateGrokBotRoom", message: /did not confirm/i },
  );
});

test("create group falls back to synthetic record if box does not mirror within poll budget", async (t) => {
  withEnv(t, {
    CURSOR_ACCESS_TOKEN: "test-access",
    CURSOR_API_BASE_URL: "http://127.0.0.1:1341",
    GROK_BOT_GATEWAY_URL: null,
    GROK_BOT_GATEWAY_TOKEN: null,
  });
  let createdId = null;
  t.mock.method(globalThis, "fetch", async (url, options) => {
    const method = new URL(url).pathname.split("/").pop();
    const body = JSON.parse(options.body);
    if (method === "CreateGrokBotRoom") createdId = body.agentId;
    const data = {
      EnsureSandBox: { gatewayUrl: "http://127.0.0.1:1340", gatewayToken: "gw" },
      CreateGrokBotRoom: { agent: { agentId: body.agentId } },
      listAgents: { agents: [bot] },
    }[method] ?? {};
    return new Response(JSON.stringify(data), { status: 200 });
  });
  const live = await connectGateway({ appSessionOptions: { home: "/nonexistent-home" } });
  const rec = await createGroup(
    live,
    { name: "Delayed", description: "desc", memberIds: ["Reader"] },
    { mirrorPollAttempts: 2, mirrorPollDelayMs: 1 },
  );
  assert.deepEqual(rec, {
    id: createdId,
    name: "Delayed",
    description: "desc",
    memberIds: ["bot-1"],
    isGroup: true,
  });
});

test("gateway override sessions keep updateAgent and createGroup on box gateway without borrowing CURSOR_ACCESS_TOKEN", async (t) => {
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

  assert.equal(grp.id, "grp-box");
  assert.equal(calls.some((c) => c.url.includes("GrokBotService")), false);
  assert.equal(calls.some((c) => c.method === "createGroup"), true);
  assert.deepEqual(calls.find((c) => c.method === "updateAgent").body.editedFields, ["description"]);
});
