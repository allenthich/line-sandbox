import type { LiffAdapterOptions, LiffClient, LiveLiff } from "./types.ts";

const loadLiveLiff = async (source: LiffAdapterOptions["liveLiff"]): Promise<LiveLiff> => {
  if (source === undefined) {
    return (await import("@line/liff")).default;
  }
  return typeof source === "function" ? source() : source;
};

/** Production: every call goes straight to the real `@line/liff` SDK. */
export const createLiveClient = (options: LiffAdapterOptions): LiffClient => {
  let liff: LiveLiff | undefined;
  const sdk = () => {
    if (liff === undefined) {
      throw new Error("Call init() before using the LIFF client");
    }
    return liff;
  };
  return {
    mode: "live",
    init: async () => {
      const loaded = await loadLiveLiff(options.liveLiff);
      await loaded.init({
        liffId: options.liffId,
        ...(options.withLoginOnExternalBrowser === undefined
          ? {}
          : { withLoginOnExternalBrowser: options.withLoginOnExternalBrowser }),
      });
      liff = loaded;
    },
    isLoggedIn: () => sdk().isLoggedIn(),
    login: async (loginOptions) => sdk().login(loginOptions),
    logout: () => sdk().logout(),
    getAccessToken: () => sdk().getAccessToken(),
    getIDToken: () => sdk().getIDToken(),
    getDecodedIDToken: () => sdk().getDecodedIDToken(),
    getProfile: () => sdk().getProfile(),
    isInClient: () => sdk().isInClient(),
    getOS: () => sdk().getOS(),
    getLanguage: () => sdk().getLanguage(),
    getVersion: () => sdk().getVersion(),
    closeWindow: () => sdk().closeWindow(),
    openWindow: (params) => sdk().openWindow(params),
    sendMessages: (messages) => sdk().sendMessages([...messages]),
    getContext: () => sdk().getContext(),
  };
};
