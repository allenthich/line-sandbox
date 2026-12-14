import { DatabaseSync, type SQLInputValue, type SQLOutputValue } from "node:sqlite";
import { Clock, Context, Effect, Layer } from "effect";
import { SandboxSettings } from "./config.ts";
import { ConflictError, BadRequestError, NotFoundError, StoreError } from "./errors.ts";
import * as Ids from "./ids.ts";

export interface Channel {
  readonly channelId: string;
  readonly name: string;
  readonly botUserId: string;
  readonly basicId: string;
  readonly channelSecret: string;
  readonly channelAccessToken: string;
  readonly loginChannelId: string;
  /** The paired LINE Login channel's access token, for the LIFF server API. */
  readonly loginChannelAccessToken: string;
  readonly webhookUrl: string | null;
  readonly webhookActive: boolean;
  readonly pictureUrl: string | null;
  readonly createdAt: number;
}

export interface CreateChannelInput {
  readonly name?: string | undefined;
  readonly webhookUrl?: string | null | undefined;
  readonly webhookActive?: boolean | undefined;
  readonly pictureUrl?: string | null | undefined;
  readonly channelId?: string | undefined;
  readonly channelSecret?: string | undefined;
  readonly channelAccessToken?: string | undefined;
  readonly loginChannelId?: string | undefined;
  readonly loginChannelAccessToken?: string | undefined;
  readonly botUserId?: string | undefined;
  readonly basicId?: string | undefined;
}

export interface UpdateChannelInput {
  readonly name?: string | undefined;
  readonly webhookUrl?: string | null | undefined;
  readonly webhookActive?: boolean | undefined;
  readonly pictureUrl?: string | null | undefined;
}

export interface SandboxUser {
  readonly userId: string;
  readonly displayName: string;
  readonly pictureUrl: string | null;
  readonly statusMessage: string | null;
  readonly language: string;
  readonly accessToken: string;
  readonly channelId: string | null;
  readonly loginChannelId: string | null;
  readonly createdAt: number;
}

export interface CreateUserInput {
  readonly displayName?: string | undefined;
  readonly pictureUrl?: string | null | undefined;
  readonly statusMessage?: string | null | undefined;
  readonly language?: string | undefined;
  readonly channelId?: string | undefined;
  readonly loginChannelId?: string | undefined;
  readonly userId?: string | undefined;
  readonly accessToken?: string | undefined;
}

export type Direction = "inbound" | "outbound";
export type MessageSource = "user" | "reply" | "push" | "multicast" | "broadcast";

export interface StoredMessage {
  readonly seq: number;
  readonly messageId: string;
  readonly channelId: string;
  readonly userId: string;
  readonly direction: Direction;
  readonly source: MessageSource;
  readonly message: unknown;
  readonly createdAt: number;
}

export interface NewMessage {
  readonly messageId: string;
  readonly channelId: string;
  readonly userId: string;
  readonly direction: Direction;
  readonly source: MessageSource;
  readonly message: unknown;
}

export interface MessageFilter {
  readonly channelId?: string | undefined;
  readonly userId?: string | undefined;
  readonly direction?: Direction | undefined;
  readonly limit?: number | undefined;
}

export interface Content {
  readonly contentType: string;
  readonly data: Uint8Array;
}

export type DeliveryReason =
  | "OK"
  | "ERROR_STATUS_CODE"
  | "REQUEST_TIMEOUT"
  | "COULD_NOT_CONNECT"
  | "UNCLASSIFIED";

export interface WebhookDelivery {
  readonly id: number;
  readonly channelId: string;
  readonly url: string;
  readonly requestBody: unknown;
  readonly statusCode: number | null;
  readonly success: boolean;
  readonly reason: DeliveryReason;
  readonly latencyMs: number;
  readonly responseBody: string | null;
  readonly error: string | null;
  readonly createdAt: number;
}

export type NewDelivery = Omit<WebhookDelivery, "id" | "createdAt">;

export interface RichMenu {
  readonly richMenuId: string;
  readonly channelId: string;
  readonly body: Readonly<Record<string, unknown>>;
  readonly imageContentType: string | null;
  readonly createdAt: number;
}

export interface AudienceGroup {
  readonly audienceGroupId: number;
  readonly channelId: string;
  readonly description: string;
  readonly audiences: ReadonlyArray<string>;
  readonly createdAt: number;
}

export interface LiffApp {
  readonly liffId: string;
  readonly channelId: string;
  readonly body: Readonly<Record<string, unknown>>;
  readonly createdAt: number;
}

type Row = Record<string, SQLOutputValue>;

const MIGRATIONS: ReadonlyArray<string> = [
  `
  CREATE TABLE channels (
    channel_id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    bot_user_id TEXT NOT NULL UNIQUE,
    basic_id TEXT NOT NULL,
    channel_secret TEXT NOT NULL,
    channel_access_token TEXT NOT NULL UNIQUE,
    login_channel_id TEXT NOT NULL UNIQUE,
    webhook_url TEXT,
    webhook_active INTEGER NOT NULL,
    picture_url TEXT,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE users (
    user_id TEXT PRIMARY KEY,
    display_name TEXT NOT NULL,
    picture_url TEXT,
    status_message TEXT,
    language TEXT NOT NULL,
    access_token TEXT NOT NULL UNIQUE,
    channel_id TEXT REFERENCES channels ON DELETE CASCADE,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE messages (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    message_id TEXT NOT NULL,
    channel_id TEXT NOT NULL REFERENCES channels ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users ON DELETE CASCADE,
    direction TEXT NOT NULL CHECK (direction IN ('inbound', 'outbound')),
    source TEXT NOT NULL,
    message TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX messages_by_channel_user ON messages (channel_id, user_id, seq);
  CREATE TABLE message_contents (
    message_id TEXT PRIMARY KEY,
    channel_id TEXT NOT NULL REFERENCES channels ON DELETE CASCADE,
    content_type TEXT NOT NULL,
    data BLOB NOT NULL
  );
  CREATE TABLE reply_tokens (
    token TEXT PRIMARY KEY,
    channel_id TEXT NOT NULL REFERENCES channels ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users ON DELETE CASCADE,
    expires_at INTEGER NOT NULL,
    used_at INTEGER
  );
  CREATE TABLE webhook_deliveries (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    channel_id TEXT NOT NULL REFERENCES channels ON DELETE CASCADE,
    url TEXT NOT NULL,
    request_body TEXT NOT NULL,
    status_code INTEGER,
    success INTEGER NOT NULL,
    reason TEXT NOT NULL,
    latency_ms INTEGER NOT NULL,
    response_body TEXT,
    error TEXT,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE richmenus (
    rich_menu_id TEXT PRIMARY KEY,
    channel_id TEXT NOT NULL REFERENCES channels ON DELETE CASCADE,
    body TEXT NOT NULL,
    image_content_type TEXT,
    image BLOB,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE default_richmenus (
    channel_id TEXT PRIMARY KEY REFERENCES channels ON DELETE CASCADE,
    rich_menu_id TEXT NOT NULL REFERENCES richmenus ON DELETE CASCADE
  );
  CREATE TABLE user_richmenus (
    channel_id TEXT NOT NULL REFERENCES channels ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users ON DELETE CASCADE,
    rich_menu_id TEXT NOT NULL REFERENCES richmenus ON DELETE CASCADE,
    PRIMARY KEY (channel_id, user_id)
  );
  CREATE TABLE audience_groups (
    audience_group_id INTEGER PRIMARY KEY,
    channel_id TEXT NOT NULL REFERENCES channels ON DELETE CASCADE,
    description TEXT NOT NULL,
    audiences TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE liff_apps (
    liff_id TEXT PRIMARY KEY,
    channel_id TEXT NOT NULL REFERENCES channels ON DELETE CASCADE,
    body TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  `,
  `
  ALTER TABLE channels ADD COLUMN login_channel_access_token TEXT;
  UPDATE channels SET login_channel_access_token = lower(hex(randomblob(48)));
  CREATE UNIQUE INDEX channels_by_login_channel_access_token
    ON channels (login_channel_access_token);
  CREATE TABLE retry_keys (
    channel_id TEXT NOT NULL REFERENCES channels ON DELETE CASCADE,
    retry_key TEXT NOT NULL,
    request_id TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (channel_id, retry_key)
  );
  `,
];

// Child tables first, so reset() never trips a foreign key.
const TABLES = [
  "retry_keys",
  "user_richmenus",
  "default_richmenus",
  "richmenus",
  "reply_tokens",
  "message_contents",
  "messages",
  "webhook_deliveries",
  "audience_groups",
  "liff_apps",
  "users",
  "channels",
] as const;

const REPLY_TOKEN_TTL_MS = 5 * 60 * 1000;
const RETRY_KEY_TTL_MS = 24 * 60 * 60 * 1000;

const str = (row: Row, key: string): string => String(row[key] ?? "");
const strOrNull = (row: Row, key: string): string | null => {
  const value = row[key];
  return value === null || value === undefined ? null : String(value);
};
const num = (row: Row, key: string): number => Number(row[key] ?? 0);
const parseJson = (row: Row, key: string): unknown => JSON.parse(str(row, key));
const parseObject = (row: Row, key: string): Readonly<Record<string, unknown>> => {
  const value = parseJson(row, key);
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : {};
};
const parseStrings = (row: Row, key: string): ReadonlyArray<string> => {
  const value = parseJson(row, key);
  return Array.isArray(value) ? value.map(String) : [];
};

const toChannel = (row: Row): Channel => ({
  channelId: str(row, "channel_id"),
  name: str(row, "name"),
  botUserId: str(row, "bot_user_id"),
  basicId: str(row, "basic_id"),
  channelSecret: str(row, "channel_secret"),
  channelAccessToken: str(row, "channel_access_token"),
  loginChannelId: str(row, "login_channel_id"),
  loginChannelAccessToken: str(row, "login_channel_access_token"),
  webhookUrl: strOrNull(row, "webhook_url"),
  webhookActive: num(row, "webhook_active") === 1,
  pictureUrl: strOrNull(row, "picture_url"),
  createdAt: num(row, "created_at"),
});

const toUser = (row: Row): SandboxUser => ({
  userId: str(row, "user_id"),
  displayName: str(row, "display_name"),
  pictureUrl: strOrNull(row, "picture_url"),
  statusMessage: strOrNull(row, "status_message"),
  language: str(row, "language"),
  accessToken: str(row, "access_token"),
  channelId: strOrNull(row, "channel_id"),
  loginChannelId: strOrNull(row, "login_channel_id"),
  createdAt: num(row, "created_at"),
});

const toMessage = (row: Row): StoredMessage => ({
  seq: num(row, "seq"),
  messageId: str(row, "message_id"),
  channelId: str(row, "channel_id"),
  userId: str(row, "user_id"),
  direction: str(row, "direction") === "inbound" ? "inbound" : "outbound",
  source: toSource(str(row, "source")),
  message: parseJson(row, "message"),
  createdAt: num(row, "created_at"),
});

const SOURCES: ReadonlyArray<MessageSource> = ["user", "reply", "push", "multicast", "broadcast"];
const toSource = (value: string): MessageSource =>
  SOURCES.find((source) => source === value) ?? "push";

const REASONS: ReadonlyArray<DeliveryReason> = [
  "OK",
  "ERROR_STATUS_CODE",
  "REQUEST_TIMEOUT",
  "COULD_NOT_CONNECT",
];

const toDelivery = (row: Row): WebhookDelivery => {
  const statusCode = row["status_code"];
  return {
    id: num(row, "id"),
    channelId: str(row, "channel_id"),
    url: str(row, "url"),
    requestBody: parseJson(row, "request_body"),
    statusCode: statusCode === null || statusCode === undefined ? null : Number(statusCode),
    success: num(row, "success") === 1,
    reason: REASONS.find((reason) => reason === str(row, "reason")) ?? "UNCLASSIFIED",
    latencyMs: num(row, "latency_ms"),
    responseBody: strOrNull(row, "response_body"),
    error: strOrNull(row, "error"),
    createdAt: num(row, "created_at"),
  };
};

const toRichMenu = (row: Row): RichMenu => ({
  richMenuId: str(row, "rich_menu_id"),
  channelId: str(row, "channel_id"),
  body: parseObject(row, "body"),
  imageContentType: strOrNull(row, "image_content_type"),
  createdAt: num(row, "created_at"),
});

const toAudienceGroup = (row: Row): AudienceGroup => ({
  audienceGroupId: num(row, "audience_group_id"),
  channelId: str(row, "channel_id"),
  description: str(row, "description"),
  audiences: parseStrings(row, "audiences"),
  createdAt: num(row, "created_at"),
});

const toLiffApp = (row: Row): LiffApp => ({
  liffId: str(row, "liff_id"),
  channelId: str(row, "channel_id"),
  body: parseObject(row, "body"),
  createdAt: num(row, "created_at"),
});

const toContent = (row: Row): Content => {
  const data = row["data"];
  return {
    contentType: str(row, "content_type"),
    data: data instanceof Uint8Array ? data : new Uint8Array(),
  };
};

const isUniqueViolation = (cause: unknown) =>
  cause instanceof Error && cause.message.includes("UNIQUE constraint failed");

const USER_COLUMNS = `u.*, c.login_channel_id AS login_channel_id`;
const USER_FROM = `users u LEFT JOIN channels c ON c.channel_id = u.channel_id`;

export const openDatabase = (path: string) => {
  const db = new DatabaseSync(path);
  db.exec("PRAGMA foreign_keys = ON");
  if (path !== ":memory:") {
    db.exec("PRAGMA journal_mode = WAL");
  }
  const version = Number(db.prepare("PRAGMA user_version").get()?.["user_version"] ?? 0);
  MIGRATIONS.slice(version).forEach((migration, index) => {
    db.exec("BEGIN");
    try {
      db.exec(migration);
      db.exec(`PRAGMA user_version = ${version + index + 1}`);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  });
  return db;
};

const make = (db: DatabaseSync) => {
  const attempt = <A>(f: () => A) =>
    Effect.try({ try: f, catch: (cause) => new StoreError({ cause }) });
  const run = (sql: string, ...params: ReadonlyArray<SQLInputValue>) =>
    attempt(() => db.prepare(sql).run(...params));
  const get = (sql: string, ...params: ReadonlyArray<SQLInputValue>) =>
    attempt((): Row | undefined => db.prepare(sql).get(...params));
  const all = (sql: string, ...params: ReadonlyArray<SQLInputValue>) =>
    attempt((): ReadonlyArray<Row> => db.prepare(sql).all(...params));
  const insert = (what: string, sql: string, ...params: ReadonlyArray<SQLInputValue>) =>
    Effect.try({
      try: () => db.prepare(sql).run(...params),
      catch: (cause) =>
        isUniqueViolation(cause)
          ? new ConflictError({ message: `${what} already exists` })
          : new StoreError({ cause }),
    });
  const required = <A>(row: Row | undefined, toValue: (row: Row) => A, message: string) =>
    row === undefined ? Effect.fail(new NotFoundError({ message })) : Effect.succeed(toValue(row));
  const transaction = <A>(f: () => A) =>
    attempt(() => {
      db.exec("BEGIN");
      try {
        const result = f();
        db.exec("COMMIT");
        return result;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    });

  const getChannel = Effect.fn("SandboxStore.getChannel")(function* (channelId: string) {
    const row = yield* get("SELECT * FROM channels WHERE channel_id = ?", channelId);
    return yield* required(row, toChannel, "Channel not found");
  });

  const findChannelByToken = Effect.fn("SandboxStore.findChannelByToken")(function* (
    token: string,
  ) {
    const row = yield* get("SELECT * FROM channels WHERE channel_access_token = ?", token);
    return row === undefined ? undefined : toChannel(row);
  });

  const findChannelByLoginToken = Effect.fn("SandboxStore.findChannelByLoginToken")(function* (
    token: string,
  ) {
    const row = yield* get("SELECT * FROM channels WHERE login_channel_access_token = ?", token);
    return row === undefined ? undefined : toChannel(row);
  });

  const findChannelByLoginChannelId = Effect.fn("SandboxStore.findChannelByLoginChannelId")(
    function* (loginChannelId: string) {
      const row = yield* get("SELECT * FROM channels WHERE login_channel_id = ?", loginChannelId);
      return yield* required(row, toChannel, "Login channel not found");
    },
  );

  const createChannel = Effect.fn("SandboxStore.createChannel")(function* (
    input: CreateChannelInput,
  ) {
    const now = yield* Clock.currentTimeMillis;
    const channelId = input.channelId ?? Ids.newChannelId();
    yield* insert(
      "Channel",
      `INSERT INTO channels (channel_id, name, bot_user_id, basic_id, channel_secret,
         channel_access_token, login_channel_id, login_channel_access_token, webhook_url,
         webhook_active, picture_url, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      channelId,
      input.name ?? `Sandbox Bot ${channelId.slice(-4)}`,
      input.botUserId ?? Ids.newUserId(),
      input.basicId ?? Ids.newBasicId(),
      input.channelSecret ?? Ids.newChannelSecret(),
      input.channelAccessToken ?? Ids.newAccessToken(),
      input.loginChannelId ?? Ids.newChannelId(),
      input.loginChannelAccessToken ?? Ids.newAccessToken(),
      input.webhookUrl ?? null,
      input.webhookActive === false ? 0 : 1,
      input.pictureUrl ?? null,
      now,
    );
    return yield* getChannel(channelId);
  });

  const listChannels = Effect.fn("SandboxStore.listChannels")(function* () {
    const rows = yield* all("SELECT * FROM channels ORDER BY rowid");
    return rows.map(toChannel);
  });

  const updateChannel = Effect.fn("SandboxStore.updateChannel")(function* (
    channelId: string,
    patch: UpdateChannelInput,
  ) {
    const current = yield* getChannel(channelId);
    yield* run(
      `UPDATE channels SET name = ?, webhook_url = ?, webhook_active = ?, picture_url = ?
       WHERE channel_id = ?`,
      patch.name ?? current.name,
      patch.webhookUrl === undefined ? current.webhookUrl : patch.webhookUrl,
      (patch.webhookActive ?? current.webhookActive) ? 1 : 0,
      patch.pictureUrl === undefined ? current.pictureUrl : patch.pictureUrl,
      channelId,
    );
    return yield* getChannel(channelId);
  });

  const deleteChannel = Effect.fn("SandboxStore.deleteChannel")(function* (channelId: string) {
    const result = yield* run("DELETE FROM channels WHERE channel_id = ?", channelId);
    if (result.changes === 0) {
      return yield* new NotFoundError({ message: "Channel not found" });
    }
  });

  const getUser = Effect.fn("SandboxStore.getUser")(function* (userId: string) {
    const row = yield* get(`SELECT ${USER_COLUMNS} FROM ${USER_FROM} WHERE u.user_id = ?`, userId);
    return yield* required(row, toUser, "Not found");
  });

  const findUserByToken = Effect.fn("SandboxStore.findUserByToken")(function* (token: string) {
    const row = yield* get(
      `SELECT ${USER_COLUMNS} FROM ${USER_FROM} WHERE u.access_token = ?`,
      token,
    );
    return row === undefined ? undefined : toUser(row);
  });

  const createUser = Effect.fn("SandboxStore.createUser")(function* (input: CreateUserInput) {
    const now = yield* Clock.currentTimeMillis;
    const channel =
      input.channelId !== undefined
        ? yield* getChannel(input.channelId)
        : input.loginChannelId !== undefined
          ? yield* findChannelByLoginChannelId(input.loginChannelId)
          : undefined;
    if (
      channel !== undefined &&
      input.loginChannelId !== undefined &&
      channel.loginChannelId !== input.loginChannelId
    ) {
      return yield* new BadRequestError({
        message: "loginChannelId does not belong to channelId",
      });
    }
    const userId = input.userId ?? Ids.newUserId();
    yield* insert(
      "User",
      `INSERT INTO users (user_id, display_name, picture_url, status_message, language,
         access_token, channel_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      userId,
      input.displayName ?? `User ${userId.slice(1, 5)}`,
      input.pictureUrl ?? null,
      input.statusMessage ?? null,
      input.language ?? "ja",
      input.accessToken ?? Ids.newAccessToken(),
      channel?.channelId ?? null,
      now,
    );
    return yield* getUser(userId);
  });

  const listUsers = Effect.fn("SandboxStore.listUsers")(function* (filter: {
    readonly channelId?: string | undefined;
    readonly loginChannelId?: string | undefined;
  }) {
    const rows = yield* all(
      `SELECT ${USER_COLUMNS} FROM ${USER_FROM}
       WHERE (?1 IS NULL OR u.channel_id = ?1) AND (?2 IS NULL OR c.login_channel_id = ?2)
       ORDER BY u.rowid`,
      filter.channelId ?? null,
      filter.loginChannelId ?? null,
    );
    return rows.map(toUser);
  });

  const deleteUser = Effect.fn("SandboxStore.deleteUser")(function* (userId: string) {
    const result = yield* run("DELETE FROM users WHERE user_id = ?", userId);
    if (result.changes === 0) {
      return yield* new NotFoundError({ message: "Not found" });
    }
  });

  /**
   * Inserts messages. With a retry key, only the first request for that key within 24 hours
   * inserts; a replay returns the request ID the key was first accepted with.
   */
  const insertMessages = Effect.fn("SandboxStore.insertMessages")(function* (
    messages: ReadonlyArray<NewMessage>,
    retry?: { readonly channelId: string; readonly retryKey: string; readonly requestId: string },
  ) {
    const now = yield* Clock.currentTimeMillis;
    return yield* transaction((): { readonly acceptedRequestId: string } | undefined => {
      if (retry !== undefined) {
        const accepted = db
          .prepare(
            `SELECT request_id FROM retry_keys
             WHERE channel_id = ? AND retry_key = ? AND created_at > ?`,
          )
          .get(retry.channelId, retry.retryKey, now - RETRY_KEY_TTL_MS);
        if (accepted !== undefined) {
          return { acceptedRequestId: str(accepted, "request_id") };
        }
        db.prepare(
          `INSERT OR REPLACE INTO retry_keys (channel_id, retry_key, request_id, created_at)
           VALUES (?, ?, ?, ?)`,
        ).run(retry.channelId, retry.retryKey, retry.requestId, now);
      }
      const statement = db.prepare(
        `INSERT INTO messages (message_id, channel_id, user_id, direction, source, message, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const message of messages) {
        statement.run(
          message.messageId,
          message.channelId,
          message.userId,
          message.direction,
          message.source,
          JSON.stringify(message.message),
          now,
        );
      }
      return undefined;
    });
  });

  const listMessages = Effect.fn("SandboxStore.listMessages")(function* (filter: MessageFilter) {
    const rows = yield* all(
      `SELECT * FROM (
         SELECT * FROM messages
         WHERE (?1 IS NULL OR channel_id = ?1) AND (?2 IS NULL OR user_id = ?2)
           AND (?3 IS NULL OR direction = ?3)
         ORDER BY seq DESC LIMIT ?4
       ) ORDER BY seq`,
      filter.channelId ?? null,
      filter.userId ?? null,
      filter.direction ?? null,
      filter.limit ?? 100,
    );
    return rows.map(toMessage);
  });

  const putContent = Effect.fn("SandboxStore.putContent")(function* (
    channelId: string,
    messageId: string,
    content: Content,
  ) {
    yield* run(
      `INSERT OR REPLACE INTO message_contents (message_id, channel_id, content_type, data)
       VALUES (?, ?, ?, ?)`,
      messageId,
      channelId,
      content.contentType,
      content.data,
    );
  });

  const getContent = Effect.fn("SandboxStore.getContent")(function* (
    messageId: string,
    channelId?: string,
  ) {
    const row = yield* get(
      `SELECT * FROM message_contents WHERE message_id = ? AND (?2 IS NULL OR channel_id = ?2)`,
      messageId,
      channelId ?? null,
    );
    return yield* required(row, toContent, "Not found");
  });

  const createReplyToken = Effect.fn("SandboxStore.createReplyToken")(function* (
    channelId: string,
    userId: string,
  ) {
    const now = yield* Clock.currentTimeMillis;
    const token = Ids.newReplyToken();
    yield* run(
      "INSERT INTO reply_tokens (token, channel_id, user_id, expires_at) VALUES (?, ?, ?, ?)",
      token,
      channelId,
      userId,
      now + REPLY_TOKEN_TTL_MS,
    );
    return token;
  });

  const consumeReplyToken = Effect.fn("SandboxStore.consumeReplyToken")(function* (
    channelId: string,
    token: string,
  ) {
    const now = yield* Clock.currentTimeMillis;
    const row = yield* get(
      `UPDATE reply_tokens SET used_at = ?1
       WHERE token = ?2 AND channel_id = ?3 AND used_at IS NULL AND expires_at > ?1
       RETURNING user_id`,
      now,
      token,
      channelId,
    );
    if (row === undefined) {
      return yield* new BadRequestError({ message: "Invalid reply token" });
    }
    return str(row, "user_id");
  });

  const insertDelivery = Effect.fn("SandboxStore.insertDelivery")(function* (
    delivery: NewDelivery,
  ) {
    const now = yield* Clock.currentTimeMillis;
    const row = yield* get(
      `INSERT INTO webhook_deliveries (channel_id, url, request_body, status_code, success, reason,
         latency_ms, response_body, error, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`,
      delivery.channelId,
      delivery.url,
      JSON.stringify(delivery.requestBody),
      delivery.statusCode,
      delivery.success ? 1 : 0,
      delivery.reason,
      delivery.latencyMs,
      delivery.responseBody,
      delivery.error,
      now,
    );
    if (row === undefined) {
      return yield* new StoreError({ cause: new Error("webhook delivery was not recorded") });
    }
    return toDelivery(row);
  });

  const listDeliveries = Effect.fn("SandboxStore.listDeliveries")(function* (filter: {
    readonly channelId?: string | undefined;
    readonly limit?: number | undefined;
  }) {
    const rows = yield* all(
      `SELECT * FROM webhook_deliveries WHERE (?1 IS NULL OR channel_id = ?1)
       ORDER BY id DESC LIMIT ?2`,
      filter.channelId ?? null,
      filter.limit ?? 50,
    );
    return rows.map(toDelivery);
  });

  const getRichMenu = Effect.fn("SandboxStore.getRichMenu")(function* (
    channelId: string,
    richMenuId: string,
  ) {
    const row = yield* get(
      "SELECT * FROM richmenus WHERE channel_id = ? AND rich_menu_id = ?",
      channelId,
      richMenuId,
    );
    return yield* required(row, toRichMenu, "Not found");
  });

  const createRichMenu = Effect.fn("SandboxStore.createRichMenu")(function* (
    channelId: string,
    body: Readonly<Record<string, unknown>>,
  ) {
    const now = yield* Clock.currentTimeMillis;
    const richMenuId = Ids.newRichMenuId();
    yield* run(
      "INSERT INTO richmenus (rich_menu_id, channel_id, body, created_at) VALUES (?, ?, ?, ?)",
      richMenuId,
      channelId,
      JSON.stringify(body),
      now,
    );
    return yield* getRichMenu(channelId, richMenuId);
  });

  const listRichMenus = Effect.fn("SandboxStore.listRichMenus")(function* (channelId: string) {
    const rows = yield* all(
      "SELECT * FROM richmenus WHERE channel_id = ? ORDER BY rowid",
      channelId,
    );
    return rows.map(toRichMenu);
  });

  const deleteRichMenu = Effect.fn("SandboxStore.deleteRichMenu")(function* (
    channelId: string,
    richMenuId: string,
  ) {
    const result = yield* run(
      "DELETE FROM richmenus WHERE channel_id = ? AND rich_menu_id = ?",
      channelId,
      richMenuId,
    );
    if (result.changes === 0) {
      return yield* new NotFoundError({ message: "Not found" });
    }
  });

  const setRichMenuImage = Effect.fn("SandboxStore.setRichMenuImage")(function* (
    channelId: string,
    richMenuId: string,
    content: Content,
  ) {
    const result = yield* run(
      `UPDATE richmenus SET image_content_type = ?, image = ?
       WHERE rich_menu_id = ? AND channel_id = ? AND image IS NULL`,
      content.contentType,
      content.data,
      richMenuId,
      channelId,
    );
    if (result.changes === 0) {
      yield* getRichMenu(channelId, richMenuId);
      return yield* new BadRequestError({
        message: "An image has already been uploaded to the richmenu",
      });
    }
  });

  const getRichMenuImage = Effect.fn("SandboxStore.getRichMenuImage")(function* (
    richMenuId: string,
    channelId?: string,
  ) {
    const row = yield* get(
      `SELECT image_content_type AS content_type, image AS data FROM richmenus
       WHERE rich_menu_id = ?1 AND (?2 IS NULL OR channel_id = ?2) AND image IS NOT NULL`,
      richMenuId,
      channelId ?? null,
    );
    return yield* required(row, toContent, "Not found");
  });

  const requireImage = Effect.fn("SandboxStore.requireImage")(function* (
    channelId: string,
    richMenuId: string,
  ) {
    const menu = yield* getRichMenu(channelId, richMenuId);
    if (menu.imageContentType === null) {
      return yield* new BadRequestError({
        message: "must upload richmenu image before applying it to user",
      });
    }
  });

  const setDefaultRichMenu = Effect.fn("SandboxStore.setDefaultRichMenu")(function* (
    channelId: string,
    richMenuId: string,
  ) {
    yield* requireImage(channelId, richMenuId);
    yield* run(
      "INSERT OR REPLACE INTO default_richmenus (channel_id, rich_menu_id) VALUES (?, ?)",
      channelId,
      richMenuId,
    );
  });

  const getDefaultRichMenuId = Effect.fn("SandboxStore.getDefaultRichMenuId")(function* (
    channelId: string,
  ) {
    const row = yield* get(
      "SELECT rich_menu_id FROM default_richmenus WHERE channel_id = ?",
      channelId,
    );
    return row === undefined ? undefined : str(row, "rich_menu_id");
  });

  const clearDefaultRichMenu = Effect.fn("SandboxStore.clearDefaultRichMenu")(function* (
    channelId: string,
  ) {
    yield* run("DELETE FROM default_richmenus WHERE channel_id = ?", channelId);
  });

  const linkUserRichMenu = Effect.fn("SandboxStore.linkUserRichMenu")(function* (
    channelId: string,
    userId: string,
    richMenuId: string,
  ) {
    yield* requireImage(channelId, richMenuId);
    yield* run(
      `INSERT OR REPLACE INTO user_richmenus (channel_id, user_id, rich_menu_id) VALUES (?, ?, ?)`,
      channelId,
      userId,
      richMenuId,
    );
  });

  // Like LINE, IDs that are not users of this channel are skipped, not rejected.
  const linkUsersRichMenu = Effect.fn("SandboxStore.linkUsersRichMenu")(function* (
    channelId: string,
    userIds: ReadonlyArray<string>,
    richMenuId: string,
  ) {
    yield* requireImage(channelId, richMenuId);
    yield* run(
      `INSERT OR REPLACE INTO user_richmenus (channel_id, user_id, rich_menu_id)
       SELECT channel_id, user_id, ?1 FROM users
       WHERE channel_id = ?2 AND user_id IN (SELECT value FROM json_each(?3))`,
      richMenuId,
      channelId,
      JSON.stringify(userIds),
    );
  });

  const unlinkUsersRichMenu = Effect.fn("SandboxStore.unlinkUsersRichMenu")(function* (
    channelId: string,
    userIds: ReadonlyArray<string>,
  ) {
    yield* run(
      "DELETE FROM user_richmenus WHERE channel_id = ? AND user_id IN (SELECT value FROM json_each(?))",
      channelId,
      JSON.stringify(userIds),
    );
  });

  const getUserRichMenuId = Effect.fn("SandboxStore.getUserRichMenuId")(function* (
    channelId: string,
    userId: string,
  ) {
    const row = yield* get(
      "SELECT rich_menu_id FROM user_richmenus WHERE channel_id = ? AND user_id = ?",
      channelId,
      userId,
    );
    return row === undefined ? undefined : str(row, "rich_menu_id");
  });

  const unlinkUserRichMenu = Effect.fn("SandboxStore.unlinkUserRichMenu")(function* (
    channelId: string,
    userId: string,
  ) {
    yield* run(
      "DELETE FROM user_richmenus WHERE channel_id = ? AND user_id = ?",
      channelId,
      userId,
    );
  });

  const createAudienceGroup = Effect.fn("SandboxStore.createAudienceGroup")(function* (
    channelId: string,
    description: string,
    audiences: ReadonlyArray<string>,
  ) {
    const now = yield* Clock.currentTimeMillis;
    const audienceGroupId = Ids.newAudienceGroupId();
    yield* run(
      `INSERT INTO audience_groups (audience_group_id, channel_id, description, audiences, created_at)
       VALUES (?, ?, ?, ?, ?)`,
      audienceGroupId,
      channelId,
      description,
      JSON.stringify([...new Set(audiences)]),
      now,
    );
    return yield* getAudienceGroup(channelId, audienceGroupId);
  });

  const getAudienceGroup = Effect.fn("SandboxStore.getAudienceGroup")(function* (
    channelId: string,
    audienceGroupId: number,
  ) {
    const row = yield* get(
      "SELECT * FROM audience_groups WHERE channel_id = ? AND audience_group_id = ?",
      channelId,
      audienceGroupId,
    );
    return yield* required(row, toAudienceGroup, "audience group not found");
  });

  const addAudiences = Effect.fn("SandboxStore.addAudiences")(function* (
    channelId: string,
    audienceGroupId: number,
    audiences: ReadonlyArray<string>,
  ) {
    const group = yield* getAudienceGroup(channelId, audienceGroupId);
    yield* run(
      "UPDATE audience_groups SET audiences = ? WHERE audience_group_id = ?",
      JSON.stringify([...new Set([...group.audiences, ...audiences])]),
      audienceGroupId,
    );
    return yield* getAudienceGroup(channelId, audienceGroupId);
  });

  const listAudienceGroups = Effect.fn("SandboxStore.listAudienceGroups")(function* (
    channelId: string,
  ) {
    const rows = yield* all(
      "SELECT * FROM audience_groups WHERE channel_id = ? ORDER BY created_at DESC",
      channelId,
    );
    return rows.map(toAudienceGroup);
  });

  const deleteAudienceGroup = Effect.fn("SandboxStore.deleteAudienceGroup")(function* (
    channelId: string,
    audienceGroupId: number,
  ) {
    const result = yield* run(
      "DELETE FROM audience_groups WHERE channel_id = ? AND audience_group_id = ?",
      channelId,
      audienceGroupId,
    );
    if (result.changes === 0) {
      return yield* new NotFoundError({ message: "audience group not found" });
    }
  });

  const getLiffApp = Effect.fn("SandboxStore.getLiffApp")(function* (
    channelId: string,
    liffId: string,
  ) {
    const row = yield* get(
      "SELECT * FROM liff_apps WHERE channel_id = ? AND liff_id = ?",
      channelId,
      liffId,
    );
    return yield* required(row, toLiffApp, "LIFF app not found");
  });

  const createLiffApp = Effect.fn("SandboxStore.createLiffApp")(function* (
    channel: Channel,
    body: Readonly<Record<string, unknown>>,
    liffId = Ids.newLiffId(channel.loginChannelId),
  ) {
    const now = yield* Clock.currentTimeMillis;
    yield* insert(
      "LIFF app",
      "INSERT INTO liff_apps (liff_id, channel_id, body, created_at) VALUES (?, ?, ?, ?)",
      liffId,
      channel.channelId,
      JSON.stringify(body),
      now,
    );
    return yield* getLiffApp(channel.channelId, liffId);
  });

  const listLiffApps = Effect.fn("SandboxStore.listLiffApps")(function* (channelId?: string) {
    const rows = yield* all(
      "SELECT * FROM liff_apps WHERE (?1 IS NULL OR channel_id = ?1) ORDER BY rowid",
      channelId ?? null,
    );
    return rows.map(toLiffApp);
  });

  const updateLiffApp = Effect.fn("SandboxStore.updateLiffApp")(function* (
    channelId: string,
    liffId: string,
    patch: Readonly<Record<string, unknown>>,
  ) {
    const app = yield* getLiffApp(channelId, liffId);
    const currentView = app.body["view"];
    const patchView = patch["view"];
    const view =
      typeof patchView === "object" && patchView !== null
        ? { ...(typeof currentView === "object" ? currentView : {}), ...patchView }
        : currentView;
    yield* run(
      "UPDATE liff_apps SET body = ? WHERE liff_id = ?",
      JSON.stringify({ ...app.body, ...patch, view }),
      liffId,
    );
    return yield* getLiffApp(channelId, liffId);
  });

  const deleteLiffApp = Effect.fn("SandboxStore.deleteLiffApp")(function* (
    channelId: string,
    liffId: string,
  ) {
    const result = yield* run(
      "DELETE FROM liff_apps WHERE channel_id = ? AND liff_id = ?",
      channelId,
      liffId,
    );
    if (result.changes === 0) {
      return yield* new NotFoundError({ message: "LIFF app not found" });
    }
  });

  const reset = Effect.fn("SandboxStore.reset")(function* () {
    yield* transaction(() => {
      for (const table of TABLES) {
        db.exec(`DELETE FROM ${table}`);
      }
    });
  });

  return {
    getChannel,
    findChannelByToken,
    findChannelByLoginToken,
    findChannelByLoginChannelId,
    createChannel,
    listChannels,
    updateChannel,
    deleteChannel,
    getUser,
    findUserByToken,
    createUser,
    listUsers,
    deleteUser,
    insertMessages,
    listMessages,
    putContent,
    getContent,
    createReplyToken,
    consumeReplyToken,
    insertDelivery,
    listDeliveries,
    createRichMenu,
    getRichMenu,
    listRichMenus,
    deleteRichMenu,
    setRichMenuImage,
    getRichMenuImage,
    setDefaultRichMenu,
    getDefaultRichMenuId,
    clearDefaultRichMenu,
    linkUserRichMenu,
    linkUsersRichMenu,
    getUserRichMenuId,
    unlinkUserRichMenu,
    unlinkUsersRichMenu,
    createAudienceGroup,
    getAudienceGroup,
    addAudiences,
    listAudienceGroups,
    deleteAudienceGroup,
    createLiffApp,
    getLiffApp,
    listLiffApps,
    updateLiffApp,
    deleteLiffApp,
    reset,
  };
};

export class SandboxStore extends Context.Service<SandboxStore, ReturnType<typeof make>>()(
  "line-sandbox/SandboxStore",
) {
  static readonly layerAt = (path: string) =>
    Layer.effect(
      SandboxStore,
      Effect.acquireRelease(
        Effect.try({
          try: () => openDatabase(path),
          catch: (cause) => new StoreError({ cause }),
        }),
        (db) => Effect.sync(() => db.close()),
      ).pipe(Effect.map((db) => SandboxStore.of(make(db)))),
    );

  static readonly layer = Layer.unwrap(
    Effect.gen(function* () {
      const settings = yield* SandboxSettings;
      return SandboxStore.layerAt(settings.dbPath);
    }),
  );
}
