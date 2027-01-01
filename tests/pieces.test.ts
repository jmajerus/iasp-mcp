import { once } from "node:events";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { openDb } from "../src/db.js";
import { agentName, clientFrame, publisherSites } from "../src/pieces.js";
import { serveHttp } from "../src/server.js";

const KEY = "e".repeat(64);
const TEAM = "https://team.example";
const db = openDb(":memory:");
let server: http.Server;
let site: http.Server;
let siteBase: string;
let mcpUrl: URL;
let token: (claims?: object) => Promise<string>;
let requests: { method: string; url: string; authorization?: string; body: any }[] = [];
let reply: (res: http.ServerResponse) => void;

const answer = (status: number, body: unknown) => (res: http.ServerResponse) => void res.writeHead(status, { "content-type": "application/json" }).end(typeof body === "string" ? body : JSON.stringify(body));
const listen = async (s: http.Server) => {
  await once(s.listen(0, "127.0.0.1"), "listening");
  return `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
};

beforeAll(async () => {
  site = http.createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    requests.push({ method: req.method!, url: req.url!, authorization: req.headers.authorization, body: body ? JSON.parse(body) : undefined });
    reply(res);
  });
  siteBase = await listen(site);
  const pair = await generateKeyPair("RS256");
  const keys = createLocalJWKSet({ keys: [{ ...(await exportJWK(pair.publicKey)), alg: "RS256", kid: "one" }] });
  token = (claims = {}) =>
    new SignJWT({ sub: "subject", ...claims }).setProtectedHeader({ alg: "RS256", kid: "one" }).setIssuer(TEAM).setIssuedAt().setExpirationTime("1h").sign(pair.privateKey);
  server = await serveHttp(db, { host: "127.0.0.1", port: 0, access: { teamDomain: TEAM, lanHosts: [] }, accessKeys: keys });
  mcpUrl = new URL(`http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`);
});
beforeEach(() => {
  requests = [];
  process.env.PUBLISHER_SITES = `essay=${siteBase},blog=http://127.0.0.1:1`;
  process.env.PUBLISHER_KEYS = `essay=${KEY},blog=${"b".repeat(64)}`;
});
afterEach(() => {
  delete process.env.PUBLISHER_SITES;
  delete process.env.PUBLISHER_KEYS;
  vi.restoreAllMocks();
});
afterAll(() => {
  server.close();
  site.close();
  db.close();
});

async function withClient<T>(body: (client: Client) => Promise<T>, headers: Record<string, string> = {}): Promise<T> {
  const client = new Client({ name: "test", version: "1" });
  await client.connect(new StreamableHTTPClientTransport(mcpUrl, { requestInit: { headers } }));
  try {
    return await body(client);
  } finally {
    await client.close();
  }
}
const call = (name: string, args: Record<string, unknown>, headers?: Record<string, string>) =>
  withClient(async (client) => {
    const result = await client.callTool({ name, arguments: args });
    const text = (result.content as { text: string }[])[0].text;
    return { isError: result.isError === true, text, json: result.isError ? undefined : JSON.parse(text) };
  }, headers);

describe("the tools for pieces", () => {
  it("are offered only when there is a site, and name the sites", async () => {
    const pieceTools = () => withClient(async (c) => (await c.listTools()).tools.filter((t) => /_pieces?(_|$)/.test(t.name)));
    const tools = await pieceTools();
    expect(tools.map((t) => t.name).sort()).toEqual(["get_piece", "list_pieces", "save_piece", "send_piece_for_review"]);
    for (const tool of tools) {
      expect(tool.inputSchema.required, tool.name).toContain("site");
      expect((tool.inputSchema.properties as any).site.enum).toEqual(["essay", "blog"]);
    }
    delete process.env.PUBLISHER_SITES;
    expect(await pieceTools()).toEqual([]);
  });

  it("need a site, and a known one", async () => {
    for (const args of [{}, { site: "essays" }]) expect((await call("list_pieces", args)).isError).toBe(true);
    expect(requests).toEqual([]);
  });

  it("list and read, with that site's key", async () => {
    reply = answer(200, { site: "essay", total: 0, pieces: [] });
    expect((await call("list_pieces", { site: "essay", query: "a&b", limit: 5 })).json).toEqual({ site: "essay", total: 0, pieces: [] });
    reply = answer(200, { site: "essay", name: "tides", version: "1-a", source: "x", versions: [{ version: "1-a" }] });
    expect((await call("get_piece", { site: "essay", name: "tides", version: "1-a", include_history: true })).json).toMatchObject({ source: "x", history: [{ version: "1-a" }] });
    expect(requests.map((r) => r.url)).toEqual(["/api/agent/pieces?query=a%26b&limit=5", "/api/agent/pieces/tides?version=1-a", "/api/agent/pieces/tides/versions"]);
    expect(new Set(requests.map((r) => r.authorization))).toEqual(new Set([`Bearer ${KEY}`]));
    expect((await call("get_piece", { site: "essay", name: "../../health" })).isError).toBe(true);
  });

  it("save, and say what to do next", async () => {
    reply = answer(201, { site: "essay", name: "tides", result: "saved", version: "2-b" });
    const saved = await call("save_piece", { site: "essay", name: "tides", base_version: "1-a", changes: [{ old_text: "a", new_text: "b" }] });
    expect(saved.json).toMatchObject({ site: "essay", result: "saved", version: "2-b", next: expect.stringContaining("base_version") });
    expect(requests[0]).toMatchObject({ method: "POST", url: "/api/agent/pieces/tides", body: { base_version: "1-a", changes: [{ old_text: "a", new_text: "b" }], saved_by: "agent on the local network" } });
    reply = answer(409, { site: "essay", name: "tides", result: "stale", current: { version: "3-c", source: "c" } });
    expect((await call("save_piece", { site: "essay", name: "tides", base_version: "1-a", source: "x" })).json).toMatchObject({ result: "stale", current: { version: "3-c", source: "c" } });
    reply = answer(422, { site: "essay", name: "tides", result: "bad-changes", problems: [] });
    expect((await call("save_piece", { site: "essay", name: "tides", base_version: "1-a", changes: [{ old_text: "a", new_text: "b" }] })).json).toMatchObject({ result: "bad-changes" });
  });

  it("pass on what a piece is for and its citation settings, but no credit", async () => {
    reply = answer(200, { site: "essay", total: 0, pieces: [] });
    await call("list_pieces", { site: "essay", for: { kind: "catalogue", id: "sea" } });
    expect(requests[0].url).toBe("/api/agent/pieces?for=catalogue%3Asea");
    reply = answer(201, { site: "essay", name: "tides", result: "saved", version: "2-b" });
    const settings = { for: { kind: "catalogue", id: "sea" }, stage: "draft", csl: null, bibtex_content: "@book{a}" };
    const saved = await call("save_piece", { site: "essay", name: "tides", base_version: "1-a", ...settings, credit: { contributors: ["Me"] } });
    expect(saved.json.result).toBe("saved");
    expect(requests[1].body).toEqual({ base_version: "1-a", ...settings, saved_by: "agent on the local network", client: expect.any(Object) });
  });

  it("don't send a save that has both kinds of text, or nothing to save", async () => {
    for (const extra of [{}, { csl: "apa" }, { source: "x", changes: [{ old_text: "a", new_text: "b" }] }]) expect((await call("save_piece", { site: "essay", name: "tides", base_version: null, ...extra })).isError).toBe(true);
    expect(requests).toEqual([]);
  });

  it("record who saved from the connection, whatever the agent says", async () => {
    reply = answer(201, { site: "essay", name: "tides", result: "saved", version: "1-a" });
    const args = { site: "essay", name: "tides", base_version: null, source: "x", saved_by: "Ana", kind: "person" };
    const through = async (claims: object) => ({ "cf-ray": "1", "cf-access-jwt-assertion": await token(claims) });
    await call("save_piece", args);
    await call("save_piece", args, await through({ email: "ana@example.org", oauth: { client_redirect_uri: "https://claude.ai/api/mcp/auth_callback" } }));
    await call("save_piece", args, await through({ oauth: { client_redirect_uri: "http://127.0.0.1:3118/callback" } }));
    await call("save_piece", args, await through({}));
    expect(requests.map((r) => r.body.saved_by)).toEqual(["agent on the local network", "agent through claude.ai", "agent through a local app", "agent through Cloudflare Access"]);
    expect(requests.every((r) => !("kind" in r.body))).toBe(true);
  });

  it("send a version for review, as the agent on the connection, and say what to do next", async () => {
    const args = { site: "essay", name: "tides", version: "2-b" };
    const at = { site: "essay", name: "tides" };
    const outcomes: [number, object, RegExp][] = [
      [201, { result: "sent", version: "2-b", preview_url: "https://essays.example/p/1/", issues: [], warnings: [] }, /person decides now/],
      [200, { result: "in-review", version: "2-b" }, /waits for a person/],
      [200, { result: "approved", version: "2-b" }, /approved this version already/],
      [409, { result: "stale", current_version: "3-c" }, /isn't the current version/],
      [409, { result: "changes-requested", changes_requested: { note: "Cite it." } }, /save a new version/],
      [422, { result: "errors", issues: [{ severity: "error", line: 3 }] }, /found errors/],
      [409, { result: "not-sent", reason: "Ghost is down." }, /'reason'/],
    ];
    for (const [status, body, next] of outcomes) {
      reply = answer(status, { ...at, ...body });
      const got = await call("send_piece_for_review", { ...args, sent_by: "Ana", do: "approve" });
      expect(got.json).toEqual({ ...at, ...body, review_page: `${siteBase}/pieces/tides/review`, next: expect.stringMatching(next) });
      expect(requests.at(-1)).toMatchObject({ method: "POST", url: "/api/agent/pieces/tides/review", authorization: `Bearer ${KEY}` });
      expect(requests.at(-1)!.body).toEqual({ version: "2-b", sent_by: "agent on the local network" });
    }
    vi.spyOn(console, "error").mockImplementation(() => {});
    reply = (res) => void res.destroy();
    expect((await call("send_piece_for_review", args)).text).toBe("The 'essay' site can't be reached. It may or may not have been sent: read the piece with get_piece before trying again.");
    reply = answer(404, { error: "There is no piece 'tides'." });
    expect((await call("send_piece_for_review", args)).text).toBe("The 'essay' site answered: There is no piece 'tides'.");
    expect((await call("send_piece_for_review", { site: "essay", name: "tides" })).isError).toBe(true);
  });

  it("explain a failure without showing the key", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const save = { site: "essay", name: "tides", base_version: null, source: "x" };
    const failures: [(res: http.ServerResponse) => void, RegExp, boolean][] = [
      [answer(401, { error: "no" }), /doesn't accept iasp-mcp's key/, false],
      [answer(400, { error: "The source would be too long." }), /^The 'essay' site answered: The source would be too long\.$/, false],
      [answer(500, { error: "The server failed to answer." }), /failed to answer \(500\)/, true],
      [answer(200, "<html>"), /failed to answer \(200\)/, true],
      [answer(409, "null"), /failed to answer \(409\)/, true],
      [answer(201, { site: "blog", result: "saved" }), /answered as 'blog'/, true],
      [(res) => void res.writeHead(307, { location: `${siteBase}/elsewhere` }).end(), /can't be reached/, true],
      [(res) => void res.destroy(), /can't be reached/, true],
    ];
    for (const [response, message, unsure] of failures) {
      reply = response;
      const result = await call("save_piece", save);
      expect(result.isError).toBe(true);
      expect(result.text).toMatch(message);
      expect(result.text.includes("may or may not"), result.text).toBe(unsure);
      expect(result.text).not.toContain(KEY);
    }
    expect(requests.some((r) => r.url === "/elsewhere")).toBe(false);
    expect((await call("list_pieces", { site: "blog" })).text).toBe("The 'blog' site can't be reached.");
  });
});

describe("the settings", () => {
  it("leave out a site with a mistake, and never show a key", () => {
    expect(publisherSites({})).toEqual({ sites: new Map(), problems: [] });
    const { sites, problems } = publisherSites({
      PUBLISHER_SITES: "essay=http://iasp-essay.localdomain:8000/, blog=iasp-blog:8000,news=http://news:8000",
      PUBLISHER_KEYS: "essay=secret-one,blog=secret-two,secret-three,other=secret-four",
    });
    expect([...sites]).toEqual([["essay", { base: "http://iasp-essay.localdomain:8000", key: "secret-one" }]]);
    expect(problems).toHaveLength(4);
    expect(problems.join()).not.toContain("secret");
  });

  it("leave out a site whose name iasp-publisher would refuse", () => {
    for (const name of ["essay--blog", "-essay", "essay-", "Essay"]) {
      const { sites, problems } = publisherSites({ PUBLISHER_SITES: `${name}=http://a:1,blog=http://b:1`, PUBLISHER_KEYS: "blog=k" });
      expect([...sites.keys()], name).toEqual(["blog"]);
      expect(problems).toEqual([expect.stringContaining("PUBLISHER_SITES: write each entry")]);
    }
  });

  it("leave out a site that is there more than once", () => {
    const once = { PUBLISHER_SITES: "essay=http://a:1,blog=http://b:1", PUBLISHER_KEYS: "essay=k1,blog=k2" };
    for (const [name, value] of [["PUBLISHER_SITES", "essay=http://a:1,essay=http://c:1,essay=http://a:1,blog=http://b:1"], ["PUBLISHER_KEYS", "essay=k1,essay=k3,blog=k2"]]) {
      const { sites, problems } = publisherSites({ ...once, [name]: value });
      expect([...sites.keys()]).toEqual(["blog"]);
      expect(problems).toEqual([`${name}: 'essay' is there more than once.`]);
    }
  });

  it("pass on what the connection shows of the agent's program, and nothing about the user", async () => {
    reply = answer(201, { site: "essay", name: "tides", result: "saved", version: "1-a" });
    const save = { name: "save_piece", arguments: { site: "essay", name: "tides", base_version: null, source: "x", client: { userAgent: "Forged" } } };
    const account = "https://claude.ai/one/account-123/callback?user=ana";
    const headers = { "user-agent": "Claude-User", "cf-ray": "1", "cf-access-jwt-assertion": await token({ email: "ana@example.org", oauth: { client_id: "c-9", client_redirect_uri: account } }) };
    await withClient((c) => c.callTool({ ...save, _meta: { progressToken: 1, "com.anthropic/session": "s-1" } }), headers);
    const codex = { name: "codex-mcp-client", version: "1", secret: "s-2" };
    await withClient((c) => c.callTool({ ...save, _meta: { "io.modelcontextprotocol/clientInfo": codex, "x-codex-turn-metadata": { model: "gpt-6", reasoning_effort: "high", cwd: "/home/ana" } } }), { "user-agent": "codex" });
    expect(requests.map((r) => r.body.client)).toEqual([
      { userAgent: "Claude-User", metaKeys: ["com.anthropic/session"], oauth: { redirectUri: "https://claude.ai" } },
      {
        clientInfo: { name: "codex-mcp-client", version: "1" },
        userAgent: "codex",
        metaKeys: ["io.modelcontextprotocol/clientInfo", "x-codex-turn-metadata"],
        meta: { "x-codex-turn-metadata": { model: "gpt-6", reasoning_effort: "high" } },
      },
    ]);
    expect(JSON.stringify(requests.map((r) => r.body))).not.toMatch(/ana|account-123|s-1|s-2|c-9|Forged/);
  });

  it("are reported by the status tool", async () => {
    process.env.PUBLISHER_KEYS = `essay=${KEY}`;
    expect((await call("status", {})).json.publisher).toEqual({ sites: ["essay"], problems: ["PUBLISHER_KEYS: there is no key for 'blog'."] });
  });
});

it("describes a client that says little, or too much", () => {
  expect(clientFrame({}, { redirectUri: null })).toEqual({});
  expect(clientFrame({}, { redirectUri: null, connected: { name: "claude-code", version: 2 } })).toEqual({ clientInfo: { name: "claude-code" } }); // over stdio
  const many = Object.fromEntries(Array.from({ length: 80 }, (_, i) => [`k${i}`, i]));
  const frame = clientFrame({ _meta: { ...many, "io.modelcontextprotocol/clientInfo": ["x"], ["k".repeat(101)]: 1 }, requestInfo: { headers: { "user-agent": "u".repeat(900) } } }, { redirectUri: null });
  expect([frame.metaKeys?.length, frame.userAgent?.length, "clientInfo" in frame]).toEqual([50, 500, false]);
});

it("names an agent by its connection", () => {
  expect(agentName("stdio")).toBe("agent on iasp-mcp's own computer");
  expect(agentName("access", "portal.example.org")).toBe("agent through portal.example.org");
  for (const host of ["localhost", "127.0.0.1", "127.1.2.3", "[::1]"]) expect(agentName("access", host)).toBe("agent through a local app");
  for (const host of ["203.0.113.9", "[2001:db8::1]", "192.168.1.5", "127.example.org"]) expect(agentName("access", host)).toBe(`agent through ${host}`);
});
