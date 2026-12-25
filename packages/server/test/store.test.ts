import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Exit, Layer } from "effect";
import { TestClock } from "effect/testing";
import { ConflictError } from "../src/errors.ts";
import {
  deliveriesQuery,
  messagesQuery,
  migrate,
  openDatabase,
  SandboxStore,
} from "../src/store.ts";

const memory = SandboxStore.layerAt(":memory:");

const temporaryDatabase = Effect.acquireRelease(
  Effect.sync(() => mkdtempSync(join(tmpdir(), "line-sandbox-"))),
  (path) => Effect.sync(() => rmSync(path, { recursive: true, force: true })),
).pipe(Effect.map((dir) => join(dir, "sandbox.db")));

/** The rows of a table, row IDs included, in row ID order. */
const rows = (db: DatabaseSync, table: string) =>
  db.prepare(`SELECT rowid AS "_rowid", * FROM ${table} ORDER BY rowid`).all();

const tableNames = (db: DatabaseSync) =>
  db
    .prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
    .all()
    .map((row) => String(row["name"]));

const userVersion = (db: DatabaseSync) => db.prepare("PRAGMA user_version").get()?.["user_version"];

const foreignKeys = (db: DatabaseSync) => db.prepare("PRAGMA foreign_keys").get()?.["foreign_keys"];

const USER_A = `U${"a".repeat(32)}`;
const USER_B = `U${"b".repeat(32)}`;
const LONER = `U${"c".repeat(32)}`;
const IMAGE = new Uint8Array([1, 2, 3]);

/** A version 2 (v0.1.0) file with rows in every table, row IDs out of step with the sort order. */
const createVersion2 = (path: string) => {
  const db = new DatabaseSync(path);
  migrate(db, 2);
  const insert = (table: string, values: Readonly<Record<string, SQLInputValue>>) =>
    db
      .prepare(
        `INSERT INTO ${table} (${Object.keys(values).join(", ")})
         VALUES (${Object.keys(values)
           .map(() => "?")
           .join(", ")})`,
      )
      .run(...Object.values(values));
  for (const [id, label] of [
    ["9000000000", "First"],
    ["1000000000", "Second"],
  ] as const) {
    insert("channels", {
      channel_id: id,
      name: label,
      bot_user_id: `bot-${label}`,
      basic_id: `@${label}`,
      channel_secret: `secret-${label}`,
      channel_access_token: `token-${label}`,
      login_channel_id: `login-${label}`,
      login_channel_access_token: `login-token-${label}`,
      webhook_url: label === "First" ? "http://localhost:3000/webhook" : null,
      webhook_active: label === "First" ? 1 : 0,
      picture_url: null,
      created_at: 100,
    });
  }
  insert("liff_apps", {
    liff_id: "login-First-app",
    channel_id: "9000000000",
    body: '{"view":{"type":"full","url":"http://localhost:5173"}}',
    created_at: 110,
  });
  for (const [id, channelId] of [
    [USER_B, "9000000000"],
    [USER_A, "1000000000"],
    [LONER, null],
  ] as const) {
    insert("users", {
      user_id: id,
      display_name: `Name ${id.slice(0, 2)}`,
      picture_url: "https://example.com/p.png",
      status_message: "hi",
      language: "en",
      access_token: `user-token-${id.slice(0, 2)}`,
      channel_id: channelId,
      created_at: 120,
    });
  }
  for (const [channelId, userId, n] of [
    ["9000000000", USER_B, 1],
    ["1000000000", USER_A, 2],
  ] as const) {
    // A deleted message leaves a gap that AUTOINCREMENT must keep.
    for (const seq of [n * 10, n * 10 + 1]) {
      insert("messages", {
        seq,
        message_id: `message-${seq}`,
        channel_id: channelId,
        user_id: userId,
        direction: seq % 2 === 0 ? "inbound" : "outbound",
        source: seq % 2 === 0 ? "user" : "push",
        message: `{"type":"text","text":"${seq}"}`,
        created_at: 130,
      });
    }
    insert("message_contents", {
      message_id: `message-${n * 10}`,
      channel_id: channelId,
      content_type: "image/png",
      data: IMAGE,
    });
    insert("reply_tokens", {
      token: `reply-${n}`,
      channel_id: channelId,
      user_id: userId,
      expires_at: 999,
      used_at: n === 1 ? 140 : null,
    });
    insert("webhook_deliveries", {
      channel_id: channelId,
      url: "http://localhost:3000/webhook",
      request_body: "{}",
      status_code: 200,
      success: 1,
      reason: "OK",
      latency_ms: 5,
      response_body: "ok",
      error: null,
      created_at: 150,
    });
    insert("richmenus", {
      rich_menu_id: `richmenu-${n}`,
      channel_id: channelId,
      body: '{"name":"Main"}',
      image_content_type: "image/png",
      image: IMAGE,
      created_at: 160,
    });
    insert("default_richmenus", { channel_id: channelId, rich_menu_id: `richmenu-${n}` });
    insert("user_richmenus", {
      channel_id: channelId,
      user_id: userId,
      rich_menu_id: `richmenu-${n}`,
    });
    insert("audience_groups", {
      audience_group_id: n,
      channel_id: channelId,
      description: "VIP",
      audiences: `["${userId}"]`,
      created_at: 170,
    });
    insert("retry_keys", {
      channel_id: channelId,
      retry_key: `key-${n}`,
      request_id: `request-${n}`,
      created_at: 180,
    });
  }
  db.exec("DELETE FROM messages WHERE seq = 21");
  return db;
};

const UNTOUCHED = [
  "messages",
  "message_contents",
  "reply_tokens",
  "webhook_deliveries",
  "richmenus",
  "default_richmenus",
  "user_richmenus",
  "audience_groups",
  "retry_keys",
  "sqlite_sequence",
] as const;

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

      const app = yield* store.createLiffApp("2000000000", view, "1111111111-Fixed01");
      assert.strictEqual(channel.loginChannelId, "2000000000");
      assert.strictEqual(app.liffId, "1111111111-Fixed01");
      assert.strictEqual(
        (yield* store.getLiffApp("2000000000", "1111111111-Fixed01")).loginChannelId,
        "2000000000",
      );

      const duplicate = yield* Effect.flip(
        store.createLiffApp(other.loginChannelId ?? "", view, "1111111111-Fixed01"),
      );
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
      const path = yield* temporaryDatabase;
      const db = new DatabaseSync(path);
      migrate(db, 1);
      db.exec(`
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
      assert.match(channel.loginChannelAccessToken ?? "", /^[0-9a-f]{96}$/);
      assert.notStrictEqual(channel.loginChannelAccessToken, channel.channelAccessToken);
    }),
  );

  it.effect("turns foreign keys on for a new and an up-to-date file", () =>
    Effect.gen(function* () {
      const path = yield* temporaryDatabase;
      for (const _ of ["new", "up to date"]) {
        const db = openDatabase(path);
        assert.strictEqual(foreignKeys(db), 1);
        db.close();
      }
    }),
  );

  // A migration that drops a parent table with foreign keys on empties its children without an
  // error, and `foreign_key_check` stays clean. Only comparing rows catches it.
  it.effect("upgrades a v0.1.0 file without losing a row", () =>
    Effect.gen(function* () {
      const path = yield* temporaryDatabase;
      const old = createVersion2(path);
      const before = Object.fromEntries(UNTOUCHED.map((table) => [table, rows(old, table)]));
      const channels = rows(old, "channels");
      const users = rows(old, "users");
      const apps = rows(old, "liff_apps");
      old.close();

      const db = new DatabaseSync(path);
      migrate(db, 3);
      assert.strictEqual(userVersion(db), 3);
      assert.strictEqual(foreignKeys(db), 1);
      assert.deepStrictEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
      for (const table of UNTOUCHED) {
        assert.isAbove(before[table]?.length ?? 0, 1, table);
        assert.deepStrictEqual(rows(db, table), before[table], table);
      }
      db.close();

      const pick = (row: object, keys: ReadonlyArray<string>) =>
        Object.fromEntries(Object.entries(row).filter(([key]) => keys.includes(key)));
      yield* Effect.gen(function* () {
        const store = yield* SandboxStore;
        const providers = yield* store.listProviders();
        assert.deepStrictEqual(
          yield* store.listChannels(),
          channels.map((row, index) => ({
            channelId: String(row["channel_id"]),
            providerId: providers[index]?.providerId ?? "",
            name: String(row["name"]),
            botUserId: String(row["bot_user_id"]),
            basicId: String(row["basic_id"]),
            channelSecret: String(row["channel_secret"]),
            channelAccessToken: String(row["channel_access_token"]),
            loginChannelId: String(row["login_channel_id"]),
            loginChannelAccessToken: String(row["login_channel_access_token"]),
            webhookUrl: row["webhook_url"] === null ? null : String(row["webhook_url"]),
            webhookActive: row["webhook_active"] === 1,
            pictureUrl: null,
            createdAt: 100,
          })),
        );
        assert.deepStrictEqual(
          providers.map((provider) => [provider.name, provider.autoCreated]),
          [
            ["First", true],
            ["Second", true],
            ["Unassigned users", true],
          ],
        );
        for (const provider of providers) {
          assert.match(provider.providerId, /^prov_[0-9a-f]{16}$/);
        }
        assert.deepStrictEqual(
          (yield* store.listLiffApps()).map((app) => [app.liffId, app.loginChannelId, app.body]),
          apps.map((row) => [row["liff_id"], "login-First", JSON.parse(String(row["body"]))]),
        );

        const people = yield* store.listUsers({});
        assert.deepStrictEqual(
          people.map((user) => [user.userId, user.displayName, user.accessToken, user.createdAt]),
          users.map((row) => [
            row["user_id"],
            row["display_name"],
            row["access_token"],
            row["created_at"],
          ]),
        );
        assert.deepStrictEqual(
          people.map((user) => pick(user, ["pictureUrl", "statusMessage", "language"])),
          users.map(() => ({
            pictureUrl: "https://example.com/p.png",
            statusMessage: "hi",
            language: "en",
          })),
        );
        assert.deepStrictEqual(
          people.map((user) => [user.channelId, user.loginChannelId, user.followedChannelIds]),
          [
            ["9000000000", "login-First", ["9000000000"]],
            ["1000000000", "login-Second", ["1000000000"]],
            [null, people[2]?.loginChannelId ?? null, []],
          ],
        );
        assert.match(people[2]?.loginChannelId ?? "", /^\d{10}$/);
        assert.strictEqual((yield* store.findUserByToken("user-token-Uc"))?.userId, LONER);
      }).pipe(Effect.provide(SandboxStore.layerAt(path)));
    }),
  );

  it.effect("records whose event each stored webhook delivery was, and changes nothing else", () =>
    Effect.gen(function* () {
      const path = yield* temporaryDatabase;
      const old = createVersion2(path);
      migrate(old, 3);
      old.exec("DELETE FROM webhook_deliveries");
      const source = (userId: unknown) => ({ events: [{ source: { type: "user", userId } }] });
      const deliveries: ReadonlyArray<readonly [string, unknown, string | null]> = [
        ["9000000000", { destination: "bot", ...source(USER_B) }, USER_B],
        ["9000000000", { destination: "bot", events: [] }, null],
        ["1000000000", { destination: "bot", ...source(USER_A) }, USER_A],
        // The log keeps the deliveries of users who have been deleted since.
        ["1000000000", source(`U${"d".repeat(32)}`), `U${"d".repeat(32)}`],
        ["1000000000", source(42), null],
        ["1000000000", {}, null],
      ];
      for (const [channelId, body] of deliveries) {
        old
          .prepare(
            `INSERT INTO webhook_deliveries (channel_id, url, request_body, status_code, success,
               reason, latency_ms, response_body, error, created_at)
             VALUES (?, 'http://localhost:3000/webhook', ?, 500, 0, 'ERROR_STATUS_CODE', 5, 'no',
               'failed', 150)`,
          )
          .run(channelId, JSON.stringify(body));
      }
      const tables = [...tableNames(old), "sqlite_sequence"];
      const before = Object.fromEntries(tables.map((table) => [table, rows(old, table)]));
      old.close();

      const db = openDatabase(path);
      assert.strictEqual(userVersion(db), 4);
      assert.deepStrictEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
      for (const table of tables) {
        assert.isAbove(before[table]?.length ?? 0, 0, table);
        const expected = before[table]?.map((row, index) =>
          table === "webhook_deliveries"
            ? { ...row, user_id: deliveries[index]?.[2] ?? null }
            : { ...row },
        );
        assert.deepStrictEqual(
          rows(db, table).map((row) => ({ ...row })),
          expected,
          table,
        );
      }
      db.close();

      yield* Effect.gen(function* () {
        const store = yield* SandboxStore;
        const listed = yield* store.listDeliveries({ channelId: "9000000000" });
        assert.deepStrictEqual(
          listed.map((delivery) => delivery.userId),
          [null, USER_B],
        );
        const own = yield* store.listDeliveries({ channelId: "9000000000", userId: USER_B });
        assert.deepStrictEqual(
          own.map((delivery) => delivery.requestBody),
          [deliveries[0]?.[1]],
        );
      }).pipe(Effect.provide(SandboxStore.layerAt(path)));
    }),
  );

  it("lists messages and deliveries from an index, without sorting", () => {
    const db = openDatabase(":memory:");
    const plan = (query: ReturnType<typeof messagesQuery>) =>
      db
        .prepare(`EXPLAIN QUERY PLAN ${query.sql}`)
        .all(...query.params)
        .map((row) => String(row["detail"]));
    const channelId = "1000000000";
    const search = (table: string, index: string, columns: string) =>
      `SEARCH ${table} USING INDEX ${index} (${columns})`;

    // A TEMP B-TREE in a delivery plan, or before the outer SCAN in a message plan, means that
    // SQLite reads every row of the channel to return the last few.
    assert.deepStrictEqual(plan(deliveriesQuery({ channelId })), [
      search("webhook_deliveries", "webhook_deliveries_by_channel", "channel_id=?"),
    ]);
    assert.deepStrictEqual(plan(deliveriesQuery({ channelId, userId: USER_A })), [
      search(
        "webhook_deliveries",
        "webhook_deliveries_by_channel_user",
        "channel_id=? AND user_id=?",
      ),
    ]);
    const messagePlans = [
      [{ channelId }, search("messages", "messages_by_channel", "channel_id=?")],
      [
        { channelId, userId: USER_A },
        search("messages", "messages_by_channel_user", "channel_id=? AND user_id=?"),
      ],
    ] as const;
    for (const [filter, expected] of messagePlans) {
      const details = plan(messagesQuery(filter));
      assert.include(details, expected);
      // The outer query puts the last few back in order; the inner one must not sort.
      const inner = details.slice(0, details.indexOf("SCAN (subquery-1)"));
      assert.isFalse(
        inner.some((detail) => detail.includes("TEMP B-TREE")),
        details.join("\n"),
      );
    }
    db.close();
  });

  it.effect("applies only the filters it is given", () =>
    Effect.gen(function* () {
      const store = yield* SandboxStore;
      const first = yield* store.createChannel({ liffEndpointUrl: "http://localhost:5173" });
      const second = yield* store.createChannel({ liffEndpointUrl: "http://localhost:5174" });
      const alice = yield* store.createUser({ channelId: first.channelId });
      const bob = yield* store.createUser({ channelId: second.channelId });
      yield* store.insertMessages(
        (
          [
            ["1", first, alice, "inbound"],
            ["2", first, alice, "outbound"],
            ["3", second, bob, "inbound"],
            ["4", second, bob, "outbound"],
          ] as const
        ).map(([messageId, channel, user, direction]) => ({
          messageId,
          channelId: channel.channelId,
          userId: user.userId,
          direction,
          source: direction === "inbound" ? ("user" as const) : ("push" as const),
          message: {},
        })),
      );
      const { channelId } = first;
      const { userId } = bob;
      for (const [filter, expected] of [
        [{}, ["1", "2", "3", "4"]],
        [{ limit: 3 }, ["2", "3", "4"]],
        [{ channelId }, ["1", "2"]],
        [{ userId }, ["3", "4"]],
        [{ direction: "inbound" }, ["1", "3"]],
        [{ channelId, direction: "outbound" }, ["2"]],
        [{ channelId, userId }, []],
      ] as const) {
        const found = yield* store.listMessages(filter);
        assert.deepStrictEqual(
          found.map((message) => message.messageId),
          [...expected],
        );
      }

      const { loginChannelId, providerId } = first;
      assert.isString(loginChannelId);
      for (const filter of [
        { channelId },
        { loginChannelId: loginChannelId ?? "" },
        { providerId },
        { channelId, loginChannelId: loginChannelId ?? "", providerId },
      ]) {
        const found = yield* store.listUsers(filter);
        assert.deepStrictEqual(
          found.map((user) => user.userId),
          [alice.userId],
        );
      }
      assert.strictEqual((yield* store.listUsers({})).length, 2);
      assert.deepStrictEqual(yield* store.listUsers({ channelId: "missing" }), []);
      assert.deepStrictEqual(
        yield* store.listUsers({ channelId, providerId: second.providerId }),
        [],
      );
      assert.strictEqual((yield* store.listChannels({ providerId })).length, 1);
      assert.strictEqual((yield* store.listLoginChannels({ providerId })).length, 1);
      assert.strictEqual((yield* store.listLiffApps(loginChannelId ?? "")).length, 1);
      assert.strictEqual((yield* store.listLiffApps()).length, 2);
    }).pipe(Effect.provide(memory)),
  );

  it.effect("makes no provider for unassigned users when there are none", () =>
    Effect.gen(function* () {
      const path = yield* temporaryDatabase;
      const old = createVersion2(path);
      old.exec("DELETE FROM users WHERE channel_id IS NULL");
      old.close();
      const db = openDatabase(path);
      assert.deepStrictEqual(
        rows(db, "providers").map((row) => row["name"]),
        ["First", "Second"],
      );
      db.close();
    }),
  );

  it.effect("leaves the file at its old version when a migration fails", () =>
    Effect.gen(function* () {
      const path = yield* temporaryDatabase;
      const old = createVersion2(path);
      old.exec("PRAGMA foreign_keys = OFF");
      old.exec("UPDATE retry_keys SET channel_id = 'missing' WHERE retry_key = 'key-1'");
      const schema = old.prepare("SELECT sql FROM sqlite_schema ORDER BY rowid").all();
      const channels = rows(old, "channels");
      old.close();

      const failure = yield* Effect.flip(
        Effect.scoped(Layer.build(SandboxStore.layerAt(path))).pipe(Effect.asVoid),
      );
      assert.include(String(failure.cause), "migration 3 broke a foreign key");

      const db = new DatabaseSync(path);
      assert.strictEqual(userVersion(db), 2);
      assert.deepStrictEqual(
        db.prepare("SELECT sql FROM sqlite_schema ORDER BY rowid").all(),
        schema,
      );
      assert.deepStrictEqual(rows(db, "channels"), channels);
      assert.throws(() => migrate(db), /broke a foreign key/);
      assert.strictEqual(foreignKeys(db), 1);
      db.close();
    }),
  );

  it.effect("resets every table in the schema", () =>
    Effect.gen(function* () {
      const path = yield* temporaryDatabase;
      createVersion2(path).close();
      const counts = () => {
        const db = openDatabase(path);
        const result = tableNames(db).map((table) => [table, rows(db, table).length] as const);
        db.close();
        return result;
      };
      for (const [table, count] of counts()) {
        assert.isAbove(count, 0, `seed ${table}, or this test proves nothing about it`);
      }
      yield* Effect.gen(function* () {
        const store = yield* SandboxStore;
        yield* store.reset();
      }).pipe(Effect.provide(SandboxStore.layerAt(path)));
      for (const [table, count] of counts()) {
        assert.strictEqual(count, 0, table);
      }
    }),
  );
});
