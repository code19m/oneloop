# Architecture

This document describes how oneloop is put together. Read it to find where a
change belongs and which rules the code must keep. It names modules and types
rather than linking to lines; use symbol search to jump to them.

## Bird's-eye view

oneloop is one Rust binary. `oneloop serve` starts an HTTP server (axum on
tokio) that provides:

- the web client: plain JavaScript, HTML and CSS embedded in the binary and
  served as-is, with no bundler;
- a private JSON API under `/api` for that client, which may change in any
  release (MCP is the supported integration surface);
- live updates as Server-Sent Events at `/api/events`;
- an MCP server at `/mcp`, with its own OAuth authorization server under
  `/oauth`.

Everything the instance knows lives in one data directory: the SQLite database
`oneloop.sqlite3` in WAL mode, file bytes under `files/`, keys under `keys/`,
and working directories for uploads, previews and Git syncs. The other commands
(`db migrate`, `user`, `backup`) open that directory directly, with no server
involved.

A browser action and an MCP tool call take the same path:

```text
browser ── /api ──▶ http::*      ─┐
                                  ├─▶ services ──▶ Db (SQLite)
AI client ─ /mcp ──▶ mcp::tools  ─┘            └─▶ FileStore (data directory)
```

The services are `DomainService`, `CollaborationService`, `FileService`,
`KnowledgeService` and `AuthService`. Every command is one SQLite transaction
that checks access, validates input, compares the expected revision, records
the idempotency receipt, changes the data, appends audit activity and adds a
message to the outbox. After it commits, `CollaborationRuntime` delivers the
outbox, many messages per transaction: it creates Inbox notifications and sends
small hints over SSE, and clients then fetch what changed.

## Codemap

### `src/`

- `main.rs`, `cli/`: the `Cli` definition (clap) and one handler per command.
  `serve` wires everything together and owns graceful shutdown.
- `lib.rs`: `application()` builds the router: `/healthz`, account routes, work
  routes, MCP routes and the asset fallback, wrapped in host checks, security
  headers and a request span.
- `state.rs`: `AppState` holds the `Config`, the `Db` and one instance of each
  service. It is built once and cloned into handlers, tools and workers.
- `config.rs`: `Config` (everything `serve` needs) and `DataConfig` (only the
  data directory, for maintenance commands), read from `ONELOOP_*` variables.
- `db/`: `Db` runs SQLite on a fixed pool of blocking workers behind a single
  writer permit, with read snapshots. `DataLayout` knows the paths and lock
  files of a data directory. `migration` applies migrations; `backup` creates
  and restores backups.
- `access.rs`: the one project access policy. It combines account status,
  admin role, membership, the **Board** and **Roadmap** permissions, and an MCP
  grant's projects and scopes (`McpScope`).
- `auth/`: `AuthService` for accounts, Argon2id password hashes, browser
  sessions, sign-in throttling and connected-app grants. `Actor` is the caller
  of any request, from either a browser session or an MCP grant.
- `domain/`: projects, members, tracks, epics, milestones, tasks, their
  checklists, logged events, blocking and the Pool. `DomainService::execute` is
  the single write entry point; it takes a `Command` whose `DomainOperation`
  names the change, and `service/` groups the handlers by kind of record.
  `reads` builds Board, Roadmap, task and Pool views with cursor paging, and
  `reads/search` finds tasks and epics across projects. `stages` has the rules
  that turn the moves of a task's card, its blocks and its logged events into
  the time of each stage. Nothing stores that time: every read counts it from
  what happened.
- `collaboration/`: comments, mentions, the consolidated activity feed,
  notifications and the Inbox. `CollaborationRuntime` runs the outbox worker
  and the live-update streams.
- `files/`: `FileService` handles attachments and avatars, with one module
  per job in `service/`: `upload`, `attachments`, `read` (read leases),
  `avatar`, `thumbnail` and `decode`, `capacity` (the storage limit and
  cleanup of temporary files), `deletion` (deletion jobs) and `maintenance`
  (crash recovery and reconciliation). `FileStore` owns the bytes on disk.
  Attachments and Knowledge files share `detect`, which decides a file's type
  and preview from its bytes, and `preview`, which adds the app's own script to
  an HTML page and lists the addresses written in it.
- `knowledge/`: `KnowledgeService` shows one folder of a Git repository per
  project, read-only. Its commands (`service/commands`) manage the source, and
  each connect or change starts a new source generation; results from an older
  one are dropped. A background worker in `sync` checks each branch every
  minute and stores the folder's files in SQLite; a change or disconnect stops
  the project's running sync. `git` runs the `git` program with a private home
  and configuration, only over HTTPS and SSH, without prompts or hooks, within
  time and size limits, and in its own process group, so a stop also ends
  Git's helpers. `source` checks repository URLs, branches and folders before
  any of them reach `git`. `search` indexes file names, paths and text, and
  `service/catalog` keeps the index of the newest commits; `service/mcp`
  answers MCP reads. `content` streams a stored file in chunks, and `secrets`
  encrypts access tokens and deploy keys.
- `http/`: thin axum adapters. `commands` is `POST /api/commands`, the one
  endpoint for domain, comment, Inbox and Knowledge writes. `auth` (accounts
  and sessions) and `files` (uploads, file changes, previews and storage) have
  their own REST routes for reads and writes. `domain`, `collaboration` and
  `knowledge` serve reads. `file_response` sends file bytes for attachments,
  avatars, Knowledge and MCP downloads with one set of safe headers, ranges
  and cache rules. `input` turns browser JSON and queries into typed input.
  `security` checks host and origin, resolves client addresses through trusted
  proxies and sets headers. `assets` serves the embedded client under
  `/v/<hash>/` URLs; the hash names the embedded files, so browsers can keep
  them for good. `server` bounds connections and shutdown.
- `mcp/`: `OneloopMcp` in `tools` defines the tools, `oauth` implements
  registration, the Connect page and tokens, `client_metadata` fetches client
  ID metadata documents from public addresses only, `cors` answers clients
  that run in a web page, `transfer` issues and claims the one-use tickets
  that move file bytes, and `mod.rs` wires the transport.
- `command.rs`: `Command`, the one request shape of domain, comment, Inbox
  and Knowledge writes. Each family declares its operations with
  `operations!`, which gives every operation its wire name and its rule for
  `expectedRevision`.
- `idempotency.rs`: the retry ledger shared by browser and MCP writes. Its
  `Envelope` runs a write once: every command, and each reorder, deletion and
  restore of an attachment. Uploads use the ledger directly, because their
  bytes arrive between two transactions.
- `input.rs`: reads command payloads into typed input for every transport,
  with errors that name the field. `text.rs`: validation for display text such
  as titles and comments. `paging.rs`: page sizes and the opaque cursors that
  continue a page.
- `matching.rs`: how every search and filter compares text: words, case,
  accents and apostrophes. The browser's copy is
  `frontend/src/data/matching.js`, and both pass the cases in
  `tests/fixtures/matching.json`. `markdown.rs`: a document's headings,
  sections and plain text, for searches and MCP.
- `legacy_values.rs`: maps values stored under an old name, such as the task
  status `planned`, when they are read. See the audit trail rule below.
- `runtime.rs`: background maintenance and the supervision of every worker.
  File maintenance runs every minute, and its scan for files that nothing
  refers to every hour; database maintenance prunes login throttles and
  expired transient rows, rewrites the search index without the words of
  deleted texts (both with `retention.rs`), refreshes planner statistics,
  empties deleted comments, removes deleted events and clears old archived Inbox
  items, each job on its own timer.
- `blocking.rs`: lanes that bound blocking work, such as password hashing,
  file scans, image decodes and Knowledge searches, and one place per person
  in a lane's queue. `disk.rs`: the disk budget that uploads and Knowledge
  syncs share, which admits new bytes only above the free-space floor.
- `error.rs`: `AppError`. `clock.rs`: `unix_now`. `timezone.rs`: the instance
  timezone, with rules from the server's zoneinfo when it is at least as new as
  the IANA database built into oneloop.

### `frontend/`

The web client, served file-for-file from the binary. The entry point is
`index.html`, then `src/app/main.js` and `boot.js`. `src/` holds ES modules
with JSDoc types, checked by TypeScript's `checkJs`: start-up and the view
bridge in `app/`, sign-in in `auth/`, the API client and the client's copy of
the data in `data/`, and whole features in `features/`, such as Knowledge, a
task's activity, comments and live updates, file previews and connection
recovery. `views/` is the older, untyped renderer: `app.js` is the shell with
routing and the render pipeline, and `views/app/` has one module per page or
job, such as `board.js` and `task.js`. A new feature goes in `src/features/`.
[frontend/README.md](frontend/README.md) explains how it loads and where code
goes.

### `migrations/`

Numbered SQL files, applied in order by `oneloop db migrate` and listed in
`MIGRATIONS` in `src/db/migration.rs`. `0001_initial.sql` is the baseline for
the first public release. `schema_migrations` records each applied version with
a checksum, and a changed migration is refused.

To change the schema, add the next numbered file and its `MIGRATIONS` entry,
and raise `CURRENT_SCHEMA_VERSION`; a docs test then names the sample outputs
in `docs/src/` that still show the old number. A migration may also run a Rust
hook in the same transaction; give it a `hook_revision`, which the checksum
covers. A migration that rebuilds a table other tables reference sets
`foreign_keys_off`, so the runner turns foreign keys off outside the
transaction and checks them all before it commits.

`src/db/legacy/` is a frozen copy of the chain that databases created before
0.1.0 went through. `db migrate` recognizes those databases by their exact
versions, names and checksums, applies the remaining old steps and re-stamps
them as the baseline in one transaction. Nothing else uses it; never edit it.

### `tests/` and `e2e/`

The integration tests in `tests/integration/` start the real application on a
temporary data directory and drive it over HTTP, MCP and the CLI.
[CONTRIBUTING.md](CONTRIBUTING.md#tests) lists every kind of test, where it
lives and when to add one.

### Elsewhere

`build.rs` records the version and the Git revision, and makes Cargo rebuild
when a web client file changes, so a build embeds the current files. `docs/`
is the documentation site (mdBook). `deploy/` has example Compose,
service-manager and reverse proxy configurations. `scripts/` holds the Node
scripts that CI and releases run. `benches/` has a workload benchmark against a
disposable database. `plugins/claude-code/` is the Claude Code plugin: rules for
agents, page templates and two hook scripts. It works through MCP and isn't part
of the binary. `.claude-plugin/marketplace.json` lets Claude Code install it from
this repository.

## Invariants

These rules hold everywhere. A change that breaks one needs a very good reason
and an update here.

- **The server never creates or migrates the database.** `serve` refuses a
  schema that is older or newer than it supports. Only `db migrate` changes the
  schema, and it writes a verified backup first. Migrations run forward only;
  a released migration is never edited.
- **Every access check happens in the service layer**, which browser and MCP
  share. HTTP handlers and MCP tools only translate input and output; they
  don't decide who may do what. Checks read current data on every request, so
  a removed member or revoked grant loses access at once.
- **An MCP grant only narrows access.** What a tool call may do is the
  intersection of the person's current permissions, the grant's projects and
  its scopes. `mcp_route` on `DomainOperation` and `CollaborationOperation`
  classifies every operation exhaustively, so a new operation stays out of MCP
  until someone decides where it belongs. Administration never goes through
  MCP.
- **Private data stays private, even from admins.** My Pool items and Inbox
  items are visible only to the person they belong to.
- **Uploaded and synced HTML is never same-origin and has no network.** Its
  scripts run, so the headers in `http::file_response` keep them alone: a
  `Content-Security-Policy` whose `sandbox` never allows the same origin, new
  windows or downloads and that loads nothing from other sites, and an empty
  `Connection-Allowlist`, which closes what that policy doesn't cover, such as
  WebRTC, in the browsers that know it. A preview therefore can't read cookies
  or call the API, and in these browsers its scripts can't reach another site
  either. The server gives it only to a frame and sends a browser tab to the app
  instead. The app opens the page's links, and asks about an address that isn't
  written in the file, because it can carry what someone typed.
  `e2e/support/ways-out.mjs` tries every known way out. Downloads are
  `application/octet-stream` with `nosniff`.
- **The app page runs and styles only its own code.** Its
  `Content-Security-Policy` allows scripts and style elements from the app
  only, and Trusted Types let HTML reach the page only through the app's
  `oneloop` policy and DOMPurify. Mermaid lays out diagrams in a separate
  document, `views/diagram-renderer.html`, the one app page that allows
  inline style elements.
- **A write and its record commit together.** Data, audit activity and outbox
  messages share one transaction. Nothing reaches clients that was not
  committed.
- **The audit trail is append-only.** Activity and security events are only
  ever inserted. Deleting a project detaches its events but keeps them. When a
  stored value is renamed, readers map the old value; history is not rewritten.
- **Writes are safe to retry and never overwrite blindly.** Commands and
  attachment changes carry an idempotency key, and edits carry the revision
  they were based on. Three kinds of writes take no key: an attachment's
  **Temporary** setting, which a repeat can't change further; an admin's
  **Clean up now**, which runs the same cleanup as file maintenance, so a
  repeat removes only what is still eligible; and account and session changes,
  which only the browser makes.
- **Secrets are stored only as hashes.** Passwords use Argon2id; session
  tokens, app tokens and transfer tickets are stored as SHA-256 hashes. No
  secret appears in logs or audit payloads. The one exception is a credential
  oneloop itself presents to another server: a Knowledge access token or deploy
  key can't be hashed, so it is encrypted with the instance key in
  `keys/knowledge.key`, bound to its project, sent only to the host it was
  entered for, and never returned by any API.
- **User input never becomes a path.** Stored files use generated keys, and
  original file names are metadata only.
- **One server per data directory.** A lock file enforces it; maintenance
  commands coordinate through their own locks.

## Cross-cutting concerns

**Errors.** Code returns `AppError`. Its `code()` is a stable string that
clients match on. HTTP responses carry
`{"error": {"code", "message", "details", "reference"}}`. Server faults are
logged with a reference ID and shown to clients only as a safe message with
that reference. MCP tools return the same codes as error results. The CLI exits
with `2` for configuration and validation errors and `1` otherwise.

**Logging.** `tracing` writes to standard error at `ONELOOP_LOG_LEVEL`. Each
request runs in a span with a generated ID, returned as `x-request-id`. Logs
never contain passwords, tokens or request bodies.

**Time.** Timestamps are Unix seconds (`i64`) from `clock::unix_now`. Calendar
dates such as deadlines are `YYYY-MM-DD` strings in the instance time zone,
`ONELOOP_TIMEZONE`, which also defines "today" and "this week".

**Undo.** Deleting a task, epic, comment, logged event or attachment hides it at
once and keeps its content for `UNDO_WINDOW_SECONDS` (5 minutes), when a restore
operation can bring it back. A restore puts the item back at its old position,
or at the end of its list when that position was taken, and unassigns people who
left the project from an unfinished task. After the window, file maintenance
removes the files with deletion jobs, and database maintenance empties deleted
comments and removes deleted events; until then the files count as pending
deletion. A deleted task's own row, its comments and its events stay in the
database; only its files are removed. Restoring is a browser operation; MCP
doesn't offer it.

**IDs.** Records have UUIDv7 string IDs, created by the server. Tasks also get
a readable key such as `WEB-042` from the project prefix and a per-project
counter. A prefix stays reserved even after its project is deleted.

**Load.** Work is bounded rather than queued forever: the database admits a
fixed number of waiting operations, HTTP caps connections, and an overloaded
request gets `503` with `Retry-After`. The fixed limits are listed in the
documentation under Limits.
