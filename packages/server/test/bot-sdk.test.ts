import { createRequire } from "node:module";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { list, PNG, record, seed, text, type Seeded } from "./support.ts";

// @line/bot-sdk v7 hardcodes its hosts in dist/endpoints.js and reads them on every call,
// so apps point it at a mock by overwriting those exports from API_BASE_URL-style settings.
const require = createRequire(import.meta.url);
const endpoints: Record<string, string> = require("@line/bot-sdk/dist/endpoints.js");
const { Client } = await import("@line/bot-sdk");

let s: Seeded;
let client: InstanceType<typeof Client>;
const original = { ...endpoints };

beforeAll(async () => {
  s = await seed();
  endpoints["MESSAGING_API_PREFIX"] = `${s.sandbox.url}/v2/bot`;
  endpoints["DATA_API_PREFIX"] = `${s.sandbox.url}/v2/bot`;
  endpoints["OAUTH_BASE_PREFIX_V2_1"] = `${s.sandbox.url}/oauth2/v2.1`;
  client = new Client({ channelAccessToken: s.channel.channelAccessToken });
});

afterAll(async () => {
  Object.assign(endpoints, original);
  await s.sandbox.close();
});

describe("@line/bot-sdk v7 against the sandbox", () => {
  it("replies, pushes and reads profiles", async () => {
    const { replyToken } = record(
      (
        await s.api.post("/_sandbox/events", {
          channelId: s.channel.channelId,
          userId: s.user.userId,
          type: "text",
          text: "hi",
        })
      ).json,
    );
    await client.replyMessage(String(replyToken), { type: "text", text: "hello" });
    await client.pushMessage(s.user.userId, { type: "text", text: "pushed" });
    await client.multicast([s.user.userId], { type: "text", text: "multi" });
    await client.broadcast({ type: "text", text: "all" });

    const profile = await client.getProfile(s.user.userId);
    expect(profile).toMatchObject({ userId: s.user.userId, displayName: "Alice" });
    const info = await client.getBotInfo();
    expect(info.userId).toBe(s.channel.botUserId);
    await expect(
      client.replyMessage(String(replyToken), { type: "text", text: "again" }),
    ).rejects.toThrow();
  });

  it("downloads inbound message content", async () => {
    const { messageId } = record(
      (
        await s.api.post("/_sandbox/events", {
          channelId: s.channel.channelId,
          userId: s.user.userId,
          type: "image",
          imageBase64: Buffer.from(PNG).toString("base64"),
          contentType: "image/png",
        })
      ).json,
    );
    const stream = await client.getMessageContent(String(messageId));
    const chunks: Array<Buffer> = [];
    for await (const chunk of stream) chunks.push(Buffer.from(chunk as Uint8Array));
    expect(new Uint8Array(Buffer.concat(chunks))).toEqual(PNG);
  });

  it("manages rich menus and their images", async () => {
    const richMenuId = await client.createRichMenu({
      size: { width: 2500, height: 843 },
      selected: false,
      name: "SDK menu",
      chatBarText: "Open",
      areas: [
        {
          bounds: { x: 0, y: 0, width: 2500, height: 843 },
          action: { type: "postback", data: "a=1" },
        },
      ],
    });
    await client.setRichMenuImage(richMenuId, Buffer.from(PNG), "image/png");
    await client.setDefaultRichMenu(richMenuId);
    expect(await client.getDefaultRichMenuId()).toBe(richMenuId);
    await client.linkRichMenuToUser(s.user.userId, richMenuId);
    expect(await client.getRichMenuIdOfUser(s.user.userId)).toBe(richMenuId);
    expect((await client.getRichMenuList()).map((menu) => menu.richMenuId)).toContain(richMenuId);
    await client.deleteRichMenu(richMenuId);
  });

  it("links and unlinks rich menus for multiple users", async () => {
    const bob = text(
      record(
        (
          await s.api.post("/_sandbox/users", {
            channelId: s.channel.channelId,
            displayName: "Bob",
          })
        ).json,
      )["userId"],
    );
    const menu = (name: string) =>
      client.createRichMenu({
        size: { width: 2500, height: 843 },
        selected: false,
        name,
        chatBarText: "Open",
        areas: [],
      });
    const main = await menu("Main");
    const vip = await menu("VIP");
    await client.setRichMenuImage(main, Buffer.from(PNG), "image/png");
    await client.setRichMenuImage(vip, Buffer.from(PNG), "image/png");
    await client.setDefaultRichMenu(main);
    const active = async (userId: string) =>
      record(
        (
          await s.api.get(
            `/_sandbox/richmenus/active?channelId=${s.channel.channelId}&userId=${userId}`,
          )
        ).json,
      );

    await client.linkRichMenuToMultipleUsers(vip, [s.user.userId, bob]);
    for (const userId of [s.user.userId, bob]) {
      expect(await client.getRichMenuIdOfUser(userId)).toBe(vip);
      expect(await active(userId)).toMatchObject({ richMenu: { richMenuId: vip }, source: "user" });
    }

    await client.unlinkRichMenusFromMultipleUsers([s.user.userId, bob]);
    for (const userId of [s.user.userId, bob]) {
      await expect(client.getRichMenuIdOfUser(userId)).rejects.toThrow();
      expect(await active(userId)).toMatchObject({
        richMenu: { richMenuId: main },
        source: "default",
      });
    }
    await client.deleteRichMenu(main);
    await client.deleteRichMenu(vip);
  });

  it("sets and tests the webhook endpoint", async () => {
    await client.setWebhookEndpointUrl("http://127.0.0.1:9/webhook");
    expect(await client.getWebhookEndpointInfo()).toMatchObject({
      endpoint: "http://127.0.0.1:9/webhook",
      active: true,
    });
    const result = await client.testWebhookEndpoint();
    expect(result).toMatchObject({ success: false, reason: "COULD_NOT_CONNECT" });
  });

  it("works for two bots of one provider, next to an unlinked login channel", async () => {
    const create = async (path: string, body: Record<string, unknown>) =>
      record((await s.api.post(`/_sandbox/${path}`, body)).json);
    const { providerId } = await create("providers", { name: "Shop" });
    const orders = await create("channels", { providerId, name: "Orders" });
    const support = await create("channels", { providerId, name: "Support" });
    await create("login-channels", { providerId });
    const userId = text((await create("users", { channelId: orders["channelId"] }))["userId"]);
    const [ordersBot, supportBot] = [orders, support].map(
      (channel) => new Client({ channelAccessToken: text(channel["channelAccessToken"]) }),
    );
    if (ordersBot === undefined || supportBot === undefined) throw new Error("expected two bots");

    expect((await ordersBot.getBotInfo()).userId).toBe(orders["botUserId"]);
    expect((await ordersBot.getProfile(userId)).userId).toBe(userId);
    await ordersBot.pushMessage(userId, { type: "text", text: "from orders" });

    // Not a friend yet: the SDK sees a 200 for the push and a 404 for the profile.
    await supportBot.pushMessage(userId, { type: "text", text: "lost" });
    await expect(supportBot.getProfile(userId)).rejects.toMatchObject({ statusCode: 404 });

    const { replyToken } = record(
      (
        await s.api.post("/_sandbox/events", {
          channelId: support["channelId"],
          userId,
          type: "follow",
        })
      ).json,
    );
    await supportBot.replyMessage(text(replyToken), { type: "text", text: "welcome" });
    await supportBot.pushMessage(userId, { type: "text", text: "from support" });
    expect((await supportBot.getProfile(userId)).userId).toBe(userId);

    const { messages } = record(
      (await s.api.get(`/_sandbox/messages?direction=outbound&userId=${userId}`)).json,
    );
    expect(list(messages).map((m) => [m["channelId"], record(m["message"])["text"]])).toEqual([
      [orders["channelId"], "from orders"],
      [support["channelId"], "welcome"],
      [support["channelId"], "from support"],
    ]);
  });
});
