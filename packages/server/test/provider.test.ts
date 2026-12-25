import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Layer, Logger, ManagedRuntime } from "effect";
import { HttpServer } from "effect/http";
import { TestClock } from "effect/testing";
import { afterEach } from "vitest";
import { makeServer } from "../src/app.ts";
import { SandboxSettings } from "../src/config.ts";
import { recordOutbound, requireProfile, resolveRecipient } from "../src/messaging.ts";
import { SandboxStore, type Channel } from "../src/store.ts";
import { client, list, PNG, record, startReceiver, text } from "./support.ts";

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  await Promise.all(cleanups.splice(0).map((cleanup) => cleanup()));
});

type Json = Record<string, unknown>;

/** An in-memory sandbox whose log lines are collected instead of printed. */
const start = async () => {
  const logs: Array<string> = [];
  const runtime = ManagedRuntime.make(
    makeServer({ quiet: true }).pipe(
      Layer.provide(SandboxSettings.make()),
      Layer.provideMerge(
        Logger.layer([
          Logger.make(({ message }) => {
            logs.push(Array.isArray(message) ? message.join(" ") : String(message));
          }),
        ]),
      ),
    ),
  );
  cleanups.push(() => runtime.dispose());
  const address = await runtime.runPromise(
    Effect.map(HttpServer.HttpServer, (server) => server.address),
  );
  if (address._tag === "UnixPathAddress") throw new Error("expected a TCP address");
  const api = client(`http://127.0.0.1:${address.port}`);
  const create = async (path: string, body: Json = {}): Promise<Json> => {
    const response = await api.post(`/_sandbox/${path}`, body);
    expect(response).toMatchObject({ status: 201 });
    return record(response.json);
  };
  const event = async (channel: Json, user: Json, body: Json) =>
    api.post("/_sandbox/events", {
      channelId: channel["channelId"],
      userId: user["userId"],
      ...body,
    });
  const outbound = async (channel: Json, user: Json) =>
    list(
      record(
        (
          await api.get(
            `/_sandbox/messages?direction=outbound&channelId=${text(channel["channelId"])}&userId=${text(user["userId"])}`,
          )
        ).json,
      )["messages"],
    ).map((message) => message["source"]);
  /** Every object in the sandbox, to prove that a failed request created nothing. */
  const everything = async () =>
    Promise.all(
      ["providers", "channels", "login-channels", "users"].map(
        async (path) => (await api.get(`/_sandbox/${path}`)).json,
      ),
    );
  return {
    url: `http://127.0.0.1:${address.port}`,
    api,
    logs,
    create,
    event,
    outbound,
    everything,
  };
};

/** One provider with two bots and two login channels; only the first pair is linked. */
const workspace = async () => {
  const s = await start();
  const provider = await s.create("providers", { name: "Shop" });
  const { providerId } = provider;
  const orders = await s.create("channels", { providerId, name: "Orders" });
  const support = await s.create("channels", { providerId, name: "Support" });
  const linked = await s.create("login-channels", {
    providerId,
    name: "Linked login",
    linkedChannelId: orders["channelId"],
  });
  const unlinked = await s.create("login-channels", { providerId, name: "Other login" });
  return { ...s, providerId: text(providerId), provider, orders, support, linked, unlinked };
};

const messages = [{ type: "text", text: "hi" }];
const UNKNOWN_USER = `U${"0".repeat(32)}`;
const UNAUTHORIZED = {
  message: "Authentication failed due to the following reason: invalid token.",
};
const unknownProvider = (id: string) => ({
  message: `Provider ${id} not found. GET /_sandbox/providers lists them.`,
});

describe("providers", () => {
  it("creates, lists, renames and deletes", async () => {
    const { api, create, everything } = await start();
    const named = await create("providers", { providerId: "prov_shop~1-a", name: "Shop" });
    expect(named).toEqual({
      providerId: "prov_shop~1-a",
      name: "Shop",
      autoCreated: false,
      createdAt: expect.any(Number),
    });
    const unnamed = await create("providers");
    expect(unnamed["providerId"]).toMatch(/^prov_[0-9a-f]{16}$/);
    expect(unnamed["name"]).toBe(`Provider ${text(unnamed["providerId"]).slice(-4)}`);
    expect((await api.get("/_sandbox/providers")).json).toEqual({ providers: [named, unnamed] });

    expect(await api.post("/_sandbox/providers", { providerId: "prov_shop~1-a" })).toMatchObject({
      status: 409,
      json: { message: "Provider already exists" },
    });
    for (const providerId of ["", "a/b", "a b", "a.b"]) {
      const invalid = await api.post("/_sandbox/providers", { providerId });
      expect(invalid.status).toBe(400);
      expect(list(record(invalid.json)["details"])).toHaveLength(1);
    }

    expect(await api.patch("/_sandbox/providers/prov_shop~1-a", { name: "Store" })).toMatchObject({
      status: 200,
      json: { ...named, name: "Store" },
    });
    expect((await api.get("/_sandbox/providers/prov_shop~1-a")).json).toEqual({
      ...named,
      name: "Store",
    });

    const providerId = "prov_shop~1-a";
    const channel = await create("channels", { providerId });
    await create("login-channels", { providerId, linkedChannelId: channel["channelId"] });
    await create("users", { channelId: channel["channelId"] });
    expect(await api.delete("/_sandbox/providers/prov_shop~1-a")).toMatchObject({
      status: 200,
      json: {},
    });
    expect(await everything()).toEqual([
      { providers: [unnamed] },
      { channels: [] },
      { loginChannels: [] },
      { users: [] },
    ]);
  });

  it("answers 404 for an unknown provider on every route and creates nothing", async () => {
    const { api, everything } = await start();
    const providerId = "prov_missing";
    const calls = [
      api.get("/_sandbox/providers/prov_missing"),
      api.patch("/_sandbox/providers/prov_missing", { name: "x" }),
      api.delete("/_sandbox/providers/prov_missing"),
      api.get("/_sandbox/channels?providerId=prov_missing"),
      api.get("/_sandbox/login-channels?providerId=prov_missing"),
      api.get("/_sandbox/users?providerId=prov_missing"),
      api.post("/_sandbox/channels", { providerId }),
      api.post("/_sandbox/login-channels", { providerId }),
      api.post("/_sandbox/users", { providerId }),
    ];
    for (const response of await Promise.all(calls)) {
      expect(response).toMatchObject({ status: 404, json: unknownProvider(providerId) });
    }
    expect(await everything()).toEqual([
      { providers: [] },
      { channels: [] },
      { loginChannels: [] },
      { users: [] },
    ]);
  });

  it("never moves a channel, login channel or user to another provider", async () => {
    const s = await workspace();
    const other = text((await s.create("providers"))["providerId"]);
    const user = await s.create("users", { providerId: s.providerId });
    const channelPath = `/_sandbox/channels/${text(s.orders["channelId"])}`;
    const loginPath = `/_sandbox/login-channels/${text(s.linked["loginChannelId"])}`;

    expect(await s.api.patch(channelPath, { providerId: other, name: "Moved" })).toMatchObject({
      status: 400,
      json: {
        message: `providerId can't be changed: this channel belongs to provider ${s.providerId}. Create a new channel under the other provider.`,
      },
    });
    expect(await s.api.patch(loginPath, { providerId: other, name: "Moved" })).toMatchObject({
      status: 400,
      json: {
        message: `providerId can't be changed: this login channel belongs to provider ${s.providerId}. Create a new login channel under the other provider.`,
      },
    });
    expect((await s.api.patch(`/_sandbox/users/${text(user["userId"])}`, {})).status).toBe(404);

    // GET, edit, PATCH the whole object back.
    for (const path of [channelPath, loginPath]) {
      const before = record((await s.api.get(path)).json);
      const edited = { ...before, name: "Edited" };
      expect(await s.api.patch(path, edited)).toMatchObject({ status: 200, json: edited });
      expect((await s.api.get(path)).json).toEqual(edited);
    }
    expect((await s.api.get(`/_sandbox/providers/${s.providerId}`)).json).toEqual(s.provider);
  });
});

describe("creating channels", () => {
  it("creates a whole workspace without providerId", async () => {
    const { api, create } = await start();
    const channel = await create("channels", {
      name: "Dev Bot",
      liffEndpointUrl: "http://localhost:5173/liff",
    });
    expect(channel).toMatchObject({
      name: "Dev Bot",
      channelSecret: expect.stringMatching(/^sb_secret_[0-9a-f]{32}$/),
      channelAccessToken: expect.stringMatching(/^sb_token_[\w-]{64}$/),
      loginChannelAccessToken: expect.stringMatching(/^sb_login_[\w-]{64}$/),
    });
    const provider = record(
      (await api.get(`/_sandbox/providers/${text(channel["providerId"])}`)).json,
    );
    expect(provider).toMatchObject({ name: "Dev Bot", autoCreated: true });
    const { liffId, ...login } = {
      ...record(
        (await api.get(`/_sandbox/login-channels/${text(channel["loginChannelId"])}`)).json,
      ),
      liffId: channel["liffId"],
    };
    expect(login).toEqual({
      loginChannelId: channel["loginChannelId"],
      providerId: channel["providerId"],
      name: "Dev Bot",
      loginChannelAccessToken: channel["loginChannelAccessToken"],
      linkedChannelId: channel["channelId"],
      liffApps: channel["liffApps"],
      createdAt: channel["createdAt"],
    });
    expect(list(channel["liffApps"])).toEqual([
      {
        liffId,
        view: { type: "full", url: "http://localhost:5173/liff" },
        description: "Dev Bot",
        liffUrl: `https://liff.line.me/${text(liffId)}`,
      },
    ]);

    // Renaming the channel renames neither the provider nor the login channel.
    await api.patch(`/_sandbox/channels/${text(channel["channelId"])}`, { name: "Renamed" });
    expect((await api.get(`/_sandbox/providers/${text(channel["providerId"])}`)).json).toEqual(
      provider,
    );
    expect(
      record((await api.get(`/_sandbox/login-channels/${text(channel["loginChannelId"])}`)).json)[
        "name"
      ],
    ).toBe("Dev Bot");

    const user = await create("users", { channelId: channel["channelId"], displayName: "Alice" });
    expect(user).toEqual({
      userId: expect.stringMatching(/^U[0-9a-f]{32}$/),
      providerId: channel["providerId"],
      displayName: "Alice",
      pictureUrl: null,
      statusMessage: null,
      language: "ja",
      accessToken: expect.stringMatching(/^sb_utok_[\w-]{64}$/),
      channelId: channel["channelId"],
      loginChannelId: channel["loginChannelId"],
      followedChannelIds: [channel["channelId"]],
      blockedChannelIds: [],
      loginTokens: [
        { loginChannelId: channel["loginChannelId"], accessToken: user["accessToken"] },
      ],
      createdAt: expect.any(Number),
    });
  });

  it("creates only a Messaging API channel with providerId", async () => {
    const { api, create, everything } = await start();
    const { providerId } = await create("providers");
    const channel = await create("channels", { providerId, webhookUrl: "http://localhost:3000" });
    expect(channel).toMatchObject({
      providerId,
      loginChannelId: null,
      loginChannelAccessToken: null,
      liffId: null,
      liffApps: [],
    });
    expect((await api.get("/_sandbox/login-channels")).json).toEqual({ loginChannels: [] });

    // Another workspace's LIFF apps must not show up on a channel without a login channel.
    await create("channels", { liffEndpointUrl: "http://localhost:5173" });
    expect((await api.get(`/_sandbox/channels?providerId=${text(providerId)}`)).json).toMatchObject(
      { channels: [{ channelId: channel["channelId"], liffApps: [] }] },
    );

    const before = await everything();
    for (const [field, value] of [
      ["loginChannelId", "2000000000"],
      ["loginChannelAccessToken", "login-token"],
      ["liffEndpointUrl", "http://localhost:5173"],
    ] as const) {
      // Reported before the provider is looked up.
      for (const id of [providerId, "prov_missing"]) {
        const response = await api.post("/_sandbox/channels", { providerId: id, [field]: value });
        expect(response).toMatchObject({
          status: 400,
          json: {
            message: `${field} can't be combined with providerId: it creates only a Messaging API channel. Create the LINE Login channel with POST /_sandbox/login-channels.`,
          },
        });
      }
    }
    expect(await everything()).toEqual(before);
  });

  it("creates nothing, not even a provider, when a seeded value is taken", async () => {
    const { api, create, everything } = await start();
    const liffEndpointUrl = "http://localhost:5173";
    const first = await create("channels", { liffEndpointUrl, liffId: "taken" });
    const { providerId } = first;
    await create("users", { providerId });
    const before = await everything();

    const cases: ReadonlyArray<readonly [string, Json, string]> = [
      ["channels", { channelId: first["channelId"] }, "Channel already exists"],
      ["channels", { channelAccessToken: first["channelAccessToken"] }, "Channel already exists"],
      ["channels", { loginChannelId: first["loginChannelId"] }, "Login channel already exists"],
      [
        "channels",
        { loginChannelAccessToken: first["loginChannelAccessToken"] },
        "Login channel already exists",
      ],
      ["channels", { liffEndpointUrl, liffId: "taken" }, "LIFF app already exists"],
      [
        "login-channels",
        { providerId, loginChannelId: first["loginChannelId"] },
        "Login channel already exists",
      ],
      [
        "login-channels",
        { providerId, loginChannelAccessToken: first["loginChannelAccessToken"] },
        "Login channel already exists",
      ],
      [
        "login-channels",
        { providerId, liffEndpointUrl, liffId: "taken" },
        "LIFF app already exists",
      ],
    ];
    for (const [path, body, message] of cases) {
      const response = await api.post(`/_sandbox/${path}`, body);
      expect(response).toMatchObject({ status: 409, json: { message } });
    }
    expect(await everything()).toEqual(before);
  });
});

describe("login channels", () => {
  it("creates, filters, updates and deletes", async () => {
    const { api, create } = await start();
    const { providerId } = await create("providers");
    const login = await create("login-channels", { providerId });
    expect(login).toEqual({
      loginChannelId: expect.stringMatching(/^\d{10}$/),
      providerId,
      name: `Sandbox Login ${text(login["loginChannelId"]).slice(-4)}`,
      loginChannelAccessToken: expect.stringMatching(/^sb_login_/),
      linkedChannelId: null,
      liffApps: [],
      liffId: null,
      createdAt: expect.any(Number),
    });
    const withLiff = await create("login-channels", {
      providerId,
      name: "Shop login",
      loginChannelId: "2000000000",
      loginChannelAccessToken: "login-token",
      linkedChannelId: null,
      liffEndpointUrl: "http://localhost:5173",
      liffId: "fixed",
    });
    expect(withLiff).toMatchObject({
      loginChannelId: "2000000000",
      loginChannelAccessToken: "login-token",
      liffId: "fixed",
      liffApps: [
        {
          liffId: "fixed",
          view: { type: "full", url: "http://localhost:5173" },
          description: "Shop login",
          liffUrl: "https://liff.line.me/fixed",
        },
      ],
    });
    await create("channels");
    expect(
      list(
        record((await api.get(`/_sandbox/login-channels?providerId=${text(providerId)}`)).json)[
          "loginChannels"
        ],
      ).map((channel) => channel["loginChannelId"]),
    ).toEqual([login["loginChannelId"], "2000000000"]);
    expect(
      list(record((await api.get("/_sandbox/login-channels")).json)["loginChannels"]),
    ).toHaveLength(3);

    const path = "/_sandbox/login-channels/2000000000";
    expect(await api.patch(path, { name: "Renamed" })).toMatchObject({
      status: 200,
      json: { name: "Renamed", linkedChannelId: null },
    });
    expect((await api.delete(path)).json).toEqual({});
    for (const missing of [
      await api.get(path),
      await api.patch(path, {}),
      await api.delete(path),
    ]) {
      expect(missing).toMatchObject({ status: 404, json: { message: "Login channel not found" } });
    }
    expect((await api.get("/liff/v1/apps", "login-token")).status).toBe(401);
  });

  it("validates the request before it looks anything up", async () => {
    const { api } = await start();
    const providerId = "prov_missing";
    const missing = await api.post("/_sandbox/login-channels", { name: "x" });
    expect(missing.status).toBe(400);
    expect(list(record(missing.json)["details"])).toHaveLength(1);
    expect(
      (await api.post("/_sandbox/login-channels", { providerId, liffEndpointUrl: "ftp://x" })).json,
    ).toEqual({ message: "liffEndpointUrl must be an http(s) URL" });
    expect((await api.post("/_sandbox/login-channels", { providerId, liffId: "x" })).json).toEqual({
      message: "liffId requires liffEndpointUrl",
    });
  });

  it("links one login channel to one bot of the same provider", async () => {
    const s = await workspace();
    const foreign = await s.create("channels");
    const linkedPath = `/_sandbox/login-channels/${text(s.linked["loginChannelId"])}`;
    const unlinkedPath = `/_sandbox/login-channels/${text(s.unlinked["loginChannelId"])}`;
    const orders = text(s.orders["channelId"]);

    const rejected = [
      ["missing", 404, "Channel not found"],
      [
        text(foreign["channelId"]),
        400,
        `Channel ${text(foreign["channelId"])} belongs to provider ${text(foreign["providerId"])}, but the login channel belongs to provider ${s.providerId}. Link channels of the same provider.`,
      ],
      [
        orders,
        409,
        `Channel ${orders} is already linked to login channel ${text(s.linked["loginChannelId"])}. Unlink that one first.`,
      ],
    ] as const;
    const before = await s.everything();
    for (const [linkedChannelId, status, message] of rejected) {
      for (const response of [
        await s.api.patch(unlinkedPath, { linkedChannelId }),
        await s.api.post("/_sandbox/login-channels", { providerId: s.providerId, linkedChannelId }),
      ]) {
        expect(response).toMatchObject({ status, json: { message } });
      }
    }
    expect(await s.everything()).toEqual(before);

    // Omitted keeps the link, the same channel is a no-op, and null unlinks.
    for (const patch of [{ name: "Linked login" }, { linkedChannelId: orders }]) {
      expect(await s.api.patch(linkedPath, patch)).toMatchObject({
        status: 200,
        json: { linkedChannelId: orders },
      });
    }
    expect(await s.api.patch(linkedPath, { linkedChannelId: null })).toMatchObject({
      status: 200,
      json: { linkedChannelId: null },
    });
    expect((await s.api.get(`/_sandbox/channels/${orders}`)).json).toMatchObject({
      loginChannelId: null,
      loginChannelAccessToken: null,
    });
    expect((await s.api.patch(unlinkedPath, { linkedChannelId: orders })).status).toBe(200);
    expect((await s.api.get(`/_sandbox/channels/${orders}`)).json).toMatchObject({
      loginChannelId: s.unlinked["loginChannelId"],
      loginChannelAccessToken: s.unlinked["loginChannelAccessToken"],
    });
  });

  it("revokes its users' tokens when deleted, and leaves the bot unlinked", async () => {
    const s = await workspace();
    const user = await s.create("users", { channelId: s.orders["channelId"] });
    await s.api.delete(`/_sandbox/login-channels/${text(s.linked["loginChannelId"])}`);
    expect(
      (await s.api.get(`/_sandbox/channels/${text(s.orders["channelId"])}`)).json,
    ).toMatchObject({ loginChannelId: null });
    expect((await s.api.get(`/_sandbox/users/${text(user["userId"])}`)).json).toMatchObject({
      loginTokens: [{ loginChannelId: s.unlinked["loginChannelId"] }],
    });
    expect(
      (await s.api.get(`/oauth2/v2.1/verify?access_token=${text(user["accessToken"])}`)).status,
    ).toBe(400);
  });
});

describe("users", () => {
  it("resolves the provider and friendship from whichever parent is named", async () => {
    const s = await workspace();
    const { orders, support, linked, unlinked, providerId } = s;
    const cases: ReadonlyArray<readonly [Json, Json]> = [
      [
        { channelId: orders["channelId"] },
        {
          channelId: orders["channelId"],
          loginChannelId: linked["loginChannelId"],
          followedChannelIds: [orders["channelId"]],
        },
      ],
      [
        { channelId: support["channelId"] },
        {
          channelId: support["channelId"],
          loginChannelId: null,
          accessToken: null,
          followedChannelIds: [support["channelId"]],
        },
      ],
      [
        { loginChannelId: linked["loginChannelId"] },
        {
          channelId: orders["channelId"],
          loginChannelId: linked["loginChannelId"],
          followedChannelIds: [orders["channelId"]],
        },
      ],
      [
        { loginChannelId: unlinked["loginChannelId"] },
        {
          channelId: null,
          loginChannelId: unlinked["loginChannelId"],
          followedChannelIds: [],
        },
      ],
      [
        { channelId: support["channelId"], loginChannelId: linked["loginChannelId"], providerId },
        {
          channelId: support["channelId"],
          loginChannelId: linked["loginChannelId"],
          followedChannelIds: [support["channelId"]],
        },
      ],
      [
        { providerId },
        { channelId: null, loginChannelId: null, accessToken: null, followedChannelIds: [] },
      ],
    ];
    for (const [body, expected] of cases) {
      const user = await s.create("users", body);
      expect(user).toMatchObject({ providerId, ...expected });
      const tokens = list(user["loginTokens"]);
      expect(tokens.map((token) => token["loginChannelId"])).toEqual([
        linked["loginChannelId"],
        unlinked["loginChannelId"],
      ]);
      expect(user["accessToken"]).toBe(
        tokens.find((token) => token["loginChannelId"] === user["loginChannelId"])?.[
          "accessToken"
        ] ?? null,
      );
    }
  });

  it("gives a user without a parent its own provider and login channel", async () => {
    const { api, create } = await start();
    const user = await create("users", { accessToken: "seeded" });
    expect(user).toMatchObject({
      accessToken: "seeded",
      channelId: null,
      loginChannelId: expect.stringMatching(/^\d{10}$/),
      followedChannelIds: [],
    });
    expect((await api.get(`/_sandbox/providers/${text(user["providerId"])}`)).json).toMatchObject({
      autoCreated: true,
    });
    expect((await api.get("/oauth2/v2.1/verify?access_token=seeded")).json).toMatchObject({
      client_id: user["loginChannelId"],
    });
    const second = await create("users");
    expect(second["providerId"]).not.toBe(user["providerId"]);
    await api.delete(`/_sandbox/users/${text(user["userId"])}`);
    expect((await api.get(`/_sandbox/providers/${text(user["providerId"])}`)).status).toBe(200);
  });

  it("rejects missing and mismatched parents", async () => {
    const s = await workspace();
    const foreign = await s.create("channels");
    const before = await s.everything();
    const { channelId } = s.orders;
    const cases: ReadonlyArray<readonly [Json, number, string]> = [
      [{ channelId: "missing" }, 404, "Channel not found"],
      [{ loginChannelId: "missing" }, 404, "Login channel not found"],
      [{ channelId, loginChannelId: "missing" }, 404, "Login channel not found"],
      ...[
        { channelId, loginChannelId: foreign["loginChannelId"] },
        { channelId, providerId: foreign["providerId"] },
        { loginChannelId: s.linked["loginChannelId"], providerId: foreign["providerId"] },
      ].map(
        (body) =>
          [
            body,
            400,
            "providerId, channelId, and loginChannelId must belong to the same provider",
          ] as const,
      ),
    ];
    for (const [body, status, message] of cases) {
      expect(await s.api.post("/_sandbox/users", body)).toMatchObject({
        status,
        json: { message },
      });
    }
    expect(await s.everything()).toEqual(before);
  });

  it("places a seeded access token on one login channel or says why it can't", async () => {
    const { api, create, everything } = await start();
    const { providerId } = await create("providers");
    const seed = (body: Json) => api.post("/_sandbox/users", { providerId, ...body });

    expect(await create("users", { providerId })).toMatchObject({
      accessToken: null,
      loginTokens: [],
    });
    expect(await seed({ accessToken: "a" })).toMatchObject({
      status: 400,
      json: {
        message: `accessToken needs a LINE Login channel, and provider ${text(providerId)} has none. Create one with POST /_sandbox/login-channels.`,
      },
    });

    // A new login channel mints a token for the user who was already there.
    const bot = await create("channels", { providerId });
    const only = await create("login-channels", {
      providerId,
      linkedChannelId: bot["channelId"],
    });
    const [existing] = list(record((await api.get("/_sandbox/users")).json)["users"]);
    expect(existing).toMatchObject({
      accessToken: expect.stringMatching(/^sb_utok_/),
      loginChannelId: only["loginChannelId"],
    });
    expect(await seed({ accessToken: "a" })).toMatchObject({
      status: 201,
      json: { accessToken: "a", loginChannelId: only["loginChannelId"] },
    });

    const second = await create("login-channels", { providerId });
    expect(await seed({ accessToken: "b" })).toMatchObject({
      status: 400,
      json: {
        message: `accessToken is ambiguous: provider ${text(providerId)} has 2 LINE Login channels. Pass loginChannelId.`,
      },
    });
    expect(await seed({ accessToken: "b", channelId: bot["channelId"] })).toMatchObject({
      status: 201,
      json: { accessToken: "b", loginChannelId: only["loginChannelId"] },
    });
    expect(
      await seed({ accessToken: "c", loginChannelId: second["loginChannelId"] }),
    ).toMatchObject({
      status: 201,
      json: { accessToken: "c", loginChannelId: second["loginChannelId"] },
    });

    const before = await everything();
    const { loginChannelId } = second;
    expect(await seed({ accessToken: "c", loginChannelId })).toMatchObject({
      status: 409,
      json: { message: "User access token already exists" },
    });
    expect(await api.post("/_sandbox/users", { accessToken: "c" })).toMatchObject({
      status: 409,
      json: { message: "User access token already exists" },
    });
    expect(
      await api.post("/_sandbox/users", { userId: text(record(existing)["userId"]) }),
    ).toMatchObject({ status: 409, json: { message: "User already exists" } });
    expect(await everything()).toEqual(before);
  });

  it("lists users by provider, whichever parent the filter names", async () => {
    const s = await workspace();
    const foreign = await s.create("channels");
    const alice = await s.create("users", { channelId: s.orders["channelId"] });
    const bob = await s.create("users", { providerId: s.providerId });
    const carol = await s.create("users", { channelId: foreign["channelId"] });
    const listed = async (search: string) =>
      list(record((await s.api.get(`/_sandbox/users${search}`)).json)["users"]);
    const ids = (users: ReadonlyArray<Json>) => users.map((user) => user["userId"]);
    const both = [alice["userId"], bob["userId"]];

    expect(ids(await listed(""))).toEqual([...both, carol["userId"]]);
    expect(ids(await listed(`?providerId=${s.providerId}`))).toEqual(both);
    const byChannel = await listed(`?channelId=${text(s.orders["channelId"])}`);
    expect(ids(byChannel)).toEqual(both);
    // The second login channel leaves this view alone: it describes the named channel's pair.
    for (const user of byChannel) {
      expect(user).toMatchObject({
        channelId: s.orders["channelId"],
        loginChannelId: s.linked["loginChannelId"],
        accessToken: expect.stringMatching(/^sb_utok_/),
      });
    }
    const byLogin = await listed(`?loginChannelId=${text(s.unlinked["loginChannelId"])}`);
    expect(ids(byLogin)).toEqual(both);
    expect(byLogin[0]).toMatchObject({
      channelId: null,
      loginChannelId: s.unlinked["loginChannelId"],
    });

    expect(
      await listed(
        `?channelId=${text(s.orders["channelId"])}&providerId=${text(foreign["providerId"])}`,
      ),
    ).toEqual([]);
    expect(await listed("?channelId=missing")).toEqual([]);
    expect(await listed("?loginChannelId=missing")).toEqual([]);
  });
});

describe("deleting a channel", () => {
  const names = async (s: Awaited<ReturnType<typeof start>>) =>
    (await s.everything()).map((body) => list(Object.values(record(body))[0]).length);

  it("takes a quick-start provider with it", async () => {
    const s = await start();
    const channel = await s.create("channels", { liffEndpointUrl: "http://localhost:5173" });
    await s.create("users", { channelId: channel["channelId"] });
    expect((await s.api.delete(`/_sandbox/channels/${text(channel["channelId"])}`)).json).toEqual(
      {},
    );
    expect(await names(s)).toEqual([0, 0, 0, 0]);
  });

  it("keeps the users and login channels of a workspace", async () => {
    const s = await workspace();
    const user = await s.create("users", { channelId: s.orders["channelId"] });
    await s.api.delete(`/_sandbox/channels/${text(s.orders["channelId"])}`);
    await s.api.delete(`/_sandbox/channels/${text(s.support["channelId"])}`);
    expect(await names(s)).toEqual([1, 0, 2, 1]);
    expect(
      (await s.api.get(`/_sandbox/login-channels/${text(s.linked["loginChannelId"])}`)).json,
    ).toMatchObject({ linkedChannelId: null });
    expect((await s.api.get("/v2/profile", text(user["accessToken"]))).status).toBe(200);
  });

  it.each([
    ["has another bot", "channels", {}],
    ["has another login channel", "login-channels", {}],
  ])("keeps a quick-start provider that %s", async (_, path, extra) => {
    const s = await start();
    const channel = await s.create("channels");
    await s.create(path, { providerId: channel["providerId"], ...extra });
    await s.api.delete(`/_sandbox/channels/${text(channel["channelId"])}`);
    expect((await names(s))[0]).toBe(1);
  });

  it("keeps a quick-start provider whose login channel was unlinked", async () => {
    const s = await start();
    const channel = await s.create("channels");
    await s.api.patch(`/_sandbox/login-channels/${text(channel["loginChannelId"])}`, {
      linkedChannelId: null,
    });
    await s.api.delete(`/_sandbox/channels/${text(channel["channelId"])}`);
    expect(await names(s)).toEqual([1, 0, 1, 0]);
  });
});

describe("friendship", () => {
  const states = async () => {
    const s = await workspace();
    const token = text(s.orders["channelAccessToken"]);
    const friend = await s.create("users", { channelId: s.orders["channelId"] });
    const blocked = await s.create("users", { channelId: s.orders["channelId"] });
    await s.event(s.orders, blocked, { type: "unfollow" });
    const none = await s.create("users", { channelId: s.support["channelId"] });
    const foreign = await s.create("users", {});
    const unknown: Json = { userId: UNKNOWN_USER };
    return { ...s, token, friend, blocked, none, foreign, unknown };
  };
  const undelivered = (source: string, user: Json, reason: string, channel: Json) =>
    `${source} to ${text(user["userId"])} answered 200 but was not delivered: the user ${reason} channel ${text(channel["channelId"])} ("Orders")`;

  it("is separate for each channel of a provider, under one user ID", async () => {
    const s = await workspace();
    const receiver = await startReceiver();
    cleanups.push(receiver.close);
    for (const channel of [s.orders, s.support]) {
      await s.api.patch(`/_sandbox/channels/${text(channel["channelId"])}`, {
        webhookUrl: receiver.url,
      });
    }
    const user = await s.create("users", { channelId: s.orders["channelId"] });
    const followed = async () =>
      record((await s.api.get(`/_sandbox/users/${text(user["userId"])}`)).json)[
        "followedChannelIds"
      ];
    const push = (channel: Json) =>
      s.api.post(
        "/v2/bot/message/push",
        { to: user["userId"], messages },
        text(channel["channelAccessToken"]),
      );

    await s.event(s.support, user, { type: "follow" });
    expect(await followed()).toEqual([s.orders["channelId"], s.support["channelId"]]);
    await s.event(s.orders, user, { type: "unfollow" });
    expect(await followed()).toEqual([s.support["channelId"]]);
    expect((await push(s.orders)).status).toBe(200);
    expect((await push(s.support)).status).toBe(200);
    expect(await s.outbound(s.orders, user)).toEqual([]);
    expect(await s.outbound(s.support, user)).toEqual(["push"]);

    const payloads = receiver.received.map((request) => record(JSON.parse(request.body)));
    expect(payloads.map((payload) => payload["destination"])).toEqual([
      s.support["botUserId"],
      s.orders["botUserId"],
    ]);
    expect(
      payloads.map((payload) => record(list(payload["events"])[0]?.["source"])["userId"]),
    ).toEqual([user["userId"], user["userId"]]);
  });

  it("decides who receives a push", async () => {
    const s = await states();
    const push = (user: Json) =>
      s.api.post("/v2/bot/message/push", { to: user["userId"], messages }, s.token);
    for (const user of [s.friend, s.blocked, s.none]) {
      const response = await push(user);
      expect(response.status).toBe(200);
      expect(list(record(response.json)["sentMessages"])).toHaveLength(1);
    }
    expect(s.logs).toEqual([
      undelivered("push", s.blocked, "blocked", s.orders),
      undelivered("push", s.none, "is not a friend of", s.orders),
    ]);
    for (const user of [s.foreign, s.unknown]) {
      expect(await push(user)).toMatchObject({
        status: 400,
        json: { message: "The property, 'to', in the request body is invalid" },
      });
    }
    // Messaging a bot without adding it lets it push for a week, but a block still wins.
    for (const user of [s.blocked, s.none]) {
      expect((await s.event(s.orders, user, { type: "text", text: "hello" })).status).toBe(200);
      expect((await push(user)).status).toBe(200);
    }
    expect(await s.outbound(s.orders, s.friend)).toEqual(["push"]);
    expect(await s.outbound(s.orders, s.blocked)).toEqual([]);
    expect(await s.outbound(s.orders, s.none)).toEqual(["push"]);
  });

  it("decides who receives a multicast and a broadcast", async () => {
    const s = await states();
    await s.event(s.orders, s.none, { type: "text", text: "hello" });
    const multicast = (to: ReadonlyArray<Json>) =>
      s.api.post(
        "/v2/bot/message/multicast",
        { to: to.map((user) => user["userId"]), messages },
        s.token,
      );
    expect(await multicast([s.friend, s.blocked, s.none])).toMatchObject({ status: 200, json: {} });
    expect(s.logs).toEqual([
      undelivered("multicast", s.blocked, "blocked", s.orders),
      undelivered("multicast", s.none, "is not a friend of", s.orders),
    ]);
    for (const user of [s.foreign, s.unknown]) {
      expect((await multicast([s.friend, user])).status).toBe(400);
    }
    expect((await s.api.post("/v2/bot/message/broadcast", { messages }, s.token)).status).toBe(200);
    expect(await s.outbound(s.orders, s.friend)).toEqual(["multicast", "broadcast"]);
    for (const user of [s.blocked, s.none, s.foreign]) {
      expect(await s.outbound(s.orders, user)).toEqual([]);
    }
    expect(s.logs).toHaveLength(2);
  });

  it("spends the retry key of an undelivered push", async () => {
    const s = await states();
    const push = () =>
      s.api.call("POST", "/v2/bot/message/push", {
        token: s.token,
        body: { to: s.blocked["userId"], messages },
        headers: { "x-line-retry-key": key },
      });
    const key = randomUUID();
    const first = await push();
    expect(first.status).toBe(200);
    const replay = await push();
    expect(replay.status).toBe(409);
    expect(replay.headers.get("x-line-accepted-request-id")).toBe(
      first.headers.get("x-line-request-id"),
    );
    expect(s.logs).toHaveLength(1);
  });

  it("replies to anyone with a valid reply token", async () => {
    const s = await states();
    for (const user of [s.friend, s.blocked, s.none]) {
      const { replyToken } = record(
        (await s.event(s.orders, user, { type: "postback", data: "a=1" })).json,
      );
      const reply = await s.api.post("/v2/bot/message/reply", { replyToken, messages }, s.token);
      expect(reply.status).toBe(200);
      expect(await s.outbound(s.orders, user)).toEqual(["reply"]);
    }
  });

  it("decides whose profile a bot can read", async () => {
    const s = await states();
    const profile = (user: Json) => s.api.get(`/v2/bot/profile/${text(user["userId"])}`, s.token);
    expect((await profile(s.friend)).status).toBe(200);
    for (const user of [s.blocked, s.none, s.foreign, s.unknown]) {
      expect(await profile(user)).toMatchObject({ status: 404, json: { message: "Not found" } });
    }
    await s.event(s.orders, s.blocked, { type: "text", text: "hello" });
    await s.event(s.orders, s.none, { type: "text", text: "hello" });
    expect((await profile(s.blocked)).status).toBe(404);
    expect((await profile(s.none)).status).toBe(200);
  });

  it("links a rich menu to friends only", async () => {
    const s = await states();
    const createMenu = async () =>
      text(
        record(
          (
            await s.api.post(
              "/v2/bot/richmenu",
              {
                size: { width: 2500, height: 843 },
                selected: false,
                name: "Main",
                chatBarText: "Open",
                areas: [],
              },
              s.token,
            )
          ).json,
        )["richMenuId"],
      );
    const menu = await createMenu();
    const bare = await createMenu();
    await fetch(`${s.url}/v2/bot/richmenu/${menu}/content`, {
      method: "POST",
      headers: { authorization: `Bearer ${s.token}`, "content-type": "image/png" },
      body: PNG,
    });
    const path = (userId: unknown) => `/v2/bot/user/${text(userId)}/richmenu`;
    const link = (userId: unknown, id = menu) =>
      s.api.post(`${path(userId)}/${id}`, undefined, s.token);
    const linked = async (user: Json) => (await s.api.get(path(user["userId"]), s.token)).status;
    const everyone = [s.friend, s.blocked, s.none, s.foreign, s.unknown];

    const single = async () => {
      for (const user of everyone) {
        expect(await link(user["userId"])).toMatchObject({ status: 200, json: {} });
      }
    };
    const bulk = async () => {
      const userIds = everyone.map((user) => user["userId"]);
      const body = { richMenuId: menu, userIds };
      expect((await s.api.post("/v2/bot/richmenu/bulk/link", body, s.token)).status).toBe(202);
    };
    for (const linkAll of [single, bulk]) {
      await linkAll();
      expect(await Promise.all(everyone.map(linked))).toEqual([200, 404, 404, 404, 404]);
      for (const user of everyone) {
        expect((await s.api.delete(path(user["userId"]), s.token)).status).toBe(200);
      }
      expect(await linked(s.friend)).toBe(404);
    }

    expect(await link("alice")).toMatchObject({
      status: 400,
      json: { message: "The value for the 'userId' parameter is invalid" },
    });
    for (const userId of [s.friend["userId"], UNKNOWN_USER, "alice"]) {
      expect((await link(userId, "richmenu-missing")).status).toBe(404);
      expect(await link(userId, bare)).toMatchObject({
        status: 400,
        json: { message: "must upload richmenu image before applying it to user" },
      });
    }

    // Blocking keeps the link, and the bot can still read and delete it.
    await link(s.friend["userId"]);
    await s.event(s.orders, s.friend, { type: "unfollow" });
    expect(await linked(s.friend)).toBe(200);
    await s.api.delete(path(s.friend["userId"]), s.token);
    expect(await linked(s.friend)).toBe(404);
  });

  it("follows and unfollows, and reports isUnblocked only after a block", async () => {
    const s = await states();
    const orders = s.orders["channelId"];
    const follows = async (user: Json) =>
      JSON.stringify(
        record((await s.api.get(`/_sandbox/users/${text(user["userId"])}`)).json)[
          "followedChannelIds"
        ],
      ).includes(text(orders));
    const follow = async (user: Json) =>
      record(record((await s.event(s.orders, user, { type: "follow" })).json)["event"])["follow"];

    for (const [user, isUnblocked] of [
      [s.friend, false],
      [s.blocked, true],
      [s.none, false],
    ] as const) {
      expect(await follow(user)).toEqual({ isUnblocked });
      expect(await follow(user)).toEqual({ isUnblocked: false });
      expect(await follows(user)).toBe(true);
    }

    const stranger = await s.create("users", { providerId: s.providerId });
    for (const user of [s.friend, stranger]) {
      for (const _ of ["blocks", "stays blocked"]) {
        expect((await s.event(s.orders, user, { type: "unfollow" })).status).toBe(200);
        expect(await follows(user)).toBe(false);
      }
      for (const body of [
        { type: "text", text: "x" },
        { type: "image", imageBase64: Buffer.from(PNG).toString("base64") },
        { type: "postback", data: "a=1" },
      ]) {
        expect((await s.event(s.orders, user, body)).status).toBe(200);
        expect(await follows(user)).toBe(false);
      }
      expect(await follow(user)).toEqual({ isUnblocked: true });
    }
  });

  it("rejects every event from another provider's user", async () => {
    const s = await states();
    for (const body of [
      { type: "follow" },
      { type: "unfollow" },
      { type: "text", text: "x" },
      { type: "image", imageBase64: Buffer.from(PNG).toString("base64") },
      { type: "postback", data: "a=1" },
    ]) {
      expect(await s.event(s.orders, s.foreign, body)).toMatchObject({
        status: 400,
        json: {
          message: `User ${text(s.foreign["userId"])} belongs to provider ${text(s.foreign["providerId"])}, but channel ${text(s.orders["channelId"])} belongs to provider ${s.providerId}. LINE user IDs are valid only within their provider.`,
        },
      });
    }
    // A user that doesn't exist belongs to no provider.
    expect((await s.event(s.orders, s.unknown, { type: "follow" })).status).toBe(404);
  });

  it("changes before the webhook is delivered", async () => {
    const s = await start();
    const statuses: Array<readonly [unknown, number, number]> = [];
    const bot = createServer((request, response) => {
      const chunks: Array<Buffer> = [];
      request.on("data", (chunk: Buffer) => chunks.push(chunk));
      request.on("end", () => {
        const event = list(record(JSON.parse(Buffer.concat(chunks).toString()))["events"])[0];
        const userId = text(record(event?.["source"])["userId"]);
        void Promise.all([
          s.api.get(`/v2/bot/profile/${userId}`, "bot-token"),
          s.api.post("/v2/bot/message/push", { to: userId, messages }, "bot-token"),
        ]).then(([profile, push]) => {
          statuses.push([event?.["type"], profile.status, push.status]);
          response.end("ok");
        });
      });
    });
    await new Promise<void>((resolve) => bot.listen(0, "127.0.0.1", resolve));
    cleanups.push(() => new Promise((resolve) => bot.close(() => resolve())));
    const channel = await s.create("channels", {
      channelAccessToken: "bot-token",
      webhookUrl: `http://127.0.0.1:${(bot.address() as AddressInfo).port}/`,
    });
    const user = await s.create("users", { providerId: channel["providerId"] });

    await s.event(channel, user, { type: "follow" });
    expect(await s.outbound(channel, user)).toEqual(["push"]);
    await s.event(channel, user, { type: "unfollow" });
    expect(await s.outbound(channel, user)).toEqual(["push"]);
    expect(statuses).toEqual([
      ["follow", 200, 200],
      ["unfollow", 404, 200],
    ]);
  });

  it.effect("lets a bot push to a non-friend for 7 days after their last message", () =>
    Effect.gen(function* () {
      const store = yield* SandboxStore;
      const { providerId } = yield* store.createProvider({});
      const channel: Channel = yield* store.createChannel({ providerId });
      const { userId } = yield* store.createUser({ providerId });
      const inbound = {
        messageId: "1",
        channelId: channel.channelId,
        userId,
        direction: "inbound",
        source: "user",
        message: { type: "text", text: "hi" },
      } as const;
      const delivered = Effect.map(
        resolveRecipient(channel, userId, "push"),
        (recipient) => recipient.delivered,
      );

      expect(yield* delivered).toBe(false);
      yield* store.insertMessages([inbound]);
      expect(yield* delivered).toBe(true);
      expect((yield* resolveRecipient(channel, userId, "multicast")).delivered).toBe(false);
      // The bot's own messages don't extend the window.
      yield* TestClock.adjust("6 days");
      yield* recordOutbound(channel, [{ userId, delivered: true }], messages, "push");
      expect(yield* delivered).toBe(true);
      yield* TestClock.adjust("1 day");
      expect(yield* delivered).toBe(false);
      expect((yield* requireProfile(channel, userId)).userId).toBe(userId);
      yield* store.insertMessages([{ ...inbound, messageId: "2" }]);
      expect(yield* delivered).toBe(true);
    }).pipe(Effect.provide(SandboxStore.layerAt(":memory:"))),
  );
});

describe("token separation", () => {
  it("accepts each token on its own API family only, and logs what was sent instead", async () => {
    const s = await workspace();
    const user = await s.create("users", {
      channelId: s.orders["channelId"],
      displayName: "Alice",
    });
    const tokens = {
      bot: text(s.orders["channelAccessToken"]),
      login: text(s.linked["loginChannelAccessToken"]),
      user: text(user["accessToken"]),
    };
    const described = {
      bot: `the Messaging API channel access token of "Orders" (${text(s.orders["channelId"])})`,
      login: `the LINE Login channel access token of "Linked login" (${text(s.linked["loginChannelId"])})`,
      user: `the user access token of "Alice" (${text(user["userId"])})`,
    };
    const families = [
      ["bot", "/v2/bot/info", "Messaging API channel"],
      ["login", "/liff/v1/apps", "LINE Login channel"],
      ["user", "/v2/profile", "user"],
    ] as const;

    for (const [accepted, path, expected] of families) {
      expect((await s.api.get(path, tokens[accepted])).status).not.toBe(401);
      expect(s.logs).toEqual([]);
      for (const kind of ["bot", "login", "user"] as const) {
        if (kind === accepted) continue;
        const response = await s.api.get(path, tokens[kind]);
        expect(response.status).toBe(401);
        expect(response.json).toEqual(UNAUTHORIZED);
        expect(s.logs.splice(0)).toEqual([
          `401 on ${path}: this is ${described[kind]}; this API needs a ${expected} access token`,
        ]);
      }
      expect((await s.api.get(`${path}?x=secret`, "secret")).json).toEqual(UNAUTHORIZED);
      expect((await s.api.get(path)).json).toEqual(UNAUTHORIZED);
      expect(s.logs.splice(0)).toEqual([
        `401 on ${path}: no ${expected} in this sandbox has this token. Tokens from real LINE, or from before a reset, don't work here`,
        `401 on ${path}: no "Authorization: Bearer" header`,
      ]);
    }

    for (const search of [`?access_token=${tokens.bot}`, "?access_token=secret", ""]) {
      const verify = await s.api.get(`/oauth2/v2.1/verify${search}`);
      expect(verify.status).toBe(400);
      expect(verify.json).toEqual({
        error: "invalid_request",
        error_description: "access token expired or invalid",
      });
    }
    expect(s.logs).toEqual([
      `400 on /oauth2/v2.1/verify: this is ${described.bot}; this API needs a user access token`,
      "400 on /oauth2/v2.1/verify: no user in this sandbox has this token. Tokens from real LINE, or from before a reset, don't work here",
      '400 on /oauth2/v2.1/verify: no "access_token" query parameter',
    ]);
  });

  it("never logs a token", async () => {
    const s = await workspace();
    const user = await s.create("users", { channelId: s.orders["channelId"] });
    const tokens = [
      s.orders["channelAccessToken"],
      s.linked["loginChannelAccessToken"],
      user["accessToken"],
      "unknown-token-value",
    ].map(text);
    for (const token of tokens) {
      for (const path of ["/v2/bot/info", "/liff/v1/apps", "/v2/profile"]) {
        await s.api.get(path, token);
      }
      await s.api.get(`/oauth2/v2.1/verify?access_token=${token}`);
    }
    expect(s.logs).toHaveLength(12);
    for (const token of tokens) {
      // Not even the start of one, which is enough to find it elsewhere.
      expect(s.logs.join("\n")).not.toContain(token.slice(0, 13));
    }
  });

  it("verifies a user token as the login channel that issued it", async () => {
    const s = await workspace();
    const user = await s.create("users", { providerId: s.providerId });
    for (const { loginChannelId, accessToken } of list(user["loginTokens"])) {
      expect(
        (await s.api.get(`/oauth2/v2.1/verify?access_token=${text(accessToken)}`)).json,
      ).toMatchObject({ client_id: loginChannelId });
      expect((await s.api.get("/v2/profile", text(accessToken))).json).toMatchObject({
        userId: user["userId"],
      });
    }
    expect(list(user["loginTokens"])).toHaveLength(2);
  });

  it("keeps LIFF apps on the login channel that created them", async () => {
    const s = await workspace();
    const linked = text(s.linked["loginChannelAccessToken"]);
    const unlinked = text(s.unlinked["loginChannelAccessToken"]);
    const body = { view: { type: "full", url: "http://localhost:5173" } };
    const { liffId } = record((await s.api.post("/liff/v1/apps", body, unlinked)).json);
    expect(liffId).toMatch(new RegExp(`^${text(s.unlinked["loginChannelId"])}-`));
    expect((await s.api.get("/liff/v1/apps", linked)).status).toBe(404);
    expect((await s.api.put(`/liff/v1/apps/${text(liffId)}`, {}, linked)).status).toBe(404);
    expect((await s.api.delete(`/liff/v1/apps/${text(liffId)}`, linked)).status).toBe(404);
    expect((await s.api.delete(`/liff/v1/apps/${text(liffId)}`, unlinked)).status).toBe(200);
  });

  it.effect("identifies the owner of a token", () =>
    Effect.gen(function* () {
      const store = yield* SandboxStore;
      const channel = yield* store.createChannel({
        name: "Bot",
        channelId: "1",
        channelAccessToken: "bot",
        loginChannelId: "2",
        loginChannelAccessToken: "login",
      });
      const user = yield* store.createUser({
        channelId: channel.channelId,
        displayName: "Alice",
        accessToken: "user",
      });
      expect(yield* store.identifyToken("bot")).toEqual({
        kind: "Messaging API channel",
        id: "1",
        name: "Bot",
      });
      expect(yield* store.identifyToken("login")).toEqual({
        kind: "LINE Login channel",
        id: "2",
        name: "Bot",
      });
      expect(yield* store.identifyToken("user")).toEqual({
        kind: "user",
        id: user.userId,
        name: "Alice",
      });
      expect(yield* store.identifyToken("other")).toBeUndefined();
    }).pipe(Effect.provide(SandboxStore.layerAt(":memory:"))),
  );
});
