import { randomUUID } from "node:crypto";
import { Clock, Effect } from "effect";
import { BadRequestError, NotFoundError, RetryKeyAcceptedError } from "./errors.ts";
import * as Ids from "./ids.ts";
import {
  SandboxStore,
  type Channel,
  type Friendship,
  type MessageSource,
  type NewMessage,
} from "./store.ts";
import { WebhookDispatcher } from "./webhook.ts";

type JsonObject = Readonly<Record<string, unknown>>;

const MESSAGE_TYPES = new Set([
  "text",
  "textV2",
  "sticker",
  "image",
  "video",
  "audio",
  "location",
  "imagemap",
  "template",
  "flex",
]);

export const validateMessages = (messages: ReadonlyArray<JsonObject>) => {
  if (messages.length < 1 || messages.length > 5) {
    return Effect.fail(new BadRequestError({ message: "Size must be between 1 and 5" }));
  }
  const invalid = messages.findIndex(
    (message) =>
      typeof message["type"] !== "string" ||
      !MESSAGE_TYPES.has(message["type"]) ||
      (message["type"] === "text" &&
        (typeof message["text"] !== "string" || message["text"] === "")),
  );
  return invalid === -1
    ? Effect.succeed(messages)
    : Effect.fail(
        new BadRequestError({ message: `The property, 'messages[${invalid}]', is invalid` }),
      );
};

export interface Recipient {
  readonly userId: string;
  readonly friendship: Friendship;
  /** LINE answers 200 even when the message reaches nobody. */
  readonly delivered: boolean;
}

const PUSH_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Resolves a push or multicast recipient. A user ID of another provider is a 400. A user who is
 * not a friend is accepted but gets nothing, except a push within 7 days of messaging the bot.
 */
export const resolveRecipient = Effect.fn("Messaging.resolveRecipient")(function* (
  channel: Channel,
  userId: string,
  source: "push" | "multicast",
) {
  const store = yield* SandboxStore;
  const invalid = new BadRequestError({
    message: "The property, 'to', in the request body is invalid",
  });
  const user = yield* store
    .getUser(userId)
    .pipe(Effect.catchTag("NotFoundError", () => Effect.fail(invalid)));
  if (user.providerId !== channel.providerId) {
    return yield* invalid;
  }
  const friendship = yield* store.getFriendship(channel.channelId, userId);
  let delivered = friendship === "friend";
  if (friendship === "none" && source === "push") {
    const messagedAt = yield* store.lastMessagedAt(channel.channelId, userId);
    const now = yield* Clock.currentTimeMillis;
    delivered = messagedAt !== undefined && messagedAt > now - PUSH_WINDOW_MS;
  }
  const recipient: Recipient = { userId, friendship, delivered };
  return recipient;
});

/**
 * A user whose profile the bot may read: a friend, or someone who messaged it without adding it.
 * Anyone else is a 404.
 */
export const requireProfile = Effect.fn("Messaging.requireProfile")(function* (
  channel: Channel,
  userId: string,
) {
  const store = yield* SandboxStore;
  const user = yield* store.getUser(userId);
  if (user.providerId !== channel.providerId) {
    return yield* new NotFoundError({ message: "Not found" });
  }
  const friendship = yield* store.getFriendship(channel.channelId, userId);
  const readable =
    friendship === "friend" ||
    (friendship === "none" &&
      (yield* store.lastMessagedAt(channel.channelId, userId)) !== undefined);
  if (!readable) {
    return yield* new NotFoundError({ message: "Not found" });
  }
  return user;
});

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** `X-Line-Retry-Key` must be a UUID when present. */
export const parseRetryKey = (value: string | undefined) =>
  value === undefined || UUID.test(value)
    ? Effect.succeed(value?.toLowerCase())
    : Effect.fail(new BadRequestError({ message: "The retry key must be a UUID" }));

/**
 * Records outbound messages under a new request ID, storing only those to delivered recipients.
 * A replayed retry key records nothing and fails with the request ID the key was first accepted
 * with.
 */
export const recordOutbound = Effect.fn("Messaging.recordOutbound")(function* (
  channel: Channel,
  recipients: ReadonlyArray<Pick<Recipient, "userId" | "delivered">>,
  messages: ReadonlyArray<JsonObject>,
  source: MessageSource,
  retryKey?: string,
) {
  const store = yield* SandboxStore;
  const rows: ReadonlyArray<NewMessage & { quoteToken: string; delivered: boolean }> =
    recipients.flatMap(({ userId, delivered }) =>
      messages.map((message) => ({
        delivered,
        messageId: Ids.newMessageId(),
        quoteToken: Ids.newQuoteToken(),
        channelId: channel.channelId,
        userId,
        direction: "outbound" as const,
        source,
        message,
      })),
    );
  const requestId = randomUUID();
  const replay = yield* store.insertMessages(
    rows.filter((row) => row.delivered),
    retryKey === undefined ? undefined : { channelId: channel.channelId, retryKey, requestId },
  );
  if (replay !== undefined) {
    return yield* new RetryKeyAcceptedError(replay);
  }
  return {
    requestId,
    sentMessages: rows.map((row) => ({ id: row.messageId, quoteToken: row.quoteToken })),
  };
});

/** Says why an accepted push or multicast is missing from the chat; the bot only sees a 200. */
export const warnUndelivered = (
  channel: Channel,
  recipients: ReadonlyArray<Recipient>,
  source: "push" | "multicast",
) =>
  Effect.forEach(
    recipients.filter((recipient) => !recipient.delivered),
    ({ userId, friendship }) =>
      Effect.logWarning(
        `${source} to ${userId} answered 200 but was not delivered: the user ${
          friendship === "blocked" ? "blocked" : "is not a friend of"
        } channel ${channel.channelId} ("${channel.name}")`,
      ),
    { discard: true },
  );

export type SimulatedEventType = "follow" | "unfollow" | "text" | "image" | "postback";

export interface SimulatedEvent {
  readonly channelId: string;
  readonly userId: string;
  readonly type: SimulatedEventType;
  readonly text?: string | undefined;
  readonly imageBase64?: string | undefined;
  readonly contentType?: string | undefined;
  readonly data?: string | undefined;
  readonly params?: JsonObject | undefined;
}

const IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/gif", "image/webp"]);
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

/**
 * Simulates one user action: records it, updates the friendship, signs the webhook payload with the channel
 * secret, and delivers it to the channel's webhook when one is set and active.
 */
export const simulateEvent = Effect.fn("Sandbox.simulateEvent")(function* (input: SimulatedEvent) {
  const store = yield* SandboxStore;
  const dispatcher = yield* WebhookDispatcher;
  const channel = yield* store.getChannel(input.channelId);
  const user = yield* store.getUser(input.userId);
  if (user.providerId !== channel.providerId) {
    return yield* new BadRequestError({
      message: `User ${user.userId} belongs to provider ${user.providerId}, but channel ${channel.channelId} belongs to provider ${channel.providerId}. LINE user IDs are valid only within their provider.`,
    });
  }
  const timestamp = yield* Clock.currentTimeMillis;
  const base = {
    webhookEventId: Ids.newWebhookEventId(),
    deliveryContext: { isRedelivery: false },
    timestamp,
    source: { type: "user", userId: user.userId },
    mode: "active",
  };
  const newReplyToken = store.createReplyToken(channel.channelId, user.userId);
  const inbound = (messageId: string, message: JsonObject) =>
    store.insertMessages([
      {
        messageId,
        channelId: channel.channelId,
        userId: user.userId,
        direction: "inbound",
        source: "user",
        message,
      },
    ]);

  let replyToken: string | null = null;
  let messageId: string | null = null;
  let event: JsonObject;
  switch (input.type) {
    // Friendship changes before delivery: bots push and read the profile in these handlers.
    case "follow": {
      const previous = yield* store.getFriendship(channel.channelId, user.userId);
      yield* store.setFriendship(channel.channelId, user.userId, "friend");
      replyToken = yield* newReplyToken;
      const follow = { isUnblocked: previous === "blocked" };
      event = { type: "follow", replyToken, follow, ...base };
      break;
    }
    case "unfollow": {
      yield* store.setFriendship(channel.channelId, user.userId, "blocked");
      event = { type: "unfollow", ...base };
      break;
    }
    case "text": {
      if (input.text === undefined || input.text === "") {
        return yield* new BadRequestError({ message: "text is required for a text event" });
      }
      messageId = Ids.newMessageId();
      const message = {
        type: "text",
        id: messageId,
        quoteToken: Ids.newQuoteToken(),
        text: input.text,
      };
      yield* inbound(messageId, message);
      replyToken = yield* newReplyToken;
      event = { type: "message", replyToken, message, ...base };
      break;
    }
    case "image": {
      const contentType = input.contentType ?? "image/jpeg";
      if (input.imageBase64 === undefined || input.imageBase64 === "") {
        return yield* new BadRequestError({
          message: "imageBase64 is required for an image event",
        });
      }
      if (!IMAGE_TYPES.has(contentType)) {
        return yield* new BadRequestError({ message: `Unsupported contentType ${contentType}` });
      }
      const data = new Uint8Array(Buffer.from(input.imageBase64, "base64"));
      if (data.byteLength > MAX_IMAGE_BYTES) {
        return yield* new BadRequestError({ message: "The image must be at most 10 MB" });
      }
      messageId = Ids.newMessageId();
      const message = {
        type: "image",
        id: messageId,
        quoteToken: Ids.newQuoteToken(),
        contentProvider: { type: "line" },
      };
      yield* store.putContent(channel.channelId, messageId, { contentType, data });
      yield* inbound(messageId, message);
      replyToken = yield* newReplyToken;
      event = { type: "message", replyToken, message, ...base };
      break;
    }
    case "postback": {
      if (input.data === undefined) {
        return yield* new BadRequestError({ message: "data is required for a postback event" });
      }
      replyToken = yield* newReplyToken;
      const postback =
        input.params === undefined
          ? { data: input.data }
          : { data: input.data, params: input.params };
      event = { type: "postback", replyToken, postback, ...base };
      break;
    }
  }

  const delivery =
    channel.webhookUrl !== null && channel.webhookActive
      ? yield* dispatcher.deliver(
          channel,
          { destination: channel.botUserId, events: [event] },
          channel.webhookUrl,
          user.userId,
        )
      : null;
  return { event, delivery, replyToken, messageId };
});
