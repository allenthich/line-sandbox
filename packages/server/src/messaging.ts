import { randomUUID } from "node:crypto";
import { Clock, Effect } from "effect";
import { BadRequestError, NotFoundError, RetryKeyAcceptedError } from "./errors.ts";
import * as Ids from "./ids.ts";
import { SandboxStore, type Channel, type MessageSource, type NewMessage } from "./store.ts";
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

/** The user must exist and belong to the channel; LINE reports a bad recipient as a 400. */
export const requireRecipient = Effect.fn("Messaging.requireRecipient")(function* (
  channel: Channel,
  userId: string,
) {
  const store = yield* SandboxStore;
  const invalid = new BadRequestError({
    message: "The property, 'to', in the request body is invalid",
  });
  const user = yield* store
    .getUser(userId)
    .pipe(Effect.catchTag("NotFoundError", () => Effect.fail(invalid)));
  if (user.channelId !== channel.channelId) {
    return yield* invalid;
  }
  return user;
});

/** A user the bot may read (profile, rich menu links): 404 when unknown to the channel. */
export const requireChannelUser = Effect.fn("Messaging.requireChannelUser")(function* (
  channel: Channel,
  userId: string,
) {
  const store = yield* SandboxStore;
  const user = yield* store.getUser(userId);
  if (user.channelId !== channel.channelId) {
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
 * Records outbound messages under a new request ID. A replayed retry key records nothing and
 * fails with the request ID the key was first accepted with.
 */
export const recordOutbound = Effect.fn("Messaging.recordOutbound")(function* (
  channel: Channel,
  userIds: ReadonlyArray<string>,
  messages: ReadonlyArray<JsonObject>,
  source: MessageSource,
  retryKey?: string,
) {
  const store = yield* SandboxStore;
  const rows: ReadonlyArray<NewMessage & { readonly quoteToken: string }> = userIds.flatMap(
    (userId) =>
      messages.map((message) => ({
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
    rows,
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
 * Simulates one user action: records it, signs the webhook payload with the channel
 * secret, and delivers it to the channel's webhook when one is set and active.
 */
export const simulateEvent = Effect.fn("Sandbox.simulateEvent")(function* (input: SimulatedEvent) {
  const store = yield* SandboxStore;
  const dispatcher = yield* WebhookDispatcher;
  const channel = yield* store.getChannel(input.channelId);
  const user = yield* store.getUser(input.userId);
  if (user.channelId !== channel.channelId) {
    return yield* new BadRequestError({ message: "The user does not belong to this channel" });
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
    case "follow": {
      replyToken = yield* newReplyToken;
      event = { type: "follow", replyToken, follow: { isUnblocked: false }, ...base };
      break;
    }
    case "unfollow": {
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
        )
      : null;
  return { event, delivery, replyToken, messageId };
});
