import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import type { Settings } from "../src/config.ts";
import {
  isValidSignature,
  list,
  PNG,
  record,
  seed,
  startReceiver,
  text,
  type Seeded,
} from "./support.ts";

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  await Promise.all(cleanups.splice(0).map((cleanup) => cleanup()));
});

const setup = async (
  respond?: Parameters<typeof startReceiver>[0],
  settings?: Partial<Settings>,
) => {
  const receiver = await startReceiver(respond);
  const seeded = await seed({ webhookUrl: receiver.url }, settings);
  cleanups.push(receiver.close, seeded.sandbox.close);
  return { ...seeded, receiver };
};

const event = (s: Seeded, body: Record<string, unknown>) =>
  s.api.post("/_sandbox/events", {
    channelId: s.channel.channelId,
    userId: s.user.userId,
    ...body,
  });

describe("simulated events and webhooks", () => {
  it("delivers signed follow, text, image and postback webhooks", async () => {
    const s = await setup();
    const follow = record((await event(s, { type: "follow" })).json);
    const textEvent = record((await event(s, { type: "text", text: "hello" })).json);
    const image = record(
      (
        await event(s, {
          type: "image",
          imageBase64: Buffer.from(PNG).toString("base64"),
          contentType: "image/png",
        })
      ).json,
    );
    const postback = record(
      (
        await event(s, {
          type: "postback",
          data: "action=buy&id=1",
          params: { date: "2026-01-01" },
        })
      ).json,
    );

    expect(s.receiver.received).toHaveLength(4);
    for (const request of s.receiver.received) {
      expect(
        isValidSignature(
          s.channel.channelSecret,
          request.body,
          request.headers["x-line-signature"],
        ),
      ).toBe(true);
      expect(request.headers["content-type"]).toContain("application/json");
      expect(request.headers["user-agent"]).toBe("LineBotWebhook/2.0");
    }
    const payloads = s.receiver.received.map((request) => record(JSON.parse(request.body)));
    expect(payloads.every((payload) => payload["destination"] === s.channel.botUserId)).toBe(true);
    const events = payloads.map((payload) => list(payload["events"])[0]);
    expect(events[0]).toMatchObject({
      type: "follow",
      replyToken: follow["replyToken"],
      source: { type: "user", userId: s.user.userId },
      mode: "active",
      deliveryContext: { isRedelivery: false },
    });
    expect(events[1]).toMatchObject({
      type: "message",
      replyToken: textEvent["replyToken"],
      message: { type: "text", id: textEvent["messageId"], text: "hello" },
    });
    expect(events[2]).toMatchObject({
      type: "message",
      message: { type: "image", id: image["messageId"], contentProvider: { type: "line" } },
    });
    expect(events[3]).toMatchObject({
      type: "postback",
      replyToken: postback["replyToken"],
      postback: { data: "action=buy&id=1", params: { date: "2026-01-01" } },
    });
    expect(record(textEvent["delivery"])).toMatchObject({
      success: true,
      statusCode: 200,
      reason: "OK",
    });

    const unfollow = record((await event(s, { type: "unfollow" })).json);
    expect(unfollow["replyToken"]).toBeNull();
    expect(record(unfollow["event"])).not.toHaveProperty("replyToken");

    const deliveries = list(
      record((await s.api.get(`/_sandbox/webhooks?channelId=${s.channel.channelId}`)).json)[
        "deliveries"
      ],
    );
    expect(deliveries).toHaveLength(5);
    expect(deliveries[0]).toMatchObject({ success: true, responseBody: "ok", url: s.receiver.url });

    const inbound = list(
      record(
        (await s.api.get(`/_sandbox/messages?direction=inbound&userId=${s.user.userId}`)).json,
      )["messages"],
    );
    expect(inbound.map((m) => record(m["message"])["type"])).toEqual(["text", "image"]);
  });

  it("records failed deliveries without failing the event", async () => {
    const s = await setup({ status: 500, body: "boom" });
    const result = record((await event(s, { type: "text", text: "hi" })).json);
    expect(record(result["delivery"])).toMatchObject({
      success: false,
      statusCode: 500,
      reason: "ERROR_STATUS_CODE",
      responseBody: "boom",
    });
  });

  it("records a redirect as a failed delivery without following it", async () => {
    const target = await startReceiver();
    cleanups.push(target.close);
    const s = await setup({ status: 302, location: target.url });
    const result = record((await event(s, { type: "follow" })).json);
    expect(record(result["delivery"])).toMatchObject({
      success: false,
      statusCode: 302,
      reason: "ERROR_STATUS_CODE",
    });
    expect(s.receiver.received).toHaveLength(1);
    expect(target.received).toHaveLength(0);
  });

  it("records a webhook that does not answer in time as REQUEST_TIMEOUT", async () => {
    const s = await setup({ hang: true }, { webhookTimeoutMs: 50 });
    const result = record((await event(s, { type: "follow" })).json);
    expect(record(result["delivery"])).toMatchObject({
      success: false,
      statusCode: null,
      reason: "REQUEST_TIMEOUT",
    });
  });

  it("caps simulated images at 10 MB and request bodies at 15 MiB", async () => {
    const s = await setup();
    const tooBig = await event(s, {
      type: "image",
      imageBase64: Buffer.alloc(10 * 1024 * 1024 + 1).toString("base64"),
      contentType: "image/png",
    });
    expect(tooBig.status).toBe(400);

    const overflow = await fetch(`${s.sandbox.url}/_sandbox/events`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: "x".repeat(16 * 1024 * 1024) }),
    });
    expect(overflow.status).toBe(413);
    expect(await overflow.json()).toEqual({ message: "Payload too large" });
    expect(s.receiver.received).toHaveLength(0);
  });

  it("skips delivery when the webhook is inactive", async () => {
    const s = await setup();
    await s.api.patch(`/_sandbox/channels/${s.channel.channelId}`, { webhookActive: false });
    const result = record((await event(s, { type: "follow" })).json);
    expect(result["delivery"]).toBeNull();
    expect(s.receiver.received).toHaveLength(0);
  });

  it("lists one user's deliveries, however many another user has", async () => {
    const s = await setup();
    const bob = record(
      (await s.api.post("/_sandbox/users", { channelId: s.channel.channelId })).json,
    );
    const token = s.channel.channelAccessToken;
    const deliveries = async (query: string) =>
      list(
        record(
          (await s.api.get(`/_sandbox/webhooks?channelId=${s.channel.channelId}${query}`)).json,
        )["deliveries"],
      );

    const sent = record((await event(s, { type: "text", text: "from Alice" })).json);
    expect(sent["delivery"]).toMatchObject({ userId: s.user.userId });
    expect((await s.api.post("/v2/bot/channel/webhook/test", {}, token)).status).toBe(200);
    for (let i = 0; i < 100; i++) {
      await event(s, { userId: bob["userId"], type: "text", text: `from Bob ${i}` });
    }

    const recent = await deliveries("&limit=100");
    expect(recent.map((delivery) => delivery["userId"])).toEqual(
      Array.from({ length: 100 }, () => bob["userId"]),
    );
    expect(await deliveries(`&limit=100&userId=${s.user.userId}`)).toEqual([sent["delivery"]]);
    expect(await deliveries(`&userId=${"U".padEnd(33, "0")}`)).toEqual([]);

    const all = await deliveries("&limit=1000");
    expect(all).toHaveLength(102);
    expect(all.slice(-2)).toMatchObject([
      { userId: null, requestBody: { events: [] } },
      { userId: s.user.userId },
    ]);
  });

  it("rejects events for users of another channel", async () => {
    const s = await setup();
    const other = record((await s.api.post("/_sandbox/channels", {})).json);
    const response = await s.api.post("/_sandbox/events", {
      channelId: other["channelId"],
      userId: s.user.userId,
      type: "follow",
    });
    expect(response.status).toBe(400);
  });
});

describe("Messaging API", () => {
  it("rejects missing and unknown channel access tokens", async () => {
    const s = await setup();
    const unauthorized = {
      message: "Authentication failed due to the following reason: invalid token.",
    };
    for (const token of [undefined, "wrong"]) {
      const response = await s.api.post(
        "/v2/bot/message/push",
        { to: s.user.userId, messages: [] },
        token,
      );
      expect(response.status).toBe(401);
      expect(response.json).toEqual(unauthorized);
    }
  });

  it("replies once with a valid reply token", async () => {
    const s = await setup();
    const token = s.channel.channelAccessToken;
    const { replyToken } = record((await event(s, { type: "text", text: "hi" })).json);
    const reply = { replyToken, messages: [{ type: "text", text: "hello back" }] };

    const first = await s.api.post("/v2/bot/message/reply", reply, token);
    expect(first.status).toBe(200);
    const sent = list(record(first.json)["sentMessages"]);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.["id"]).toMatch(/^\d{18}$/);
    expect(typeof sent[0]?.["quoteToken"]).toBe("string");

    const again = await s.api.post("/v2/bot/message/reply", reply, token);
    expect(again.status).toBe(400);
    expect(again.json).toEqual({ message: "Invalid reply token" });

    const outbound = list(
      record(
        (await s.api.get(`/_sandbox/messages?direction=outbound&userId=${s.user.userId}`)).json,
      )["messages"],
    );
    expect(outbound).toHaveLength(1);
    expect(outbound[0]).toMatchObject({
      source: "reply",
      message: { type: "text", text: "hello back" },
    });
  });

  it("rejects a reply token issued to another channel", async () => {
    const s = await setup();
    const { replyToken } = record((await event(s, { type: "follow" })).json);
    const other = record((await s.api.post("/_sandbox/channels", {})).json);
    const response = await s.api.post(
      "/v2/bot/message/reply",
      { replyToken, messages: [{ type: "text", text: "x" }] },
      text(other["channelAccessToken"]),
    );
    expect(response.status).toBe(400);
  });

  it("validates message objects", async () => {
    const s = await setup();
    const token = s.channel.channelAccessToken;
    const push = (messages: unknown) =>
      s.api.post("/v2/bot/message/push", { to: s.user.userId, messages }, token);
    expect((await push([])).status).toBe(400);
    expect((await push([{ type: "unknown" }])).status).toBe(400);
    expect((await push([{ type: "text", text: "" }])).status).toBe(400);
    expect(
      (await push(Array.from({ length: 6 }, () => ({ type: "text", text: "x" })))).status,
    ).toBe(400);
    expect((await s.api.post("/v2/bot/message/push", { messages: [] }, token)).status).toBe(400);
  });

  it("pushes, multicasts and broadcasts to channel users", async () => {
    const s = await setup();
    const token = s.channel.channelAccessToken;
    const bob = record(
      (await s.api.post("/_sandbox/users", { channelId: s.channel.channelId, displayName: "Bob" }))
        .json,
    );
    const message = (label: string) => [{ type: "text", text: label }];

    const push = await s.api.post(
      "/v2/bot/message/push",
      { to: s.user.userId, messages: message("push") },
      token,
    );
    expect(list(record(push.json)["sentMessages"])).toHaveLength(1);
    expect(
      (
        await s.api.post(
          "/v2/bot/message/push",
          { to: `U${"0".repeat(32)}`, messages: message("x") },
          token,
        )
      ).status,
    ).toBe(400);

    const multicast = await s.api.post(
      "/v2/bot/message/multicast",
      { to: [s.user.userId, bob["userId"]], messages: message("multicast") },
      token,
    );
    expect(multicast.json).toEqual({});
    const broadcast = await s.api.post(
      "/v2/bot/message/broadcast",
      { messages: message("broadcast") },
      token,
    );
    expect(broadcast.json).toEqual({});

    const sentTo = async (userId: unknown) =>
      list(
        record(
          (await s.api.get(`/_sandbox/messages?direction=outbound&userId=${String(userId)}`)).json,
        )["messages"],
      ).map((m) => [m["source"], record(m["message"])["text"]]);
    expect(await sentTo(s.user.userId)).toEqual([
      ["push", "push"],
      ["multicast", "multicast"],
      ["broadcast", "broadcast"],
    ]);
    expect(await sentTo(bob["userId"])).toEqual([
      ["multicast", "multicast"],
      ["broadcast", "broadcast"],
    ]);
  });

  it("accepts an X-Line-Retry-Key once and answers replays with 409", async () => {
    const s = await setup();
    const token = s.channel.channelAccessToken;
    const send = (path: string, body: Record<string, unknown>, retryKey: string) =>
      s.api.call("POST", path, { token, body, headers: { "x-line-retry-key": retryKey } });
    const messages = [{ type: "text", text: "once" }];

    for (const [path, body] of [
      ["/v2/bot/message/push", { to: s.user.userId, messages }],
      ["/v2/bot/message/multicast", { to: [s.user.userId], messages }],
      ["/v2/bot/message/broadcast", { messages }],
    ] as const) {
      const key = randomUUID();
      const first = await send(path, body, key);
      expect(first.status).toBe(200);
      const requestId = first.headers.get("x-line-request-id");
      expect(requestId).toMatch(/^[0-9a-f-]{36}$/);

      const replay = await send(path, body, key);
      expect(replay.status).toBe(409);
      expect(replay.headers.get("x-line-accepted-request-id")).toBe(requestId);
      expect(replay.json).toEqual({ message: "The retry key is already accepted" });
    }

    const outbound = list(
      record(
        (await s.api.get(`/_sandbox/messages?direction=outbound&userId=${s.user.userId}`)).json,
      )["messages"],
    );
    expect(outbound.map((m) => m["source"])).toEqual(["push", "multicast", "broadcast"]);

    expect(
      (await send("/v2/bot/message/push", { to: s.user.userId, messages }, "not-a-uuid")).status,
    ).toBe(400);
    const other = record((await s.api.post("/_sandbox/channels", {})).json);
    const sharedKey = randomUUID();
    await send("/v2/bot/message/broadcast", { messages }, sharedKey);
    const otherChannel = await s.api.call("POST", "/v2/bot/message/broadcast", {
      token: text(other["channelAccessToken"]),
      body: { messages },
      headers: { "x-line-retry-key": sharedKey },
    });
    expect(otherChannel.status).toBe(200);
  });

  it("returns profiles and bot info", async () => {
    const s = await setup();
    const token = s.channel.channelAccessToken;
    expect((await s.api.get(`/v2/bot/profile/${s.user.userId}`, token)).json).toEqual({
      userId: s.user.userId,
      displayName: "Alice",
      language: "ja",
    });
    expect((await s.api.get(`/v2/bot/profile/U${"0".repeat(32)}`, token)).status).toBe(404);
    expect((await s.api.get("/v2/bot/info", token)).json).toMatchObject({
      userId: s.channel.botUserId,
      displayName: "Test Bot",
      chatMode: "bot",
      markAsReadMode: "manual",
    });
  });

  it("serves inbound image content as binary", async () => {
    const s = await setup();
    const { messageId } = record(
      (
        await event(s, {
          type: "image",
          imageBase64: Buffer.from(PNG).toString("base64"),
          contentType: "image/png",
        })
      ).json,
    );
    const response = await fetch(`${s.sandbox.url}/v2/bot/message/${text(messageId)}/content`, {
      headers: { authorization: `Bearer ${s.channel.channelAccessToken}` },
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/png");
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(PNG);
    expect(
      (await s.api.get("/v2/bot/message/123/content", s.channel.channelAccessToken)).status,
    ).toBe(404);
  });

  it("sets and tests the webhook endpoint", async () => {
    const s = await setup();
    const token = s.channel.channelAccessToken;
    const second = await startReceiver();
    cleanups.push(second.close);

    expect((await s.api.get("/v2/bot/channel/webhook/endpoint", token)).json).toEqual({
      endpoint: s.receiver.url,
      active: true,
    });
    expect(
      (await s.api.put("/v2/bot/channel/webhook/endpoint", { endpoint: "nope" }, token)).status,
    ).toBe(400);
    expect(
      (await s.api.put("/v2/bot/channel/webhook/endpoint", { endpoint: second.url }, token)).json,
    ).toEqual({});

    const result = record((await s.api.post("/v2/bot/channel/webhook/test", {}, token)).json);
    expect(result).toMatchObject({ success: true, statusCode: 200, reason: "OK", detail: "200" });
    expect(Number.isNaN(Date.parse(text(result["timestamp"])))).toBe(false);
    expect(second.received).toHaveLength(1);
    const body = second.received[0]?.body ?? "";
    expect(JSON.parse(body)).toEqual({ destination: s.channel.botUserId, events: [] });
    expect(
      isValidSignature(
        s.channel.channelSecret,
        body,
        second.received[0]?.headers["x-line-signature"],
      ),
    ).toBe(true);

    await second.close();
    const failed = record((await s.api.post("/v2/bot/channel/webhook/test", {}, token)).json);
    expect(failed).toMatchObject({ success: false, statusCode: 0, reason: "COULD_NOT_CONNECT" });
  });
});
