import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { startSandbox, type RunningSandbox } from "../../server/src/start.ts";
import liff, {
  configureLiff,
  LiffSandboxError,
  resetLiff,
  type LiffEnvironment,
  type LiveLiff,
  type SessionStore,
} from "../src/index.ts";

const memoryStorage = (): SessionStore => {
  const items = new Map<string, string>();
  return {
    getItem: (key) => items.get(key) ?? null,
    setItem: (key, value) => void items.set(key, value),
    removeItem: (key) => void items.delete(key),
  };
};

const browser = (href: string): Partial<LiffEnvironment> => ({
  location: { href },
  storage: memoryStorage(),
  replaceUrl: () => {},
  open: () => {},
  language: "en-US",
});

const stubLiveLiff = (calls: Array<string>, options: { failInit?: boolean } = {}): LiveLiff => ({
  init: async (config) => {
    calls.push(`init:${config.liffId}:${String(config.withLoginOnExternalBrowser)}`);
    if (options.failInit) throw new Error("live init failed");
  },
  isLoggedIn: () => true,
  login: (loginOptions) => void calls.push(`login:${loginOptions?.redirectUri ?? ""}`),
  logout: () => void calls.push("logout"),
  getAccessToken: () => "live-token",
  getIDToken: () => "live-id-token",
  getDecodedIDToken: () => ({ sub: "Ulive" }),
  getProfile: async () => ({ userId: "Ulive", displayName: "Live User" }),
  isInClient: () => true,
  getOS: () => "ios",
  getLanguage: () => "ja",
  getVersion: () => "2.25.0",
  closeWindow: () => void calls.push("close"),
  openWindow: (params) => void calls.push(`open:${params.url}`),
  sendMessages: async (messages) => void calls.push(`send:${messages.length}`),
  getContext: () => ({ type: "utou", liffId: liff.id }),
});

afterEach(() => {
  resetLiff();
});

describe("drop-in default liff export", () => {
  it("forwards to @line/liff in live mode and exposes id and ready", async () => {
    const calls: Array<string> = [];
    configureLiff({ liveLiff: stubLiveLiff(calls) });

    expect(liff.mode).toBe("live");
    expect(liff.id).toBeNull();
    expect(() => liff.isLoggedIn()).toThrow(/init/);

    let readyFired = false;
    const readyPromise = liff.ready.then(() => {
      readyFired = true;
    });
    expect(readyFired).toBe(false);

    await liff.init({ liffId: "store-1-liff", withLoginOnExternalBrowser: true });
    await readyPromise;

    expect(readyFired).toBe(true);
    expect(liff.id).toBe("store-1-liff");
    expect(liff.isLoggedIn()).toBe(true);
    expect(liff.getAccessToken()).toBe("live-token");
    expect(await liff.getProfile()).toEqual({ userId: "Ulive", displayName: "Live User" });

    // Multi-store re-init updates liff.id cleanly.
    await liff.init({ liffId: "store-2-liff" });
    expect(liff.id).toBe("store-2-liff");
    expect(calls).toEqual(["init:store-1-liff:true", "init:store-2-liff:undefined"]);
  });

  it("does not resolve ready or set id when init rejects", async () => {
    const calls: Array<string> = [];
    configureLiff({ liveLiff: stubLiveLiff(calls, { failInit: true }) });

    let readyFired = false;
    void liff.ready.then(() => {
      readyFired = true;
    });

    await expect(liff.init({ liffId: "bad-liff" })).rejects.toThrow("live init failed");
    await Promise.resolve();
    expect(readyFired).toBe(false);
    expect(liff.id).toBeNull();
    expect(() => liff.getAccessToken()).toThrow(/init/);
  });

  describe("sandbox mode against a real line-sandbox server", () => {
    let sandbox: RunningSandbox;
    let channelId: string;
    let liffId: string;
    let userId: string;
    let accessToken: string;

    beforeAll(async () => {
      sandbox = await startSandbox();
    });

    afterAll(async () => {
      await sandbox.close();
    });

    beforeEach(async () => {
      await fetch(`${sandbox.url}/_sandbox/reset`, {
        method: "POST",
        headers: { "content-type": "application/json" },
      });
      const channel = (await (
        await fetch(`${sandbox.url}/_sandbox/channels`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ name: "Drop-in Bot", liffEndpointUrl: "http://localhost:5173" }),
        })
      ).json()) as { channelId: string; liffId: string };
      channelId = channel.channelId;
      liffId = channel.liffId;

      const user = (await (
        await fetch(`${sandbox.url}/_sandbox/users`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ channelId, displayName: "Drop-in User" }),
        })
      ).json()) as { userId: string; accessToken: string };
      userId = user.userId;
      accessToken = user.accessToken;
    });

    it("initializes with liff.init({ liffId }) and verifies profile live", async () => {
      configureLiff({
        sandboxUrl: sandbox.url,
        channelId,
        environment: browser(
          `http://localhost:5173/apply?sandbox_token=${encodeURIComponent(accessToken)}`,
        ),
      });

      expect(liff.mode).toBe("sandbox");
      await liff.init({ liffId });
      await liff.ready;

      expect(liff.id).toBe(liffId);
      expect(liff.isLoggedIn()).toBe(true);
      expect(liff.getAccessToken()).toBe(accessToken);
      expect(await liff.getProfile()).toEqual({ userId, displayName: "Drop-in User" });
      await liff.sendMessages([{ type: "text", text: "hello from drop-in" }]);

      const messages = (await (
        await fetch(`${sandbox.url}/_sandbox/messages?channelId=${channelId}&direction=inbound`)
      ).json()) as { messages: Array<{ message: { text?: string } }> };
      expect(messages.messages.map((m) => m.message.text)).toContain("hello from drop-in");
    });

    it("passes loginChannelId from configureLiff to the adapter", async () => {
      const post = async (path: string, body: unknown) =>
        (
          await fetch(`${sandbox.url}${path}`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body),
          })
        ).json();
      const { providerId } = (await (
        await fetch(`${sandbox.url}/_sandbox/channels/${channelId}`)
      ).json()) as { providerId: string };
      const { loginChannelId } = (await post("/_sandbox/login-channels", { providerId })) as {
        loginChannelId: string;
      };
      configureLiff({
        sandboxUrl: sandbox.url,
        loginChannelId,
        environment: browser("http://localhost:5173/apply"),
      });

      await liff.init({ liffId, withLoginOnExternalBrowser: true });
      expect(liff.getDecodedIDToken()).toMatchObject({ sub: userId, aud: loginChannelId });
      expect(liff.getAccessToken()).not.toBe(accessToken);
    });

    it("refuses sandbox mode on a non-local host without allowNonLocalhost", async () => {
      configureLiff({
        sandboxUrl: sandbox.url,
        environment: browser("https://app.example.com/apply"),
      });

      await expect(liff.init({ liffId })).rejects.toThrow(LiffSandboxError);
      expect(liff.id).toBeNull();
    });
  });
});
