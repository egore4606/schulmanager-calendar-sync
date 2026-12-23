import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";
import { createMcpHandler, getMcpToken } from "../src/mcp.mjs";
import { SchoolInfoError } from "../src/school-info.mjs";

const TOKEN = "synthetic-token-".repeat(3);

async function withServer(info, run) {
  const logs = [];
  const handler = createMcpHandler({
    token: TOKEN,
    info,
    logger: { error: (line) => logs.push(line) }
  });
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const post = async (body, headers = { authorization: `Bearer ${TOKEN}` }) => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/mcp`, {
      method: "POST",
      headers,
      body: typeof body === "string" ? body : JSON.stringify(body)
    });
    const text = await response.text();
    return { status: response.status, json: text ? JSON.parse(text) : null };
  };
  try {
    await run({ post, logs });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

const call = (name, args) => ({
  jsonrpc: "2.0",
  id: 1,
  method: "tools/call",
  params: { name, arguments: args }
});

test("getMcpToken disables the endpoint when unset and rejects short tokens", () => {
  assert.equal(getMcpToken(""), null);
  assert.throws(() => getMcpToken("short"), /at least 32/);
  assert.equal(getMcpToken(TOKEN), TOKEN);
});

test("requests without the correct bearer token are rejected", async () => {
  await withServer({}, async ({ post }) => {
    const ping = { jsonrpc: "2.0", id: 1, method: "ping" };
    assert.equal((await post(ping, {})).status, 401);
    assert.equal((await post(ping, { authorization: "Bearer wrong" })).status, 401);
    assert.equal((await post(ping)).status, 200);
  });
});

test("the MCP handshake and tool listing work", async () => {
  await withServer({}, async ({ post }) => {
    const init = await post({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-06-18" }
    });
    assert.equal(init.json.result.protocolVersion, "2025-06-18");
    assert.equal(
      (await post({ jsonrpc: "2.0", method: "notifications/initialized" })).status,
      202
    );
    const { tools } = (await post({ jsonrpc: "2.0", id: 2, method: "tools/list" })).json.result;
    assert.equal(tools.length, 10);
    assert.ok(tools.every((tool) => tool.inputSchema.type === "object" && !("run" in tool)));
  });
});

test("malformed and oversized requests are rejected", async () => {
  await withServer({}, async ({ post }) => {
    assert.equal((await post("{")).json.error.code, -32700);
    assert.equal((await post([])).json.error.code, -32600);
    assert.equal((await post(`"${"x".repeat(70 * 1024)}"`)).status, 400);
    assert.equal(
      (await post({ jsonrpc: "2.0", id: 1, method: "nope" })).json.error.code,
      -32601
    );
  });
});

test("tool arguments are validated and mapped", async () => {
  const received = [];
  const info = {
    readLetter: async (args) => {
      received.push(args);
      return { id: args.letterId };
    },
    getHomework: async () => assert.fail("must not run with invalid arguments")
  };
  await withServer(info, async ({ post }) => {
    const ok = await post(call("read_letter", { letter_id: 5 }));
    assert.deepEqual(JSON.parse(ok.json.result.content[0].text), { id: 5 });
    assert.deepEqual(received, [{ letterId: 5, allowMarkAsRead: undefined }]);

    for (const [name, args] of [
      ["read_letter", {}],
      ["read_letter", { letter_id: "5" }],
      ["get_homework", { since: "2026-02-31" }],
      ["get_homework", { limit: 0 }],
      ["get_homework", { toString: 1 }]
    ]) {
      assert.equal((await post(call(name, args))).json.result.isError, true);
    }
    assert.equal((await post(call("missing", {}))).json.error.code, -32602);
  });
});

test("only safe error messages reach the client and the log", async () => {
  const info = {
    getOverview: async () => {
      throw Object.assign(new Error("private upstream detail"), { status: 500 });
    },
    listLetters: async () => {
      throw new SchoolInfoError("Letter not found.");
    }
  };
  await withServer(info, async ({ post, logs }) => {
    const failed = (await post(call("get_overview"))).json.result;
    assert.equal(failed.isError, true);
    assert.equal(failed.content[0].text, "Schulmanager request failed (status 500).");
    assert.deepEqual(logs, ["MCP tool get_overview failed (status 500)."]);
    const known = (await post(call("list_letters"))).json.result;
    assert.equal(known.content[0].text, "Letter not found.");
  });
});
