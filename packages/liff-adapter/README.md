# @line-sandbox/liff

`createLiffAdapter(options)` returns a `LiffClient` with the `@line/liff` calls a LIFF app
needs. Without `sandboxUrl` it delegates to the real `@line/liff` SDK (an optional peer
dependency); with `sandboxUrl` it runs against a [line-sandbox](../../README.md) server as
a virtual user.

```ts
import { createLiffAdapter } from "@line-sandbox/liff";

const liff = createLiffAdapter({
  liffId: "<your LIFF ID>",
  sandboxUrl: process.env.LINE_SANDBOX_URL, // leave unset in production
});
await liff.init();
```

See the repository README for sandbox-mode behavior and options.
