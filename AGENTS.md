# line-sandbox

A local emulator of the LINE platform (`packages/server`) and a `@line/liff`
adapter that targets it (`packages/liff-adapter`), in Effect v4 on Node.js 24.
See [README.md](/README.md).

## Engineering mindset

- Prefer simple, obvious systems over clever machinery. Understand the real
  constraint first, then pick the smallest model that makes the right behavior
  unsurprising.
- Channel both "measure twice, cut once" and YAGNI. Emulate what bots and LIFF
  apps call; do not grow a LINE clone feature by feature.
- **Fidelity over convenience:** Where LINE rejects something (spent reply
  tokens, a rich menu without an image, a 404 for an empty LIFF list), the
  sandbox rejects it the same way, so the bug surfaces locally. Document any
  deliberate difference in the README.
- Treat this document as strong defaults, not dogma. Developer instructions
  override it.
- **Escape hatch:** If a rule here fights the task in front of you, say so
  loudly and get human sign-off before breaking it.

## Terminology

- **you** = the agent reading this file.
- **provider** = the owner of channels, login channels, and virtual users.
  Nothing moves between providers.
- **channel** = a virtual Messaging API channel; it owns its messages, rich
  menus, webhooks, and audience groups.
- **login channel** = a virtual LINE Login channel; it owns LIFF apps and issues
  user access tokens. It links to at most one channel, and a channel to at most
  one login channel.
- **virtual user** = a sandbox LINE user of one provider, with one `userId` on
  all its channels and one access token per login channel.
- **friend** = a virtual user who follows a channel and hasn't blocked it.
  Friendship is per channel.
- **control API** = the unauthenticated `/_sandbox/*` routes for seeding and
  inspection.
- **live / sandbox mode** = the adapter delegating to `@line/liff` / to this
  server.

## Ways to hurt yourself

1. **Shipping sandbox code to production.** In live mode, the adapter must not
   touch the sandbox: no fetches, no storage, no URL rewriting.
   `createLiffAdapter` chooses once.
2. **Breaking SDK compatibility.** Route paths, status codes, and response field
   names mirror LINE. `@line/bot-sdk` v7 and `@distilled.cloud/line` decode
   them; check a change against both (`bot-sdk.test.ts` and
   `distilled-line.test.ts` in `packages/server/test/`).
3. **Signing something other than the bytes you send.** The webhook signature
   is the HMAC of the exact body string posted; never re-serialize between
   signing and sending.
4. **Rendering untrusted strings as markup.** The simulator renders bot
   payloads: build DOM with `textContent` (the `h()` helper), and open only
   `http(s)` URLs.
5. **Changing the schema in place.** The database persists in a Docker volume.
   Append a migration to `MIGRATIONS` in `packages/server/src/store.ts`; never
   edit a shipped one. Migrations run with foreign keys off, because dropping a
   parent table otherwise deletes every child row without an error. Cover each
   one with a test that compares the rows before and after.
6. **Adding client data.** This repository names no company, client, or product
   that uses it, not in code, tests, fixtures, or docs.
7. **Killing processes by pattern.** Never run `pkill -f`, `pgrep | kill`, or
   kill a PID matched by name, path, or worktree string.

## Environment and verifying

- Node.js 24 (`.nvmrc`), npm workspaces, and Docker for the image.
- `effect` is pinned with `overrides`; a second copy breaks the build
  (`duplicatePackage`).
- Run `npm run fmt` (CI: `fmt:check`), `npm run lint`, `npm run typecheck`,
  `npm run lint:effect`, `npm test`, `npm run build`, and `docker build .` when
  the image or server dependencies change.
- **Deterministic tests:** Start the server with `startSandbox()` (in-memory,
  random port) and real local receivers; drain async work; drive time with
  `TestClock`, never sleeps.

## Pull requests and commits

- Never create a branch, commit, or PR unless explicitly asked.
- One request is one PR. Split only when asked.
- **Conventional Commits** on PR titles and every commit (for example,
  `feat(server): emulate narrowcast`,
  `fix(liff): keep the token across reloads`).
- **No AI attribution:** Never include `Co-Authored-By` trailers or AI/Claude
  attribution in commits or PR descriptions.
- **PR body:** Fill in [the template](.github/pull_request_template.md):
  problem, change, result, and verification.
- **Review handling:** Verify automated review findings against the source. Fix
  real bugs; decline scope growth with a written reason.

## Documentation

Most code changes need no doc update; agents read the code.

- Before adding documentation, ask _what a maintainer would get wrong without
  it_.
- Do not enumerate fields, routes, or constants that the code already lists.
- Put local, non-obvious invariants in a short nearby comment; put user-facing
  behavior (configuration, SDK setup, deliberate differences from LINE) in the
  README. Adapter setup and behavior go in `packages/liff-adapter/README.md`.
- Follow the
  [Google developer documentation style](https://google.github.io/styleguide/docguide/):
  second person, active voice, present tense, sentence-case headings, and prose
  wrapped at 80 characters.
- Do not commit plans, research notes, or agent scratch files.

## Where code lives

- `packages/server/src/store.ts`: SQLite (`node:sqlite`) schema, migrations,
  queries.
- `packages/server/src/webhook.ts`: signing and delivering webhooks.
- `packages/server/src/messaging.ts`: message validation, recipients, simulated
  events.
- `packages/server/src/http/`: `bot.ts` (Messaging API), `login.ts` (Login,
  LIFF), `sandbox.ts` (control API, UI, health), `cors.ts` (CORS and JSON-only
  control-API writes), `support.ts` (auth, errors, bodies).
- `packages/server/src/app.ts`, `main.ts`, `start.ts`: composition, process
  entry, programmatic start for tests.
- `packages/server/src/ui/simulator.html`: the self-contained simulator.
- `packages/liff-adapter/src/`: `index.ts` (mode choice, host guard),
  `dropin.ts` (default `liff` export), `live.ts`, `sandbox.ts`,
  `persona-switcher.ts`.

## Taste

- Domain logic lives in Effect services and `Effect.fn` functions; run effects
  only at the process (`main.ts`), programmatic (`start.ts`), and test edges.
- Typed `Schema.TaggedError` failures, mapped to LINE-shaped JSON in
  `http/support.ts`.
- Plain TypeScript data over wrapper frameworks; inferred types over
  annotations; no `any`.
- Default to no comments. Add a short one only for a LINE quirk, an Effect 4.1
  behavior, or an invariant the code cannot express.
