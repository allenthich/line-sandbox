# line-sandbox

line-sandbox is a local emulator of the LINE platform (Messaging API, LINE
Login, and LIFF) with a built-in chat simulator. It also ships a `@line/liff`
adapter that runs your LIFF app against the emulator. Point a bot or a LIFF app
at it in development, CI, QA, or an AI agent's loop: you need no LINE account,
no tunnel, and no real users.

The project is pre-1.0 and is for development and testing only. It's an
unofficial tool that isn't affiliated with LY Corporation. Report problems in
this repository's GitHub issue tracker.

## How it works

In development and CI, `line-sandbox` sits in place of LINE for both your bot
server and your LIFF app (`@line-sandbox/liff`):

![Architecture diagram showing line-sandbox serving the simulator UI, test scripts, bot server, and LIFF app locally, with production bypassing to real LINE](docs/architecture.svg)

## Quick start

These steps use the defaults and take you from an empty sandbox to a bot reply.

1. Start the sandbox. It serves `http://localhost:4568` and keeps its data in
   the `line_sandbox_data` volume:

   ```shell
   docker compose up --build
   ```

   To run it without Docker, use Node.js 24 and run `npm ci && npm start`. This
   keeps the database in memory.

1. Open `http://localhost:4568/`, select **Create provider**, and enter a name and
   your bot's webhook URL. With Docker, the sandbox reaches a bot on your machine
   at `http://host.docker.internal:<port>/webhook`.

   The provider starts with a Messaging API channel for your bot and a linked
   LINE Login channel for your LIFF app. To add more, see
   [Group channels under a provider](#group-channels-under-a-provider).

1. In the bot's **Setup**, select **Copy bot .env**, and paste the variables into
   your bot's configuration. See [Connect a bot](#connect-a-bot). To check the
   connection, select **Save & verify**.

1. Select **Add user**, create a user, and then send a message as that user. The
   bot's reply appears in the chat.

![The simulator showing the providers and their channels, a chat in which a user's message and postback reached the bot with the status of each webhook, and the details of the failed delivery with the bot's response](docs/simulator.png)

In the simulator, you can also do the following:

- Send images and postbacks, and add or block each of a provider's bots.
- Click Flex and template buttons in your bot's replies, including date and time
  pickers.
- Tap the active rich menu.
- Open the channel's LIFF app as the acting user. See
  [Open a LIFF app as a user](#open-a-liff-app-as-a-user).
- Select a message or event to read its webhook delivery, send it again, or copy
  it as a `curl` command. **Log** lists every delivery of the bot.
- Test a chat between several users: the page's URL names the bot and the user,
  so open one window for each user.

## Group channels under a provider

As on LINE, a provider owns Messaging API channels, LINE Login channels, and
users:

- A user has one `userId` on every channel of a provider, and a different one
  under another provider.
- A user is a friend of each Messaging API channel separately.
- A LIFF app belongs to a LINE Login channel, and each LINE Login channel issues
  its own access token for the user.

To add a channel to a provider, select **⋯** beside it, and then **+ Add
channel**. Channels and
users can't move to another provider. `POST /_sandbox/channels` without a
`providerId` creates a provider for the channel, and deleting that channel also
deletes the provider, unless you added other channels to it.

For a script that does the same, see
[Seed a provider with several channels](#seed-a-provider-with-several-channels).

## Connect a bot

Point your bot's LINE SDK at the sandbox in place of LINE. One sandbox origin
serves both LINE API hosts (`api.line.me` and `api-data.line.me`). Follow the
instructions for the SDK that your bot uses:

- **`@distilled.cloud/line`**: Set `LINE_API_BASE_URL` and
  `LINE_API_DATA_BASE_URL` to `http://localhost:4568`, and set
  `LINE_CHANNEL_ACCESS_TOKEN` to the channel's `channelAccessToken`.
- **`@line/bot-sdk` v7**: The SDK hardcodes its hosts in `dist/endpoints.js` and
  reads them on every call. In your bot's own startup code, overwrite them once,
  for example from `API_BASE_URL` and `DATA_API_BASE_URL`. You don't edit any
  file in `node_modules`:

  ```js
  const endpoints = require("@line/bot-sdk/dist/endpoints.js");
  endpoints.MESSAGING_API_PREFIX = `${process.env.API_BASE_URL}/v2/bot`; // http://localhost:4568/v2/bot
  endpoints.DATA_API_PREFIX = `${process.env.DATA_API_BASE_URL}/v2/bot`;
  ```

The override works for v7 only. Later major versions, checked on 10.8.0, block
that import. Their clients take the base URL as a constructor option, which the
sandbox's tests don't cover yet.

Webhooks carry a real `X-Line-Signature` (a base64 HMAC-SHA256 of the body with
the channel secret), so your signature check runs unchanged.

## Run a LIFF app against the sandbox

`@line-sandbox/liff` is a drop-in replacement for the default `@line/liff`
export. When you set `sandboxUrl`, LIFF calls go to the sandbox as a virtual
user. When you leave it unset, every call goes to the real `@line/liff` SDK and
no sandbox code loads.

```ts
import { configureLiff } from "@line-sandbox/liff";

configureLiff({ sandboxUrl: import.meta.env.VITE_LINE_SANDBOX_URL });
```

If the provider has several LINE Login channels, also set `loginChannelId`.
For installation, setup, sandbox-mode behavior, and options, see the
[`@line-sandbox/liff` README](packages/liff-adapter/README.md).

### Open a LIFF app as a user

In the simulator, open a bot, choose the user to act as, and then select
**LIFF**. The app opens in a new tab, signed in as that user. You don't copy an
access token.

To share the app with your team, use one of these links:

- **Copy link** copies `/_sandbox/liff/<liffId>?userId=<userId>`, which opens
  the app as the selected user.
- **Test link**, on the page of the LINE Login channel, is the same link without a
  user. It lists the provider's users and asks who to open the app as.

The links hold no token, so they keep working after you restart the sandbox with
the same database. Any other query parameters go to your app. Anyone who can
reach the sandbox can use the links; see [Network exposure](#network-exposure).

The app must use `@line-sandbox/liff` in sandbox mode, and its LIFF endpoint URL
must be the address where your testers reach it.

## Switch to real LINE

Your app uses the sandbox only while it points at the sandbox. To switch to real
LINE, remove the sandbox settings and use your LINE channels in their place:

- **Provider**: Create the Messaging API channel and the LINE Login channel
  under the same provider. Under different providers, the `userId` that your
  LIFF app reads never matches the one that your bot receives, and LINE doesn't
  let you move a channel afterward.
- **Bot**: Unset the base URL variables, or skip the `@line/bot-sdk` v7
  override, and use your Messaging API channel's secret and access token.
- **LIFF app**: Leave `sandboxUrl` unset, and use your LINE Login channel's LIFF
  ID.
- **Webhook**: Set your bot's webhook URL in the LINE Developers Console.

Channels, users, rich menus, and LIFF apps that you create in the sandbox exist
only in the sandbox. The secrets and tokens that it generates start with `sb_`.
If you find an `sb_` value in a production configuration, it's a leftover from
the sandbox and LINE rejects it.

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

To keep a LIFF ID that your application already stores, pass `liffId` together
with `liffEndpointUrl` when you create the channel. The sandbox registers the
LIFF app under that exact ID. A `liffId` that already exists returns a 409 and
creates no channel.

If your application requires a channel secret of 32 hexadecimal digits, pass
your own `channelSecret`. Generated secrets have an `sb_secret_` prefix.

### Seed a provider with several channels

Create the provider first, and pass its `providerId` to the channels. Each
request then creates one channel, and `linkedChannelId` links a LINE Login
channel to a bot:

```shell
# A provider with two bots, and a LINE Login channel linked to the first bot.
curl -s localhost:4568/_sandbox/providers -H 'content-type: application/json' \
  -d '{"providerId": "shop", "name": "Shop"}'
curl -s localhost:4568/_sandbox/channels -H 'content-type: application/json' \
  -d '{"providerId": "shop", "channelId": "1000000001", "name": "Orders bot"}'
curl -s localhost:4568/_sandbox/channels -H 'content-type: application/json' \
  -d '{"providerId": "shop", "channelId": "1000000002", "name": "Support bot"}'
curl -s localhost:4568/_sandbox/login-channels -H 'content-type: application/json' -d '{
  "providerId": "shop", "loginChannelId": "2000000001", "name": "Shop login",
  "linkedChannelId": "1000000001", "liffEndpointUrl": "http://localhost:5173/liff"
}'
# A user who is a friend of the first bot, and then adds the second one.
curl -s localhost:4568/_sandbox/users -H 'content-type: application/json' \
  -d '{"channelId": "1000000001", "displayName": "Alice"}'
curl -s localhost:4568/_sandbox/events -H 'content-type: application/json' \
  -d '{"channelId": "1000000002", "userId": "<userId>", "type": "follow"}'
```

A user's `followedChannelIds` lists the bots that the user is a friend of, and
`blockedChannelIds` lists the bots that the user blocked. A bot in neither list
was never added. `loginTokens` lists the user's access token for each LINE Login
channel. The single `accessToken` is `null` when the provider has several LINE
Login channels and your request doesn't name one. To name one, add
`?loginChannelId=` to `GET /_sandbox/users`.

## Configure the server

The defaults suit local use. The server reads these environment variables:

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

On a shared host, restrict access at the network layer:

- If only your bot server calls the sandbox, keep the sandbox on the private
  network and reach the simulator through a tunnel or port forward.
- If browsers must reach it, as a LIFF app does, allow only your team's
  addresses in front of the sandbox.

### Upgrade from v0.1.0

The server upgrades a v0.1.0 database in place when it starts. Each channel gets
a provider of its own, and your IDs, secrets, tokens, users, and messages stay
the same. You can't open an upgraded database with v0.1.0 again, so stop the
sandbox and copy a volume that you need first:

```shell
docker compose down
docker volume ls # Find the full name of the line_sandbox_data volume.
docker run --rm -v <volume>:/from -v line_sandbox_backup:/to alpine cp -a /from/. /to
```

## Emulated LINE APIs

- **Messaging API** (`Authorization: Bearer <channelAccessToken>`): Reply, push,
  multicast, broadcast, profile, bot info, message content, webhook endpoint
  get, set, and test, rich menus (images, default and per-user links, and bulk
  link and unlink), and upload audience groups.
- **LINE Login** (no bot token): `GET /oauth2/v2.1/verify?access_token=` and
  `GET /v2/profile` with a virtual user's access token. The `client_id` is the
  LINE Login channel that issued the token.
- **LIFF server API** (`Authorization: Bearer <loginChannelAccessToken>`, the
  LINE Login channel's token): `/liff/v1/apps` create, read, update, and delete.
  As on LINE, the Messaging API token gets a 401 here.

When a token is for another API, the response is LINE's error, and the sandbox's
log says which kind of token your app sent.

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
- A push or multicast to a user of another provider, or to an unknown user, gets
  a 400. Unknown or missing tokens get LINE's 401 message.
- A push or multicast to a user who isn't a friend of the bot returns 200, but
  the user doesn't receive it. A push still arrives if the user messaged the bot
  in the last 7 days and hasn't blocked it. The sandbox's log names each message
  that it doesn't deliver.
- Broadcasts reach only friends.
- The profile of a user who blocked the bot, or who never added or messaged it,
  returns 404.
- Bulk rich menu link and unlink take 1 to 500 user IDs and reject the whole
  request on any error. A rich menu link skips well-formed user IDs that aren't
  friends of the bot.

The sandbox differs from LINE in these cases:

- LINE applies a bulk rich menu link or unlink in the background, typically
  within a few seconds. The sandbox applies it before it responds.
- In the sandbox, a Messaging API channel links to at most one LINE Login
  channel. LINE documents only the other direction: a LINE Login channel links
  to at most one bot. You can still add LINE Login channels without a link.
- The sandbox accepts messages from a user who blocked the bot, and the user
  stays blocked. In the LINE app, the user unblocks the bot first.
- The sandbox doesn't emulate narrowcast, insights, groups and rooms, signed ID
  tokens, or the Channel Access Token API.

## Packages

| Package                                       | Contents                                                                     |
| --------------------------------------------- | ---------------------------------------------------------------------------- |
| [`@line-sandbox/server`](packages/server)     | Effect v4 HTTP server, SQLite storage, simulator UI, Docker image.           |
| [`@line-sandbox/liff`](packages/liff-adapter) | Drop-in `@line/liff` adapter: real SDK in production, the sandbox elsewhere. |

## Contributing

To develop or release line-sandbox, see [CONTRIBUTING.md](CONTRIBUTING.md).

## License

line-sandbox is available under the [MIT License](LICENSE).

line-sandbox is an unofficial, independent development tool. It isn't affiliated
with, endorsed by, or sponsored by LY Corporation. LINE is a trademark or
registered trademark of LY Corporation.
