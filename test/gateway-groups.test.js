import test from "node:test";
import assert from "node:assert/strict";
import {
  addGroupMember,
  connectGateway,
  createGroup,
  removeGroupMember,
  setGroupMembers,
} from "../src/core/gateway.js";
import { MAX_GROUP_MEMBERS } from "../src/core/store.js";

const session = { gatewayUrl: "http://127.0.0.1:1340", gatewayToken: "test-token" };
const bots = Array.from({ length: MAX_GROUP_MEMBERS + 1 }, (_, i) => ({
  id: `bot-${i + 1}`,
  name: `Bot ${i + 1}`,
  title: `Title ${i + 1}`,
  isGroup: false,
}));
const group = { id: "group-1", name: "Launch", isGroup: true, memberIds: [bots[0].id] };

function mockGateway(t, currentGroup = group) {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    const method = new URL(url).pathname.split("/").pop();
    const body = JSON.parse(options.body);
    calls.push({ method, body });
    const data = method === "listAgents"
      ? { agents: [...bots, currentGroup] }
      : { agent: { ...currentGroup, memberIds: body.memberAgentIds } };
    return new Response(JSON.stringify(data), { status: 200 });
  });
  return calls;
}

for (const [name, run] of [
  ["create", (refs) => createGroup(session, { name: "New group", memberIds: refs })],
  ["set", (refs) => setGroupMembers(session, group.name, refs)],
]) {
  test(`${name} resolves and deduplicates member aliases before sending IDs`, async (t) => {
    const calls = mockGateway(t);
    const refs = bots.slice(0, MAX_GROUP_MEMBERS).flatMap((bot) => [
      bot.name, bot.id, bot.title.toUpperCase(),
    ]);
    const result = await run(refs);
    const expected = bots.slice(0, MAX_GROUP_MEMBERS).map((bot) => bot.id);
    assert.deepEqual(calls.at(-1).body.memberAgentIds, expected);
    assert.deepEqual(result.memberIds, expected);
  });

  for (const [label, refs, error] of [
    ["empty membership", [], /at least one existing member/],
    ["nested groups", [group.name], /Nested groups are not allowed/],
    ["too many members", bots.map((bot) => bot.id), /at most 6 members/],
    ["unknown members", ["Missing bot"], /No bot or group named/],
  ]) {
    test(`${name} rejects ${label} before any mutation`, async (t) => {
      const calls = mockGateway(t);
      await assert.rejects(run(refs), { name: "GatewayError", message: error });
      assert.ok(calls.length > 0);
      assert.ok(calls.every((call) => call.method === "listAgents"));
    });
  }
}

for (const [name, run] of [
  ["set", () => setGroupMembers(session, bots[0].name, [bots[1].id])],
  ["add", () => addGroupMember(session, bots[0].name, bots[1].id)],
  ["remove", () => removeGroupMember(session, bots[0].name, bots[1].id)],
]) {
  test(`${name} rejects a bot as the group target before any mutation`, async (t) => {
    const calls = mockGateway(t);
    await assert.rejects(run(), { name: "GatewayError", message: /is a bot, not a group/ });
    assert.ok(calls.every((call) => call.method === "listAgents"));
  });
}

test("add prefers bot-target error over unknown member", async (t) => {
  const calls = mockGateway(t);
  await assert.rejects(
    addGroupMember(session, bots[0].name, "Missing bot"),
    { name: "GatewayError", message: /is a bot, not a group/ },
  );
  assert.ok(calls.every((call) => call.method === "listAgents"));
});

test("add rejects a nested group before any mutation", async (t) => {
  const calls = mockGateway(t);
  await assert.rejects(addGroupMember(session, group.id, group.id), /Nested groups/);
  assert.ok(calls.every((call) => call.method === "listAgents"));
});

test("add rejects a seventh member before any mutation", async (t) => {
  const calls = mockGateway(t, {
    ...group,
    memberIds: bots.slice(0, MAX_GROUP_MEMBERS).map((bot) => bot.id),
  });
  await assert.rejects(addGroupMember(session, group.id, bots.at(-1).id), /at most 6 members/);
  assert.ok(calls.every((call) => call.method === "listAgents"));
});

test("remove rejects removing the last member before any mutation", async (t) => {
  const calls = mockGateway(t);
  await assert.rejects(removeGroupMember(session, group.id, bots[0].id), /at least one/);
  assert.ok(calls.every((call) => call.method === "listAgents"));
});

test("add and remove send valid updated membership", async (t) => {
  const calls = mockGateway(t, { ...group, memberIds: [bots[0].id, bots[1].id] });
  const added = await addGroupMember(session, group.name, bots[2].name);
  assert.deepEqual(added.memberIds, [bots[0].id, bots[1].id, bots[2].id]);
  const removed = await removeGroupMember(session, group.name, bots[0].name);
  assert.deepEqual(removed.memberIds, [bots[1].id]);
  assert.deepEqual(calls.filter((call) => call.method === "setGroupMembers").map((call) => call.body), [
    { id: group.id, memberAgentIds: [bots[0].id, bots[1].id, bots[2].id] },
    { id: group.id, memberAgentIds: [bots[1].id] },
  ]);
});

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

test("setGroupMembers, addGroupMember, and removeGroupMember route temporal rooms to SetGrokBotRoomMembers", async (t) => {
  withEnv(t, {
    CURSOR_ACCESS_TOKEN: "test-access",
    CURSOR_API_BASE_URL: "http://127.0.0.1:1341",
    GROK_BOT_GATEWAY_URL: null,
    GROK_BOT_GATEWAY_TOKEN: null,
  });
  let serverRoom = {
    id: "9300",
    agentId: "room-temporal-1",
    name: "CloudSquad",
    kind: "GROK_BOT_AGENT_KIND_ROOM",
    harness: "temporal",
    viewerIsOwner: true,
    memberAgentIds: [bots[0].id],
  };
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    const method = new URL(url).pathname.split("/").pop();
    const body = JSON.parse(options.body);
    calls.push({ method, url: String(url), body });
    if (method === "EnsureSandBox") {
      return new Response(JSON.stringify({ gatewayUrl: "http://127.0.0.1:1340", gatewayToken: "gw" }), { status: 200 });
    }
    // Box does NOT contain the pure server room.
    if (method === "listAgents") {
      return new Response(JSON.stringify({ agents: bots }), { status: 200 });
    }
    if (method === "ListGrokBotAgents") {
      return new Response(JSON.stringify({ agents: [serverRoom] }), { status: 200 });
    }
    if (method === "SetGrokBotRoomMembers") {
      serverRoom = { ...serverRoom, memberAgentIds: body.memberAgentIds };
      return new Response(JSON.stringify({ agent: serverRoom }), { status: 200 });
    }
    return new Response(JSON.stringify({ error: `unexpected ${method}` }), { status: 500 });
  });

  const live = await connectGateway({ appSessionOptions: { home: "/nonexistent-home" } });

  const added = await addGroupMember(live, "CloudSquad", bots[1].name);
  assert.deepEqual(added.memberIds, [bots[0].id, bots[1].id]);
  assert.equal(added.harness, "temporal");

  const removed = await removeGroupMember(live, "CloudSquad", bots[0].id);
  assert.deepEqual(removed.memberIds, [bots[1].id]);

  const replaced = await setGroupMembers(live, "CloudSquad", [bots[0].name, bots[2].name]);
  assert.deepEqual(replaced.memberIds, [bots[0].id, bots[2].id]);

  // Validation still blocks invalid mutations before hitting SetGrokBotRoomMembers.
  const serverMutCountBefore = calls.filter((c) => c.method === "SetGrokBotRoomMembers").length;
  await assert.rejects(setGroupMembers(live, "CloudSquad", []), /at least one existing member/);
  await assert.rejects(setGroupMembers(live, "CloudSquad", ["CloudSquad"]), /Nested groups/);
  await assert.rejects(setGroupMembers(live, "CloudSquad", bots.map((b) => b.id)), /at most 6 members/);
  assert.equal(calls.filter((c) => c.method === "SetGrokBotRoomMembers").length, serverMutCountBefore);
  assert.equal(calls.some((c) => c.method === "setGroupMembers"), false, "temporal room must not call box setGroupMembers");

  const setCalls = calls.filter((c) => c.method === "SetGrokBotRoomMembers");
  assert.equal(setCalls.length, 3);
  assert.match(setCalls[0].url, /\/aiserver\.v1\.GrokBotService\/SetGrokBotRoomMembers$/);
  assert.deepEqual(setCalls.map((c) => c.body), [
    { agentId: "room-temporal-1", memberAgentIds: [bots[0].id, bots[1].id] },
    { agentId: "room-temporal-1", memberAgentIds: [bots[1].id] },
    { agentId: "room-temporal-1", memberAgentIds: [bots[0].id, bots[2].id] },
  ]);
});

test("setGroupMembers falls back to SetGrokBotRoomMembers on box refusal and honors override isolation", async (t) => {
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
    calls.push({ method, url: String(url), body });
    if (method === "EnsureSandBox") return new Response(JSON.stringify({ gatewayUrl: "http://127.0.0.1:1340", gatewayToken: "gw" }), { status: 200 });
    if (method === "listAgents") return new Response(JSON.stringify({ agents: [...bots, group] }), { status: 200 });
    if (method === "ListGrokBotAgents") return new Response(JSON.stringify({ agents: [] }), { status: 200 });
    if (method === "setGroupMembers") return new Response(JSON.stringify({ message: "A Sand box session is not permitted" }), { status: 502 });
    if (method === "SetGrokBotRoomMembers") {
      return new Response(JSON.stringify({
        agent: { id: "9301", agentId: body.agentId, name: group.name, kind: "GROK_BOT_AGENT_KIND_ROOM", harness: "temporal", memberAgentIds: body.memberAgentIds },
      }), { status: 200 });
    }
    return new Response("{}", { status: 200 });
  });
  const live = await connectGateway({ appSessionOptions: { home: "/nonexistent-home" } });
  const updated = await setGroupMembers(live, group.name, [bots[0].id, bots[1].id]);
  assert.deepEqual(updated.memberIds, [bots[0].id, bots[1].id]);
  assert.equal(calls.some((c) => c.method === "SetGrokBotRoomMembers"), true);

  // Override session must stay on box setGroupMembers and never borrow CURSOR_ACCESS_TOKEN.
  withEnv(t, {
    CURSOR_ACCESS_TOKEN: "should-not-be-used",
    CURSOR_API_BASE_URL: "http://127.0.0.1:1341",
    GROK_BOT_GATEWAY_URL: "http://127.0.0.1:1340",
    GROK_BOT_GATEWAY_TOKEN: "override-token",
  });
  const overrideCalls = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    const method = new URL(url).pathname.split("/").pop();
    const body = JSON.parse(options.body);
    overrideCalls.push({ method, url: String(url), body });
    if (method === "listAgents") {
      return new Response(JSON.stringify({ agents: [...bots, { ...group, harness: "temporal" }] }), { status: 200 });
    }
    return new Response(JSON.stringify({ agent: { ...group, memberIds: body.memberAgentIds } }), { status: 200 });
  });
  const overrideSession = await connectGateway();
  const boxResult = await setGroupMembers(overrideSession, group.name, [bots[0].id, bots[1].id]);
  assert.deepEqual(boxResult.memberIds, [bots[0].id, bots[1].id]);
  assert.equal(overrideCalls.some((c) => c.url.includes("GrokBotService")), false);
  assert.equal(overrideCalls.some((c) => c.method === "setGroupMembers"), true);
});
