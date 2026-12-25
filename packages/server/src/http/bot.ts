import { Effect, Schema } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { BadRequestError, NotFoundError } from "../errors.ts";
import {
  parseRetryKey,
  recordOutbound,
  requireProfile,
  resolveRecipient,
  validateMessages,
  warnUndelivered,
} from "../messaging.ts";
import { SandboxStore, type AudienceGroup, type RichMenu } from "../store.ts";
import { WebhookDispatcher } from "../webhook.ts";
import {
  authenticatedChannel,
  binary,
  body,
  isHttpUrl,
  JsonObject,
  json,
  param,
  query,
  rawBody,
  route,
} from "./support.ts";

const Messages = Schema.Array(JsonObject);
const ReplyBody = Schema.Struct({ replyToken: Schema.String, messages: Messages });
const PushBody = Schema.Struct({ to: Schema.String, messages: Messages });
const MulticastBody = Schema.Struct({ to: Schema.Array(Schema.String), messages: Messages });
const BroadcastBody = Schema.Struct({ messages: Messages });
const EndpointBody = Schema.Struct({ endpoint: Schema.String });
const TestEndpointBody = Schema.Struct({ endpoint: Schema.optional(Schema.String) });

const Bounds = Schema.Struct({
  x: Schema.Number,
  y: Schema.Number,
  width: Schema.Number,
  height: Schema.Number,
});
const RichMenuBody = Schema.Struct({
  size: Schema.Struct({ width: Schema.Number, height: Schema.Number }),
  selected: Schema.Boolean,
  name: Schema.String,
  chatBarText: Schema.String,
  areas: Schema.Array(Schema.Struct({ bounds: Bounds, action: JsonObject })),
});

const RichMenuId = Schema.String.check(
  Schema.isPattern(/^richmenu-[0-9a-f]{32}$/, { message: "invalid richMenuId" }),
);
const BulkLinkBody = Schema.Struct({
  richMenuId: RichMenuId,
  userIds: Schema.Array(Schema.String),
});
const BulkUnlinkBody = Schema.Struct({ userIds: Schema.Array(Schema.String) });

const Audiences = Schema.Array(Schema.Struct({ id: Schema.String }));
const CreateAudienceBody = Schema.Struct({
  description: Schema.String,
  isIfaAudience: Schema.optional(Schema.Boolean),
  uploadDescription: Schema.optional(Schema.String),
  audiences: Schema.optional(Audiences),
});
const AddAudienceBody = Schema.Struct({
  audienceGroupId: Schema.Number,
  uploadDescription: Schema.optional(Schema.String),
  audiences: Audiences,
});

const MAX_RICH_MENU_IMAGE_BYTES = 1024 * 1024;
const AUDIENCE_TTL_SECONDS = 180 * 24 * 60 * 60;

const retryKey = Effect.flatMap(HttpServerRequest.HttpServerRequest, (request) =>
  parseRetryKey(request.headers["x-line-retry-key"]),
);

const sent = (result: { readonly requestId: string }, body: unknown) =>
  HttpServerResponse.setHeader(json(body), "x-line-request-id", result.requestId);

const USER_ID = /^U[0-9a-f]{32}$/;

const validateUserIds = Effect.fn("Bot.validateUserIds")(function* (
  userIds: ReadonlyArray<string>,
) {
  if (userIds.length < 1 || userIds.length > 500) {
    return yield* new BadRequestError({ message: "Size must be between 1 and 500" });
  }
  const invalid = userIds.findIndex((userId) => !USER_ID.test(userId));
  if (invalid !== -1) {
    return yield* new BadRequestError({
      message: `The property, 'userIds[${invalid}]', in the request body is invalid (line: -, column: -)`,
    });
  }
});

const richMenuJson = (menu: RichMenu) => ({ richMenuId: menu.richMenuId, ...menu.body });

const audienceGroupJson = (group: AudienceGroup) => {
  const created = Math.floor(group.createdAt / 1000);
  return {
    audienceGroupId: group.audienceGroupId,
    type: "UPLOAD",
    description: group.description,
    status: "READY",
    audienceCount: group.audiences.length,
    created,
    permission: "READ_WRITE",
    createRoute: "MESSAGING_API",
    isIfaAudience: false,
    expireTimestamp: created + AUDIENCE_TTL_SECONDS,
  };
};

const audienceGroupId = Effect.flatMap(param("audienceGroupId"), (value) =>
  /^\d+$/.test(value)
    ? Effect.succeed(Number(value))
    : Effect.fail(new NotFoundError({ message: "audience group not found" })),
);

const messagingRoutes = [
  route(
    "POST",
    "/v2/bot/message/reply",
    Effect.gen(function* () {
      const channel = yield* authenticatedChannel;
      const store = yield* SandboxStore;
      const request = yield* body(ReplyBody);
      const messages = yield* validateMessages(request.messages);
      const userId = yield* store.consumeReplyToken(channel.channelId, request.replyToken);
      const result = yield* recordOutbound(
        channel,
        [{ userId, delivered: true }],
        messages,
        "reply",
      );
      return sent(result, { sentMessages: result.sentMessages });
    }),
  ),
  route(
    "POST",
    "/v2/bot/message/push",
    Effect.gen(function* () {
      const channel = yield* authenticatedChannel;
      const key = yield* retryKey;
      const request = yield* body(PushBody);
      const messages = yield* validateMessages(request.messages);
      const recipients = [yield* resolveRecipient(channel, request.to, "push")];
      const result = yield* recordOutbound(channel, recipients, messages, "push", key);
      yield* warnUndelivered(channel, recipients, "push");
      return sent(result, { sentMessages: result.sentMessages });
    }),
  ),
  route(
    "POST",
    "/v2/bot/message/multicast",
    Effect.gen(function* () {
      const channel = yield* authenticatedChannel;
      const key = yield* retryKey;
      const request = yield* body(MulticastBody);
      const messages = yield* validateMessages(request.messages);
      if (request.to.length < 1 || request.to.length > 500) {
        return yield* new BadRequestError({ message: "Size must be between 1 and 500" });
      }
      const recipients = yield* Effect.forEach(request.to, (to) =>
        resolveRecipient(channel, to, "multicast"),
      );
      const result = yield* recordOutbound(channel, recipients, messages, "multicast", key);
      yield* warnUndelivered(channel, recipients, "multicast");
      return sent(result, {});
    }),
  ),
  route(
    "POST",
    "/v2/bot/message/broadcast",
    Effect.gen(function* () {
      const channel = yield* authenticatedChannel;
      const store = yield* SandboxStore;
      const key = yield* retryKey;
      const request = yield* body(BroadcastBody);
      const messages = yield* validateMessages(request.messages);
      const followerIds = yield* store.listFollowerIds(channel.channelId);
      const result = yield* recordOutbound(
        channel,
        followerIds.map((userId) => ({ userId, delivered: true })),
        messages,
        "broadcast",
        key,
      );
      return sent(result, {});
    }),
  ),
  route(
    "GET",
    "/v2/bot/profile/:userId",
    Effect.gen(function* () {
      const channel = yield* authenticatedChannel;
      const user = yield* requireProfile(channel, yield* param("userId"));
      return json({
        userId: user.userId,
        displayName: user.displayName,
        ...(user.pictureUrl === null ? {} : { pictureUrl: user.pictureUrl }),
        ...(user.statusMessage === null ? {} : { statusMessage: user.statusMessage }),
        language: user.language,
      });
    }),
  ),
  route(
    "GET",
    "/v2/bot/info",
    Effect.gen(function* () {
      const channel = yield* authenticatedChannel;
      return json({
        userId: channel.botUserId,
        basicId: channel.basicId,
        displayName: channel.name,
        ...(channel.pictureUrl === null ? {} : { pictureUrl: channel.pictureUrl }),
        chatMode: "bot",
        markAsReadMode: "manual",
      });
    }),
  ),
  route(
    "GET",
    "/v2/bot/message/:messageId/content",
    Effect.gen(function* () {
      const channel = yield* authenticatedChannel;
      const store = yield* SandboxStore;
      const content = yield* store.getContent(yield* param("messageId"), channel.channelId);
      return binary(content.data, content.contentType);
    }),
  ),
  route(
    "GET",
    "/v2/bot/channel/webhook/endpoint",
    Effect.gen(function* () {
      const channel = yield* authenticatedChannel;
      return json({ endpoint: channel.webhookUrl ?? "", active: channel.webhookActive });
    }),
  ),
  route(
    "PUT",
    "/v2/bot/channel/webhook/endpoint",
    Effect.gen(function* () {
      const channel = yield* authenticatedChannel;
      const store = yield* SandboxStore;
      const request = yield* body(EndpointBody);
      if (!isHttpUrl(request.endpoint)) {
        return yield* new BadRequestError({ message: "Invalid webhook endpoint URL" });
      }
      yield* store.updateChannel(channel.channelId, { webhookUrl: request.endpoint });
      return json({});
    }),
  ),
  route(
    "POST",
    "/v2/bot/channel/webhook/test",
    Effect.gen(function* () {
      const channel = yield* authenticatedChannel;
      const dispatcher = yield* WebhookDispatcher;
      const request = yield* body(TestEndpointBody);
      const endpoint = request.endpoint ?? channel.webhookUrl;
      if (endpoint === undefined || endpoint === null || !isHttpUrl(endpoint)) {
        return yield* new BadRequestError({ message: "Invalid webhook endpoint URL" });
      }
      const delivery = yield* dispatcher.deliver(
        channel,
        { destination: channel.botUserId, events: [] },
        endpoint,
        null,
      );
      return json({
        success: delivery.success,
        timestamp: new Date(delivery.createdAt).toISOString(),
        statusCode: delivery.statusCode ?? 0,
        reason: delivery.reason,
        detail: delivery.error ?? String(delivery.statusCode ?? ""),
      });
    }),
  ),
];

const richMenuRoutes = [
  route(
    "POST",
    "/v2/bot/richmenu",
    Effect.gen(function* () {
      const channel = yield* authenticatedChannel;
      const store = yield* SandboxStore;
      const request = yield* body(RichMenuBody);
      if (request.areas.length > 20) {
        return yield* new BadRequestError({ message: "Size must be between 0 and 20" });
      }
      const menu = yield* store.createRichMenu(channel.channelId, request);
      return json({ richMenuId: menu.richMenuId });
    }),
  ),
  route(
    "GET",
    "/v2/bot/richmenu/list",
    Effect.gen(function* () {
      const channel = yield* authenticatedChannel;
      const store = yield* SandboxStore;
      const menus = yield* store.listRichMenus(channel.channelId);
      return json({ richmenus: menus.map(richMenuJson) });
    }),
  ),
  route(
    "GET",
    "/v2/bot/richmenu/:richMenuId",
    Effect.gen(function* () {
      const channel = yield* authenticatedChannel;
      const store = yield* SandboxStore;
      const menu = yield* store.getRichMenu(channel.channelId, yield* param("richMenuId"));
      return json(richMenuJson(menu));
    }),
  ),
  route(
    "DELETE",
    "/v2/bot/richmenu/:richMenuId",
    Effect.gen(function* () {
      const channel = yield* authenticatedChannel;
      const store = yield* SandboxStore;
      yield* store.deleteRichMenu(channel.channelId, yield* param("richMenuId"));
      return json({});
    }),
  ),
  route(
    "POST",
    "/v2/bot/richmenu/:richMenuId/content",
    Effect.gen(function* () {
      const channel = yield* authenticatedChannel;
      const store = yield* SandboxStore;
      const richMenuId = yield* param("richMenuId");
      const content = yield* rawBody;
      if (content.contentType !== "image/png" && content.contentType !== "image/jpeg") {
        return yield* new BadRequestError({
          message: "Content-Type must be image/png or image/jpeg",
        });
      }
      if (content.data.byteLength === 0 || content.data.byteLength > MAX_RICH_MENU_IMAGE_BYTES) {
        return yield* new BadRequestError({
          message: "The image must be between 1 byte and 1 MB",
        });
      }
      yield* store.setRichMenuImage(channel.channelId, richMenuId, content);
      return json({});
    }),
  ),
  route(
    "GET",
    "/v2/bot/richmenu/:richMenuId/content",
    Effect.gen(function* () {
      const channel = yield* authenticatedChannel;
      const store = yield* SandboxStore;
      const image = yield* store.getRichMenuImage(yield* param("richMenuId"), channel.channelId);
      return binary(image.data, image.contentType);
    }),
  ),
  route(
    "POST",
    "/v2/bot/user/all/richmenu/:richMenuId",
    Effect.gen(function* () {
      const channel = yield* authenticatedChannel;
      const store = yield* SandboxStore;
      yield* store.setDefaultRichMenu(channel.channelId, yield* param("richMenuId"));
      return json({});
    }),
  ),
  route(
    "GET",
    "/v2/bot/user/all/richmenu",
    Effect.gen(function* () {
      const channel = yield* authenticatedChannel;
      const store = yield* SandboxStore;
      const richMenuId = yield* store.getDefaultRichMenuId(channel.channelId);
      if (richMenuId === undefined) {
        return yield* new NotFoundError({ message: "no default richmenu" });
      }
      return json({ richMenuId });
    }),
  ),
  route(
    "DELETE",
    "/v2/bot/user/all/richmenu",
    Effect.gen(function* () {
      const channel = yield* authenticatedChannel;
      const store = yield* SandboxStore;
      yield* store.clearDefaultRichMenu(channel.channelId);
      return json({});
    }),
  ),
  route(
    "POST",
    "/v2/bot/user/:userId/richmenu/:richMenuId",
    Effect.gen(function* () {
      const channel = yield* authenticatedChannel;
      const store = yield* SandboxStore;
      const userId = yield* param("userId");
      const richMenuId = yield* param("richMenuId");
      yield* store.requireRichMenuImage(channel.channelId, richMenuId);
      if (!USER_ID.test(userId)) {
        return yield* new BadRequestError({
          message: "The value for the 'userId' parameter is invalid",
        });
      }
      yield* store.linkUsersRichMenu(channel.channelId, [userId], richMenuId);
      return json({});
    }),
  ),
  route(
    "POST",
    "/v2/bot/richmenu/bulk/link",
    Effect.gen(function* () {
      const channel = yield* authenticatedChannel;
      const store = yield* SandboxStore;
      const request = yield* body(BulkLinkBody);
      yield* validateUserIds(request.userIds);
      yield* store
        .linkUsersRichMenu(channel.channelId, request.userIds, request.richMenuId)
        .pipe(
          Effect.catchTag("NotFoundError", () =>
            Effect.fail(new NotFoundError({ message: "richmenu not found" })),
          ),
        );
      return json({}, 202);
    }),
  ),
  route(
    "POST",
    "/v2/bot/richmenu/bulk/unlink",
    Effect.gen(function* () {
      const channel = yield* authenticatedChannel;
      const store = yield* SandboxStore;
      const request = yield* body(BulkUnlinkBody);
      yield* validateUserIds(request.userIds);
      yield* store.unlinkUsersRichMenu(channel.channelId, request.userIds);
      return json({}, 202);
    }),
  ),
  route(
    "GET",
    "/v2/bot/user/:userId/richmenu",
    Effect.gen(function* () {
      const channel = yield* authenticatedChannel;
      const store = yield* SandboxStore;
      const richMenuId = yield* store.getUserRichMenuId(channel.channelId, yield* param("userId"));
      if (richMenuId === undefined) {
        return yield* new NotFoundError({ message: "the user has no richmenu" });
      }
      return json({ richMenuId });
    }),
  ),
  route(
    "DELETE",
    "/v2/bot/user/:userId/richmenu",
    Effect.gen(function* () {
      const channel = yield* authenticatedChannel;
      const store = yield* SandboxStore;
      yield* store.unlinkUserRichMenu(channel.channelId, yield* param("userId"));
      return json({});
    }),
  ),
];

const audienceRoutes = [
  route(
    "POST",
    "/v2/bot/audienceGroup/upload",
    Effect.gen(function* () {
      const channel = yield* authenticatedChannel;
      const store = yield* SandboxStore;
      const request = yield* body(CreateAudienceBody);
      if (request.description.length < 1 || request.description.length > 120) {
        return yield* new BadRequestError({ message: "description must be 1 to 120 characters" });
      }
      const group = yield* store.createAudienceGroup(
        channel.channelId,
        request.description,
        (request.audiences ?? []).map((audience) => audience.id),
      );
      return json(audienceGroupJson(group));
    }),
  ),
  route(
    "PUT",
    "/v2/bot/audienceGroup/upload",
    Effect.gen(function* () {
      const channel = yield* authenticatedChannel;
      const store = yield* SandboxStore;
      const request = yield* body(AddAudienceBody);
      yield* store.addAudiences(
        channel.channelId,
        request.audienceGroupId,
        request.audiences.map((audience) => audience.id),
      );
      return json({});
    }),
  ),
  route(
    "GET",
    "/v2/bot/audienceGroup/list",
    Effect.gen(function* () {
      const channel = yield* authenticatedChannel;
      const store = yield* SandboxStore;
      const description = yield* query("description");
      const groups = (yield* store.listAudienceGroups(channel.channelId)).filter(
        (group) => description === undefined || group.description.includes(description),
      );
      return json({
        audienceGroups: groups.map(audienceGroupJson),
        hasNextPage: false,
        totalCount: groups.length,
        readWriteAudienceGroupTotalCount: groups.length,
        page: 1,
        size: groups.length,
      });
    }),
  ),
  route(
    "GET",
    "/v2/bot/audienceGroup/:audienceGroupId",
    Effect.gen(function* () {
      const channel = yield* authenticatedChannel;
      const store = yield* SandboxStore;
      const group = yield* store.getAudienceGroup(channel.channelId, yield* audienceGroupId);
      return json({ audienceGroup: audienceGroupJson(group), jobs: [] });
    }),
  ),
  route(
    "DELETE",
    "/v2/bot/audienceGroup/:audienceGroupId",
    Effect.gen(function* () {
      const channel = yield* authenticatedChannel;
      const store = yield* SandboxStore;
      yield* store.deleteAudienceGroup(channel.channelId, yield* audienceGroupId);
      return json({});
    }),
  ),
];

export const BotRoutes = HttpRouter.addAll([
  ...messagingRoutes,
  ...richMenuRoutes,
  ...audienceRoutes,
]);
