import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Exit, Layer } from "effect";
import { TestClock } from "effect/testing";
import { ConflictError } from "../src/errors.ts";
import { openDatabase, SandboxStore } from "../src/store.ts";

const memory = SandboxStore.layerAt(":memory:");

describe("SandboxStore", () => {
  it.effect("expires reply tokens after five minutes", () =>
    Effect.gen(function* () {
      const store = yield* SandboxStore;
      const channel = yield* store.createChannel({});
      const user = yield* store.createUser({ channelId: channel.channelId });
      const fresh = yield* store.createReplyToken(channel.channelId, user.userId);
      const stale = yield* store.createReplyToken(channel.channelId, user.userId);

      yield* TestClock.adjust("4 minutes");
      assert.strictEqual(yield* store.consumeReplyToken(channel.channelId, fresh), user.userId);

      yield* TestClock.adjust("1 minute");
      const expired = yield* Effect.exit(store.consumeReplyToken(channel.channelId, stale));
      assert.isTrue(Exit.isFailure(expired));
    }).pipe(Effect.provide(memory)),
  );

  it.effect("creates a LIFF app under a given ID and rejects a duplicate", () =>
    Effect.gen(function* () {
      const store = yield* SandboxStore;
      const channel = yield* store.createChannel({ loginChannelId: "2000000000" });
      const other = yield* store.createChannel({});
      const view = { view: { type: "full", url: "https://example.com/liff" } };

      const app = yield* store.createLiffApp(channel, view, "1111111111-Fixed01");
      assert.strictEqual(app.liffId, "1111111111-Fixed01");
      assert.strictEqual(
        (yield* store.getLiffApp(channel.channelId, "1111111111-Fixed01")).channelId,
        channel.channelId,
      );

      const duplicate = yield* Effect.flip(store.createLiffApp(other, view, "1111111111-Fixed01"));
      assert.instanceOf(duplicate, ConflictError);
      assert.strictEqual(duplicate.message, "LIFF app already exists");
    }).pipe(Effect.provide(memory)),
  );

  it.effect("accepts a retry key once per channel for 24 hours", () =>
    Effect.gen(function* () {
      const store = yield* SandboxStore;
      const channel = yield* store.createChannel({});
      const user = yield* store.createUser({ channelId: channel.channelId });
      const message = (messageId: string) => ({
        messageId,
        channelId: channel.channelId,
        userId: user.userId,
        direction: "outbound" as const,
        source: "push" as const,
        message: { type: "text", text: messageId },
      });
      const retry = (requestId: string) => ({
        channelId: channel.channelId,
        retryKey: "key",
        requestId,
      });

      assert.isUndefined(yield* store.insertMessages([message("1")], retry("first")));
      assert.deepStrictEqual(yield* store.insertMessages([message("2")], retry("second")), {
        acceptedRequestId: "first",
      });
      yield* TestClock.adjust("24 hours");
      assert.isUndefined(yield* store.insertMessages([message("3")], retry("third")));
      const sent = yield* store.listMessages({ channelId: channel.channelId });
      assert.deepStrictEqual(
        sent.map((m) => m.messageId),
        ["1", "3"],
      );
    }).pipe(Effect.provide(memory)),
  );

  it.effect("cascades channel deletion to users, messages and rich menus", () =>
    Effect.gen(function* () {
      const store = yield* SandboxStore;
      const channel = yield* store.createChannel({});
      const user = yield* store.createUser({ channelId: channel.channelId });
      yield* store.insertMessages([
        {
          messageId: "1",
          channelId: channel.channelId,
          userId: user.userId,
          direction: "outbound",
          source: "push",
          message: { type: "text", text: "hi" },
        },
      ]);
      yield* store.createRichMenu(channel.channelId, { name: "menu" });
      yield* store.deleteChannel(channel.channelId);

      assert.deepStrictEqual(yield* store.listUsers({}), []);
      assert.deepStrictEqual(yield* store.listMessages({}), []);
      assert.deepStrictEqual(yield* store.listRichMenus(channel.channelId), []);
    }).pipe(Effect.provide(memory)),
  );

  it.effect("persists channels, users and messages in a database file", () =>
    Effect.gen(function* () {
      const dir = yield* Effect.acquireRelease(
        Effect.sync(() => mkdtempSync(join(tmpdir(), "line-sandbox-"))),
        (path) => Effect.sync(() => rmSync(path, { recursive: true, force: true })),
      );
      const file = SandboxStore.layerAt(join(dir, "sandbox.db"));

      const seeded = yield* Effect.gen(function* () {
        const store = yield* SandboxStore;
        const channel = yield* store.createChannel({ name: "Persistent" });
        const user = yield* store.createUser({ channelId: channel.channelId, displayName: "Kept" });
        yield* store.insertMessages([
          {
            messageId: "42",
            channelId: channel.channelId,
            userId: user.userId,
            direction: "inbound",
            source: "user",
            message: { type: "text", text: "still here" },
          },
        ]);
        return { channel, user };
      }).pipe(Effect.provide(file));

      const reopened = yield* Effect.gen(function* () {
        const store = yield* SandboxStore;
        return {
          channel: yield* store.getChannel(seeded.channel.channelId),
          users: yield* store.listUsers({ channelId: seeded.channel.channelId }),
          messages: yield* store.listMessages({ channelId: seeded.channel.channelId }),
        };
      }).pipe(Effect.provide(Layer.fresh(file)));

      assert.deepStrictEqual(reopened.channel, seeded.channel);
      assert.deepStrictEqual(reopened.users, [seeded.user]);
      assert.strictEqual(reopened.messages.length, 1);
      assert.deepStrictEqual(reopened.messages[0]?.message, { type: "text", text: "still here" });
    }),
  );

  it.effect("gives channels from the first schema a login channel access token", () =>
    Effect.gen(function* () {
      const dir = yield* Effect.acquireRelease(
        Effect.sync(() => mkdtempSync(join(tmpdir(), "line-sandbox-"))),
        (path) => Effect.sync(() => rmSync(path, { recursive: true, force: true })),
      );
      const path = join(dir, "sandbox.db");
      // Rewind a fresh database to schema version 1 and add a channel as that version did.
      const db = openDatabase(path);
      db.exec(`
        DROP TABLE retry_keys;
        DROP INDEX channels_by_login_channel_access_token;
        ALTER TABLE channels DROP COLUMN login_channel_access_token;
        PRAGMA user_version = 1;
        INSERT INTO channels (channel_id, name, bot_user_id, basic_id, channel_secret,
          channel_access_token, login_channel_id, webhook_url, webhook_active, picture_url,
          created_at)
        VALUES ('1000000000', 'Old', 'U${"a".repeat(32)}', '@old', 's', 't', '2000000000',
          NULL, 1, NULL, 0);
      `);
      db.close();

      const channel = yield* Effect.gen(function* () {
        const store = yield* SandboxStore;
        return yield* store.getChannel("1000000000");
      }).pipe(Effect.provide(SandboxStore.layerAt(path)));
      assert.match(channel.loginChannelAccessToken, /^[0-9a-f]{96}$/);
      assert.notStrictEqual(channel.loginChannelAccessToken, channel.channelAccessToken);
    }),
  );
});
