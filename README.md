# line-sandbox

A local emulator of the LINE platform — Messaging API, LINE Login, and LIFF — with a
built-in chat simulator, plus a `@line/liff` adapter that runs your LIFF app against it.
Point a bot or a LIFF app at it in development, CI, QA, or an AI agent's loop: no LINE
account, no tunnel, no real users.

| Package                                       | What it is                                                                     |
| --------------------------------------------- | ------------------------------------------------------------------------------ |
| [`@line-sandbox/server`](packages/server)     | Effect v4 HTTP server, SQLite storage, simulator UI, Docker image.             |
| [`@line-sandbox/liff`](packages/liff-adapter) | `createLiffAdapter()`: real `@line/liff` in production, the sandbox elsewhere. |

## Run it

```sh
docker compose up --build        # http://localhost:4568, data in the line_sandbox_data volume
# or, without Docker (Node 24):
npm ci && npm start              # in-memory database
```

Open <http://localhost:4568/> for the simulator: create a channel and a virtual user, send
follow/unfollow, text, images and postbacks, watch your bot's replies (Flex and template
buttons are clickable), tap the active rich menu, and read every webhook delivery.

| Variable               | Default                                                | Meaning                                                                                                             |
| ---------------------- | ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------- |
| `PORT`                 | `4568`                                                 | Listen port.                                                                                                        |
| `HOST`                 | `127.0.0.1` (`0.0.0.0` in Docker)                      | Listen address.                                                                                                     |
| `DB_PATH`              | `:memory:` (`/data/sandbox.db` in Docker)              | SQLite file (WAL mode); `:memory:` keeps nothing.                                                                   |
| `WEBHOOK_TIMEOUT_MS`   | `10000`                                                | Per-delivery webhook timeout.                                                                                       |
| `PUBLIC_URL`           | —                                                      | The sandbox's own origin, also allowed for CORS.                                                                    |
| `CORS_ALLOWED_ORIGINS` | `http://localhost:*,http://127.0.0.1:*,http://[::1]:*` | Comma-separated origins (`:*` = any port, `*` = any) that may call the browser-facing routes; replaces the default. |

The sandbox has no authentication of its own: anyone who can reach it can read every token
and post as any virtual user, and webhook tests make it fetch any URL. It listens on
loopback by default, and `docker-compose.yml` publishes the port on `127.0.0.1` only.
Expose it beyond your machine (a QA host) only on a trusted network, with that host's
origin in `CORS_ALLOWED_ORIGINS`.

From inside the container, reach a bot on your machine at
`http://host.docker.internal:<port>/webhook`.

## Point a bot at it

One sandbox origin serves both LINE hosts (`api.line.me` and `api-data.line.me`).

- **`@distilled.cloud/line`**: set `LINE_API_BASE_URL=http://localhost:4568`,
  `LINE_API_DATA_BASE_URL=http://localhost:4568`, and `LINE_CHANNEL_ACCESS_TOKEN` to the
  channel's `channelAccessToken`.
- **`@line/bot-sdk` v7** hardcodes its hosts in `dist/endpoints.js` and reads them on every
  call, so overwrite them once at startup (for example from `API_BASE_URL` /
  `DATA_API_BASE_URL`):

  ```js
  const endpoints = require("@line/bot-sdk/dist/endpoints.js");
  endpoints.MESSAGING_API_PREFIX = `${process.env.API_BASE_URL}/v2/bot`; // http://localhost:4568/v2/bot
  endpoints.DATA_API_PREFIX = `${process.env.DATA_API_BASE_URL}/v2/bot`;
  ```

Webhooks carry a real `X-Line-Signature` (base64 HMAC-SHA256 of the body with the
channel secret), so your signature check runs unchanged.

## Seed it from scripts and tests

The `/_sandbox/*` control API needs no token. Every write (`POST`, `PATCH`, `DELETE`, even
without a body) must send `Content-Type: application/json`, which keeps other sites' pages
from driving it with requests that skip a CORS preflight:

```sh
# A channel with fixed credentials, a webhook, and a LIFF app.
curl -s localhost:4568/_sandbox/channels -H 'content-type: application/json' -d '{
  "name": "Dev Bot", "channelSecret": "dev-secret", "channelAccessToken": "dev-token",
  "webhookUrl": "http://host.docker.internal:3000/webhook",
  "liffEndpointUrl": "http://localhost:5173/liff"
}'
# A virtual user, then a text message from them (the response holds the replyToken).
curl -s localhost:4568/_sandbox/users -H 'content-type: application/json' \
  -d '{"channelId": "<channelId>", "displayName": "Alice"}'
curl -s localhost:4568/_sandbox/events -H 'content-type: application/json' \
  -d '{"channelId": "<channelId>", "userId": "<userId>", "type": "text", "text": "hi"}'
# What the bot sent, and how each webhook went.
curl -s 'localhost:4568/_sandbox/messages?channelId=<channelId>&direction=outbound'
curl -s 'localhost:4568/_sandbox/webhooks?channelId=<channelId>'
curl -s -X POST localhost:4568/_sandbox/reset -H 'content-type: application/json'
```

Events are `follow`, `unfollow`, `text`, `image` (`imageBase64` + `contentType`), and
`postback` (`data`, optional `params`). The full route table lives in
[`packages/server/src/http/`](packages/server/src/http).

## What it emulates

- **Messaging API** (`Authorization: Bearer <channelAccessToken>`): reply, push, multicast,
  broadcast, profile, bot info, message content, webhook endpoint get/set/test, rich menus
  (images, default and per-user links), and upload audience groups.
- **LINE Login** (no bot token): `GET /oauth2/v2.1/verify?access_token=` and `GET /v2/profile`
  with a virtual user's `accessToken`; `client_id` is the channel's `loginChannelId`.
- **LIFF server API** (`Authorization: Bearer <loginChannelAccessToken>`, the LINE Login
  channel's token; the Messaging API token is a 401 here, as on LINE): `/liff/v1/apps` CRUD.

Behavior that follows LINE on purpose, so bugs surface locally:

- Reply tokens are single-use, channel-bound, and expire after 5 minutes.
- A rich menu needs its image before it can be the default or linked to a user, and an
  image cannot be replaced.
- `GET /liff/v1/apps` answers 404 when the channel has no LIFF apps.
- Push, multicast and broadcast honor `X-Line-Retry-Key` (a UUID) for 24 hours: a replay
  sends nothing and answers 409 with `x-line-accepted-request-id`.
- Webhook deliveries do not follow redirects; a 3xx is a failed delivery.
- Rich menu images are at most 1 MB; request bodies over 15 MiB are a 413.
- Unknown recipients are a 400; unknown or missing tokens are LINE's 401 message.

Not emulated: narrowcast, insights, groups and rooms, signed ID tokens, and the Channel
Access Token API.

## LIFF apps: `@line-sandbox/liff`

Drop-in replacement for `import liff from "@line/liff"` — configure once in your app's
entrypoint (for example `main.tsx`), then swap the import line and keep every existing
`liff.init({ liffId })` / `liff.*` call unchanged:

```ts
// main.tsx
import { configureLiff } from "@line-sandbox/liff";

configureLiff({
  sandboxUrl: import.meta.env.VITE_LINE_SANDBOX_URL, // unset in production -> real @line/liff
  channelId: import.meta.env.VITE_LINE_SANDBOX_CHANNEL_ID, // optional, for sendMessages
});

// Existing components: 1-line import swap, zero call-site changes
import liff from "@line-sandbox/liff";

await liff.init({ liffId: store.liffId });
if (!liff.isLoggedIn()) await liff.login();
const profile = await liff.getProfile();
```

(`createLiffAdapter({ liffId, sandboxUrl })` is also exported when you want an explicit
instance instead of the module singleton.)

- Call `init()` before anything else, in both modes.
- **Live mode** (no `sandboxUrl`): every call goes to `@line/liff` (an optional peer
  dependency, loaded with `import("@line/liff")` or passed as `liveLiff`). The sandbox
  client is a separate chunk that only sandbox mode imports, so it is never loaded.
- **Sandbox mode** refuses to start on a page served from a host other than `localhost`,
  `127.0.0.1` or `[::1]`, so a production build with a stray `sandboxUrl` fails loudly;
  pass `allowNonLocalhost: true` for a shared QA host. The simulator opens LIFF links with `?sandbox_token=…&sandbox_user_id=…`;
  the adapter verifies the token with `/oauth2/v2.1/verify`, keeps it in `sessionStorage`,
  and strips it from the address bar. Without a token, `login()` picks `defaultUserId`,
  asks `onSelectUser(users)`, or takes the channel's first user. `getProfile()` calls the
  sandbox's `/v2/profile`; `sendMessages()` posts text events to `/_sandbox/events`.
  `getIDToken()` is `null`: send the access token to your server and verify it there.
- `mountPersonaSwitcher({ sandboxUrl, channelId })` from `@line-sandbox/liff/sandbox` adds a
  floating user picker to a dev page.

## Develop

Node.js 24 and npm; Docker for the image.

```sh
npm ci
npm run fmt && npm run lint && npm run typecheck && npm run lint:effect
npm test
npm run build
docker build -t line-sandbox .
```

See [AGENTS.md](AGENTS.md) for conventions.
