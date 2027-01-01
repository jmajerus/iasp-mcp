# Operations

How `iasp-mcp` is run, configured, and deployed.

## Commands

| Command | What it does |
|---|---|
| `npm run serve` | Starts the HTTP server on `IASP_HOST:IASP_PORT` (`0.0.0.0:8000` by default): MCP at `/mcp`, interactive reference and live demos at `/`, admin page at `/admin`, and `/health`. Polls `terminology-mcp` every minute when `IASP_TERMS_SYNC=on`. |
| `npm run iasp -- stdio` | Runs the MCP server over stdio for local IDE clients and tests. |
| `npm run terms` | Syncs the `iasp` concept scheme and its concept sets (`core`, `delivery-order`, `note-variants`) from `terminology-mcp` and reports subscriber progress, then refreshes the bundled authoring guide (`vocab/iasp-authoring.md`) from the iasp repository, keeping the old copy if the fetch fails or the guide lacks a section the `choosing` topic serves (`-- --dry-run` previews without writing). Commit the refreshed guide so deploys carry it. |
| `npm run demo` | Builds both bundled demonstrations (`demo/essay-on-attentive-reading.md` and `demo/interoperability-essay.md`) into `build/renders/` across `md`, `ghost`, `html`, `pdf`, and `epub` (with `epubcheck` validation). Pass `-- --source demo` or `-- --source interop` to build one. |
| `npm run iasp -- render <path>` | Renders a Markdown file (`--formats md,html,ghost,pdf,epub`, `--stage final\|draft`). |
| `npm run iasp -- validate <path>` | Validates fenced divs, sidebar heading levels, `.include` targets, and IASP classes. |
| `npm run iasp -- compose <expr>` | Inspects a composed IASP class expression (e.g. `note.insight.major`) from the CLI. |
| `npm run iasp -- migrate` | Brings the SQLite store up to this build's schema (`--backup <file>` saves a pre-migration copy first when the schema version changes). |
| `npm run iasp -- backup` | Creates an online SQLite backup in `data/backups` (or `--dir <path>`), keeping the latest 14 (`--keep 14`). |
| `npm run status` | Queries `/health` on `iasp-mcp.localdomain:8000` and checks git origin lag for the VS Code status bar. |
| `npm run deploy` | Deploys this checkout to `iasp-mcp.localdomain` (see [Deploying](#deploying)). |
| `npm test` | Runs the Vitest suite. |

## Settings

Settings come from `.env` in your local checkout (see [.env.example](../.env.example)) and `/etc/iasp-mcp/env` on the LXC server.

| Setting | Default | What it is |
|---|---|---|
| `IASP_DB` | `data/iasp.db` | Path to the SQLite database (`/var/lib/iasp-mcp/iasp.db` on the server). |
| `IASP_MEDIA_HOSTS` | (none) | Servers on the local network that documents may take web images, audio, and video from, as `host:port` separated by commas. All other web media must be at a public address. |
| `IASP_RENDER_DIR` | `build/renders` | Directory where rendered artifacts are written (`/var/lib/iasp-mcp/renders` on the server). |
| `IASP_HOST`, `IASP_PORT` | `0.0.0.0`, `8000` | Address and port for the HTTP listener. |
| `IASP_PUBLIC_PORT` | `8001` | Port for visitors: `/`, `/favicon.svg`, `/demo/*`, and `/interop/*`, and a 404 for everything else, whatever headers a request carries. `off` closes it. |
| `TERMINOLOGY_BASE` | `http://terminology-mcp.localdomain:8000` | `terminology-mcp` endpoint used to follow the `iasp` changelog and resolve external concept URNs; `off` disables network calls and uses the bundled seed. |
| `TERMINOLOGY_PUBLIC_URL` | none | Public base of `terminology-mcp`'s term pages (e.g. `https://vocabulary.example.org`), for **external** concepts only (such as `human-work:curiosity`): rendered output links each one to `<base>/api/schemes/<scheme>/slugs/<slug>` (`data-concept-terms`), and leaves those links out when this is unset or `off`. It does not affect IASP terms, which are always written as their permanent `https://id.linkcite.org/iasp/<slug>` IRIs (the `dct:type` links). |
| `QUOTE_BASE` | `http://quote-mcp.localdomain:8000` | `quote-mcp` endpoint used by `render_document` and `validate_markdown` to enrich `<!-- quote <id> -->` markers with `citekey`, `workKey`, `locator`, and `human-work` concepts, and to check the quoted words and citations against the saved quote; `off` disables live lookup (each marked quote is then reported `unchecked`). |
| `HOLDINGS_BASE` | `http://holdings-mcp.localdomain:8000` | `holdings-mcp` endpoint (`/api/bibliography`) asked for bibliography entries of cited keys the author did not supply, and (`get_work` over `/mcp`) whether a quote's cited key is a former key of the work quote-mcp has it from; `off` disables both. |
| `PROVENANCE_BASE` | `http://provenance-mcp.localdomain:8000` | `provenance-mcp` endpoint (`POST /api/credit`) asked by `render_document`, `validate_markdown`, and `ai_disclosure` for the credit line and checks of front-matter `provenance`; `off` disables (no credit line is printed, and `provenance` is checked for shape only). |
| `CORPUS_BASE` | `http://corpus-mcp.localdomain:8000` | `corpus-mcp` endpoint (`/api/csl`) asked for CSL entries of Calibre books not filed in Zotero yet; `off` disables. |
| `IASP_URL` | the request's host (HTTP); none (stdio) | LAN base URL for render artifact `url`s (`<base>/renders/<path>`); `off` disables. |
| `IASP_PUBLIC_URL` | the request's host, for requests through the tunnel | Public (tunnel) base URL for render artifact `public_url`s; readers need a Cloudflare Access login. `off` disables. |
| `IASP_TERMS_SYNC` | `on` | When `on`, `serve` polls `terminology-mcp` every 60 seconds and reports subscriber progress as `iasp-mcp`. |
| `ACCESS_TEAM_DOMAIN` | none | Cloudflare Access team URL (e.g. `https://linkbud.cloudflareaccess.com`) used to verify `Cf-Access-Jwt-Assertion` headers on non-LAN requests. |
| `PUBLISHER_SITES` | none | Where [iasp-publisher](https://github.com/jmajerus/iasp-publisher) keeps each site's essays or posts, as `essay=http://iasp-essay.localdomain:8000,blog=http://iasp-blog.localdomain:8000`. Each name must be that instance's `PUBLISHER_SITE`. Unset, the tools for pieces are not offered. |
| `PUBLISHER_KEYS` | none | The key for each of those sites, as `essay=<key>,blog=<key>`: the instance's `PUBLISHER_AGENT_KEY`. A key is sent with every request, so over `http://` anyone who can watch the network can read it and use it: use such addresses only on a trusted network, and `https://` anywhere else. A site with no key or a mistake in its entry is left out; the log and the `status` tool say why. |
| `GHOST_ADMIN_URL` | none | Admin URL of the Ghost site `publish_to_ghost` posts to (e.g. `https://lesson.example.org`). |
| `GHOST_API_URL` | `GHOST_ADMIN_URL` | Where the Admin API calls go, when a login such as Cloudflare Access covers `/ghost` on the public address: an address that reaches Ghost directly (e.g. `http://ghost.example.org:2368`). Links still use `GHOST_ADMIN_URL`. Calls to it carry `X-Forwarded-Proto: https`, without which Ghost redirects to its public address. Over `http://` the signed token crosses the network in clear text (it lasts 5 minutes; the key itself is never sent), so use it only on a trusted network. `--env` never removes a setting: to go back, delete the line from `/etc/iasp-mcp/env` and restart. |
| `GHOST_ADMIN_API_KEY` | none | Admin API key of a Ghost Custom Integration (`<id>:<secret>`); unset, `publish_to_ghost` reports that Ghost publishing is not configured. |
| `GHOST_PUBLISH_KEY` | none | Lets an application on the local network publish to the Ghost site (see [Publishing to Ghost](ghost-api.md)): 32 letters and digits or more, such as from `openssl rand -hex 32`, and the same key in the application. Without it on the server, nothing can be published from here, and people publish in Ghost. `--env` never removes a setting: to stop publishing, delete the line from `/etc/iasp-mcp/env` and restart. Don't give the key to an agent. |
| `IASP_GHOST_CSL` | `chicago-notes-bibliography` | Citation style for Ghost essays when the caller gives no `csl`: a bundled style's name (`assets/csl`), a `.csl` path, or `none` for Pandoc's built-in author-date style. See [Citations in Ghost essays](tools.md#citations-in-ghost-essays). |
| `GHOST_DEPLOY_HOST` | none | Deploy machine only: the SSH login of the Ghost site's host (e.g. `authoring@ghost.example.org`, same password as the iasp-mcp host). `npm run deploy` copies the IASP stylesheet there; unset, that step is skipped. |
| `GHOST_CONTENT_DIR` | `/var/www/ghost/content` | Deploy machine only: the Ghost site's content directory; the stylesheet goes to `files/iasp/ghost.css` in it, owned like the directory. |
| `AUTHORING_DEPLOY_PASSWORD` | none | SSH / sudo password for the `authoring` deploy user on `iasp-mcp.localdomain`. |
| `IASP_DEPLOY_HOST` | `authoring@iasp-mcp.localdomain` | Target SSH host for `npm run deploy`. |
| `IASP_STATUS_URL` | `http://iasp-mcp.localdomain:8000` | Server URL queried by `tools/iasp-status.mjs`. |

## The server

`iasp-mcp` runs on a Debian 13 (trixie) Proxmox LXC at `iasp-mcp.localdomain` on port `8000`.

- **Services**: `iasp-mcp.service` (the HTTP/MCP server) and `iasp-backup.timer` (nightly SQLite backup at `03:55`, keeping 14 days in `/var/lib/iasp-mcp/backups`).
- **Files**: The SQLite store (`iasp.db`), rendered demo/output files (`renders/`), backups (`backups/`), and deployment metadata (`deployed.json`) live in `/var/lib/iasp-mcp`. Releases live in `/opt/iasp-mcp/releases/<id>`, with `/opt/iasp-mcp/current` linked to the active release.
- **Access**:
  - Direct LAN requests to `http://iasp-mcp.localdomain:8000` have full access to `/`, `/admin`, `/demo/*`, `/interop/*`, `/renders/*`, `/health`, and `/mcp`.
  - Visitors browse `/`, `/favicon.svg`, `/demo/{html,md,ghost,pdf}`, and `/interop/{html,md,ghost,pdf}` on port `8001`, without sign-in.
  - Every request to port `8000` through Cloudflare, including `/renders/*` (rendered files, see [render_document](tools.md#renders-by-url)), requires a verified `Cf-Access-Jwt-Assertion` JWT.
  - The public hostname, `iasp.majerus.us`, goes to `http://iasp-mcp.localdomain:8001` with no Access application; `iasp-mcp.majerus.us` goes to port `8000`, behind Access. Let the public tunnel's connector reach port 8001 and block it from port 8000, which trusts direct LAN requests.
- **CLI on the server**: Log in as `authoring` and run `iasp-mcp <command>` (e.g. `iasp-mcp status`, `iasp-mcp terms`, `iasp-mcp demo`); it runs `/opt/iasp-mcp/current/dist/cli.js` as the `iasp` user with `/etc/iasp-mcp/env`.

## Deploying

The **Deploy IASP** button in VS Code's status bar (or `npm run deploy` from the terminal) manages the LXC:

| Menu entry | Command | What it does |
|---|---|---|
| Deploy this checkout | `npm run deploy` | Builds, runs `npm test`, uploads a release tarball, installs production dependencies, migrates the store (with pre-migration backup), syncs `iasp` terms, restarts `iasp-mcp.service`, verifies `/health`, and rolls back on failure. |
| Deploy this checkout without tests | `npm run deploy -- --skip-tests` | Same as above, skipping the local test run. |
| Push the server's settings | `npm run deploy -- --env` | Copies `TERMINOLOGY_BASE`, `TERMINOLOGY_PUBLIC_URL`, `QUOTE_BASE`, `HOLDINGS_BASE`, `CORPUS_BASE`, `PROVENANCE_BASE`, `IASP_URL`, `IASP_PUBLIC_URL`, `IASP_TERMS_SYNC`, `ACCESS_TEAM_DOMAIN`, `IASP_PORT`, `IASP_PUBLIC_PORT`, `GHOST_ADMIN_URL`, `GHOST_API_URL`, `GHOST_ADMIN_API_KEY`, `GHOST_PUBLISH_KEY`, `IASP_GHOST_CSL`, `PUBLISHER_SITES`, and `PUBLISHER_KEYS` (those set in `.env`) to `/etc/iasp-mcp/env` and restarts. |
| Copy only the Ghost stylesheet | `npm run deploy -- --ghost-css` | Builds and copies `ghost.css` to `GHOST_DEPLOY_HOST` (every deploy also does this). |
| Provision LXC (one-time) | `npm run deploy -- --provision` | Installs Node 22, Pandoc, XeLaTeX (`texlive-xetex`, `texlive-latex-extra`, Pagella/DejaVu/Noto fonts), `qpdf`, `epubcheck`, creates the `iasp` system user, and sets up directories. |

## VS Code status bar

Configured in [.vscode/settings.json](../.vscode/settings.json) using the `spencerwmiles.vscode-task-buttons` and `jmajerus.status-probe` extensions:

| Item | What it shows |
|---|---|
| `$(server) Deploy IASP` | Dropdown task button for deploying, pushing `.env` settings, or provisioning. |
| `$(beaker) Test` | Runs `npm test`. |
| `$(book) main` | Queries `http://iasp-mcp.localdomain:8000/health` and GitHub (`tools/iasp-status.mjs`): shows the deployed branch, `↓N` when behind `origin`, `*` when deployed with uncommitted changes, and `!` if `terminology-mcp` sync is held or in error. Clicking opens `/admin`. |
