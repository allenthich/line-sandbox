import { createDropInLiff } from "./dropin.ts";
import { createLiveClient } from "./live.ts";
import { LiffSandboxError } from "./shared.ts";
import type { LiffAdapterOptions, LiffClient } from "./types.ts";

const LOCAL_HOSTNAMES = new Set(["localhost", "127.0.0.1", "[::1]"]);

const hostnameOf = (href: string) => {
  try {
    return new URL(href).hostname;
  } catch {
    return "";
  }
};

/** Refuses sandbox mode on a page served from a non-local host unless explicitly allowed. */
const guardHost = (options: LiffAdapterOptions) => {
  const href = options.environment?.location?.href ?? globalThis.location?.href;
  if (href === undefined || options.allowNonLocalhost === true) return;
  const hostname = hostnameOf(href);
  if (!LOCAL_HOSTNAMES.has(hostname)) {
    throw new LiffSandboxError(
      `Refusing to run LIFF against line-sandbox on ${hostname || href}: unset sandboxUrl in production, or pass allowNonLocalhost: true for a shared QA host`,
    );
  }
};

/** Sandbox mode: `./sandbox.ts` is imported by `init()`, so live-mode bundles never load it. */
const createLazySandboxClient = (
  options: LiffAdapterOptions & { readonly sandboxUrl: string },
): LiffClient => {
  let client: LiffClient | undefined;
  const sandbox = () => {
    if (client === undefined) {
      throw new Error("Call init() before using the LIFF client");
    }
    return client;
  };
  return {
    mode: "sandbox",
    init: async () => {
      const { createSandboxClient } = await import("./sandbox.ts");
      client ??= createSandboxClient(options);
      await client.init();
    },
    isLoggedIn: () => sandbox().isLoggedIn(),
    login: (loginOptions) => sandbox().login(loginOptions),
    logout: () => sandbox().logout(),
    getAccessToken: () => sandbox().getAccessToken(),
    getIDToken: () => sandbox().getIDToken(),
    getDecodedIDToken: () => sandbox().getDecodedIDToken(),
    getProfile: () => sandbox().getProfile(),
    isInClient: () => sandbox().isInClient(),
    getOS: () => sandbox().getOS(),
    getLanguage: () => sandbox().getLanguage(),
    getVersion: () => sandbox().getVersion(),
    closeWindow: () => sandbox().closeWindow(),
    openWindow: (params) => sandbox().openWindow(params),
    sendMessages: (messages) => sandbox().sendMessages(messages),
    getContext: () => sandbox().getContext(),
  };
};

/**
 * With `sandboxUrl` set, LIFF runs against line-sandbox as a virtual user; without it,
 * every call goes to the real `@line/liff` SDK and no sandbox code is loaded or run.
 */
export const createLiffAdapter = (options: LiffAdapterOptions): LiffClient => {
  if (options.sandboxUrl === undefined || options.sandboxUrl === "") {
    return createLiveClient(options);
  }
  guardHost(options);
  return createLazySandboxClient({ ...options, sandboxUrl: options.sandboxUrl });
};

const { liff, configureLiff, resetLiff } = createDropInLiff(createLiffAdapter);

export { configureLiff, liff, resetLiff };
export default liff;
export { LiffSandboxError, TOKEN_KEY, TOKEN_PARAM, USER_ID_KEY, USER_ID_PARAM } from "./shared.ts";
export type * from "./types.ts";
