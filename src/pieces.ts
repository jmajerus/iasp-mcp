import { isIP } from "node:net";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { RequestHandlerExtra } from "@modelcontextprotocol/sdk/shared/protocol.js";
import type { CallToolResult, ServerNotification, ServerRequest } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { ToolError } from "./queries.js";

/**
 * The agents' tools for essays and blog posts. The pieces are kept by iasp-publisher, one instance for each site;
 * nothing is stored here. Each instance has a key of its own, and records whatever comes with it as an agent's work.
 */

export interface PublisherSite {
  /** The instance's address, without a slash at the end. */
  base: string;
  key: string;
}

/**
 * The sites from PUBLISHER_SITES (`essay=http://host:8000,blog=…`) and PUBLISHER_KEYS (`essay=<key>,blog=<key>`).
 * A site with a mistake in it is left out and reported, so that it doesn't stop the server's other tools.
 */
export function publisherSites(env: NodeJS.ProcessEnv = process.env): { sites: Map<string, PublisherSite>; problems: string[] } {
  const problems: string[] = [];
  const pairs = (name: string) => {
    /** Null for a site that is there twice: which entry is meant can't be known. */
    const found = new Map<string, string | null>();
    for (const part of (env[name] ?? "").split(",").map((p) => p.trim()).filter(Boolean)) {
      const [, site, value] = /^([a-z0-9]+(?:-[a-z0-9]+)*)=(\S+)$/.exec(part) ?? [];
      // The part itself isn't shown: it may be a key. A site's name has the form iasp-publisher asks of it.
      if (!site) problems.push(`${name}: write each entry as <site>=<value>, with commas between them. A site's name has lowercase letters, digits and single hyphens.`);
      else if (found.has(site)) {
        if (found.get(site) !== null) problems.push(`${name}: '${site}' is there more than once.`);
        found.set(site, null);
      }
      else found.set(site, value);
    }
    return found;
  };
  const addresses = pairs("PUBLISHER_SITES");
  const keys = pairs("PUBLISHER_KEYS");
  const sites = new Map<string, PublisherSite>();
  for (const [site, address] of addresses) {
    if (address === null || keys.get(site) === null) continue;
    const url = URL.canParse(address) ? new URL(address) : null;
    const key = keys.get(site);
    if (!url || !/^https?:$/.test(url.protocol) || url.pathname !== "/" || url.search || url.hash || url.username || url.password) {
      problems.push(`PUBLISHER_SITES: the address for '${site}' should look like http://iasp-${site}.localdomain:8000.`);
    } else if (!key) problems.push(`PUBLISHER_KEYS: there is no key for '${site}'.`);
    else sites.set(site, { base: url.origin, key });
  }
  for (const site of keys.keys()) if (!addresses.has(site)) problems.push(`PUBLISHER_SITES: there is no address for '${site}'.`);
  return { sites, problems };
}

/**
 * What is recorded as having saved, from the connection alone. `client` is the host that an MCP client signed in from;
 * behind an MCP portal that may be the portal's.
 */
export function agentName(via: "lan" | "access" | "stdio", client?: string | null): string {
  if (via === "stdio") return "agent on iasp-mcp's own computer";
  if (via === "lan") return "agent on the local network";
  if (!client) return "agent through Cloudflare Access";
  // An app on the user's computer signs in there, by one of the loopback addresses (RFC 8252).
  return client === "localhost" || client === "[::1]" || (isIP(client) === 4 && client.startsWith("127.")) ? "agent through a local app" : `agent through ${client}`;
}

const CLIENT_INFO = "io.modelcontextprotocol/clientInfo";
const CODEX_TURN = "x-codex-turn-metadata";

const record = (value: unknown): Record<string, unknown> => (value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {});
/** The named texts of an object, or undefined when it has none of them. */
function texts(value: unknown, names: string[], limit = 500): Record<string, string> | undefined {
  const from = record(value);
  const found = names.flatMap((n) => (typeof from[n] === "string" && from[n] ? [[n, from[n].slice(0, limit)]] : []));
  return found.length ? Object.fromEntries(found) : undefined;
}

/**
 * What a call shows of the agent's program, in the form of provenance-mcp's `frame`, so that the site can credit it.
 * Only what describes the program: no user, session, address or content. A client that names itself only when it
 * connects isn't known by that name here, because no session is kept.
 */
export function clientFrame(
  extra: Pick<RequestHandlerExtra<ServerRequest, ServerNotification>, "_meta" | "requestInfo">,
  { redirectUri, connected }: { redirectUri: string | null; connected?: unknown },
) {
  const meta = record(extra._meta);
  const clientInfo = texts(meta[CLIENT_INFO] ?? connected, ["name", "title", "version", "model"]);
  const turn = texts(meta[CODEX_TURN], ["model", "reasoning_effort"]);
  const metaKeys = Object.keys(meta).filter((k) => k !== "progressToken" && k.length <= 100).slice(0, 50);
  const agent = extra.requestInfo?.headers["user-agent"];
  return {
    ...(clientInfo ? { clientInfo } : {}),
    ...(typeof agent === "string" && agent ? { userAgent: agent.slice(0, 500) } : {}),
    ...(metaKeys.length ? { metaKeys } : {}),
    ...(turn ? { meta: { [CODEX_TURN]: turn } } : {}),
    ...(redirectUri ? { oauth: { redirectUri: redirectUri.slice(0, 500) } } : {}),
  };
}

const TIMEOUT_MS = 15_000;
/** The site has the piece checked and its Ghost draft made. Cloudflare gives up on a call after 100 seconds. */
const SEND_TIMEOUT_MS = 95_000;

interface PieceRequest {
  site: string;
  /** After `/api/agent/`. */
  path: string;
  /** For what changes something there. */
  body?: object;
  /** What that is, for when its outcome isn't known. */
  doing?: string;
  timeoutMs?: number;
  /** Answers other than success that the caller explains. */
  accept?: number[];
}

async function callSite(sites: Map<string, PublisherSite>, { site, path, body, accept = [], doing = "The save may or may not have been made", timeoutMs = TIMEOUT_MS }: PieceRequest): Promise<Record<string, unknown>> {
  const target = sites.get(site);
  if (!target) throw new ToolError(`There is no site '${site}'. The sites are: ${[...sites.keys()].join(", ")}.`);
  // Whether something was done that got no clear answer can't be known from here.
  const unsure = body ? ` ${doing}: read the piece with get_piece before trying again.` : "";
  let res: Response;
  let answer: Record<string, unknown> | null;
  try {
    res = await fetch(`${target.base}/api/agent/${path}`, {
      method: body ? "POST" : "GET",
      headers: { authorization: `Bearer ${target.key}`, accept: "application/json", ...(body ? { "content-type": "application/json" } : {}) },
      body: body && JSON.stringify(body),
      // The key goes to this address and no other.
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await res.text();
    try {
      answer = JSON.parse(text) as Record<string, unknown> | null;
    } catch {
      answer = null;
    }
  } catch (error) {
    console.error(`iasp-publisher (${site}):`, error);
    throw new ToolError(`The '${site}' site can't be reached.${unsure}`);
  }
  if (res.status === 401) throw new ToolError(`The '${site}' site doesn't accept iasp-mcp's key for it. Its owner needs to set the same key on both.`);
  const reason = typeof answer?.error === "string" ? answer.error : null;
  if (res.status >= 400 && res.status < 500 && !accept.includes(res.status) && reason) throw new ToolError(`The '${site}' site answered: ${reason}`);
  if (!answer || (!res.ok && !accept.includes(res.status))) throw new ToolError(`The '${site}' site failed to answer (${res.status}).${unsure}`);
  if (answer.site !== site) throw new ToolError(`The address for '${site}' answered as '${String(answer.site)}'. iasp-mcp's settings for the sites are mixed up.${unsure}`);
  return answer;
}

const NEXT: Record<string, string> = {
  saved: "Pass this version as base_version for the next save.",
  unchanged: "Nothing differs from the current version, so no new version was made.",
  stale:
    "Nothing was saved: the piece has changed since base_version. 'current' has its newest version, source and settings. Work your changes into that source, keep what others changed, and save with its version as base_version. If 'current' is null, there is no such piece: use base_version null to start it.",
  "bad-changes": "Nothing was saved: these changes don't fit the source. Each old_text must be in it exactly once, and changes may not overlap.",
};

const AFTER_SENDING: Record<string, string> = {
  sent: "A person decides now. Tell the user that it is ready, and where to review it. Weigh the issues, if there are any: to correct one, save a new version and send that.",
  "in-review": "This version was sent already and waits for a person, so nothing was done.",
  approved: "A person has approved this version already, so nothing was done.",
  stale: "Nothing was sent: this isn't the current version. Read the piece, and send the current version only if it is what you mean to have reviewed.",
  "changes-requested": "Nothing was sent: a person asked for changes in this very version. Make them, save a new version and send that.",
  errors: "Nothing was sent: the checks found errors, which 'issues' has with their lines. Correct them, save a new version and send that. If one isn't really an error, tell the user: a person can still send the piece.",
  "not-sent": "Nothing was sent, for the 'reason' given. If it needs a person, tell the user.",
};

export interface PieceToolOptions {
  sites: Map<string, PublisherSite>;
  savedBy: string;
  redirectUri: string | null;
}

/** Adds the tools when there is a site for them to reach. */
export function registerPieceTools(server: McpServer, { sites, savedBy, redirectUri }: PieceToolOptions, runAsync: (body: () => Promise<unknown>) => Promise<CallToolResult>): void {
  if (!sites.size) return;
  const site = z.enum([...sites.keys()] as [string, ...string[]]).describe("Which site's pieces. There is no default: ask if it isn't clear which one is meant");
  const name = z
    .string()
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
    .max(100)
    .describe("The piece's permanent name, as in a web address: 'why-tides-turn'");
  const target = z.object({
    kind: z.string().max(100).describe("On the essay site 'catalogue' (a Concept Clusters catalogue's essay) or 'puzzle' (a puzzle's extended lesson)"),
    id: z.string().max(200).describe("The catalogue's or puzzle's id"),
  });
  const readOnly = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;

  server.registerTool(
    "list_pieces",
    {
      title: "List a site's essays or posts",
      description:
        "List the pieces (essays or blog posts) kept for one site, the latest saved first: name, title, current version, how many versions, what it is for, and who saved it last and when. 'query' looks for text in names and sources; 'for' finds the piece for one catalogue or puzzle.",
      inputSchema: {
        site,
        query: z.string().max(200).optional().describe("Text to look for in names and sources"),
        for: target.optional().describe("Only the piece written for this"),
        limit: z.number().int().min(1).max(200).optional().describe("Most pieces to return (default 50)"),
        offset: z.number().int().min(0).optional().describe("How many to skip, for the next part of a long list ('total' says how many there are)"),
      },
      annotations: readOnly,
    },
    ({ site, for: written, ...filters }) =>
      runAsync(() => {
        const query = new URLSearchParams(Object.entries({ ...filters, for: written && `${written.kind}:${written.id}` }).flatMap(([k, v]) => (v === undefined ? [] : [[k, String(v)]])));
        return callSite(sites, { site, path: `pieces?${query}` });
      }),
  );

  server.registerTool(
    "get_piece",
    {
      title: "Read an essay or post",
      description:
        "Read one piece's IASP Markdown source, with what it is for, its citation settings, who is credited, where it stands ('review', with any changes a person asked for), and its version, which save_piece needs as base_version. Pass 'version' for an earlier one, and 'include_history' for the list of versions with who saved each and when.",
      inputSchema: {
        site,
        name,
        version: z.string().min(1).max(100).optional().describe("An earlier version, as named in the history (default: the current one)"),
        include_history: z.boolean().optional().describe("Also list every version, oldest first, without sources (default false)"),
      },
      annotations: readOnly,
    },
    ({ site, name, version, include_history }) =>
      runAsync(async () => {
        const piece = await callSite(sites, { site, path: `pieces/${name}${version === undefined ? "" : `?${new URLSearchParams({ version })}`}` });
        if (!include_history) return piece;
        const { versions } = await callSite(sites, { site, path: `pieces/${name}/versions` });
        return { ...piece, history: versions };
      }),
  );

  server.registerTool(
    "save_piece",
    {
      title: "Save an essay or post",
      description:
        "Save a new version of a piece, or start one (base_version null). Every version is kept, and the save is recorded as an agent's. This never approves or publishes: a person does that. Send the whole 'source', or for a small edit 'changes', a list of {old_text, new_text}; never both. With neither, only the settings you give change: 'for', 'stage', 'csl', 'bibtex_content'. One left out stays as it is, and null takes it out. The title, summary and tags are the source's front matter. The site credits you by itself, for a new piece or a substantial change; you can't set who is credited, so leave credits out of the source. Check the source with validate_markdown first. When the piece is finished, send_piece_for_review puts it before a person. 'result' says what happened: 'saved'; 'unchanged' (nothing differs, no new version); 'stale' (someone saved since base_version; nothing was stored, and 'current' has the newest version to work your changes into); 'bad-changes' (nothing was stored; 'problems' says which changes don't fit).",
      inputSchema: {
        site,
        name,
        base_version: z.string().min(1).max(100).nullable().describe("The version your text started from, as get_piece or the last save gave it; null to start a new piece"),
        source: z.string().optional().describe("The whole IASP Markdown source, up to 500,000 characters"),
        changes: z
          .array(
            z.object({
              old_text: z.string().describe("Text that is in the base version exactly once"),
              new_text: z.string().describe("What takes its place; empty to take it out"),
            }),
          )
          .min(1)
          .max(500)
          .optional()
          .describe("Replacements, all matched against the base version"),
        for: target.nullable().optional().describe("What the piece is written for, on a site whose pieces are for something. Only one piece can be for the same thing"),
        stage: z.enum(["final", "draft"]).nullable().optional().describe("IASP build stage to render it with (default 'final')"),
        csl: z.string().max(100).nullable().optional().describe("Citation style by name, such as 'chicago-author-date', if not the site's own. Not a path"),
        bibtex_content: z.string().nullable().optional().describe("BibTeX for works that the library doesn't hold"),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    ({ site, name, ...save }, extra) =>
      runAsync(async () => {
        if (save.source !== undefined && save.changes !== undefined) throw new ToolError("Send either 'source' or 'changes', not both.");
        const { base_version, ...content } = save;
        if (Object.values(content).every((v) => v === undefined)) throw new ToolError("There is nothing to save: send 'source', 'changes' or a setting.");
        if (base_version === null && save.source === undefined) throw new ToolError("A new piece needs its 'source'.");
        const answer = await callSite(sites, { site, path: `pieces/${name}`, body: { ...save, saved_by: savedBy, client: clientFrame(extra, { redirectUri, connected: server.server.getClientVersion() }) }, accept: [409, 422] });
        const next = NEXT[String(answer.result)];
        return { ...answer, ...(next ? { next } : {}) };
      }),
  );

  server.registerTool(
    "send_piece_for_review",
    {
      title: "Send an essay or post for review",
      description:
        "Put a piece's current version before a person, who approves it or asks for changes. Use it when the piece is finished, or when the user asks; not for work in progress. On a site that has them, this makes or updates the piece's Ghost draft. It never approves or publishes. The site checks the piece first and refuses one with errors, such as words that differ from the saved quote. 'result' says what happened: 'sent'; 'in-review' or 'approved' (this version was sent or approved already; nothing was done); 'stale' (it isn't the current version); 'changes-requested' (a person asked for changes in this version, so save a new one first); 'errors' ('issues' has them, with lines); 'not-sent' ('reason' says why). It can take a minute. What a person decided is in get_piece's 'review'.",
      inputSchema: {
        site,
        name,
        version: z.string().min(1).max(100).describe("The version to send, as save_piece or get_piece gave it. It has to be the current one"),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    ({ site, name, version }) =>
      runAsync(async () => {
        const answer = await callSite(sites, {
          site,
          path: `pieces/${name}/review`,
          body: { version, sent_by: savedBy },
          accept: [409, 422],
          doing: "It may or may not have been sent",
          timeoutMs: SEND_TIMEOUT_MS,
        });
        const next = AFTER_SENDING[String(answer.result)];
        return { ...answer, review_page: `${sites.get(site)!.base}/pieces/${name}/review`, ...(next ? { next } : {}) };
      }),
  );
}
