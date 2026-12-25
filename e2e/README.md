# End-to-end tests

Playwright journeys that drive the real `oneloop` binary in Chromium, Firefox
and WebKit. Install the tools as [CONTRIBUTING.md](../CONTRIBUTING.md#getting-set-up)
describes. `cargo test --locked --all-targets` builds the binary that the
journeys run, `target/debug/oneloop`; add `--no-run` to build it without
running the Rust tests. Then:

```sh
npm --prefix e2e run test:smoke   # the @smoke journeys, in Chromium
npm --prefix e2e test             # every journey, in all three browsers
```

The Knowledge and Search journeys also need `git` 2.31 or later and `openssl`
on your `PATH`.

`claude-plugin.spec.mjs` is the exception: it opens the Claude Code plugin's Sight
page and needs no oneloop server.

The harness runs `target/debug/oneloop` by default. A debug build serves the
frontend from disk, so frontend edits need no rebuild. Set `ONELOOP_TEST_BINARY`
to test another build, such as the one CI uses. Like a release build, it embeds
the frontend in the binary:

```sh
cargo build --locked --profile ci
ONELOOP_TEST_BINARY=target/ci/oneloop npm --prefix e2e test
```

A relative path is resolved from the directory you run the command in. Set
`ONELOOP_TEST_BINARY` only on the npm command line, as above. oneloop itself
refuses unknown `ONELOOP_` variables, so a shell that exports it can't run
`oneloop`. Pass Playwright options after `--`, for example
`npm --prefix e2e test -- --project=firefox journeys/pool.spec.mjs`.

## Layout

- `journeys/` groups tests by what a user does: `startup`, `board`, `roadmap`,
  `task`, `attachments`, `html-previews`, `pool`, `inbox`, `search`,
  `knowledge`, `administration`, `accessibility`, `dates` and `integrations`
  (MCP and OAuth clients). Tag a journey `{ tag: '@smoke' }` when it guards a
  core path and stays fast.
- Journeys import `test`, `expect`, `command` and the helpers below from
  `support/test.mjs`. The Knowledge and Search journeys take `test` from
  `support/knowledge.mjs`, which connects a project to a repository on
  `support/git-server.mjs`: a local HTTPS Git host that runs `git http-backend`
  with a self-signed certificate from `openssl`. The HTML preview journeys also
  use `support/ways-out.mjs`, the ways for a page to reach another site. Add a
  new one there.
- `playwright.config.mjs` is the single configuration. Traces, screenshots and
  reports go to `target/e2e-results` and `target/e2e-report`.

## What every test gets

- **A disposable instance.** Each test serves its own copy of a seeded data
  directory from `target/e2e-instances/` on its own port, and stops it
  afterwards. Nothing is shared between tests, so they run fully in parallel.
  Each worker builds the seed once through the real CLI and API: two
  administrators (`instance.api` for the owner, `instance.writer` as another
  client), two projects with a track, epic and task each, and one Pool item.
- **Ports 19800–19899.** Each worker owns ten ports below the ephemeral range,
  so up to ten workers can run at once.
- **Strict browser errors.** An uncaught page error or unexpected console error
  fails the test. A test that injects a failure lists the console text it
  expects in `allowedConsoleErrors`.

## Helpers

- `openApp(page, instance, route)` signs the browser in through the API,
  opens the route and waits until the live event stream is subscribed, so
  changes made afterwards reach the page. Tests of the sign-in screen use
  `signIn` instead, then `expectSignedIn` to wait for the app.
- `waitForLiveChannel(page)` waits for that event stream again, for example
  after `page.reload()`.
- `useTheme(page, theme)` starts every document in the page with a stored
  theme.
- `holdResponses(page, pattern)` holds real server responses until released,
  to reproduce slow reads without faking them.
- `failUntilRetry(page, pattern, failure)` fails reads until the user presses
  Retry, so background refreshes cannot remove the Retry button first.
- `command(api, operation, payload, revision)` sends one domain command.
- `attachFile(api, taskId, { name, mimeType, content })` attaches a file.
- `scan(page, label)` runs every axe rule on the page and fails on serious or
  critical violations.

## Writing reliable journeys

- Wait for a condition, never for time: use web-first assertions,
  `expect.poll`, a held response or the response a click causes. Drive timers
  with `page.clock`.
- Set up data through `command` or the API before `openApp`, or wait for the
  change to render when the page is already open.
- Before you measure where something is, turn motion off with
  `page.emulateMedia({ reducedMotion: 'reduce' })`. Sections grow with an
  animation when their content loads, so a position can lag for a few frames.
- Firefox runs with Cross-Origin-Opener-Policy process switching disabled; see
  `playwright.config.mjs`. The startup journey still checks the header.

## Documentation screenshots

`screenshots.mjs` regenerates the images in `docs/src/assets/screenshots/`. It
seeds a fictional project into `target/screenshots/`, serves it on a port from
19950 to 19954, captures the Board, Search, the Roadmap and a task page in
Chromium, and stops the server. Like the journeys, it runs
`target/debug/oneloop` unless `ONELOOP_TEST_BINARY` is set, so it needs no
release build. It compresses the images with pngquant and oxipng when they are
installed.

```sh
cargo test --locked --all-targets --no-run
node e2e/screenshots.mjs
```
