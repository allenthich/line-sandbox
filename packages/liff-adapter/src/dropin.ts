import type {
  DropInLiff,
  LiffAdapterOptions,
  LiffClient,
  LiffConfig,
  LiffInitConfig,
} from "./types.ts";

const makeDeferred = () => {
  let resolve!: () => void;
  const promise = new Promise<void>((res) => {
    resolve = res;
  });
  return { promise, resolve };
};

/**
 * Creates a drop-in `@line/liff`-compatible singleton backed by `createAdapter`.
 * Exported as the package's default `liff` object so existing apps can swap
 * `import liff from "@line/liff"` -> `import liff from "@line-sandbox/liff"`.
 */
export const createDropInLiff = (createAdapter: (options: LiffAdapterOptions) => LiffClient) => {
  let config: LiffConfig = {};
  let active: LiffClient | undefined;
  let currentId: string | null = null;
  let readyDeferred = makeDeferred();
  let readyResolved = false;

  const client = () => {
    if (active === undefined) {
      throw new Error("Call liff.init({ liffId }) before using the LIFF client");
    }
    return active;
  };

  const configureLiff = (next: LiffConfig) => {
    config = { ...next };
  };

  const resetLiff = () => {
    config = {};
    active = undefined;
    currentId = null;
    readyDeferred = makeDeferred();
    readyResolved = false;
  };

  const liff: DropInLiff = {
    get mode() {
      if (active !== undefined) return active.mode;
      return config.sandboxUrl !== undefined && config.sandboxUrl !== "" ? "sandbox" : "live";
    },
    get id() {
      return currentId;
    },
    get ready() {
      return readyDeferred.promise;
    },
    init: async (initConfig: LiffInitConfig) => {
      const next = createAdapter({
        ...config,
        liffId: initConfig.liffId,
        withLoginOnExternalBrowser: initConfig.withLoginOnExternalBrowser,
      });
      await next.init();
      active = next;
      currentId = initConfig.liffId;
      if (!readyResolved) {
        readyResolved = true;
        readyDeferred.resolve();
      }
    },
    isLoggedIn: () => client().isLoggedIn(),
    login: (loginOptions) => client().login(loginOptions),
    logout: () => client().logout(),
    getAccessToken: () => client().getAccessToken(),
    getIDToken: () => client().getIDToken(),
    getDecodedIDToken: () => client().getDecodedIDToken(),
    getProfile: () => client().getProfile(),
    isInClient: () => client().isInClient(),
    getOS: () => client().getOS(),
    getLanguage: () => client().getLanguage(),
    getVersion: () => client().getVersion(),
    closeWindow: () => client().closeWindow(),
    openWindow: (params) => client().openWindow(params),
    sendMessages: (messages) => client().sendMessages(messages),
    getContext: () => client().getContext(),
  };

  return { liff, configureLiff, resetLiff };
};
