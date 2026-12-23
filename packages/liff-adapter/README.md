# @line-sandbox/liff

`@line-sandbox/liff` is a drop-in wrapper around `@line/liff`. In local, CI,
and QA environments, it runs your LIFF app against
[line-sandbox](/README.md). In production, it delegates to the real `@line/liff`
SDK, an optional peer dependency.

## Install

Each line-sandbox release on GitHub carries the package as
`line-sandbox-liff.tgz`. Install it from the release's URL:

<!-- x-release-please-start-version -->

```shell
npm install https://github.com/allenthich/line-sandbox/releases/download/v0.2.0/line-sandbox-liff.tgz
```

<!-- x-release-please-end -->

Your lockfile records the URL and the file's hash. To upgrade, run the same
command with a newer release's version. Install `@line/liff` as well if your
app uses it in production.

## Migrate with a one-line import swap

Configure the adapter once in your app's entry point, for example `main.tsx`:

```ts
import { configureLiff } from "@line-sandbox/liff";

configureLiff({
  sandboxUrl: import.meta.env.VITE_LINE_SANDBOX_URL, // leave unset in production
  channelId: import.meta.env.VITE_LINE_SANDBOX_CHANNEL_ID, // optional, for sendMessages
  loginChannelId: import.meta.env.VITE_LINE_SANDBOX_LOGIN_CHANNEL_ID, // optional, see below
});
```

Then replace `import liff from "@line/liff"` with
`import liff from "@line-sandbox/liff"`. Your existing `liff.init({ liffId })`,
`liff.isLoggedIn()`, `liff.login()`, `liff.getAccessToken()`,
`liff.getProfile()`, `liff.id`, and `liff.ready` calls stay unchanged:

```ts
import liff from "@line-sandbox/liff";

await liff.init({ liffId: "<your LIFF ID>" });
if (!liff.isLoggedIn()) {
  liff.login(); // Leaves the page; the next load is signed in.
} else {
  const profile = await liff.getProfile();
}
```

To avoid swapping imports across files in a Vite app, keep `configureLiff()` in
your entry point and alias `@line/liff` to `@line-sandbox/liff` in
`vite.config.ts` only when `VITE_LINE_SANDBOX_URL` is set.

## Choose the LINE Login channel

Set `loginChannelId` to the ID of the LINE Login channel that owns your LIFF app
when its provider has several LINE Login channels. A sandbox user has one access
token for each of them. Unless `loginChannelId` names the LINE Login channel, or
`channelId` names a bot that links to it, `login()` can't tell which token to
use and throws this error:

```none
These sandbox users have no token for a single LINE Login channel. Set loginChannelId to your LIFF app's LINE Login channel ID.
```

Also set it when you serve several LIFF apps from one origin, such as
`http://localhost:5173`. The apps share `sessionStorage`, so one app can find
the other app's token. With `loginChannelId`, the adapter discards that token
and throws an error that names both channels. Reload the page to sign in again.

If your provider has only the LINE Login channel that it starts with in the
simulator, you can leave `loginChannelId` unset. Live mode ignores it.

## Create an explicit instance

For tests or isolated instances, `createLiffAdapter(options)` creates a
standalone `LiffClient` instead of the module singleton:

```ts
import { createLiffAdapter } from "@line-sandbox/liff";

const liff = createLiffAdapter({
  liffId: "<your LIFF ID>",
  sandboxUrl: import.meta.env.VITE_LINE_SANDBOX_URL,
});
await liff.init();
```

## Adapter modes

Call `init()` before any other method, in both modes. For every option, see
`LiffAdapterOptions` in [`src/types.ts`](src/types.ts).

### Live mode

Without `sandboxUrl`, every call goes to `@line/liff`. The adapter loads it with
`import("@line/liff")`, or you pass it as `liveLiff`. The sandbox client is a
separate chunk that only sandbox mode imports, so live mode never loads it.

### Sandbox mode

- Sandbox mode refuses to start on a page served from a host other than
  `localhost`, `127.0.0.1`, or `[::1]`, so a production build with a stray
  `sandboxUrl` fails. For a shared QA host, pass `allowNonLocalhost: true`.
- The simulator opens LIFF links with `?sandbox_token=…&sandbox_user_id=…`. The
  adapter verifies the token with `/oauth2/v2.1/verify`, keeps it in
  `sessionStorage`, and removes it from the address bar.
- `login()` leaves the page, as on LINE, even if a user is signed in. It loads
  `redirectUri` with the user's `sandbox_token`, and `init()` then signs in.
  Without `redirectUri`, it reloads the current page, where LINE opens the LIFF
  app's endpoint URL.
- To choose the user, `login()` calls `onSelectUser(users)` if you pass it.
  Otherwise, it keeps the signed-in user, or picks `defaultUserId` or the first
  user. `channelId` and `loginChannelId` limit the choice to the users of that
  channel's provider.
- `getProfile()` calls the sandbox's `/v2/profile`, and `sendMessages()` posts
  text messages as events to `/_sandbox/events`. `sendMessages()` needs
  `channelId`.
- `getIDToken()` returns `null`, because the sandbox issues no signed ID tokens.
  Send the access token to your server and verify it there.

## Switch virtual users

`mountPersonaSwitcher({ sandboxUrl, channelId, loginChannelId })` from
`@line-sandbox/liff/sandbox` adds a floating user picker to a development page.
Picking a user reloads the page with that user's `sandbox_token`. Pass the same
`loginChannelId` as you pass to the adapter. If the picker is empty, its tooltip
says why.

## License

`@line-sandbox/liff` is available under the [MIT License](LICENSE).

`@line-sandbox/liff` is an unofficial, independent development tool. It isn't
affiliated with, endorsed by, or sponsored by LY Corporation. LINE is a
trademark or registered trademark of LY Corporation.
