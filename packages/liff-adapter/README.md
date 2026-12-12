# @line-sandbox/liff

Drop-in wrapper around `@line/liff` that runs against [line-sandbox](../../README.md) in
local/CI/QA environments and delegates directly to the real `@line/liff` SDK (optional peer
dependency) in production.

## Quickest migration (1-line import swap)

Configure once in your app entrypoint (for example `main.tsx`):

```ts
import { configureLiff } from "@line-sandbox/liff";

configureLiff({
  sandboxUrl: import.meta.env.VITE_LINE_SANDBOX_URL, // leave unset in production
  allowNonLocalhost: import.meta.env.VITE_LINE_SANDBOX_ALLOW_REMOTE === "true",
});
```

Then replace `import liff from "@line/liff"` with `import liff from "@line-sandbox/liff"` —
every existing `liff.init({ liffId })`, `liff.isLoggedIn()`, `liff.login()`,
`liff.getAccessToken()`, `liff.getProfile()`, `liff.id`, and `liff.ready` call stays unchanged:

```ts
import liff from "@line-sandbox/liff";

await liff.init({ liffId: store.liffId });
if (!liff.isLoggedIn()) await liff.login();
const profile = await liff.getProfile();
```

If you prefer zero source edits in a Vite app, alias `@line/liff` to `@line-sandbox/liff` in
`vite.config.ts` only when `VITE_LINE_SANDBOX_URL` is set.

## Explicit instance factory

For tests or isolated instances, `createLiffAdapter(options)` creates a standalone `LiffClient`:

```ts
import { createLiffAdapter } from "@line-sandbox/liff";

const liff = createLiffAdapter({
  liffId: "<your LIFF ID>",
  sandboxUrl: import.meta.env.VITE_LINE_SANDBOX_URL,
});
await liff.init();
```

See the [repository README](../../README.md) for sandbox-mode behavior and options.
