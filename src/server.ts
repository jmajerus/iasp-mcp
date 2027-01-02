import { createReadStream, readFileSync, realpathSync, statSync } from "node:fs";
import http from "node:http";
import { isIP } from "node:net";
import { extname, isAbsolute, relative, resolve, sep } from "node:path";
import type { JWTVerifyGetKey } from "jose";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { type DB, PROJECT_ROOT } from "./db.js";
import { editorRoutes } from "./editor-api.js";
import { FAVICON } from "./favicon.js";
import { ghostRoutes } from "./ghost-api.js";
import { healthStatus } from "./health.js";
import { adminPage, homePage } from "./home.js";
import { AccessError, authorizeRequest, requestAccessConfig, type RequestAccessConfig } from "./http-access.js";
import { VERSION, createServer, renderUrlsFromEnv } from "./mcp.js";
import { agentName, publisherSites } from "./pieces.js";
import { renderBaseDir, renderDocument } from "./render.js";
import { renderRoutes } from "./render-api.js";
import type { TermSyncStatus } from "./terminology.js";

export interface ServeOptions {
  access?: RequestAccessConfig;
  accessKeys?: JWTVerifyGetKey;
  host: string;
  port: number;
  termSync?: () => TermSyncStatus;
}

const RENDER_TYPES: Record<string, string> = {
  ".pdf": "application/pdf",
  ".epub": "application/epub+zip",
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".json": "application/json",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".rtf": "application/rtf",
  ".tex": "application/x-tex",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
};

/**
 * The file under the render directory that `/renders/<path>` names, or null. Refuses paths that
 * escape the directory (including through symlinks), hidden files (render temp files), and directories.
 */
export function renderFileFor(pathname: string, renderDir: string = renderBaseDir()): string | null {
  let rel: string;
  try {
    rel = decodeURIComponent(pathname.slice("/renders/".length));
  } catch {
    return null;
  }
  if (!rel || rel.includes("\0") || rel.split("/").some((part) => part === ".." || part.startsWith("."))) return null;
  try {
    const root = realpathSync(renderDir);
    const file = realpathSync(resolve(root, rel));
    const inside = relative(root, file);
    if (!inside || inside.startsWith(`..${sep}`) || inside === ".." || isAbsolute(inside)) return null;
    return statSync(file).isFile() ? file : null;
  } catch {
    return null;
  }
}

function serveRender(req: http.IncomingMessage, res: http.ServerResponse, pathname: string) {
  if (req.method !== "GET" && req.method !== "HEAD") return void res.writeHead(405, { allow: "GET, HEAD" }).end();
  const file = renderFileFor(pathname);
  if (!file) return void res.writeHead(404, { "content-type": "text/plain; charset=utf-8" }).end("Not found.");
  const type = RENDER_TYPES[extname(file).toLowerCase()] ?? "application/octet-stream";
  const name = file.slice(file.lastIndexOf(sep) + 1).replace(/["\\\r\n]/g, "_");
  res.writeHead(200, {
    "content-type": type,
    "content-length": statSync(file).size,
    "content-disposition": `${type.startsWith("application/pdf") || type.startsWith("text/") || type.startsWith("image/") ? "inline" : "attachment"}; filename="${name}"`,
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    // Rendered HTML is author content: give it an opaque origin with no scripts.
    "content-security-policy": "sandbox",
  });
  if (req.method === "HEAD") return void res.end();
  createReadStream(file).pipe(res);
}

/**
 * URL bases from the request itself (authorizeRequest has already validated its Host): a LAN request
 * names the LAN address; a request through the tunnel names the public one (https), unless the
 * tunnel rewrote Host to the origin's LAN name.
 */
export function requestUrlBases(req: http.IncomingMessage, via: string, port: number): { lan: string; public?: string } {
  const host = req.headers.host;
  const lanDefault = `http://iasp-mcp.localdomain:${port}`;
  if (!host) return { lan: lanDefault };
  if (via === "lan") return { lan: `http://${host}` };
  const name = host.replace(/:\d+$/, "").replace(/^\[|\]$/g, "").toLowerCase();
  const lanName = name === "localhost" || name.endsWith(".localdomain") || name.endsWith(".local") || isIP(name) !== 0;
  return lanName ? { lan: `http://${host}` } : { lan: lanDefault, public: `https://${host}` };
}

const DEMO_PATH = /^\/(demo|interop)\/(html|md|ghost|pdf)$/;

function sendFavicon(req: http.IncomingMessage, res: http.ServerResponse): void {
  if (req.method !== "GET" && req.method !== "HEAD") return void res.writeHead(405, { allow: "GET, HEAD" }).end();
  res
    .writeHead(200, {
      "content-type": "image/svg+xml; charset=utf-8",
      "cache-control": "public, max-age=86400",
      "x-content-type-options": "nosniff",
    })
    .end(req.method === "HEAD" ? undefined : FAVICON);
}

/** One of the two demonstration essays, rendered now; `pathname` matches DEMO_PATH. */
async function sendDemo(req: http.IncomingMessage, res: http.ServerResponse, pathname: string): Promise<void> {
  const demoMatch = DEMO_PATH.exec(pathname)!;
  if (req.method !== "GET") return void res.writeHead(405, { allow: "GET" }).end();
  const source = demoMatch[1] === "interop" ? "interop" : "demo";
  const fmt = demoMatch[2] as "html" | "md" | "ghost" | "pdf";
  const rendered = await renderDocument({
    source,
    formats: [fmt],
    returnContent: fmt !== "pdf",
  });
  const artifact = rendered.artifacts[0];
  if (fmt === "html") {
    return void res
      .writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" })
      .end(artifact.content);
  }
  if (fmt === "md" || fmt === "ghost") {
    return void res
      .writeHead(200, { "content-type": "text/markdown; charset=utf-8", "cache-control": "no-store" })
      .end(artifact.content);
  }
  const pdfPath = resolve(PROJECT_ROOT, artifact.output_path);
  const pdfBytes = readFileSync(pdfPath);
  return void res
    .writeHead(200, {
      "content-type": "application/pdf",
      "content-disposition": `inline; filename="${source === "interop" ? "interoperability-essay.pdf" : "essay-on-attentive-reading.pdf"}"`,
      "cache-control": "no-store",
    })
    .end(pdfBytes);
}

/**
 * A listener for visitors only, on a port of its own, so a firewall can let the public tunnel reach it and nothing
 * else here. It never reads an Access token and has no LAN exception: whoever asks, and whatever headers they send,
 * they get the reference page, the demonstrations, and the icon, and a 404 for the rest.
 */
export function servePublic(db: DB, options: { host: string; port: number }): Promise<http.Server | null> {
  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://localhost");
      if (url.pathname === "/favicon.svg") return sendFavicon(req, res);
      if (DEMO_PATH.test(url.pathname)) return await sendDemo(req, res, url.pathname);
      if (url.pathname === "/") {
        if (req.method !== "GET") return void res.writeHead(405, { allow: "GET" }).end();
        return void res
          .writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" })
          .end(homePage(db, url.searchParams, false));
      }
      res.writeHead(404, { "content-type": "text/plain; charset=utf-8" }).end("Not found.");
    } catch (error) {
      console.error(error);
      if (!res.headersSent) res.writeHead(500).end();
    }
  });
  return new Promise((resolve) => {
    // The main server keeps running without it: a busy public port shouldn't stop the owner from working.
    server.on("error", (error) => {
      console.error(`iasp-mcp's public port is unavailable: ${error.message}`);
      resolve(null);
    });
    server.listen(options.port, options.host, () => {
      console.error(`iasp-mcp public pages on ${options.host}:${options.port}`);
      resolve(server);
    });
  });
}

export function serveHttp(db: DB, options: ServeOptions): Promise<http.Server> {
  const access = options.access ?? requestAccessConfig(process.env, ["iasp-mcp", "iasp-mcp.localdomain"]);
  const editor = editorRoutes(db);
  const ghost = ghostRoutes(db);
  const render = renderRoutes(db);
  for (const problem of publisherSites().problems) console.error(problem);
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    try {
      const { via, client, redirectUri } = await authorizeRequest(req, access, options.accessKeys);
      const rootMcp =
        url.pathname === "/" &&
        via === "access" &&
        (req.method === "POST" ||
          req.method === "OPTIONS" ||
          (req.method === "GET" && (req.headers.accept ?? "").includes("text/event-stream")));

      if (url.pathname === "/favicon.svg") return sendFavicon(req, res);

      if (url.pathname === "/health") {
        res
          .writeHead(200, { "content-type": "application/json" })
          .end(JSON.stringify(healthStatus(db, options.termSync)));
        return;
      }

      if ((url.pathname === "/" && !rootMcp) || url.pathname === "/admin") {
        if (req.method !== "GET") return void res.writeHead(405, { allow: "GET" }).end();
        const html =
          url.pathname === "/admin"
            ? adminPage(db, options.termSync)
            : homePage(db, url.searchParams, true);
        return void res
          .writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" })
          .end(html);
      }

      if (DEMO_PATH.test(url.pathname)) return await sendDemo(req, res, url.pathname);

      if (url.pathname.startsWith("/renders/")) {
        // LAN, or through the tunnel with a verified Access token (authorizeRequest refuses anything else).
        return serveRender(req, res, url.pathname);
      }

      if (await editor.handle(req, res, url.pathname)) return;
      if (await ghost(req, res, url.pathname, via)) return;
      if (await render.handle(req, res, url.pathname, via)) return;

      if (url.pathname !== "/mcp" && !rootMcp) {
        res.writeHead(404).end();
        return;
      }
      if (req.method === "OPTIONS") {
        res.writeHead(204).end();
        return;
      }
      if (req.method !== "POST") {
        res
          .writeHead(405, { allow: "POST, OPTIONS", "content-type": "application/json" })
          .end(JSON.stringify({ jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed." }, id: null }));
        return;
      }

      const mcp = createServer(db, { renderUrls: renderUrlsFromEnv(process.env, requestUrlBases(req, via, options.port)), savedBy: agentName(via, client), redirectUri });
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
      res.on("close", () => {
        void transport.close();
        void mcp.close();
      });
      await mcp.connect(transport);
      await transport.handleRequest(req, res);
    } catch (error) {
      if (error instanceof AccessError) {
        if (!res.headersSent) {
          res
            .writeHead(error.status, { "content-type": "application/json", "cache-control": "no-store" })
            .end(JSON.stringify({ error: error.message }));
        }
        return;
      }
      console.error(error);
      if (!res.headersSent) res.writeHead(500).end();
    }
  });

  server.on("close", () => {
    void editor.close();
    void render.close();
  });
  return new Promise((resolveServer) =>
    server.listen(options.port, options.host, () => {
      const a = server.address();
      console.error(
        `iasp-mcp ${VERSION} listening on ${typeof a === "object" && a ? `${a.address}:${a.port}` : options.port} (/mcp, /health, /)`,
      );
      resolveServer(server);
    }),
  );
}

export async function serveStdio(db: DB): Promise<void> {
  await createServer(db, { renderUrls: renderUrlsFromEnv(process.env), savedBy: agentName("stdio") }).connect(new StdioServerTransport());
}
