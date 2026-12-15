import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { startSandbox, type RunningSandbox } from "../../server/src/start.ts";
import {
  createLiffAdapter,
  LiffSandboxError,
  TOKEN_KEY,
  USER_ID_KEY,
  type LiffEnvironment,
  type LiveLiff,
  type SessionStore,
} from "../src/index.ts";
import { defaultEnvironment } from "../src/sandbox.ts";

const memoryStorage = (): SessionStore & { readonly items: Map<string, string> } => {
  const items = new Map<string, string>();
  return {
    items,
    getItem: (key) => items.get(key) ?? null,
    setItem: (key, value) => void items.set(key, value),
    removeItem: (key) => void items.delete(key),
  };
};

const browser = (href: string) => {
  const storage = memoryStorage();
  const replaced: Array<string> = [];
  const navigated: Array<string> = [];
  const opened: Array<[string, string]> = [];
  const environment: Partial<LiffEnvironment> = {
    location: { href },
    storage,
    replaceUrl: (url) => void replaced.push(url),
    navigate: (url) => void navigated.push(url),
    open: (url, target) => void opened.push([url, target]),
    language: "en-US",
  };
  return { environment, storage, replaced, navigated, opened };
};

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("live mode", () => {
  it("delegates every call to the injected @line/liff SDK", async () => {
    // Real browser globals, spied: live mode must not fetch, store, or rewrite anything.
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const storageCalls: Array<string> = [];
    vi.stubGlobal("sessionStorage", {
      getItem: (key: string) => {
        storageCalls.push(`get ${key}`);
        return null;
      },
      setItem: (key: string) => void storageCalls.push(`set ${key}`),
      removeItem: (key: string) => void storageCalls.push(`remove ${key}`),
    });
    const replaceState = vi.fn();
    vi.stubGlobal("history", { state: null, replaceState });
    vi.stubGlobal("location", {
      href: "https://shop.example/liff?sandbox_token=leaked&sandbox_user_id=U1",
    });
    const calls: Array<string> = [];
    const record =
      <A extends Array<unknown>, R>(name: string, result: R) =>
      (...args: A): R => {
        calls.push(`${name}${args.length > 0 ? ` ${JSON.stringify(args)}` : ""}`);
        return result;
      };
    const liveLiff: LiveLiff = {
      init: record("init", Promise.resolve()),
      isLoggedIn: record("isLoggedIn", true),
      login: record("login", undefined),
      logout: record("logout", undefined),
      getAccessToken: record("getAccessToken", "live-token"),
      getIDToken: record("getIDToken", "id-token"),
      getDecodedIDToken: record("getDecodedIDToken", { sub: "U1" }),
      getProfile: record("getProfile", Promise.resolve({ userId: "U1", displayName: "Live" })),
      isInClient: record("isInClient", true),
      getOS: record("getOS", "ios"),
      getLanguage: record("getLanguage", "ja"),
      getVersion: record("getVersion", "2.25.0"),
      closeWindow: record("closeWindow", undefined),
      openWindow: record("openWindow", undefined),
      sendMessages: record("sendMessages", Promise.resolve()),
      getContext: record("getContext", { type: "utou", liffId: "live-liff" }),
    };
    const client = createLiffAdapter({
      liffId: "live-liff",
      sandboxUrl: "",
      loginChannelId: "1234567890",
      liveLiff,
    });

    expect(client.mode).toBe("live");
    expect(() => client.isLoggedIn()).toThrow(/init/);
    await client.init();
    expect(client.isLoggedIn()).toBe(true);
    await client.login({ redirectUri: "https://example.com" });
    expect(client.getAccessToken()).toBe("live-token");
    expect(client.getIDToken()).toBe("id-token");
    expect(client.getDecodedIDToken()).toEqual({ sub: "U1" });
    expect(await client.getProfile()).toEqual({ userId: "U1", displayName: "Live" });
    expect(client.isInClient()).toBe(true);
    expect(client.getOS()).toBe("ios");
    expect(client.getLanguage()).toBe("ja");
    expect(client.getVersion()).toBe("2.25.0");
    client.openWindow({ url: "https://example.com", external: true });
    await client.sendMessages([{ type: "text", text: "hi" }]);
    expect(client.getContext()).toEqual({ type: "utou", liffId: "live-liff" });
    client.closeWindow();
    client.logout();

    expect(calls).toEqual([
      'init [{"liffId":"live-liff"}]',
      "isLoggedIn",
      'login [{"redirectUri":"https://example.com"}]',
      "getAccessToken",
      "getIDToken",
      "getDecodedIDToken",
      "getProfile",
      "isInClient",
      "getOS",
      "getLanguage",
      "getVersion",
      'openWindow [{"url":"https://example.com","external":true}]',
      'sendMessages [[{"type":"text","text":"hi"}]]',
      "getContext",
      "closeWindow",
      "logout",
    ]);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(storageCalls).toEqual([]);
    expect(replaceState).not.toHaveBeenCalled();
  });

  it("keeps the client uninitialized when @line/liff init fails", async () => {
    const client = createLiffAdapter({
      liffId: "broken",
      liveLiff: {
        init: async () => {
          throw new Error("LIFF init failed");
        },
        isLoggedIn: () => true,
      } as Pick<LiveLiff, "init" | "isLoggedIn"> as LiveLiff,
    });
    await expect(client.init()).rejects.toThrow(/LIFF init failed/);
    expect(() => client.isLoggedIn()).toThrow(/init/);
  });

  it("loads the SDK lazily from a loader", async () => {
    let loaded = 0;
    const client = createLiffAdapter({
      liffId: "lazy",
      liveLiff: async () => {
        loaded += 1;
        return {
          init: async () => undefined,
          isLoggedIn: () => false,
        } as Pick<LiveLiff, "init" | "isLoggedIn"> as LiveLiff;
      },
    });
    expect(loaded).toBe(0);
    await client.init();
    expect(loaded).toBe(1);
    expect(client.isLoggedIn()).toBe(false);
  });
});

describe("sandbox mode", () => {
  let sandbox: RunningSandbox;
  let channel: { channelId: string; loginChannelId: string };
  let alice: { userId: string; accessToken: string };
  let bob: { userId: string; accessToken: string };

  const post = async (path: string, body: unknown) => {
    const response = await fetch(`${sandbox.url}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    return (await response.json()) as Record<string, string>;
  };

  beforeAll(async () => {
    sandbox = await startSandbox();
  });
  afterAll(async () => {
    await sandbox.close();
  });
  beforeEach(async () => {
    await post("/_sandbox/reset", {});
    const created = await post("/_sandbox/channels", { name: "LIFF Bot" });
    channel = {
      channelId: created["channelId"] ?? "",
      loginChannelId: created["loginChannelId"] ?? "",
    };
    const a = await post("/_sandbox/users", { channelId: channel.channelId, displayName: "Alice" });
    const b = await post("/_sandbox/users", { channelId: channel.channelId, displayName: "Bob" });
    alice = { userId: a["userId"] ?? "", accessToken: a["accessToken"] ?? "" };
    bob = { userId: b["userId"] ?? "", accessToken: b["accessToken"] ?? "" };
  });

  it("picks up the URL token, persists it and cleans the URL", async () => {
    const page = browser(
      `http://localhost:5173/shop?item=1&sandbox_token=${encodeURIComponent(alice.accessToken)}&sandbox_user_id=${alice.userId}`,
    );
    const client = createLiffAdapter({
      liffId: "sandbox-liff",
      sandboxUrl: `${sandbox.url}/`,
      environment: page.environment,
    });
    expect(client.mode).toBe("sandbox");
    await client.init();

    expect(client.isLoggedIn()).toBe(true);
    expect(client.getAccessToken()).toBe(alice.accessToken);
    expect(page.storage.items.get(TOKEN_KEY)).toBe(alice.accessToken);
    expect(page.storage.items.get(USER_ID_KEY)).toBe(alice.userId);
    expect(page.replaced).toEqual(["http://localhost:5173/shop?item=1"]);
    expect(await client.getProfile()).toEqual({
      userId: alice.userId,
      displayName: "Alice",
      pictureUrl: undefined,
      statusMessage: undefined,
    });
    expect(client.getDecodedIDToken()).toMatchObject({
      sub: alice.userId,
      aud: channel.loginChannelId,
      name: "Alice",
    });
    expect(client.getIDToken()).toBeNull();
    expect(client.getContext()).toMatchObject({
      type: "external",
      liffId: "sandbox-liff",
      userId: alice.userId,
    });
    expect(client.isInClient()).toBe(false);
    expect(client.getOS()).toBe("web");
    expect(client.getLanguage()).toBe("en-US");

    const nextPage = createLiffAdapter({
      liffId: "sandbox-liff",
      sandboxUrl: sandbox.url,
      environment: { ...page.environment, location: { href: "http://localhost:5173/cart" } },
    });
    await nextPage.init();
    expect(nextPage.getAccessToken()).toBe(alice.accessToken);
  });

  it("stays logged out without a token, then logs in as the default or selected user", async () => {
    const page = browser("http://localhost:5173/");
    const byDefault = createLiffAdapter({
      liffId: "l",
      sandboxUrl: sandbox.url,
      channelId: channel.channelId,
      defaultUserId: bob.userId,
      environment: page.environment,
    });
    await byDefault.init();
    expect(byDefault.isLoggedIn()).toBe(false);
    await expect(byDefault.getProfile()).rejects.toBeInstanceOf(LiffSandboxError);
    await byDefault.login();
    expect((await byDefault.getProfile()).displayName).toBe("Bob");

    byDefault.logout();
    expect(byDefault.isLoggedIn()).toBe(false);
    expect(page.storage.items.size).toBe(0);

    const offered: Array<string> = [];
    const picked = createLiffAdapter({
      liffId: "l",
      sandboxUrl: sandbox.url,
      channelId: channel.channelId,
      withLoginOnExternalBrowser: true,
      onSelectUser: (users) => {
        offered.push(...users.map((user) => user.displayName));
        return users.find((user) => user.displayName === "Alice");
      },
      environment: browser("http://localhost:5173/").environment,
    });
    await picked.init();
    expect(offered).toEqual(["Alice", "Bob"]);
    expect(picked.getAccessToken()).toBe(alice.accessToken);

    const nobody = createLiffAdapter({
      liffId: "l",
      sandboxUrl: sandbox.url,
      onSelectUser: () => undefined,
      environment: browser("http://localhost:5173/").environment,
    });
    await nobody.init();
    await expect(nobody.login()).rejects.toThrow(/No sandbox user/);
  });

  it("reloads the page on login, and the next page load is signed in", async () => {
    const page = browser("http://localhost:5173/shop?item=1#top");
    const options = { liffId: "l", sandboxUrl: sandbox.url, environment: page.environment };
    const client = createLiffAdapter(options);
    await client.init();
    await client.login();
    expect(page.navigated).toHaveLength(1);
    const target = new URL(page.navigated[0] ?? "");
    expect(`${target.origin}${target.pathname}${target.hash}`).toBe(
      "http://localhost:5173/shop#top",
    );
    expect(Object.fromEntries(target.searchParams)).toEqual({
      item: "1",
      sandbox_token: alice.accessToken,
      sandbox_user_id: alice.userId,
    });

    // No shared storage: the URL alone signs the next page in.
    const next = browser(target.href);
    const reloaded = createLiffAdapter({ ...options, environment: next.environment });
    await reloaded.init();
    expect(reloaded.isLoggedIn()).toBe(true);
    expect(next.replaced).toEqual(["http://localhost:5173/shop?item=1#top"]);
    expect(next.navigated).toEqual([]);
  });

  it("goes to redirectUri on login, and keeps the user who is already signed in", async () => {
    const page = browser(
      `http://localhost:5173/shop?sandbox_token=${encodeURIComponent(bob.accessToken)}`,
    );
    const client = createLiffAdapter({
      liffId: "l",
      sandboxUrl: sandbox.url,
      defaultUserId: alice.userId,
      environment: page.environment,
    });
    await client.init();
    await client.login({ redirectUri: "http://localhost:5173/login?next=cart" });
    expect(page.navigated).toEqual([
      `http://localhost:5173/login?next=cart&sandbox_token=${bob.accessToken}&sandbox_user_id=${bob.userId}`,
    ]);
    expect(page.storage.items.get(TOKEN_KEY)).toBe(bob.accessToken);
  });

  it("does not leave the page when init signs in or login fails", async () => {
    const page = browser("http://localhost:5173/");
    const options = { liffId: "l", sandboxUrl: sandbox.url, environment: page.environment };
    await createLiffAdapter({ ...options, withLoginOnExternalBrowser: true }).init();
    page.storage.items.clear();
    const nobody = createLiffAdapter({ ...options, onSelectUser: () => undefined });
    await nobody.init();
    await expect(nobody.login()).rejects.toThrow(/No sandbox user/);
    await expect(nobody.login({ redirectUri: "http://[bad" })).rejects.toThrow(TypeError);
    expect(page.navigated).toEqual([]);
    expect(page.storage.items.size).toBe(0);
  });

  it("loads the page even when only the fragment differs", () => {
    const assign = vi.fn();
    const reload = vi.fn();
    vi.stubGlobal("location", { href: "http://localhost/shop?item=1#top", assign, reload });
    const { navigate } = defaultEnvironment();
    navigate("http://localhost/shop?item=2#top");
    navigate("http://localhost/shop?item=1");
    expect(reload).not.toHaveBeenCalled();
    navigate("http://localhost/shop?item=1#top");
    expect(assign).toHaveBeenCalledTimes(3);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("sends text messages as simulated user events", async () => {
    const client = createLiffAdapter({
      liffId: "l",
      sandboxUrl: sandbox.url,
      channelId: channel.channelId,
      environment: browser(
        `http://localhost/?sandbox_token=${encodeURIComponent(alice.accessToken)}`,
      ).environment,
    });
    await client.init();
    await client.sendMessages([{ type: "text", text: "from LIFF" }]);
    await expect(client.sendMessages([{ type: "sticker" }])).rejects.toThrow(/only text/);

    const response = await fetch(
      `${sandbox.url}/_sandbox/messages?userId=${alice.userId}&direction=inbound`,
    );
    const { messages } = (await response.json()) as {
      messages: Array<{ message: { text: string } }>;
    };
    expect(messages.map((m) => m.message.text)).toEqual(["from LIFF"]);

    const withoutChannel = createLiffAdapter({
      liffId: "l",
      sandboxUrl: sandbox.url,
      environment: browser(
        `http://localhost/?sandbox_token=${encodeURIComponent(alice.accessToken)}`,
      ).environment,
    });
    await withoutChannel.init();
    await expect(withoutChannel.sendMessages([{ type: "text", text: "x" }])).rejects.toThrow(
      /channelId/,
    );
  });

  it("rejects an invalid token and clears the session", async () => {
    const page = browser("http://localhost/?sandbox_token=not-a-token");
    const client = createLiffAdapter({
      liffId: "l",
      sandboxUrl: sandbox.url,
      environment: page.environment,
    });
    const failure = client.init();
    await expect(failure).rejects.toBeInstanceOf(LiffSandboxError);
    await expect(failure).rejects.toMatchObject({ status: 400 });
    expect(client.isLoggedIn()).toBe(false);
    expect(page.storage.items.size).toBe(0);
  });

  it("keeps the token when the sandbox fails or answers with a non-JSON error", async () => {
    for (const response of [
      new Response("upstream down", { status: 502 }),
      new Response(JSON.stringify({ message: "boom" }), { status: 500 }),
    ]) {
      const page = browser(
        `http://localhost/?sandbox_token=${encodeURIComponent(alice.accessToken)}`,
      );
      const client = createLiffAdapter({
        liffId: "l",
        sandboxUrl: sandbox.url,
        environment: { ...page.environment, fetch: async () => response },
      });
      const failure = client.init();
      await expect(failure).rejects.toBeInstanceOf(LiffSandboxError);
      await expect(failure).rejects.toMatchObject({ status: response.status });
      await expect(failure).rejects.not.toBeInstanceOf(SyntaxError);
      expect(client.isLoggedIn()).toBe(false);
      expect(page.storage.items.get(TOKEN_KEY)).toBe(alice.accessToken);
    }
    const page = browser(
      `http://localhost/?sandbox_token=${encodeURIComponent(alice.accessToken)}`,
    );
    const unreachable = createLiffAdapter({
      liffId: "l",
      sandboxUrl: sandbox.url,
      environment: {
        ...page.environment,
        fetch: async () => {
          throw new TypeError("fetch failed");
        },
      },
    });
    await expect(unreachable.init()).rejects.toThrow(/fetch failed/);
    expect(page.storage.items.get(TOKEN_KEY)).toBe(alice.accessToken);

    const retried = createLiffAdapter({
      liffId: "l",
      sandboxUrl: sandbox.url,
      environment: { ...page.environment, location: { href: "http://localhost/" } },
    });
    await retried.init();
    expect(retried.getAccessToken()).toBe(alice.accessToken);
  });

  it("works without session storage", async () => {
    const client = createLiffAdapter({
      liffId: "l",
      sandboxUrl: sandbox.url,
      environment: {
        ...browser(`http://localhost/?sandbox_token=${encodeURIComponent(bob.accessToken)}`)
          .environment,
        storage: undefined,
      },
    });
    await client.init();
    expect((await client.getProfile()).displayName).toBe("Bob");
    client.logout();
    expect(client.isLoggedIn()).toBe(false);
  });

  it("refuses non-local page hosts unless allowNonLocalhost is set", async () => {
    for (const href of ["https://shop.example/liff", "http://localhost.evil.example/"]) {
      expect(() =>
        createLiffAdapter({
          liffId: "l",
          sandboxUrl: sandbox.url,
          environment: browser(href).environment,
        }),
      ).toThrow(LiffSandboxError);
    }
    vi.stubGlobal("location", { href: "https://shop.example/liff" });
    expect(() => createLiffAdapter({ liffId: "l", sandboxUrl: sandbox.url })).toThrow(
      /allowNonLocalhost/,
    );

    for (const href of ["http://127.0.0.1:5173/", "http://[::1]:5173/"]) {
      expect(
        createLiffAdapter({
          liffId: "l",
          sandboxUrl: sandbox.url,
          environment: browser(href).environment,
        }).mode,
      ).toBe("sandbox");
    }
    const qa = createLiffAdapter({
      liffId: "l",
      sandboxUrl: sandbox.url,
      allowNonLocalhost: true,
      environment: browser(
        `https://qa.example/liff?sandbox_token=${encodeURIComponent(alice.accessToken)}`,
      ).environment,
    });
    await qa.init();
    expect(qa.getAccessToken()).toBe(alice.accessToken);
  });

  it("opens and closes windows through the environment", async () => {
    let closed = false;
    const page = browser("http://localhost/");
    const client = createLiffAdapter({
      liffId: "l",
      sandboxUrl: sandbox.url,
      inClient: true,
      environment: { ...page.environment, close: () => void (closed = true) },
    });
    expect(() => client.openWindow({ url: "https://example.com" })).toThrow(/init/);
    await client.init();
    client.openWindow({ url: "https://example.com", external: true });
    client.openWindow({ url: "https://example.com/in" });
    client.closeWindow();
    expect(page.opened).toEqual([
      ["https://example.com", "_blank"],
      ["https://example.com/in", "_self"],
    ]);
    expect(closed).toBe(true);
    expect(client.isInClient()).toBe(true);
  });

  describe("with two login channels in one provider", () => {
    const NO_TOKEN =
      "These sandbox users have no token for a single LINE Login channel. Set loginChannelId to your LIFF app's LINE Login channel ID.";
    let bot: { channelId: string };
    let linked: { loginChannelId: string };
    let unlinked: { loginChannelId: string };
    let carol: { userId: string; tokens: Map<string, string> };

    beforeEach(async () => {
      await post("/_sandbox/reset", {});
      const { providerId = "" } = await post("/_sandbox/providers", { name: "Workspace" });
      const { channelId = "" } = await post("/_sandbox/channels", { providerId, name: "Bot" });
      bot = { channelId };
      const first = await post("/_sandbox/login-channels", {
        providerId,
        linkedChannelId: channelId,
      });
      const second = await post("/_sandbox/login-channels", { providerId });
      linked = { loginChannelId: first["loginChannelId"] ?? "" };
      unlinked = { loginChannelId: second["loginChannelId"] ?? "" };
      const response = await fetch(`${sandbox.url}/_sandbox/users`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ providerId, displayName: "Carol" }),
      });
      const user = (await response.json()) as {
        userId: string;
        loginTokens: Array<{ loginChannelId: string; accessToken: string }>;
      };
      carol = {
        userId: user.userId,
        tokens: new Map(user.loginTokens.map((t) => [t.loginChannelId, t.accessToken])),
      };
    });

    /** Records the requests, so a test can tell which users and tokens were asked for. */
    const recordingPage = (href = "http://localhost:5173/") => {
      const page = browser(href);
      const requested: Array<string> = [];
      const environment: Partial<LiffEnvironment> = {
        ...page.environment,
        fetch: (input, init) => {
          requested.push(String(input).slice(sandbox.url.length));
          return fetch(input, init);
        },
      };
      return { ...page, environment, requested };
    };

    it("signs in with the token of loginChannelId", async () => {
      for (const { loginChannelId } of [linked, unlinked]) {
        const page = recordingPage();
        const client = createLiffAdapter({
          liffId: "l",
          sandboxUrl: sandbox.url,
          loginChannelId,
          environment: page.environment,
        });
        await client.init();
        await client.login();
        expect(page.requested[0]).toBe(`/_sandbox/users?loginChannelId=${loginChannelId}`);
        expect(client.getAccessToken()).toBe(carol.tokens.get(loginChannelId));
        expect(client.getDecodedIDToken()).toMatchObject({
          sub: carol.userId,
          aud: loginChannelId,
        });
      }
    });

    it("sends channelId and loginChannelId together, and loginChannelId picks the token", async () => {
      const page = recordingPage();
      const client = createLiffAdapter({
        liffId: "l",
        sandboxUrl: sandbox.url,
        channelId: bot.channelId,
        loginChannelId: unlinked.loginChannelId,
        withLoginOnExternalBrowser: true,
        environment: page.environment,
      });
      await client.init();
      expect(page.requested[0]).toBe(
        `/_sandbox/users?channelId=${bot.channelId}&loginChannelId=${unlinked.loginChannelId}`,
      );
      expect(client.getAccessToken()).toBe(carol.tokens.get(unlinked.loginChannelId));
      await client.sendMessages([{ type: "text", text: "from the unlinked LIFF app" }]);
    });

    it("says to set loginChannelId when no user has a token for one login channel", async () => {
      const page = recordingPage();
      const onSelectUser = vi.fn(() => undefined);
      for (const options of [{}, { defaultUserId: carol.userId }, { onSelectUser }]) {
        const client = createLiffAdapter({
          liffId: "l",
          sandboxUrl: sandbox.url,
          environment: page.environment,
          ...options,
        });
        await client.init();
        const failure = client.login();
        await expect(failure).rejects.toBeInstanceOf(LiffSandboxError);
        await expect(failure).rejects.toThrow(NO_TOKEN);
        expect(client.isLoggedIn()).toBe(false);
      }
      expect(onSelectUser).not.toHaveBeenCalled();
      // No token was tried, least of all the string "null".
      expect(page.requested).toEqual(["/_sandbox/users", "/_sandbox/users", "/_sandbox/users"]);
      expect(page.storage.items.size).toBe(0);
    });

    it("offers only the users that have a token", async () => {
      const { channelId = "" } = await post("/_sandbox/channels", { name: "Other Bot" });
      await post("/_sandbox/users", { channelId, displayName: "Dave" });
      const offered: Array<string> = [];
      const client = createLiffAdapter({
        liffId: "l",
        sandboxUrl: sandbox.url,
        onSelectUser: (users) => {
          offered.push(...users.map((user) => user.displayName));
          return users[0];
        },
        environment: browser("http://localhost:5173/").environment,
      });
      await client.init();
      await client.login();
      expect(offered).toEqual(["Dave"]);
    });

    it("clears and reports a stored token of another login channel", async () => {
      const token = carol.tokens.get(linked.loginChannelId) ?? "";
      const page = browser("http://localhost:5173/");
      page.storage.items.set(TOKEN_KEY, token);
      page.storage.items.set(USER_ID_KEY, carol.userId);
      const client = createLiffAdapter({
        liffId: "l",
        sandboxUrl: sandbox.url,
        loginChannelId: unlinked.loginChannelId,
        environment: page.environment,
      });
      const failure = client.init();
      await expect(failure).rejects.toBeInstanceOf(LiffSandboxError);
      await expect(failure).rejects.toThrow(
        `The sandbox access token was issued by LINE Login channel ${linked.loginChannelId}, but the adapter is configured for ${unlinked.loginChannelId}. Reload to sign in again.`,
      );
      expect(client.isLoggedIn()).toBe(false);
      expect(client.getDecodedIDToken()).toBeNull();
      expect(page.storage.items.size).toBe(0);

      // The reload that the error asks for.
      const reloaded = createLiffAdapter({
        liffId: "l",
        sandboxUrl: sandbox.url,
        loginChannelId: unlinked.loginChannelId,
        withLoginOnExternalBrowser: true,
        environment: page.environment,
      });
      await reloaded.init();
      expect(reloaded.getAccessToken()).toBe(carol.tokens.get(unlinked.loginChannelId));
    });

    it("treats an empty loginChannelId as unset", async () => {
      const token = carol.tokens.get(linked.loginChannelId) ?? "";
      const client = createLiffAdapter({
        liffId: "l",
        sandboxUrl: sandbox.url,
        loginChannelId: "",
        environment: browser(`http://localhost/?sandbox_token=${encodeURIComponent(token)}`)
          .environment,
      });
      await client.init();
      expect(client.getAccessToken()).toBe(token);
    });
  });
});
