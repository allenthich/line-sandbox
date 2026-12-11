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
  const opened: Array<[string, string]> = [];
  const environment: Partial<LiffEnvironment> = {
    location: { href },
    storage,
    replaceUrl: (url) => void replaced.push(url),
    open: (url, target) => void opened.push([url, target]),
    language: "en-US",
  };
  return { environment, storage, replaced, opened };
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
    const client = createLiffAdapter({ liffId: "live-liff", sandboxUrl: "", liveLiff });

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
});
