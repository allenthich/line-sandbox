import { randomUUID } from "node:crypto";
import * as LineAudience from "@distilled.cloud/line/audience";
import * as LineCredentials from "@distilled.cloud/line/Credentials";
import * as LineLiff from "@distilled.cloud/line/liff";
import * as LineMessaging from "@distilled.cloud/line/messaging";
import * as LineRetry from "@distilled.cloud/line/Retry";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";
import { afterEach, describe, expect, it } from "vitest";
import { list, PNG, record, seed, startReceiver, text, type Seeded } from "./support.ts";

let current: Seeded | undefined;

afterEach(async () => {
  await current?.sandbox.close();
  current = undefined;
});

const lineLayer = (baseUrl: string, token: string) =>
  Layer.mergeAll(
    FetchHttpClient.layer,
    LineCredentials.fromChannelAccessToken({
      channelAccessToken: Redacted.make(token),
      apiBaseUrl: baseUrl,
      dataBaseUrl: baseUrl,
    }),
  );

const collectBytes = <E>(stream: Stream.Stream<Uint8Array, E>) =>
  Stream.runCollect(stream).pipe(
    Effect.map((chunks) => {
      const arrays = [...chunks];
      const total = arrays.reduce((sum, chunk) => sum + chunk.byteLength, 0);
      const out = new Uint8Array(total);
      let offset = 0;
      for (const chunk of arrays) {
        out.set(chunk, offset);
        offset += chunk.byteLength;
      }
      return out;
    }),
  );

describe("official @distilled.cloud/line compatibility", () => {
  it("runs messaging, binary content, webhook endpoint, and retry-key replay", async () => {
    const receiver = await startReceiver();
    try {
      current = await seed();
      const { sandbox, api, channel, user } = current;
      const bot = lineLayer(sandbox.url, channel.channelAccessToken);

      const botInfo = await Effect.runPromise(
        LineMessaging.getBotInfo({}).pipe(Effect.provide(bot)),
      );
      expect(botInfo.userId).toBe(channel.botUserId);
      expect(botInfo.displayName).toBe("Test Bot");

      const profile = await Effect.runPromise(
        LineMessaging.getProfile({ userId: user.userId }).pipe(Effect.provide(bot)),
      );
      expect(profile.userId).toBe(user.userId);
      expect(profile.displayName).toBe("Alice");

      await Effect.runPromise(
        LineMessaging.setWebhookEndpoint({ endpoint: receiver.url }).pipe(Effect.provide(bot)),
      );
      const endpoint = await Effect.runPromise(
        LineMessaging.getWebhookEndpoint({}).pipe(Effect.provide(bot)),
      );
      expect(endpoint.endpoint).toBe(receiver.url);
      expect(endpoint.active).toBe(true);

      const testWebhook = await Effect.runPromise(
        LineMessaging.testWebhookEndpoint({}).pipe(Effect.provide(bot)),
      );
      expect(testWebhook.success).toBe(true);
      expect(testWebhook.statusCode).toBe(200);

      const inbound = record(
        (
          await api.post("/_sandbox/events", {
            channelId: channel.channelId,
            userId: user.userId,
            type: "image",
            imageBase64: Buffer.from(PNG).toString("base64"),
            contentType: "image/png",
          })
        ).json,
      );
      const replyToken = text(inbound["replyToken"]);
      const messageId = text(inbound["messageId"]);

      const content = await Effect.runPromise(
        Effect.gen(function* () {
          const response = yield* LineMessaging.getMessageContent({ messageId });
          const bytes = yield* collectBytes(response.body);
          return { contentType: response.contentType, bytes };
        }).pipe(Effect.provide(bot)),
      );
      expect(content.contentType).toBe("image/png");
      expect(content.bytes).toEqual(PNG);

      const replied = await Effect.runPromise(
        LineMessaging.replyMessage({
          replyToken,
          messages: [{ type: "text", text: "received image" }],
        }).pipe(Effect.provide(bot)),
      );
      expect(replied.sentMessages).toHaveLength(1);

      const retryKey = randomUUID();
      const pushed = await Effect.runPromise(
        LineMessaging.pushMessage({
          to: user.userId,
          messages: [{ type: "text", text: "idempotent push" }],
          xLineRetryKey: retryKey,
        }).pipe(Effect.provide(bot)),
      );
      expect(pushed.sentMessages).toHaveLength(1);

      const replay = await Effect.runPromiseExit(
        LineMessaging.pushMessage({
          to: user.userId,
          messages: [{ type: "text", text: "idempotent push" }],
          xLineRetryKey: retryKey,
        }).pipe(LineRetry.none, Effect.provide(bot)),
      );
      expect(replay._tag).toBe("Failure");

      await Effect.runPromise(
        LineMessaging.multicast({
          to: [user.userId],
          messages: [{ type: "text", text: "multicast hello" }],
        }).pipe(Effect.provide(bot)),
      );
      await Effect.runPromise(
        LineMessaging.broadcast({
          messages: [{ type: "text", text: "broadcast hello" }],
        }).pipe(Effect.provide(bot)),
      );

      const outbound = list(
        record(
          (await api.get(`/_sandbox/messages?channelId=${channel.channelId}&direction=outbound`))
            .json,
        )["messages"],
      );
      // reply + 1 push (replay deduplicated) + multicast + broadcast = 4
      expect(outbound).toHaveLength(4);
    } finally {
      await receiver.close();
    }
  });

  it("runs rich menu lifecycle including binary image upload and download", async () => {
    current = await seed();
    const { sandbox, channel, user } = current;
    const bot = lineLayer(sandbox.url, channel.channelAccessToken);

    const created = await Effect.runPromise(
      LineMessaging.createRichMenu({
        size: { width: 2500, height: 843 },
        selected: true,
        name: "Distilled Menu",
        chatBarText: "Menu",
        areas: [
          {
            bounds: { x: 0, y: 0, width: 2500, height: 843 },
            action: { type: "postback", data: "open" },
          },
        ],
      }).pipe(Effect.provide(bot)),
    );

    await Effect.runPromise(
      LineMessaging.setRichMenuImage({
        richMenuId: created.richMenuId,
        contentType: "image/png",
        body: PNG,
      }).pipe(Effect.provide(bot)),
    );

    const downloaded = await Effect.runPromise(
      Effect.gen(function* () {
        const response = yield* LineMessaging.getRichMenuImage({ richMenuId: created.richMenuId });
        const bytes = yield* collectBytes(response.body);
        return { contentType: response.contentType, bytes };
      }).pipe(Effect.provide(bot)),
    );
    expect(downloaded.contentType).toBe("image/png");
    expect(downloaded.bytes).toEqual(PNG);

    const fetched = await Effect.runPromise(
      LineMessaging.getRichMenu({ richMenuId: created.richMenuId }).pipe(Effect.provide(bot)),
    );
    expect(fetched.name).toBe("Distilled Menu");

    const listed = await Effect.runPromise(
      LineMessaging.getRichMenuList({}).pipe(Effect.provide(bot)),
    );
    expect(listed.richmenus.map((menu) => menu.richMenuId)).toContain(created.richMenuId);

    await Effect.runPromise(
      LineMessaging.setDefaultRichMenu({ richMenuId: created.richMenuId }).pipe(
        Effect.provide(bot),
      ),
    );
    const defaultId = await Effect.runPromise(
      LineMessaging.getDefaultRichMenuId({}).pipe(Effect.provide(bot)),
    );
    expect(defaultId.richMenuId).toBe(created.richMenuId);

    await Effect.runPromise(
      LineMessaging.linkRichMenuIdToUser({
        userId: user.userId,
        richMenuId: created.richMenuId,
      }).pipe(Effect.provide(bot)),
    );
    const userMenu = await Effect.runPromise(
      LineMessaging.getRichMenuIdOfUser({ userId: user.userId }).pipe(Effect.provide(bot)),
    );
    expect(userMenu.richMenuId).toBe(created.richMenuId);

    await Effect.runPromise(
      LineMessaging.unlinkRichMenuIdFromUser({ userId: user.userId }).pipe(Effect.provide(bot)),
    );

    await Effect.runPromise(
      LineMessaging.linkRichMenuIdToUsers({
        richMenuId: created.richMenuId,
        userIds: [user.userId],
      }).pipe(Effect.provide(bot)),
    );
    const bulkLinked = await Effect.runPromise(
      LineMessaging.getRichMenuIdOfUser({ userId: user.userId }).pipe(Effect.provide(bot)),
    );
    expect(bulkLinked.richMenuId).toBe(created.richMenuId);
    await Effect.runPromise(
      LineMessaging.unlinkRichMenuIdFromUsers({ userIds: [user.userId] }).pipe(Effect.provide(bot)),
    );
    const bulkUnlinked = await Effect.runPromise(
      LineMessaging.getRichMenuIdOfUser({ userId: user.userId }).pipe(
        Effect.flip,
        LineRetry.none,
        Effect.provide(bot),
      ),
    );
    expect(bulkUnlinked._tag).toBe("NotFound");

    await Effect.runPromise(LineMessaging.cancelDefaultRichMenu({}).pipe(Effect.provide(bot)));
    await Effect.runPromise(
      LineMessaging.deleteRichMenu({ richMenuId: created.richMenuId }).pipe(Effect.provide(bot)),
    );
  });

  it("runs audience group operations and LIFF operations with loginChannelAccessToken", async () => {
    current = await seed();
    const { sandbox, channel, user } = current;
    const bot = lineLayer(sandbox.url, channel.channelAccessToken);
    const login = lineLayer(sandbox.url, channel.loginChannelAccessToken);

    const group = await Effect.runPromise(
      LineAudience.createAudienceGroup({
        description: "Distilled Audience",
        audiences: [{ id: user.userId }],
      }).pipe(Effect.provide(bot)),
    );
    expect(group.audienceGroupId).toBeTypeOf("number");

    await Effect.runPromise(
      LineAudience.addAudienceToAudienceGroup({
        audienceGroupId: group.audienceGroupId!,
        audiences: [{ id: "U00000000000000000000000000000002" }],
      }).pipe(Effect.provide(bot)),
    );

    const detail = await Effect.runPromise(
      LineAudience.getAudienceData({ audienceGroupId: group.audienceGroupId! }).pipe(
        Effect.provide(bot),
      ),
    );
    expect(detail.audienceGroup?.description).toBe("Distilled Audience");

    const groups = await Effect.runPromise(
      LineAudience.getAudienceGroups({ page: 1 }).pipe(Effect.provide(bot)),
    );
    expect(groups.audienceGroups?.some((g) => g.audienceGroupId === group.audienceGroupId)).toBe(
      true,
    );

    await Effect.runPromise(
      LineAudience.deleteAudienceGroup({ audienceGroupId: group.audienceGroupId! }).pipe(
        Effect.provide(bot),
      ),
    );

    // LIFF must reject Messaging API token and accept loginChannelAccessToken
    const wrongToken = await Effect.runPromiseExit(
      LineLiff.getAllLIFFApps({}).pipe(LineRetry.none, Effect.provide(bot)),
    );
    expect(wrongToken._tag).toBe("Failure");

    const emptyLiff = await Effect.runPromiseExit(
      LineLiff.getAllLIFFApps({}).pipe(LineRetry.none, Effect.provide(login)),
    );
    expect(emptyLiff._tag).toBe("Failure");

    const added = await Effect.runPromise(
      LineLiff.addLIFFApp({
        view: { type: "full", url: "http://localhost:5173/app" },
        description: "Distilled LIFF",
      }).pipe(Effect.provide(login)),
    );
    const allApps = await Effect.runPromise(
      LineLiff.getAllLIFFApps({}).pipe(Effect.provide(login)),
    );
    expect(allApps.apps?.map((app) => app.liffId)).toContain(added.liffId);

    await Effect.runPromise(
      LineLiff.updateLIFFApp({
        liffId: added.liffId,
        view: { type: "tall", url: "http://localhost:5173/updated" },
      }).pipe(Effect.provide(login)),
    );
    await Effect.runPromise(
      LineLiff.deleteLIFFApp({ liffId: added.liffId }).pipe(Effect.provide(login)),
    );
  });

  it("works for two bots of one provider, next to an unlinked login channel", async () => {
    current = await seed();
    const { sandbox, api } = current;
    const create = async (path: string, body: Record<string, unknown>) =>
      record((await api.post(`/_sandbox/${path}`, body)).json);
    const { providerId } = await create("providers", { name: "Shop" });
    const orders = await create("channels", { providerId, name: "Orders" });
    const support = await create("channels", { providerId, name: "Support" });
    const loginChannel = await create("login-channels", { providerId });
    const userId = text((await create("users", { channelId: orders["channelId"] }))["userId"]);
    const ordersBot = lineLayer(sandbox.url, text(orders["channelAccessToken"]));
    const supportBot = lineLayer(sandbox.url, text(support["channelAccessToken"]));
    const login = lineLayer(sandbox.url, text(loginChannel["loginChannelAccessToken"]));
    const push = LineMessaging.pushMessage({
      to: userId,
      messages: [{ type: "text", text: "hello" }],
    });
    const getProfile = LineMessaging.getProfile({ userId });

    expect((await Effect.runPromise(getProfile.pipe(Effect.provide(ordersBot)))).userId).toBe(
      userId,
    );
    await Effect.runPromise(push.pipe(Effect.provide(ordersBot)));

    // Not a friend yet: the push decodes as a success that reaches nobody.
    const lost = await Effect.runPromise(push.pipe(Effect.provide(supportBot)));
    expect(lost.sentMessages).toHaveLength(1);
    const hidden = await Effect.runPromise(
      getProfile.pipe(Effect.flip, LineRetry.none, Effect.provide(supportBot)),
    );
    expect(hidden._tag).toBe("NotFound");

    await api.post("/_sandbox/events", { channelId: support["channelId"], userId, type: "follow" });
    await Effect.runPromise(push.pipe(Effect.provide(supportBot)));
    expect((await Effect.runPromise(getProfile.pipe(Effect.provide(supportBot)))).userId).toBe(
      userId,
    );
    const { messages } = record(
      (await api.get(`/_sandbox/messages?direction=outbound&userId=${userId}`)).json,
    );
    expect(list(messages).map((message) => message["channelId"])).toEqual([
      orders["channelId"],
      support["channelId"],
    ]);

    const added = await Effect.runPromise(
      LineLiff.addLIFFApp({ view: { type: "full", url: "http://localhost:5173/app" } }).pipe(
        Effect.provide(login),
      ),
    );
    expect(added.liffId).toMatch(new RegExp(`^${text(loginChannel["loginChannelId"])}-`));
    const apps = await Effect.runPromise(LineLiff.getAllLIFFApps({}).pipe(Effect.provide(login)));
    expect(apps.apps?.map((app) => app.liffId)).toEqual([added.liffId]);
  });
});
