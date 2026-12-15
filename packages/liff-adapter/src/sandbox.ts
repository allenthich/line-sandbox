import type {
  LiffAdapterOptions,
  LiffClient,
  LiffContext,
  LiffDecodedIdToken,
  LiffEnvironment,
  LiffLoginOptions,
  LiffProfile,
  SandboxUser,
} from "./types.ts";
import {
  hasAccessToken,
  isRecord,
  LiffSandboxError,
  NO_ACCESS_TOKEN,
  sessionStorageOf,
  TOKEN_KEY,
  TOKEN_PARAM,
  USER_ID_KEY,
  USER_ID_PARAM,
  usersPath,
} from "./shared.ts";

// The `@line-sandbox/liff/sandbox` entry point; `createLiffAdapter` loads it only in sandbox mode.
export { mountPersonaSwitcher, type PersonaSwitcherOptions } from "./persona-switcher.ts";
export { LiffSandboxError, TOKEN_KEY, TOKEN_PARAM, USER_ID_KEY, USER_ID_PARAM } from "./shared.ts";

const withoutHash = (url: string) => url.split("#", 1)[0];

/** `assign()` only scrolls when the URLs differ by at most a fragment; this always loads a page. */
const navigate = (url: string) => {
  const { location } = globalThis;
  if (location === undefined) return;
  const onlyScrolls = url.includes("#") && withoutHash(url) === withoutHash(location.href);
  location.assign(url);
  if (onlyScrolls) location.reload();
};

export const defaultEnvironment = (): LiffEnvironment => ({
  fetch: (input, init) => globalThis.fetch(input, init),
  location: globalThis.location ?? { href: "http://localhost/" },
  replaceUrl: (url) => globalThis.history?.replaceState(globalThis.history.state, "", url),
  navigate,
  storage: sessionStorageOf(globalThis),
  open: (url, target) => {
    globalThis.open?.(url, target);
  },
  close: () => globalThis.close?.(),
  language: globalThis.navigator?.language,
});

const INVALID_JSON = Symbol("INVALID_JSON");

const parseJson = (text: string): unknown => {
  if (text === "") return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return INVALID_JSON;
  }
};

const optionalString = (value: unknown) => (typeof value === "string" ? value : undefined);

const toProfile = (value: unknown): LiffProfile => {
  if (!isRecord(value) || typeof value["userId"] !== "string") {
    throw new LiffSandboxError("The sandbox returned an invalid profile");
  }
  return {
    userId: value["userId"],
    displayName: optionalString(value["displayName"]) ?? "",
    pictureUrl: optionalString(value["pictureUrl"]),
    statusMessage: optionalString(value["statusMessage"]),
  };
};

const toUsers = (value: unknown): ReadonlyArray<SandboxUser> => {
  const users = isRecord(value) ? value["users"] : undefined;
  if (!Array.isArray(users)) {
    throw new LiffSandboxError("The sandbox returned an invalid user list");
  }
  const usable = users.filter(isRecord).filter(hasAccessToken);
  if (users.length > 0 && usable.length === 0) {
    throw new LiffSandboxError(NO_ACCESS_TOKEN);
  }
  return usable.map((user) => ({
    userId: String(user["userId"]),
    displayName: String(user["displayName"]),
    pictureUrl: optionalString(user["pictureUrl"]) ?? null,
    statusMessage: optionalString(user["statusMessage"]) ?? null,
    accessToken: user.accessToken,
    channelId: optionalString(user["channelId"]) ?? null,
    loginChannelId: optionalString(user["loginChannelId"]) ?? null,
  }));
};

/** Local, CI and QA: LIFF calls go to a line-sandbox server as a virtual user. */
export const createSandboxClient = (
  options: LiffAdapterOptions & { readonly sandboxUrl: string },
) => {
  const env: LiffEnvironment = { ...defaultEnvironment(), ...options.environment };
  const baseUrl = options.sandboxUrl.replace(/\/+$/, "");
  // An unset variable in a .env file arrives as "".
  const loginChannelId = options.loginChannelId === "" ? undefined : options.loginChannelId;
  let token: string | null = null;
  let profile: LiffProfile | null = null;
  let clientId: string | null = null;
  let issuedAt = 0;

  const request = async (path: string, init: RequestInit = {}): Promise<unknown> => {
    const response = await env.fetch(`${baseUrl}${path}`, init);
    const body = parseJson(await response.text());
    if (body === INVALID_JSON) {
      throw new LiffSandboxError(
        `line-sandbox answered HTTP ${response.status} with a non-JSON body`,
        response.status,
      );
    }
    if (!response.ok) {
      const detail = isRecord(body)
        ? (optionalString(body["message"]) ?? optionalString(body["error_description"]))
        : undefined;
      throw new LiffSandboxError(
        detail ?? `line-sandbox answered HTTP ${response.status}`,
        response.status,
      );
    }
    return body;
  };

  const forget = () => {
    token = null;
    profile = null;
    clientId = null;
  };

  const clear = () => {
    forget();
    env.storage?.removeItem(TOKEN_KEY);
    env.storage?.removeItem(USER_ID_KEY);
  };

  const fetchProfile = async (accessToken: string) =>
    toProfile(
      await request("/v2/profile", { headers: { authorization: `Bearer ${accessToken}` } }),
    );

  /** Verifies the token with the sandbox's LINE Login endpoints, then keeps it for the session. */
  const activate = async (accessToken: string) => {
    try {
      const verified = await request(
        `/oauth2/v2.1/verify?access_token=${encodeURIComponent(accessToken)}`,
      );
      clientId = isRecord(verified) ? (optionalString(verified["client_id"]) ?? null) : null;
      profile = await fetchProfile(accessToken);
    } catch (error) {
      // Only a rejected token is dropped; an unreachable or failing sandbox keeps it for a retry.
      if (error instanceof LiffSandboxError && (error.status === 400 || error.status === 401)) {
        clear();
        throw new LiffSandboxError("The sandbox access token is invalid or expired", error.status);
      }
      forget();
      throw error;
    }
    // Outside the try block, whose catch would keep the stored token. LIFF apps on one origin
    // share sessionStorage, so the token may come from another app's login channel.
    if (loginChannelId !== undefined && clientId !== loginChannelId) {
      const issuer = clientId;
      clear();
      throw new LiffSandboxError(
        `The sandbox access token was issued by LINE Login channel ${issuer}, but the adapter is configured for ${loginChannelId}. Reload to sign in again.`,
      );
    }
    token = accessToken;
    issuedAt = Math.floor(Date.now() / 1000);
    env.storage?.setItem(TOKEN_KEY, accessToken);
    env.storage?.setItem(USER_ID_KEY, profile.userId);
  };

  /** A `sandbox_token` in the URL wins over the session; the URL is cleaned by default. */
  const tokenFromUrlOrSession = () => {
    const url = new URL(env.location.href);
    const fromUrl = url.searchParams.get(TOKEN_PARAM);
    if (fromUrl !== null && fromUrl !== "") {
      env.storage?.setItem(TOKEN_KEY, fromUrl);
      const userId = url.searchParams.get(USER_ID_PARAM);
      if (userId !== null) {
        env.storage?.setItem(USER_ID_KEY, userId);
      }
      if (options.cleanUrl !== false) {
        url.searchParams.delete(TOKEN_PARAM);
        url.searchParams.delete(USER_ID_PARAM);
        env.replaceUrl(url.toString());
      }
      return fromUrl;
    }
    return env.storage?.getItem(TOKEN_KEY) ?? null;
  };

  const selectUser = async () => {
    const users = toUsers(
      await request(usersPath({ channelId: options.channelId, loginChannelId })),
    );
    if (options.onSelectUser !== undefined) {
      return options.onSelectUser(users);
    }
    // Signing in again keeps the user, as a LINE session does.
    const current = users.find((user) => user.userId === profile?.userId);
    if (current !== undefined) return current;
    return options.defaultUserId === undefined
      ? users[0]
      : users.find((user) => user.userId === options.defaultUserId);
  };

  const requireToken = () => {
    if (token === null) {
      throw new LiffSandboxError("The LIFF client is not logged in", 401);
    }
    return token;
  };

  const signIn = async () => {
    const user = await selectUser();
    if (user === undefined) {
      throw new LiffSandboxError("No sandbox user was selected to log in as");
    }
    await activate(user.accessToken);
    return user;
  };

  /**
   * Like `@line/liff`, always leaves the page, even when signed in: apps rely on the next page
   * load to continue. The token goes in the URL, as storage is per origin and can be blocked.
   */
  const login = async (loginOptions?: LiffLoginOptions) => {
    const url = new URL(loginOptions?.redirectUri || env.location.href, env.location.href);
    const user = await signIn();
    url.searchParams.set(TOKEN_PARAM, user.accessToken);
    url.searchParams.set(USER_ID_PARAM, user.userId);
    env.navigate(url.toString());
  };

  const client: LiffClient = {
    mode: "sandbox",
    init: async () => {
      const existing = tokenFromUrlOrSession();
      if (existing !== null) {
        await activate(existing);
      } else if (options.withLoginOnExternalBrowser === true) {
        await signIn();
      }
    },
    isLoggedIn: () => token !== null,
    login,
    logout: clear,
    getAccessToken: () => token,
    // The sandbox issues no signed ID tokens; verify the access token server-side instead.
    getIDToken: () => null,
    getDecodedIDToken: (): LiffDecodedIdToken | null =>
      profile === null
        ? null
        : {
            iss: baseUrl,
            sub: profile.userId,
            aud: clientId ?? undefined,
            iat: issuedAt,
            exp: issuedAt + 3600,
            name: profile.displayName,
            picture: profile.pictureUrl,
          },
    getProfile: async () => fetchProfile(requireToken()),
    isInClient: () => options.inClient ?? false,
    getOS: () => "web",
    getLanguage: () => env.language ?? "ja",
    getVersion: () => "2.0.0-sandbox",
    closeWindow: () => env.close(),
    openWindow: (params) => env.open(params.url, params.external === true ? "_blank" : "_self"),
    sendMessages: async (messages) => {
      requireToken();
      if (options.channelId === undefined || profile === null) {
        throw new LiffSandboxError("sendMessages needs the adapter's channelId in sandbox mode");
      }
      const userId = profile.userId;
      for (const message of messages) {
        if (message.type !== "text" || message.text === undefined) {
          throw new LiffSandboxError("sendMessages supports only text messages in sandbox mode");
        }
        await request("/_sandbox/events", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            channelId: options.channelId,
            userId,
            type: "text",
            text: message.text,
          }),
        });
      }
    },
    getContext: (): LiffContext | null =>
      profile === null
        ? null
        : {
            type: options.inClient === true ? "utou" : "external",
            liffId: options.liffId,
            viewType: "full",
            userId: profile.userId,
            endpointUrl: env.location.href,
          },
  };
  return client;
};
