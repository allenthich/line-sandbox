# line-sandbox

line-sandbox is a local emulator of the LINE platform (Messaging API, LINE
Login, and LIFF) with a built-in chat simulator. It also ships a `@line/liff`
adapter that runs your LIFF app against the emulator. Point a bot or a LIFF app
at it in development, CI, QA, or an AI agent's loop: you need no LINE account,
no tunnel, and no real users.

The project is pre-release (version `0.0.0`) and is for development and testing
only. Report problems in this repository's GitHub issue tracker.

| Package                                       | Contents                                                                     |
| --------------------------------------------- | ---------------------------------------------------------------------------- |
| [`@line-sandbox/server`](packages/server)     | Effect v4 HTTP server, SQLite storage, simulator UI, Docker image.           |
| [`@line-sandbox/liff`](packages/liff-adapter) | Drop-in `@line/liff` adapter: real SDK in production, the sandbox elsewhere. |

## How it works

In development and CI, `line-sandbox` sits in place of LINE for both your bot
server and your LIFF app (`@line-sandbox/liff`):

```mermaid
sequenceDiagram
  autonumber
  participant Dev as Simulator / Test
  participant Sandbox as line-sandbox
  participant Bot as Your bot server
  participant LIFF as LIFF app

  rect rgba(59, 130, 246, 0.08)
    note over Dev,Bot: Messaging API loop
    Dev->>Sandbox: POST /_sandbox/channels & /_sandbox/users
    Dev->>Sandbox: POST /_sandbox/events (text, image, postback)
    Sandbox->>Bot: POST webhookUrl (X-Line-Signature, replyToken)
    Bot->>Sandbox: POST /v2/bot/message/reply (Bearer channelAccessToken)
    Sandbox-->>Dev: Render reply in simulator / GET /_sandbox/messages
  end

  rect rgba(16, 185, 129, 0.08)
    note over Dev,LIFF: LIFF and LINE Login loop
    Dev->>LIFF: Open LIFF URL (?sandbox_token=...)
    LIFF->>Sandbox: GET /oauth2/v2.1/verify & /v2/profile
    LIFF->>Bot: Send user accessToken to your API
    Bot->>Sandbox: GET /oauth2/v2.1/verify & /v2/profile
  end
```

## Run the sandbox

Start the sandbox with Docker Compose. It serves `http://localhost:4568` and
keeps its data in the `line_sandbox_data` volume:

```shell
docker compose up --build
```

To run it without Docker, use Node.js 24. This keeps the database in memory:

```shell
npm ci && npm start
```

Open `http://localhost:4568/` for the simulator. In the simulator, you can do
the following:

- Create a channel and a virtual user.
- Send follow and unfollow events, text, images, and postbacks.
- Watch your bot's replies, and click Flex and template buttons.
- Tap the active rich menu.
- Read every webhook delivery.

The server reads these environment variables:

| Variable               | Default                                                | Meaning                                                                                                             |
| ---------------------- | ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------- |
| `PORT`                 | `4568`                                                 | Listen port.                                                                                                        |
| `HOST`                 | `127.0.0.1` (`0.0.0.0` in Docker)                      | Listen address.                                                                                                     |
| `DB_PATH`              | `:memory:` (`/data/sandbox.db` in Docker)              | SQLite file (WAL mode); `:memory:` keeps nothing.                                                                   |
| `WEBHOOK_TIMEOUT_MS`   | `10000`                                                | Per-delivery webhook timeout.                                                                                       |
| `PUBLIC_URL`           | None (`http://localhost:4568` in Docker Compose)       | The sandbox's own origin, also allowed for CORS.                                                                    |
| `CORS_ALLOWED_ORIGINS` | `http://localhost:*,http://127.0.0.1:*,http://[::1]:*` | Comma-separated origins (`:*` = any port, `*` = any) that may call the browser-facing routes; replaces the default. |

### Network exposure

The sandbox has no authentication of its own. Anyone who can reach it can read
every token and post as any virtual user, and webhook tests make it fetch any
URL. It listens on loopback by default, and `docker-compose.yml` publishes the
port on `127.0.0.1` only. Expose it beyond your machine, such as on a QA host,
only on a trusted network, and add that host's origin to
`CORS_ALLOWED_ORIGINS`.

From inside the container, the sandbox reaches a bot on your machine at
`http://host.docker.internal:<port>/webhook`.

## Connect a bot

One sandbox origin serves both LINE API hosts (`api.line.me` and
`api-data.line.me`).

- **`@distilled.cloud/line`**: Set `LINE_API_BASE_URL` and
  `LINE_API_DATA_BASE_URL` to `http://localhost:4568`, and set
  `LINE_CHANNEL_ACCESS_TOKEN` to the channel's `channelAccessToken`.
- **`@line/bot-sdk` v7**: The SDK hardcodes its hosts in `dist/endpoints.js` and
  reads them on every call. Overwrite them once at startup, for example from
  `API_BASE_URL` and `DATA_API_BASE_URL`:

  ```js
  const endpoints = require("@line/bot-sdk/dist/endpoints.js");
  endpoints.MESSAGING_API_PREFIX = `${process.env.API_BASE_URL}/v2/bot`; // http://localhost:4568/v2/bot
  endpoints.DATA_API_PREFIX = `${process.env.DATA_API_BASE_URL}/v2/bot`;
  ```

Webhooks carry a real `X-Line-Signature` (a base64 HMAC-SHA256 of the body with
the channel secret), so your signature check runs unchanged.

## Seed data from scripts and tests

The `/_sandbox/*` control API needs no token. Every write (`POST`, `PATCH`, or
`DELETE`, even without a body) must send `Content-Type: application/json`. This
requirement stops other sites' pages from driving the API with requests that
skip a CORS preflight.

```shell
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

The event types are `follow`, `unfollow`, `text`, `image` (`imageBase64` and an
optional `contentType`), and `postback` (`data` and optional `params`). For the
full route table, see [`packages/server/src/http/`](packages/server/src/http).

## Emulated LINE APIs

- **Messaging API** (`Authorization: Bearer <channelAccessToken>`): Reply, push,
  multicast, broadcast, profile, bot info, message content, webhook endpoint
  get, set, and test, rich menus (images, default and per-user links), and
  upload audience groups.
- **LINE Login** (no bot token): `GET /oauth2/v2.1/verify?access_token=` and
  `GET /v2/profile` with a virtual user's `accessToken`. The `client_id` is the
  channel's `loginChannelId`.
- **LIFF server API** (`Authorization: Bearer <loginChannelAccessToken>`, the
  LINE Login channel's token): `/liff/v1/apps` create, read, update, and delete.
  As on LINE, the Messaging API token gets a 401 here.

### Behavior that matches LINE

The sandbox follows LINE on purpose in these cases, so bugs surface locally:

- Reply tokens are single-use, bound to their channel, and expire after 5
  minutes.
- Upload a rich menu's image before you set it as default or link it to a user;
  you can't replace the image.
- `GET /liff/v1/apps` returns 404 when the channel has no LIFF apps.
- Push, multicast, and broadcast honor `X-Line-Retry-Key` (a UUID) for 24
  hours. A replay sends nothing and returns 409 with
  `x-line-accepted-request-id`.
- Webhook deliveries don't follow redirects; a 3xx is a failed delivery.
- Rich menu images are at most 1 MiB, and request bodies over 15 MiB get a 413.
- Unknown recipients get a 400, and unknown or missing tokens get LINE's 401
  message.

The sandbox doesn't emulate narrowcast, insights, groups and rooms, signed ID
tokens, or the Channel Access Token API.

## Run a LIFF app against the sandbox

`@line-sandbox/liff` is a drop-in replacement for the default `@line/liff`
export. When you set `sandboxUrl`, LIFF calls go to the sandbox as a virtual
user. When you leave it unset, every call goes to the real `@line/liff` SDK and
no sandbox code loads.

```ts
import { configureLiff } from "@line-sandbox/liff";

configureLiff({ sandboxUrl: import.meta.env.VITE_LINE_SANDBOX_URL });
```

For setup, sandbox-mode behavior, and options, see the
[`@line-sandbox/liff` README](packages/liff-adapter/README.md).

## Develop line-sandbox

You need Node.js 24 and npm, plus Docker to build the image.

```shell
npm ci
npm run fmt && npm run lint && npm run typecheck && npm run lint:effect
npm test
npm run build
docker build -t line-sandbox .
```

For repository conventions, see [AGENTS.md](AGENTS.md).
