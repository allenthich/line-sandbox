import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Option } from "effect";
import { afterEach, describe, expect, it } from "vitest";
import { startSandbox, type RunningSandbox } from "../src/start.ts";
import { client, list, record, seed } from "./support.ts";

const running: Array<RunningSandbox> = [];
afterEach(async () => {
  await Promise.all(running.splice(0).map((sandbox) => sandbox.close()));
});

const start = async (settings: Parameters<typeof startSandbox>[0] = {}) => {
  const sandbox = await startSandbox(settings);
  running.push(sandbox);
  return { sandbox, api: client(sandbox.url) };
};

describe("sandbox control API", () => {
  it("serves health and the simulator UI", async () => {
    const { sandbox, api } = await start();
    expect((await api.get("/health")).json).toEqual({ ok: true, status: "ok" });
    const page = await fetch(`${sandbox.url}/`);
    expect(page.status).toBe(200);
    expect(page.headers.get("content-type")).toContain("text/html");
    expect(page.headers.get("content-security-policy")).toContain("default-src 'self'");
    const html = await page.text();
    expect(html).toContain("<title>LINE Sandbox Simulator</title>");
    expect(html).toContain("Unofficial development tool.");
    expect(html).toContain("/_sandbox/events");
    expect(html).toContain("+ New Provider</button>");
  });

  it("creates, lists, updates and deletes channels", async () => {
    const { api } = await start();
    const created = await api.post("/_sandbox/channels", {
      name: "Shop Bot",
      webhookUrl: "http://127.0.0.1:9/webhook",
      liffEndpointUrl: "http://localhost:5173/liff",
    });
    expect(created.status).toBe(201);
    const channel = record(created.json);
    expect(channel["channelId"]).toMatch(/^\d{10}$/);
    expect(channel["botUserId"]).toMatch(/^U[0-9a-f]{32}$/);
    expect(channel["basicId"]).toMatch(/^@/);
    expect(channel["channelSecret"]).toMatch(/^sb_secret_[0-9a-f]{32}$/);
    expect(channel["webhookActive"]).toBe(true);
    expect(channel["liffId"]).toMatch(new RegExp(`^${String(channel["loginChannelId"])}-`));
    expect(list(channel["liffApps"])[0]).toMatchObject({
      liffId: channel["liffId"],
      view: { type: "full", url: "http://localhost:5173/liff" },
    });

    const listed = record((await api.get("/_sandbox/channels")).json);
    expect(list(listed["channels"]).map((c) => c["channelId"])).toEqual([channel["channelId"]]);

    const patched = await api.patch(`/_sandbox/channels/${String(channel["channelId"])}`, {
      name: "Renamed",
      webhookUrl: null,
      webhookActive: false,
    });
    expect(patched.json).toMatchObject({ name: "Renamed", webhookUrl: null, webhookActive: false });
    expect(
      (await api.get(`/_sandbox/channels/${String(channel["channelId"])}`)).json,
    ).toMatchObject({ name: "Renamed" });

    expect(
      (await api.patch(`/_sandbox/channels/${String(channel["channelId"])}`, { webhookUrl: "x" }))
        .status,
    ).toBe(400);
    expect((await api.delete(`/_sandbox/channels/${String(channel["channelId"])}`)).status).toBe(
      200,
    );
    expect((await api.get(`/_sandbox/channels/${String(channel["channelId"])}`)).status).toBe(404);
  });

  it("seeds explicit credentials and rejects duplicates", async () => {
    const { api } = await start();
    const seeded = {
      channelId: "1234567890",
      channelSecret: "secret",
      channelAccessToken: "token",
      loginChannelId: "2000000000",
      loginChannelAccessToken: "login-token",
      botUserId: `U${"a".repeat(32)}`,
      basicId: "@seeded",
    };
    expect((await api.post("/_sandbox/channels", seeded)).json).toMatchObject(seeded);
    expect((await api.post("/_sandbox/channels", seeded)).status).toBe(409);
    expect((await api.get("/v2/bot/info", "token")).json).toMatchObject({
      userId: seeded.botUserId,
      basicId: "@seeded",
    });
  });

  it("seeds a LIFF app under a fixed ID that the LIFF API and channel JSON resolve", async () => {
    const { api } = await start();
    const created = await api.post("/_sandbox/channels", {
      loginChannelId: "2000000000",
      loginChannelAccessToken: "login-token",
      liffEndpointUrl: "http://localhost:5173/liff",
      liffId: "1111111111-Fixed01",
    });
    expect(created.status).toBe(201);
    const channel = record(created.json);
    expect(channel["liffId"]).toBe("1111111111-Fixed01");
    expect(list(channel["liffApps"])).toEqual([
      {
        liffId: "1111111111-Fixed01",
        view: { type: "full", url: "http://localhost:5173/liff" },
        description: channel["name"],
        liffUrl: "https://liff.line.me/1111111111-Fixed01",
      },
    ]);
    expect(
      list(record((await api.get("/_sandbox/channels")).json)["channels"])[0]?.["liffApps"],
    ).toEqual(channel["liffApps"]);

    const updated = await api.put(
      "/liff/v1/apps/1111111111-Fixed01",
      { view: { url: "http://localhost:5173/v2" } },
      "login-token",
    );
    expect(updated.status).toBe(200);
    expect(list(record((await api.get("/liff/v1/apps", "login-token")).json)["apps"])).toEqual([
      {
        liffId: "1111111111-Fixed01",
        view: { type: "full", url: "http://localhost:5173/v2" },
        description: channel["name"],
      },
    ]);

    // The emulated LINE route still generates IDs; only the control API takes one.
    const generated = record(
      (
        await api.post(
          "/liff/v1/apps",
          { view: { type: "full", url: "http://localhost:5173/other" } },
          "login-token",
        )
      ).json,
    );
    expect(generated["liffId"]).toMatch(/^2000000000-[a-z0-9]{8}$/);
    expect((await api.delete("/liff/v1/apps/1111111111-Fixed01", "login-token")).status).toBe(200);
  });

  it("rejects an unusable or duplicate fixed LIFF ID without creating the channel", async () => {
    const { api } = await start();
    const liffEndpointUrl = "http://localhost:5173/liff";

    const orphan = await api.post("/_sandbox/channels", { liffId: "1111111111-Fixed01" });
    expect(orphan.status).toBe(400);
    expect(orphan.json).toEqual({ message: "liffId requires liffEndpointUrl" });

    for (const liffId of ["", " ", "a b", "a/b", "a?b", "a#b", "a%2Fb", ".", ".."]) {
      const invalid = await api.post("/_sandbox/channels", { liffEndpointUrl, liffId });
      expect(invalid.status).toBe(400);
      expect(record(invalid.json)["message"]).toMatch(/^liffId must /);
    }

    const first = await api.post("/_sandbox/channels", { liffEndpointUrl, liffId: "id-1" });
    expect(first.status).toBe(201);
    const duplicate = await api.post("/_sandbox/channels", {
      channelId: "1234567890",
      liffEndpointUrl,
      liffId: "id-1",
    });
    expect(duplicate.status).toBe(409);
    expect(duplicate.json).toEqual({ message: "LIFF app already exists" });
    expect((await api.get("/_sandbox/channels/1234567890")).status).toBe(404);
    expect(
      list(record((await api.get("/_sandbox/channels")).json)["channels"]).map(
        (c) => c["channelId"],
      ),
    ).toEqual([record(first.json)["channelId"]]);
  });

  it("accepts only http(s) webhook and LIFF endpoint URLs", async () => {
    const { api } = await start();
    for (const body of [
      { webhookUrl: "javascript:alert(1)" },
      { webhookUrl: "file:///etc/passwd" },
      { liffEndpointUrl: "data:text/html,hi" },
      { liffEndpointUrl: "" },
    ]) {
      expect((await api.post("/_sandbox/channels", body)).status).toBe(400);
    }
    expect(record((await api.get("/_sandbox/channels")).json)["channels"]).toEqual([]);
  });

  it("answers unknown routes with a JSON 404", async () => {
    const { api } = await start();
    const missing = await api.get("/v2/bot/nope");
    expect(missing.status).toBe(404);
    expect(missing.json).toEqual({ message: "Not found" });
  });

  it("creates users bound by channel or login channel and filters them", async () => {
    const { api } = await start();
    const a = record((await api.post("/_sandbox/channels", {})).json);
    const b = record((await api.post("/_sandbox/channels", {})).json);
    const alice = record(
      (await api.post("/_sandbox/users", { channelId: a["channelId"], displayName: "Alice" })).json,
    );
    const bob = record(
      (
        await api.post("/_sandbox/users", {
          loginChannelId: b["loginChannelId"],
          displayName: "Bob",
          statusMessage: "hi",
        })
      ).json,
    );
    expect(alice["userId"]).toMatch(/^U[0-9a-f]{32}$/);
    expect(alice["loginChannelId"]).toBe(a["loginChannelId"]);
    expect(bob["channelId"]).toBe(b["channelId"]);

    const byChannel = record(
      (await api.get(`/_sandbox/users?channelId=${String(a["channelId"])}`)).json,
    );
    expect(list(byChannel["users"]).map((u) => u["displayName"])).toEqual(["Alice"]);
    const byLogin = record(
      (await api.get(`/_sandbox/users?loginChannelId=${String(b["loginChannelId"])}`)).json,
    );
    expect(list(byLogin["users"]).map((u) => u["displayName"])).toEqual(["Bob"]);

    expect(
      (
        await api.post("/_sandbox/users", {
          channelId: a["channelId"],
          loginChannelId: b["loginChannelId"],
        })
      ).status,
    ).toBe(400);
    expect((await api.post("/_sandbox/users", { userId: "not-a-user-id" })).status).toBe(400);
    expect((await api.delete(`/_sandbox/users/${String(alice["userId"])}`)).status).toBe(200);
    expect((await api.delete(`/_sandbox/users/${String(alice["userId"])}`)).status).toBe(404);
  });

  it("tells a bot the user blocked from one they never added, also after a restart", async () => {
    const dir = await mkdtemp(join(tmpdir(), "line-sandbox-"));
    try {
      for (const dbPath of [":memory:", join(dir, "sandbox.db")]) {
        let { api } = await start({ dbPath });
        const create = async (path: string, body: Record<string, unknown>) =>
          record((await api.post(`/_sandbox/${path}`, body)).json);
        const { providerId } = await create("providers", {});
        const { channelId } = await create("channels", { providerId });
        const { channelId: neverAdded } = await create("channels", { providerId });
        const user = await create("users", { providerId });
        const { userId } = user;
        const states = async () => {
          const one = record((await api.get(`/_sandbox/users/${String(userId)}`)).json);
          const [listed] = list(record((await api.get("/_sandbox/users")).json)["users"]);
          expect(listed).toEqual(one);
          return [one["followedChannelIds"], one["blockedChannelIds"]];
        };
        const send = (type: string) => api.post("/_sandbox/events", { channelId, userId, type });

        expect(user).toMatchObject({ followedChannelIds: [], blockedChannelIds: [] });
        await send("follow");
        expect(await states()).toEqual([[channelId], []]);
        await send("unfollow");
        expect(await states()).toEqual([[], [channelId]]);
        expect((await states()).flat()).not.toContain(neverAdded);

        if (dbPath !== ":memory:") {
          await running.pop()?.close();
          ({ api } = await start({ dbPath }));
          expect(await states()).toEqual([[], [channelId]]);
        }
        await send("follow");
        expect(await states()).toEqual([[channelId], []]);
        await running.pop()?.close();
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("answers CORS for allowed origins on browser-facing paths only", async () => {
    const { sandbox } = await start();
    const preflight = (path: string, origin: string) =>
      fetch(`${sandbox.url}${path}`, {
        method: "OPTIONS",
        headers: { origin, "access-control-request-method": "POST" },
      });
    for (const origin of ["http://localhost:5173", "http://127.0.0.1:3000", "http://[::1]:8080"]) {
      const allowed = await preflight("/_sandbox/users", origin);
      expect(allowed.status).toBe(204);
      expect(allowed.headers.get("access-control-allow-origin")).toBe(origin);
      expect(allowed.headers.get("access-control-allow-headers")).toContain("content-type");
      expect(allowed.headers.get("vary")).toContain("Origin");
    }
    for (const origin of ["https://evil.example", "http://localhost.evil.example:5173"]) {
      const denied = await preflight("/_sandbox/users", origin);
      expect(denied.headers.get("access-control-allow-origin")).toBeNull();
      expect(denied.headers.get("access-control-allow-methods")).toBeNull();
    }

    const profile = await fetch(`${sandbox.url}/v2/profile`, {
      headers: { origin: "http://localhost:5173" },
    });
    expect(profile.headers.get("access-control-allow-origin")).toBe("http://localhost:5173");
    for (const path of ["/v2/bot/info", "/liff/v1/apps"]) {
      const serverOnly = await preflight(path, "http://localhost:5173");
      expect(serverOnly.headers.get("access-control-allow-origin")).toBeNull();
    }
  });

  it("reads the CORS allowlist and PUBLIC_URL from settings", async () => {
    const { sandbox } = await start({
      corsAllowedOrigins: ["https://qa.example"],
      publicUrl: Option.some("https://sandbox.example/"),
    });
    const origin = async (value: string) =>
      (await fetch(`${sandbox.url}/_sandbox/users`, { headers: { origin: value } })).headers.get(
        "access-control-allow-origin",
      );
    expect(await origin("https://qa.example")).toBe("https://qa.example");
    expect(await origin("https://sandbox.example")).toBe("https://sandbox.example");
    expect(await origin("http://localhost:5173")).toBeNull();
  });

  it("rejects control-API writes that are not JSON, as cross-origin simple requests are", async () => {
    const seeded = await seed();
    running.push(seeded.sandbox);
    const { sandbox } = seeded;
    const write = (method: string, path: string, headers: Record<string, string>, body?: string) =>
      fetch(`${sandbox.url}${path}`, { method, headers, body: body ?? null });

    const plain = await write(
      "POST",
      "/_sandbox/events",
      { origin: "https://evil.example", "content-type": "text/plain" },
      JSON.stringify({
        channelId: seeded.channel.channelId,
        userId: seeded.user.userId,
        type: "text",
        text: "forged",
      }),
    );
    expect(plain.status).toBe(415);
    expect(await plain.json()).toEqual({ message: "Content-Type must be application/json" });
    expect(
      (await write("POST", "/_sandbox/reset", { origin: "https://evil.example" })).status,
    ).toBe(415);
    expect(
      (
        await write(
          "POST",
          "/_sandbox/channels",
          {
            "content-type": "application/x-www-form-urlencoded",
          },
          "name=x",
        )
      ).status,
    ).toBe(415);
    expect((await write("DELETE", `/_sandbox/users/${seeded.user.userId}`, {})).status).toBe(415);

    const messages = record((await seeded.api.get("/_sandbox/messages")).json)["messages"];
    expect(messages).toEqual([]);
    expect(
      list(record((await seeded.api.get("/_sandbox/channels")).json)["channels"]),
    ).toHaveLength(1);
  });

  it("resets every table", async () => {
    const seeded = await seed();
    running.push(seeded.sandbox);
    const { api } = seeded;
    await api.post("/_sandbox/events", {
      channelId: seeded.channel.channelId,
      userId: seeded.user.userId,
      type: "text",
      text: "hello",
    });
    expect((await api.post("/_sandbox/reset")).status).toBe(200);
    expect(record((await api.get("/_sandbox/channels")).json)["channels"]).toEqual([]);
    expect(record((await api.get("/_sandbox/users")).json)["users"]).toEqual([]);
    expect(record((await api.get("/_sandbox/messages")).json)["messages"]).toEqual([]);
    expect((await api.get("/v2/bot/info", seeded.channel.channelAccessToken)).status).toBe(401);
  });
});
