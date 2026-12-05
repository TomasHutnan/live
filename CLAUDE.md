# live

Self-hosted live presentation service for Quarto reveal.js decks, at `live.hutnan.dev`. The owner
uploads a built HTML deck, the audience follows at `/<slug>`, and the owner presents and draws from
`/controls/<slug>`, then downloads the annotated deck. One presenter, 15-40 viewers, Slovak seminars.
It's a small personal tool, so don't build for scale.

Read this file first, then only the files the task needs. `README.md` covers setup, deployment,
backup and the protocol in more detail.

## Current state

Keep this section short and true. `/live-start handoff` updates it.

- Built and pushed to `origin/main` through `11323dc`: PDF decks, codes with many sessions, freeze,
  controls full screen, strip thumbnails, a join card the presenter can drag and hide, and ink that
  stays above code blocks in Firefox. Whether the VPS has pulled the last two commits is unchecked.
- Controls work in Safari on a real iPad. Open issue: in full screen, Safari's own close (×) button sits
  over the top-left of the toolbar, on the pointer and pen tools. Both are still clickable, barely.
- Unverified on the iPad: the ink fix (pen input now goes through `.live-ink-input`) and dragging the
  join card. Both pass in WebKit e2e.
- VPS: caddy-docker-proxy and homepage, both label-driven, on the external `web` network. Data in
  `/home/deploy/data/live`, owned by uid 1000.
- Flaky: `deck.spec` "rejects an upload over 50 MB" in the full parallel run (422 instead of 413), and
  `ink.spec` "pointer mapping holds…" in WebKit (2 of 6, ~20 px), which only runs in Chromium normally.
- Untested: thumbnail memory with a long PDF on an iPad, pen feel on a real tablet, a real phone,
  40 real browsers on Wi-Fi, and scanning the join code from the back of a real room.

## Rules from the owner

- Commit or push only when asked. The owner often commits and pushes themselves.
- Never touch the VPS, DNS or Caddy config without explicit go-ahead. Give commands to run instead.
- The repository is public: no real hashes, passwords or tokens in any file.
- Out of scope unless asked: `.qmd` upload, Quarto or Chromium in the image, PDF export, multiple
  users or roles, recording, cookies or a login page.
- Don't change the `lean` Quarto extension. The service must work on unmodified decks.

## Commands

The shell's default Node is 24, so prefix everything with `mise exec node@26 --`.

```sh
mise exec node@26 -- npm ci --ignore-scripts
mise exec node@26 -- npm run typecheck
mise exec node@26 -- npm test                  # unit tests, about 1 s
mise exec node@26 -- npm run test:e2e          # builds, then Chromium, about 30 s
mise exec node@26 -- npx playwright test ink.spec --project=chromium -g "pen pressure"
```

e2e tests run `dist/`, so use `test:e2e` or `npm run build` after changing `src/`, not a bare
`playwright test`. A focused test run is enough while working. Run everything before finishing.

WebKit won't run directly on this Fedora host. After a build, use the official image, whose tag must
match the installed `@playwright/test`:

```sh
docker run --rm --network host --ipc=host -v "$PWD":/work -w /work -e LIVE_E2E_WEBKIT=1 -e HOME=/tmp \
  --user "$(id -u):$(id -g)" mcr.microsoft.com/playwright:v1.64.1-noble \
  npx playwright test --project=webkit --output=/tmp/pw
```

## Where things are

| Need | File |
| --- | --- |
| Homepage, dashboard and 404 HTML | `src/server/pages.ts` |
| HTTP routes, Origin hook, WebSocket route, export route | `src/server/app.ts` |
| Rooms, tokens, per-role dispatch tables, heartbeat | `src/server/rooms.ts` |
| SQLite queries | `src/server/store.ts` |
| Basic auth, login rate limit | `src/server/auth.ts` |
| Upload and deck files | `src/server/decks.ts` |
| Injection, export assembly, deck inspection | `src/server/inject.ts` |
| PDF upload: inspection and the reveal.js wrapper | `src/server/pdf.ts` |
| Drawing PDF pages inside that wrapper | `src/client/pdf-deck.ts` |
| What a deck's own code offers the live client (PDF thumbnails) | `src/client/deck-bridge.ts` |
| Slide strip, thumbnails | `src/client/strip.ts` |
| Env vars | `src/server/config.ts` |
| Schema changes | new `migrations/NNN_name.sql`, applied at startup |
| Wire types, validators, close codes | `src/shared/protocol.ts` |
| Step rule | `src/shared/step.ts` |
| Slug rules | `src/shared/slug.ts` |
| Client entry, role chosen from the URL | `src/client/live-client.ts` |
| Ink rendering, shared with the export | `src/client/overlay.ts` |
| Outbox, undo, redo | `src/client/ink.ts` |
| Pointer input, palm rejection, text editor | `src/client/pen.ts` |
| Toolbar, side panel, presenter sync | `src/client/controls.ts` |
| Follow, browse, Slovak strings | `src/client/viewer.ts` |
| Next-step frame | `src/client/preview.ts` |
| Question list, votes, outbox | `src/client/questions.ts` |
| Join code over the deck | `src/client/join.ts` |
| Reconnect, heartbeat | `src/client/connection.ts` |
| Pen feel, batching, reconnect timing | `src/client/tuning.ts` |
| Styles | `src/client/live.css`, `src/client/dashboard.css` |
| Test helpers, `ownServer`, cuttable `Proxy` | `tests/e2e/harness.ts` |
| Real fixture deck, 5 MB, never read it whole | `tests/fixtures/pb016-cv05.html` |
| Small generated PDFs for tests | `tests/support/pdf.ts` |
| Publishing the image | `.github/workflows/image.yml` |
| Local compose | `compose.yaml` |
| Production compose, values from `.env` | `compose.vps.yaml` |

## Conventions

- TypeScript with `.ts` import paths. esbuild bundles the server to `dist/server.js` and the browser
  code to `dist/public/`. Vanilla DOM, no framework.
- Commit subjects are plain imperative sentences. The owner also uses `feat:`.
- Text the audience sees goes in `STRINGS` in `viewer.ts`, in Slovak and English, chosen by the deck's
  `lang`. Dashboard and controls are English.
- New behaviour gets a test. Protocol rules go in `tests/unit/rooms.test.ts`, browser behaviour in e2e.
- Tests that stop a server or change its env use the `ownServer` fixture, which always cleans up.

## Things that must stay true

- Step rule: `step = getIndices().f ?? -1`. An item shows when the slide matches and `currentStep >=
  item.step`. Use reveal's state and never count fragments: `lean` rewrites their indices during init.
- Slide indices are always nested (`position`, `slide`) in messages, because the top-level `v` is the
  protocol version.
- `stroke.start` and `stroke.points` are best-effort previews. `stroke.end` carries the whole stroke,
  and every mutation is idempotent by item id and sits in the outbox until `ack`.
- `slide.clear` names its ids, so a resend can't erase ink drawn later.
- A code shows at most one session (`sessions_one_active`). Rooms are keyed by session id and joined
  through the code. A client that gets a snapshot with a different session id reloads before applying
  or resending anything: its outbox belongs to the old session.
- Deleting a deck or code removes its sessions in code (`deleteDeck`, `deleteCode`): `sessions.deck_id`
  is still `ON DELETE RESTRICT` from 001, and SQLite can't change that without a rebuild.
- `leave()` drops only strokes still in `room.live`: a reconnected presenter may have finished one
  on a new socket before the old socket closes.
- Render ink and question text with `textContent`, never `innerHTML`. `viewerHandlers` is the only path
  from viewers, and `viewerValidators` checks their messages first.
- The join code stays an overlay. A real or injected slide would shift every `h` index, which breaks
  stored ink, position and the export.
- The viewer hides its bar only when `document.fullscreenElement` is set, from the bar's button or
  reveal's `F`. Don't guess full screen from window size: a phone's window can match its screen.
- Viewer rate limits stay per connection, never per IP, because a university shares one IP.
- Inject before the last `</body>` only. Export starts from the original deck, not the served copy.
- Keep `keepSlideView()`: below 435 px reveal switches to scroll view, which breaks phones in portrait
  and the preview frame.
- Keep `etagMatches`: Caddy's `encode` adds `-zstd` to ETags.
- The ink SVG (`#live-overlay`) always has `pointer-events: none`, and nothing may toggle it. The pen
  takes input through its own `.live-ink-input` layer. Toggling it on the ink made GPU Firefox draw
  ink under code blocks until a repaint.
- Credentials that already passed stay exempt from the login lockout, because a university shares one IP.

## Caveats

- Stored decks hold `CLIENT_TAG`, so changing it doesn't affect decks already uploaded. Client code
  changes reach them through `/assets/live-client.js`. PDF wrappers likewise load
  `/assets/pdf-deck.js` and `/assets/pdf.worker.js`, keeping an embedded copy only for the offline export.
- Strip thumbnails of HTML slides are clones inside a second `.reveal` element. Controls rules that
  target `.reveal` must exclude `.live-thumb-deck`.
- `compose.vps.yaml` holds only `${VAR}` placeholders, and real values stay in `.env` on the VPS.
- Compose expands `$`. In `.env` use the single-quoted line. In an `environment:` list use doubled `$$`
  and no quotes. A wrong form gives a plain 401. `read -rs` plus `argon2.verify` inside the container
  separates a bad hash from a browser problem.
- A bind-mounted `/data` must be owned by uid 1000, or startup fails with `SQLITE_CANTOPEN`.
- `npm ci` needs `--ignore-scripts` in clean environments: `better-sqlite3` bundles prebuilds, and its
  install script fails without a compiler.
- `kill` on a `mise exec` background job stops the wrapper, not node. Start servers with the real node
  path or kill the PID found through `ss -ltnp`. Broad `pkill` patterns get denied.
- One-off `ws` scripts need `process.exit()`: a refused socket keeps node alive and blocks later steps.
- Tool limits here: no `script`, no `sqlite3`. `gh` is installed and logged in. Use Python's `pty`
  to test prompts.
- Rendering bugs that only show on the owner's GPU (Firefox 161) don't appear in headless runs or in
  Playwright screenshots, which force a fresh render. Drive `/usr/bin/firefox` (`channel: "moz-firefox"`)
  in a hidden `dbus-run-session kwin_wayland --virtual` and capture with `spectacle`. Never open
  browser windows on the owner's screen.
- The WebKit project only matches `webkit` and `pdf` specs. To run another spec in WebKit, use a
  throwaway config with its own `testMatch` and delete it afterwards.
- `git push` is the only trigger for publishing: the workflow tests, then pushes `latest`. The VPS picks
  it up with `docker compose pull && docker compose up -d`.
