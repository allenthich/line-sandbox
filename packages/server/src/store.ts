import { DatabaseSync, type SQLInputValue, type SQLOutputValue } from "node:sqlite";
import { Clock, Context, Effect, Layer } from "effect";
import { SandboxSettings } from "./config.ts";
import { ConflictError, BadRequestError, NotFoundError, StoreError } from "./errors.ts";
import * as Ids from "./ids.ts";

export interface Provider {
  readonly providerId: string;
  readonly name: string;
  /** The sandbox made it for a caller that named no provider; see `deleteChannel`. */
  readonly autoCreated: boolean;
  readonly createdAt: number;
}

export interface CreateProviderInput {
  readonly providerId?: string | undefined;
  readonly name?: string | undefined;
}

/** A Messaging API channel. */
export interface Channel {
  readonly channelId: string;
  readonly providerId: string;
  readonly name: string;
  readonly botUserId: string;
  readonly basicId: string;
  readonly channelSecret: string;
  readonly channelAccessToken: string;
  /** The linked LINE Login channel, if any. */
  readonly loginChannelId: string | null;
  readonly loginChannelAccessToken: string | null;
  readonly webhookUrl: string | null;
  readonly webhookActive: boolean;
  readonly pictureUrl: string | null;
  readonly createdAt: number;
}

interface NewLiffAppInput {
  /** Also creates a LIFF app with this endpoint. */
  readonly liffEndpointUrl?: string | undefined;
  readonly liffId?: string | undefined;
}

export interface CreateChannelInput extends NewLiffAppInput {
  /** Omitted: the channel gets its own provider and a linked LINE Login channel. */
  readonly providerId?: string | undefined;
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

export interface LoginChannel {
  readonly loginChannelId: string;
  readonly providerId: string;
  readonly name: string;
  /** For the LIFF server API. */
  readonly loginChannelAccessToken: string;
  readonly linkedChannelId: string | null;
  readonly createdAt: number;
}

export interface CreateLoginChannelInput extends NewLiffAppInput {
  readonly providerId: string;
  readonly name?: string | undefined;
  readonly loginChannelId?: string | undefined;
  readonly loginChannelAccessToken?: string | undefined;
  readonly linkedChannelId?: string | null | undefined;
}

export interface UpdateLoginChannelInput {
  readonly name?: string | undefined;
  readonly linkedChannelId?: string | null | undefined;
}

export interface LoginToken {
  readonly loginChannelId: string;
  readonly accessToken: string;
}

/**
 * `channelId`, `loginChannelId` and `accessToken` describe one channel pair of the provider, or
 * are null when the request left it ambiguous; see `USER_SELECT`.
 */
export interface SandboxUser {
  readonly userId: string;
  readonly providerId: string;
  readonly displayName: string;
  readonly pictureUrl: string | null;
  readonly statusMessage: string | null;
  readonly language: string;
  readonly accessToken: string | null;
  readonly channelId: string | null;
  readonly loginChannelId: string | null;
  readonly followedChannelIds: ReadonlyArray<string>;
  readonly blockedChannelIds: ReadonlyArray<string>;
  readonly loginTokens: ReadonlyArray<LoginToken>;
  readonly createdAt: number;
}

export interface CreateUserInput {
  readonly displayName?: string | undefined;
  readonly pictureUrl?: string | null | undefined;
  readonly statusMessage?: string | null | undefined;
  readonly language?: string | undefined;
  readonly providerId?: string | undefined;
  readonly channelId?: string | undefined;
  readonly loginChannelId?: string | undefined;
  readonly userId?: string | undefined;
  readonly accessToken?: string | undefined;
}

/** "none" never added the bot; LINE treats that user differently from one who blocked it. */
export type Friendship = "friend" | "blocked" | "none";

/** Whose access token it is. */
export type TokenKind = "Messaging API channel" | "LINE Login channel" | "user";

export interface TokenOwner {
  readonly kind: TokenKind;
  readonly id: string;
  readonly name: string;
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

export interface DeliveryFilter {
  readonly channelId?: string | undefined;
  readonly userId?: string | undefined;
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
  /** The user whose action caused the event; null for a webhook endpoint test. */
  readonly userId: string | null;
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
  readonly loginChannelId: string;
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
  `
  CREATE TABLE providers (
    provider_id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    auto_created INTEGER NOT NULL CHECK (auto_created IN (0, 1)),
    created_at INTEGER NOT NULL
  );

  -- Each v0.1.0 channel was a whole workspace: give it its own provider.
  ALTER TABLE channels ADD COLUMN provider_id TEXT;
  UPDATE channels SET provider_id = 'prov_' || lower(hex(randomblob(8)));
  INSERT INTO providers (provider_id, name, auto_created, created_at)
    SELECT provider_id, name, 1, created_at FROM channels ORDER BY rowid;

  -- v0.1.0 allowed users without a channel; they share one provider.
  ALTER TABLE users ADD COLUMN provider_id TEXT;
  UPDATE users SET provider_id =
    (SELECT c.provider_id FROM channels c WHERE c.channel_id = users.channel_id);
  INSERT INTO providers (provider_id, name, auto_created, created_at)
    SELECT 'prov_' || lower(hex(randomblob(8))), 'Unassigned users', 1, MIN(created_at)
    FROM users WHERE provider_id IS NULL HAVING COUNT(*) > 0;
  UPDATE users SET provider_id = (SELECT provider_id FROM providers ORDER BY rowid DESC LIMIT 1)
    WHERE provider_id IS NULL;

  CREATE TABLE login_channels (
    login_channel_id TEXT PRIMARY KEY,
    provider_id TEXT NOT NULL REFERENCES providers ON DELETE CASCADE,
    name TEXT NOT NULL,
    channel_access_token TEXT NOT NULL UNIQUE,
    linked_channel_id TEXT UNIQUE REFERENCES channels ON DELETE SET NULL,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX login_channels_by_provider ON login_channels (provider_id);
  INSERT INTO login_channels (login_channel_id, provider_id, name, channel_access_token,
      linked_channel_id, created_at)
    SELECT login_channel_id, provider_id, name, login_channel_access_token, channel_id, created_at
    FROM channels ORDER BY rowid;
  INSERT INTO login_channels (login_channel_id, provider_id, name, channel_access_token,
      linked_channel_id, created_at)
    SELECT CAST(1000000000 + abs(random() % 9000000000) AS TEXT), p.provider_id, p.name,
      'sb_login_' || lower(hex(randomblob(32))), NULL, p.created_at
    FROM providers p
    WHERE NOT EXISTS (SELECT 1 FROM login_channels l WHERE l.provider_id = p.provider_id);

  CREATE TABLE login_tokens (
    token TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users ON DELETE CASCADE,
    login_channel_id TEXT NOT NULL REFERENCES login_channels ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    UNIQUE (user_id, login_channel_id)
  );
  INSERT INTO login_tokens (token, user_id, login_channel_id, created_at)
    SELECT u.access_token, u.user_id, l.login_channel_id, u.created_at
    FROM users u JOIN login_channels l ON l.provider_id = u.provider_id ORDER BY u.rowid;

  CREATE TABLE channel_followers (
    channel_id TEXT NOT NULL REFERENCES channels ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users ON DELETE CASCADE,
    blocked INTEGER NOT NULL DEFAULT 0 CHECK (blocked IN (0, 1)),
    PRIMARY KEY (channel_id, user_id)
  );
  CREATE INDEX channel_followers_by_user ON channel_followers (user_id);
  INSERT INTO channel_followers (channel_id, user_id)
    SELECT channel_id, user_id FROM users WHERE channel_id IS NOT NULL ORDER BY rowid;

  CREATE TABLE liff_apps_v3 (
    liff_id TEXT PRIMARY KEY,
    login_channel_id TEXT NOT NULL REFERENCES login_channels ON DELETE CASCADE,
    body TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  INSERT INTO liff_apps_v3 (liff_id, login_channel_id, body, created_at)
    SELECT a.liff_id, c.login_channel_id, a.body, a.created_at
    FROM liff_apps a JOIN channels c ON c.channel_id = a.channel_id ORDER BY a.rowid;
  DROP TABLE liff_apps;
  ALTER TABLE liff_apps_v3 RENAME TO liff_apps;

  CREATE TABLE users_v3 (
    user_id TEXT PRIMARY KEY,
    provider_id TEXT NOT NULL REFERENCES providers ON DELETE CASCADE,
    display_name TEXT NOT NULL,
    picture_url TEXT,
    status_message TEXT,
    language TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  INSERT INTO users_v3 (user_id, provider_id, display_name, picture_url, status_message, language,
      created_at)
    SELECT user_id, provider_id, display_name, picture_url, status_message, language, created_at
    FROM users ORDER BY rowid;
  DROP TABLE users;
  ALTER TABLE users_v3 RENAME TO users;
  CREATE INDEX users_by_provider ON users (provider_id);

  CREATE TABLE channels_v3 (
    channel_id TEXT PRIMARY KEY,
    provider_id TEXT NOT NULL REFERENCES providers ON DELETE CASCADE,
    name TEXT NOT NULL,
    bot_user_id TEXT NOT NULL UNIQUE,
    basic_id TEXT NOT NULL,
    channel_secret TEXT NOT NULL,
    channel_access_token TEXT NOT NULL UNIQUE,
    webhook_url TEXT,
    webhook_active INTEGER NOT NULL,
    picture_url TEXT,
    created_at INTEGER NOT NULL
  );
  INSERT INTO channels_v3 (channel_id, provider_id, name, bot_user_id, basic_id, channel_secret,
      channel_access_token, webhook_url, webhook_active, picture_url, created_at)
    SELECT channel_id, provider_id, name, bot_user_id, basic_id, channel_secret,
      channel_access_token, webhook_url, webhook_active, picture_url, created_at
    FROM channels ORDER BY rowid;
  DROP TABLE channels;
  ALTER TABLE channels_v3 RENAME TO channels;
  CREATE INDEX channels_by_provider ON channels (provider_id);
  `,
  `
  -- Not a foreign key: the delivery log outlives a deleted user.
  ALTER TABLE webhook_deliveries ADD COLUMN user_id TEXT;
  UPDATE webhook_deliveries SET user_id = json_extract(request_body, '$.events[0].source.userId')
    WHERE json_type(request_body, '$.events[0].source.userId') = 'text';
  CREATE INDEX webhook_deliveries_by_channel ON webhook_deliveries (channel_id, id);
  CREATE INDEX webhook_deliveries_by_channel_user
    ON webhook_deliveries (channel_id, user_id, id);
  CREATE INDEX messages_by_channel ON messages (channel_id, seq);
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
  "login_tokens",
  "channel_followers",
  "login_channels",
  "users",
  "channels",
  "providers",
] as const;

const CHANNEL_SELECT = `
  SELECT c.*, l.login_channel_id, l.channel_access_token AS login_channel_access_token
  FROM channels c LEFT JOIN login_channels l ON l.linked_channel_id = c.channel_id`;

const INSERT_LIFF_APP =
  "INSERT INTO liff_apps (liff_id, login_channel_id, body, created_at) VALUES (?, ?, ?, ?)";

/**
 * A WHERE clause of the given columns only. SQLite can't use an index for
 * `(? IS NULL OR column = ?)`, so an absent filter must leave no trace in the SQL.
 */
const whereEqual = (filter: Readonly<Record<string, SQLInputValue | undefined>>) => {
  const conditions: Array<string> = [];
  const params: Array<SQLInputValue> = [];
  for (const [column, value] of Object.entries(filter)) {
    if (value !== undefined) {
      conditions.push(`${column} = ?`);
      params.push(value);
    }
  }
  return { sql: conditions.length === 0 ? "" : `WHERE ${conditions.join(" AND ")}`, params };
};

/** Exported, like `deliveriesQuery`, so that a test can check its query plan. */
export const messagesQuery = (filter: MessageFilter) => {
  const where = whereEqual({
    channel_id: filter.channelId,
    user_id: filter.userId,
    direction: filter.direction,
  });
  return {
    sql: `SELECT * FROM (
        SELECT * FROM messages ${where.sql} ORDER BY seq DESC LIMIT ?
      ) ORDER BY seq`,
    params: [...where.params, filter.limit ?? 100],
  };
};

export const deliveriesQuery = (filter: DeliveryFilter) => {
  const where = whereEqual({ channel_id: filter.channelId, user_id: filter.userId });
  return {
    sql: `SELECT * FROM webhook_deliveries ${where.sql} ORDER BY id DESC LIMIT ?`,
    params: [...where.params, filter.limit ?? 50],
  };
};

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

const toProvider = (row: Row): Provider => ({
  providerId: str(row, "provider_id"),
  name: str(row, "name"),
  autoCreated: num(row, "auto_created") === 1,
  createdAt: num(row, "created_at"),
});

const toLoginChannel = (row: Row): LoginChannel => ({
  loginChannelId: str(row, "login_channel_id"),
  providerId: str(row, "provider_id"),
  name: str(row, "name"),
  loginChannelAccessToken: str(row, "channel_access_token"),
  linkedChannelId: strOrNull(row, "linked_channel_id"),
  createdAt: num(row, "created_at"),
});

const toChannel = (row: Row): Channel => ({
  channelId: str(row, "channel_id"),
  providerId: str(row, "provider_id"),
  name: str(row, "name"),
  botUserId: str(row, "bot_user_id"),
  basicId: str(row, "basic_id"),
  channelSecret: str(row, "channel_secret"),
  channelAccessToken: str(row, "channel_access_token"),
  loginChannelId: strOrNull(row, "login_channel_id"),
  loginChannelAccessToken: strOrNull(row, "login_channel_access_token"),
  webhookUrl: strOrNull(row, "webhook_url"),
  webhookActive: num(row, "webhook_active") === 1,
  pictureUrl: strOrNull(row, "picture_url"),
  createdAt: num(row, "created_at"),
});

const toLoginTokens = (row: Row): ReadonlyArray<LoginToken> => {
  const value = parseJson(row, "login_tokens");
  return Array.isArray(value)
    ? value.map((token) => ({
        loginChannelId: String(token.loginChannelId),
        accessToken: String(token.accessToken),
      }))
    : [];
};

const toUser = (row: Row): SandboxUser => ({
  userId: str(row, "user_id"),
  providerId: str(row, "provider_id"),
  displayName: str(row, "display_name"),
  pictureUrl: strOrNull(row, "picture_url"),
  statusMessage: strOrNull(row, "status_message"),
  language: str(row, "language"),
  accessToken: strOrNull(row, "access_token"),
  channelId: strOrNull(row, "channel_id"),
  loginChannelId: strOrNull(row, "login_channel_id"),
  followedChannelIds: parseStrings(row, "followed_channel_ids"),
  blockedChannelIds: parseStrings(row, "blocked_channel_ids"),
  loginTokens: toLoginTokens(row),
  createdAt: num(row, "created_at"),
});

const TOKEN_KINDS: ReadonlyArray<TokenKind> = [
  "Messaging API channel",
  "LINE Login channel",
  "user",
];
const toTokenOwner = (row: Row): TokenOwner => ({
  kind: TOKEN_KINDS.find((kind) => kind === str(row, "kind")) ?? "user",
  id: str(row, "id"),
  name: str(row, "name"),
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
    userId: strOrNull(row, "user_id"),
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
  loginChannelId: str(row, "login_channel_id"),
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

// ?1 and ?2 are the channel and login channel the request named, or NULL. The single-valued
// channelId, loginChannelId and accessToken describe that pair; else the linked counterpart;
// else the provider's only one; else NULL, never a guess.
const USER_SELECT = `
  WITH scoped AS (
    SELECT u.rowid AS ord, u.*,
      COALESCE(
        ?1,
        (SELECT linked_channel_id FROM login_channels WHERE login_channel_id = ?2),
        (SELECT CASE COUNT(*) WHEN 1 THEN MIN(channel_id) END
         FROM channels WHERE provider_id = u.provider_id)
      ) AS channel_id,
      COALESCE(
        ?2,
        (SELECT login_channel_id FROM login_channels WHERE linked_channel_id = ?1),
        (SELECT CASE COUNT(*) WHEN 1 THEN MIN(login_channel_id) END
         FROM login_channels WHERE provider_id = u.provider_id)
      ) AS login_channel_id
    FROM users u
  )
  SELECT s.*, t.token AS access_token,
    (SELECT json_group_array(channel_id ORDER BY rowid) FROM channel_followers
     WHERE user_id = s.user_id AND blocked = 0) AS followed_channel_ids,
    (SELECT json_group_array(channel_id ORDER BY rowid) FROM channel_followers
     WHERE user_id = s.user_id AND blocked = 1) AS blocked_channel_ids,
    (SELECT json_group_array(
       json_object('loginChannelId', login_channel_id, 'accessToken', token) ORDER BY rowid)
     FROM login_tokens WHERE user_id = s.user_id) AS login_tokens
  FROM scoped s
  LEFT JOIN login_tokens t ON t.user_id = s.user_id AND t.login_channel_id = s.login_channel_id`;

/** Applies pending migrations, up to schema version `to`. */
export const migrate = (db: DatabaseSync, to = MIGRATIONS.length) => {
  const version = Number(db.prepare("PRAGMA user_version").get()?.["user_version"] ?? 0);
  // Rebuilding a parent table drops it, and with foreign keys on that cascades to every child
  // row. The pragma is a no-op inside a transaction, so it is switched off before BEGIN.
  db.exec("PRAGMA foreign_keys = OFF");
  try {
    MIGRATIONS.slice(version, to).forEach((migration, index) => {
      db.exec("BEGIN IMMEDIATE");
      try {
        db.exec(migration);
        if (db.prepare("PRAGMA foreign_key_check").all().length > 0) {
          throw new Error(`migration ${version + index + 1} broke a foreign key`);
        }
        db.exec(`PRAGMA user_version = ${version + index + 1}`);
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    });
  } finally {
    db.exec("PRAGMA foreign_keys = ON");
  }
};

export const openDatabase = (path: string) => {
  const db = new DatabaseSync(path);
  if (path !== ":memory:") {
    db.exec("PRAGMA journal_mode = WAL");
  }
  migrate(db);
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
  const toWriteError = (cause: unknown) =>
    cause instanceof ConflictError ? cause : new StoreError({ cause });
  /** Synchronous, for use inside `transaction`; throws a `ConflictError` for a taken value. */
  const insertRow = (what: string, sql: string, ...params: ReadonlyArray<SQLInputValue>) => {
    try {
      db.prepare(sql).run(...params);
    } catch (cause) {
      throw isUniqueViolation(cause)
        ? new ConflictError({ message: `${what} already exists` })
        : cause;
    }
  };
  const insert = (what: string, sql: string, ...params: ReadonlyArray<SQLInputValue>) =>
    Effect.try({ try: () => insertRow(what, sql, ...params), catch: toWriteError });
  const required = <A>(row: Row | undefined, toValue: (row: Row) => A, message: string) =>
    row === undefined ? Effect.fail(new NotFoundError({ message })) : Effect.succeed(toValue(row));
  const transaction = <A>(f: () => A) =>
    Effect.try({
      try: () => {
        db.exec("BEGIN");
        try {
          const result = f();
          db.exec("COMMIT");
          return result;
        } catch (error) {
          db.exec("ROLLBACK");
          throw error;
        }
      },
      catch: toWriteError,
    });

  const getProvider = Effect.fn("SandboxStore.getProvider")(function* (providerId: string) {
    const row = yield* get("SELECT * FROM providers WHERE provider_id = ?", providerId);
    return yield* required(
      row,
      toProvider,
      `Provider ${providerId} not found. GET /_sandbox/providers lists them.`,
    );
  });

  const insertProvider = (provider: Omit<Provider, "createdAt">, now: number) =>
    insertRow(
      "Provider",
      "INSERT INTO providers (provider_id, name, auto_created, created_at) VALUES (?, ?, ?, ?)",
      provider.providerId,
      provider.name,
      provider.autoCreated ? 1 : 0,
      now,
    );

  const defaultProviderName = (providerId: string) => `Provider ${providerId.slice(-4)}`;

  const createProvider = Effect.fn("SandboxStore.createProvider")(function* (
    input: CreateProviderInput,
  ) {
    const now = yield* Clock.currentTimeMillis;
    const providerId = input.providerId ?? Ids.newProviderId();
    const name = input.name ?? defaultProviderName(providerId);
    yield* transaction(() => insertProvider({ providerId, name, autoCreated: false }, now));
    return yield* getProvider(providerId);
  });

  const listProviders = Effect.fn("SandboxStore.listProviders")(function* () {
    const rows = yield* all("SELECT * FROM providers ORDER BY rowid");
    return rows.map(toProvider);
  });

  const updateProvider = Effect.fn("SandboxStore.updateProvider")(function* (
    providerId: string,
    patch: { readonly name?: string | undefined },
  ) {
    const current = yield* getProvider(providerId);
    yield* run(
      "UPDATE providers SET name = ? WHERE provider_id = ?",
      patch.name ?? current.name,
      providerId,
    );
    return yield* getProvider(providerId);
  });

  const deleteProvider = Effect.fn("SandboxStore.deleteProvider")(function* (providerId: string) {
    yield* getProvider(providerId);
    yield* run("DELETE FROM providers WHERE provider_id = ?", providerId);
  });

  /** Names the owner of any sandbox access token, so a rejection can say what was sent instead. */
  const identifyToken = Effect.fn("SandboxStore.identifyToken")(function* (token: string) {
    const row = yield* get(
      `SELECT 'Messaging API channel' AS kind, channel_id AS id, name FROM channels
         WHERE channel_access_token = ?1
       UNION ALL
       SELECT 'LINE Login channel', login_channel_id, name FROM login_channels
         WHERE channel_access_token = ?1
       UNION ALL
       SELECT 'user', u.user_id, u.display_name
         FROM login_tokens t JOIN users u ON u.user_id = t.user_id WHERE t.token = ?1`,
      token,
    );
    return row === undefined ? undefined : toTokenOwner(row);
  });

  const getChannel = Effect.fn("SandboxStore.getChannel")(function* (channelId: string) {
    const row = yield* get(`${CHANNEL_SELECT} WHERE c.channel_id = ?`, channelId);
    return yield* required(row, toChannel, "Channel not found");
  });

  const findChannelByToken = Effect.fn("SandboxStore.findChannelByToken")(function* (
    token: string,
  ) {
    const row = yield* get(`${CHANNEL_SELECT} WHERE c.channel_access_token = ?`, token);
    return row === undefined ? undefined : toChannel(row);
  });

  const insertLoginToken = (userId: string, loginChannelId: string, token: string, now: number) =>
    insertRow(
      "User access token",
      "INSERT INTO login_tokens (token, user_id, login_channel_id, created_at) VALUES (?, ?, ?, ?)",
      token,
      userId,
      loginChannelId,
      now,
    );

  /** The login channel, a token for every user its provider already has, and its LIFF app. */
  const insertLoginChannel = (
    input: CreateLoginChannelInput & { readonly loginChannelId: string },
    now: number,
  ) => {
    const { loginChannelId, providerId } = input;
    const name = input.name ?? `Sandbox Login ${loginChannelId.slice(-4)}`;
    insertRow(
      "Login channel",
      `INSERT INTO login_channels (login_channel_id, provider_id, name, channel_access_token,
         linked_channel_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      loginChannelId,
      providerId,
      name,
      input.loginChannelAccessToken ?? Ids.newLoginChannelAccessToken(),
      input.linkedChannelId ?? null,
      now,
    );
    const users = db
      .prepare("SELECT user_id FROM users WHERE provider_id = ? ORDER BY rowid")
      .all(providerId);
    for (const user of users) {
      insertLoginToken(str(user, "user_id"), loginChannelId, Ids.newUserAccessToken(), now);
    }
    if (input.liffEndpointUrl !== undefined) {
      insertRow(
        "LIFF app",
        INSERT_LIFF_APP,
        input.liffId ?? Ids.newLiffId(loginChannelId),
        loginChannelId,
        JSON.stringify({ view: { type: "full", url: input.liffEndpointUrl }, description: name }),
        now,
      );
    }
  };

  const createChannel = Effect.fn("SandboxStore.createChannel")(function* (
    input: CreateChannelInput,
  ) {
    const now = yield* Clock.currentTimeMillis;
    if (input.providerId !== undefined) {
      const loginField = (
        ["loginChannelId", "loginChannelAccessToken", "liffEndpointUrl", "liffId"] as const
      ).find((field) => input[field] !== undefined);
      if (loginField !== undefined) {
        return yield* new BadRequestError({
          message: `${loginField} can't be combined with providerId: it creates only a Messaging API channel. Create the LINE Login channel with POST /_sandbox/login-channels.`,
        });
      }
      yield* getProvider(input.providerId);
    }
    const providerId = input.providerId ?? Ids.newProviderId();
    const channelId = input.channelId ?? Ids.newChannelId();
    const name = input.name ?? `Sandbox Bot ${channelId.slice(-4)}`;
    yield* transaction(() => {
      if (input.providerId === undefined) {
        insertProvider({ providerId, name, autoCreated: true }, now);
      }
      insertRow(
        "Channel",
        `INSERT INTO channels (channel_id, provider_id, name, bot_user_id, basic_id, channel_secret,
           channel_access_token, webhook_url, webhook_active, picture_url, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        channelId,
        providerId,
        name,
        input.botUserId ?? Ids.newUserId(),
        input.basicId ?? Ids.newBasicId(),
        input.channelSecret ?? Ids.newChannelSecret(),
        input.channelAccessToken ?? Ids.newChannelAccessToken(),
        input.webhookUrl ?? null,
        input.webhookActive === false ? 0 : 1,
        input.pictureUrl ?? null,
        now,
      );
      if (input.providerId === undefined) {
        insertLoginChannel(
          {
            providerId,
            name,
            loginChannelId: input.loginChannelId ?? Ids.newChannelId(),
            loginChannelAccessToken: input.loginChannelAccessToken,
            linkedChannelId: channelId,
            liffEndpointUrl: input.liffEndpointUrl,
            liffId: input.liffId,
          },
          now,
        );
      }
    });
    return yield* getChannel(channelId);
  });

  const listChannels = Effect.fn("SandboxStore.listChannels")(function* (
    filter: { readonly providerId?: string | undefined } = {},
  ) {
    if (filter.providerId !== undefined) {
      yield* getProvider(filter.providerId);
    }
    const where = whereEqual({ "c.provider_id": filter.providerId });
    const rows = yield* all(`${CHANNEL_SELECT} ${where.sql} ORDER BY c.rowid`, ...where.params);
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

  /**
   * A channel created without a provider takes its auto-created provider with it, unless something
   * else joined that provider since. Otherwise users and login channels outlive the channel.
   */
  const deleteChannel = Effect.fn("SandboxStore.deleteChannel")(function* (channelId: string) {
    const channel = yield* getChannel(channelId);
    const result = yield* run(
      `DELETE FROM providers WHERE provider_id = ?1 AND auto_created = 1
         AND NOT EXISTS (SELECT 1 FROM channels WHERE provider_id = ?1 AND channel_id <> ?2)
         AND NOT EXISTS (SELECT 1 FROM login_channels
                         WHERE provider_id = ?1 AND linked_channel_id IS NOT ?2)`,
      channel.providerId,
      channelId,
    );
    if (result.changes === 0) {
      yield* run("DELETE FROM channels WHERE channel_id = ?", channelId);
    }
  });

  const getLoginChannel = Effect.fn("SandboxStore.getLoginChannel")(function* (
    loginChannelId: string,
  ) {
    const row = yield* get(
      "SELECT * FROM login_channels WHERE login_channel_id = ?",
      loginChannelId,
    );
    return yield* required(row, toLoginChannel, "Login channel not found");
  });

  const findLoginChannelByToken = Effect.fn("SandboxStore.findLoginChannelByToken")(function* (
    token: string,
  ) {
    const row = yield* get("SELECT * FROM login_channels WHERE channel_access_token = ?", token);
    return row === undefined ? undefined : toLoginChannel(row);
  });

  const listLoginChannels = Effect.fn("SandboxStore.listLoginChannels")(function* (
    filter: { readonly providerId?: string | undefined } = {},
  ) {
    if (filter.providerId !== undefined) {
      yield* getProvider(filter.providerId);
    }
    const where = whereEqual({ provider_id: filter.providerId });
    const rows = yield* all(
      `SELECT * FROM login_channels ${where.sql} ORDER BY rowid`,
      ...where.params,
    );
    return rows.map(toLoginChannel);
  });

  /** A link joins two channels of one provider, and each side has at most one. */
  const requireLinkable = Effect.fn("SandboxStore.requireLinkable")(function* (
    channelId: string,
    providerId: string,
    loginChannelId?: string,
  ) {
    const channel = yield* getChannel(channelId);
    if (channel.providerId !== providerId) {
      return yield* new BadRequestError({
        message: `Channel ${channelId} belongs to provider ${channel.providerId}, but the login channel belongs to provider ${providerId}. Link channels of the same provider.`,
      });
    }
    if (channel.loginChannelId !== null && channel.loginChannelId !== loginChannelId) {
      return yield* new ConflictError({
        message: `Channel ${channelId} is already linked to login channel ${channel.loginChannelId}. Unlink that one first.`,
      });
    }
  });

  const createLoginChannel = Effect.fn("SandboxStore.createLoginChannel")(function* (
    input: CreateLoginChannelInput,
  ) {
    const now = yield* Clock.currentTimeMillis;
    yield* getProvider(input.providerId);
    if (typeof input.linkedChannelId === "string") {
      yield* requireLinkable(input.linkedChannelId, input.providerId);
    }
    const loginChannelId = input.loginChannelId ?? Ids.newChannelId();
    yield* transaction(() => insertLoginChannel({ ...input, loginChannelId }, now));
    return yield* getLoginChannel(loginChannelId);
  });

  const updateLoginChannel = Effect.fn("SandboxStore.updateLoginChannel")(function* (
    loginChannelId: string,
    patch: UpdateLoginChannelInput,
  ) {
    const current = yield* getLoginChannel(loginChannelId);
    if (typeof patch.linkedChannelId === "string") {
      yield* requireLinkable(patch.linkedChannelId, current.providerId, loginChannelId);
    }
    yield* insert(
      "A link to this channel",
      "UPDATE login_channels SET name = ?, linked_channel_id = ? WHERE login_channel_id = ?",
      patch.name ?? current.name,
      patch.linkedChannelId === undefined ? current.linkedChannelId : patch.linkedChannelId,
      loginChannelId,
    );
    return yield* getLoginChannel(loginChannelId);
  });

  const deleteLoginChannel = Effect.fn("SandboxStore.deleteLoginChannel")(function* (
    loginChannelId: string,
  ) {
    yield* getLoginChannel(loginChannelId);
    yield* run("DELETE FROM login_channels WHERE login_channel_id = ?", loginChannelId);
  });

  const getUser = Effect.fn("SandboxStore.getUser")(function* (
    userId: string,
    named: {
      readonly channelId?: string | undefined;
      readonly loginChannelId?: string | undefined;
    } = {},
  ) {
    const row = yield* get(
      `${USER_SELECT} WHERE s.user_id = ?3`,
      named.channelId ?? null,
      named.loginChannelId ?? null,
      userId,
    );
    return yield* required(row, toUser, "Not found");
  });

  /** The user, as seen by the login channel that issued the token. */
  const findUserByToken = Effect.fn("SandboxStore.findUserByToken")(function* (token: string) {
    const row = yield* get(
      "SELECT user_id, login_channel_id FROM login_tokens WHERE token = ?",
      token,
    );
    return row === undefined
      ? undefined
      : yield* getUser(str(row, "user_id"), { loginChannelId: str(row, "login_channel_id") });
  });

  const createUser = Effect.fn("SandboxStore.createUser")(function* (input: CreateUserInput) {
    const now = yield* Clock.currentTimeMillis;
    const provider =
      input.providerId === undefined ? undefined : yield* getProvider(input.providerId);
    const channel = input.channelId === undefined ? undefined : yield* getChannel(input.channelId);
    const loginChannel =
      input.loginChannelId === undefined ? undefined : yield* getLoginChannel(input.loginChannelId);
    const owners = new Set(
      [provider, channel, loginChannel].flatMap((parent) =>
        parent === undefined ? [] : [parent.providerId],
      ),
    );
    if (owners.size > 1) {
      return yield* new BadRequestError({
        message: "providerId, channelId, and loginChannelId must belong to the same provider",
      });
    }
    const [owner] = owners;
    const providerId = owner ?? Ids.newProviderId();
    const newLoginChannelId = Ids.newChannelId();
    const loginChannelIds =
      owner === undefined
        ? [newLoginChannelId]
        : (yield* listLoginChannels({ providerId })).map((login) => login.loginChannelId);
    // The same rule as USER_SELECT: named, else linked, else the only one.
    const issuerId =
      input.loginChannelId ??
      channel?.loginChannelId ??
      (loginChannelIds.length === 1 ? loginChannelIds[0] : undefined);
    if (input.accessToken !== undefined && issuerId === undefined) {
      return yield* new BadRequestError({
        message:
          loginChannelIds.length === 0
            ? `accessToken needs a LINE Login channel, and provider ${providerId} has none. Create one with POST /_sandbox/login-channels.`
            : `accessToken is ambiguous: provider ${providerId} has ${loginChannelIds.length} LINE Login channels. Pass loginChannelId.`,
      });
    }
    const friendOf = channel?.channelId ?? loginChannel?.linkedChannelId;
    const userId = input.userId ?? Ids.newUserId();
    yield* transaction(() => {
      if (owner === undefined) {
        insertProvider(
          { providerId, name: defaultProviderName(providerId), autoCreated: true },
          now,
        );
        insertLoginChannel({ providerId, loginChannelId: newLoginChannelId }, now);
      }
      insertRow(
        "User",
        `INSERT INTO users (user_id, provider_id, display_name, picture_url, status_message,
           language, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        userId,
        providerId,
        input.displayName ?? `User ${userId.slice(1, 5)}`,
        input.pictureUrl ?? null,
        input.statusMessage ?? null,
        input.language ?? "ja",
        now,
      );
      const issuers = db
        .prepare("SELECT login_channel_id FROM login_channels WHERE provider_id = ? ORDER BY rowid")
        .all(providerId);
      for (const issuer of issuers) {
        const loginChannelId = str(issuer, "login_channel_id");
        const seeded = loginChannelId === issuerId ? input.accessToken : undefined;
        insertLoginToken(userId, loginChannelId, seeded ?? Ids.newUserAccessToken(), now);
      }
      if (typeof friendOf === "string") {
        db.prepare("INSERT INTO channel_followers (channel_id, user_id) VALUES (?, ?)").run(
          friendOf,
          userId,
        );
      }
    });
    return yield* getUser(userId, input);
  });

  /** Filters by provider: `channelId` lists every user of its provider, friend or not. */
  const listUsers = Effect.fn("SandboxStore.listUsers")(function* (filter: {
    readonly providerId?: string | undefined;
    readonly channelId?: string | undefined;
    readonly loginChannelId?: string | undefined;
  }) {
    if (filter.providerId !== undefined) {
      yield* getProvider(filter.providerId);
    }
    const conditions: Array<string> = [];
    const params: Array<SQLInputValue> = [filter.channelId ?? null, filter.loginChannelId ?? null];
    if (filter.channelId !== undefined) {
      conditions.push("s.provider_id = (SELECT provider_id FROM channels WHERE channel_id = ?1)");
    }
    if (filter.loginChannelId !== undefined) {
      conditions.push(
        "s.provider_id = (SELECT provider_id FROM login_channels WHERE login_channel_id = ?2)",
      );
    }
    if (filter.providerId !== undefined) {
      conditions.push("s.provider_id = ?3");
      params.push(filter.providerId);
    }
    const where = conditions.length === 0 ? "" : `WHERE ${conditions.join(" AND ")}`;
    const rows = yield* all(`${USER_SELECT} ${where} ORDER BY s.ord`, ...params);
    return rows.map(toUser);
  });

  const deleteUser = Effect.fn("SandboxStore.deleteUser")(function* (userId: string) {
    const result = yield* run("DELETE FROM users WHERE user_id = ?", userId);
    if (result.changes === 0) {
      return yield* new NotFoundError({ message: "Not found" });
    }
  });

  const getFriendship = Effect.fn("SandboxStore.getFriendship")(function* (
    channelId: string,
    userId: string,
  ) {
    const row = yield* get(
      "SELECT blocked FROM channel_followers WHERE channel_id = ? AND user_id = ?",
      channelId,
      userId,
    );
    const friendship: Friendship =
      row === undefined ? "none" : num(row, "blocked") === 1 ? "blocked" : "friend";
    return friendship;
  });

  const setFriendship = Effect.fn("SandboxStore.setFriendship")(function* (
    channelId: string,
    userId: string,
    friendship: "friend" | "blocked",
  ) {
    yield* run(
      `INSERT INTO channel_followers (channel_id, user_id, blocked) VALUES (?, ?, ?)
       ON CONFLICT (channel_id, user_id) DO UPDATE SET blocked = excluded.blocked`,
      channelId,
      userId,
      friendship === "blocked" ? 1 : 0,
    );
  });

  const listFollowerIds = Effect.fn("SandboxStore.listFollowerIds")(function* (channelId: string) {
    const rows = yield* all(
      `SELECT f.user_id FROM channel_followers f JOIN users u ON u.user_id = f.user_id
       WHERE f.channel_id = ? AND f.blocked = 0 ORDER BY u.rowid`,
      channelId,
    );
    return rows.map((row) => str(row, "user_id"));
  });

  /** When the user last sent this channel a message; undefined when they never did. */
  const lastMessagedAt = Effect.fn("SandboxStore.lastMessagedAt")(function* (
    channelId: string,
    userId: string,
  ) {
    const row = yield* get(
      `SELECT created_at FROM messages
       WHERE channel_id = ? AND user_id = ? AND direction = 'inbound' ORDER BY seq DESC LIMIT 1`,
      channelId,
      userId,
    );
    return row === undefined ? undefined : num(row, "created_at");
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
    const { sql, params } = messagesQuery(filter);
    const rows = yield* all(sql, ...params);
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
      `INSERT INTO webhook_deliveries (channel_id, user_id, url, request_body, status_code, success,
         reason, latency_ms, response_body, error, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`,
      delivery.channelId,
      delivery.userId,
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

  const listDeliveries = Effect.fn("SandboxStore.listDeliveries")(function* (
    filter: DeliveryFilter,
  ) {
    const { sql, params } = deliveriesQuery(filter);
    const rows = yield* all(sql, ...params);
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

  const requireRichMenuImage = Effect.fn("SandboxStore.requireRichMenuImage")(function* (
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
    yield* requireRichMenuImage(channelId, richMenuId);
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

  // Like LINE, IDs that are not friends of this channel are skipped, not rejected.
  const linkUsersRichMenu = Effect.fn("SandboxStore.linkUsersRichMenu")(function* (
    channelId: string,
    userIds: ReadonlyArray<string>,
    richMenuId: string,
  ) {
    yield* requireRichMenuImage(channelId, richMenuId);
    yield* run(
      `INSERT OR REPLACE INTO user_richmenus (channel_id, user_id, rich_menu_id)
       SELECT channel_id, user_id, ?1 FROM channel_followers
       WHERE channel_id = ?2 AND blocked = 0 AND user_id IN (SELECT value FROM json_each(?3))`,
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
    loginChannelId: string,
    liffId: string,
  ) {
    const row = yield* get(
      "SELECT * FROM liff_apps WHERE login_channel_id = ? AND liff_id = ?",
      loginChannelId,
      liffId,
    );
    return yield* required(row, toLiffApp, "LIFF app not found");
  });

  const createLiffApp = Effect.fn("SandboxStore.createLiffApp")(function* (
    loginChannelId: string,
    body: Readonly<Record<string, unknown>>,
    liffId = Ids.newLiffId(loginChannelId),
  ) {
    const now = yield* Clock.currentTimeMillis;
    yield* insert("LIFF app", INSERT_LIFF_APP, liffId, loginChannelId, JSON.stringify(body), now);
    return yield* getLiffApp(loginChannelId, liffId);
  });

  const listLiffApps = Effect.fn("SandboxStore.listLiffApps")(function* (loginChannelId?: string) {
    const where = whereEqual({ login_channel_id: loginChannelId });
    const rows = yield* all(`SELECT * FROM liff_apps ${where.sql} ORDER BY rowid`, ...where.params);
    return rows.map(toLiffApp);
  });

  const updateLiffApp = Effect.fn("SandboxStore.updateLiffApp")(function* (
    loginChannelId: string,
    liffId: string,
    patch: Readonly<Record<string, unknown>>,
  ) {
    const app = yield* getLiffApp(loginChannelId, liffId);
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
    return yield* getLiffApp(loginChannelId, liffId);
  });

  const deleteLiffApp = Effect.fn("SandboxStore.deleteLiffApp")(function* (
    loginChannelId: string,
    liffId: string,
  ) {
    const result = yield* run(
      "DELETE FROM liff_apps WHERE login_channel_id = ? AND liff_id = ?",
      loginChannelId,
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
    createProvider,
    getProvider,
    listProviders,
    updateProvider,
    deleteProvider,
    identifyToken,
    getChannel,
    findChannelByToken,
    createChannel,
    listChannels,
    updateChannel,
    deleteChannel,
    createLoginChannel,
    getLoginChannel,
    findLoginChannelByToken,
    listLoginChannels,
    updateLoginChannel,
    deleteLoginChannel,
    getUser,
    findUserByToken,
    createUser,
    listUsers,
    deleteUser,
    getFriendship,
    setFriendship,
    listFollowerIds,
    lastMessagedAt,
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
    requireRichMenuImage,
    setDefaultRichMenu,
    getDefaultRichMenuId,
    clearDefaultRichMenu,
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
