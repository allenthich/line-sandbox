import { readFile } from "node:fs/promises";
import { Effect, Layer, Schema } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
import { BadRequestError } from "../errors.ts";
import { simulateEvent } from "../messaging.ts";
import { SandboxStore, type Channel, type LiffApp, type SandboxUser } from "../store.ts";
import { liffAppJson } from "./login.ts";
import {
  binary,
  body,
  isHttpUrl,
  JsonObject,
  json,
  param,
  query,
  queryLimit,
  route,
} from "./support.ts";

const Nullable = <S extends Schema.Top>(schema: S) => Schema.optional(Schema.NullOr(schema));
const UserId = Schema.String.check(Schema.isPattern(/^U[0-9a-f]{32}$/));

const CreateChannelBody = Schema.Struct({
  name: Schema.optional(Schema.String),
  webhookUrl: Nullable(Schema.String),
  webhookActive: Schema.optional(Schema.Boolean),
  pictureUrl: Nullable(Schema.String),
  liffEndpointUrl: Schema.optional(Schema.String),
  liffId: Schema.optional(Schema.String),
  channelId: Schema.optional(Schema.String),
  channelSecret: Schema.optional(Schema.String),
  channelAccessToken: Schema.optional(Schema.String),
  loginChannelId: Schema.optional(Schema.String),
  loginChannelAccessToken: Schema.optional(Schema.String),
  botUserId: Schema.optional(UserId),
  basicId: Schema.optional(Schema.String),
});

const UpdateChannelBody = Schema.Struct({
  name: Schema.optional(Schema.String),
  webhookUrl: Nullable(Schema.String),
  webhookActive: Schema.optional(Schema.Boolean),
  pictureUrl: Nullable(Schema.String),
});

const CreateUserBody = Schema.Struct({
  displayName: Schema.optional(Schema.String),
  pictureUrl: Nullable(Schema.String),
  statusMessage: Nullable(Schema.String),
  language: Schema.optional(Schema.String),
  channelId: Schema.optional(Schema.String),
  loginChannelId: Schema.optional(Schema.String),
  userId: Schema.optional(UserId),
  accessToken: Schema.optional(Schema.String),
});

const EventBody = Schema.Struct({
  channelId: Schema.String,
  userId: Schema.String,
  type: Schema.Literals(["follow", "unfollow", "text", "image", "postback"]),
  text: Schema.optional(Schema.String),
  imageBase64: Schema.optional(Schema.String),
  contentType: Schema.optional(Schema.String),
  data: Schema.optional(Schema.String),
  params: Schema.optional(JsonObject),
});

const channelJson = (channel: Channel, apps: ReadonlyArray<LiffApp>) => ({
  ...channel,
  liffApps: apps
    .filter((app) => app.channelId === channel.channelId)
    .map((app) => ({ ...liffAppJson(app), liffUrl: `https://liff.line.me/${app.liffId}` })),
});

const userJson = (user: SandboxUser) => user;

const channelView = Effect.fn("Sandbox.channelView")(function* (channel: Channel) {
  const store = yield* SandboxStore;
  return channelJson(channel, yield* store.listLiffApps(channel.channelId));
});

/** Webhook and LIFF endpoint URLs must be http(s): the server posts to them, the UI opens them. */
const requireHttpUrls = (urls: Readonly<Record<string, string | null | undefined>>) => {
  const invalid = Object.entries(urls).find(
    ([, url]) => url !== undefined && url !== null && !isHttpUrl(url),
  );
  return invalid === undefined
    ? Effect.void
    : Effect.fail(new BadRequestError({ message: `${invalid[0]} must be an http(s) URL` }));
};

/**
 * LINE does not define the LIFF ID format, so a seeded ID only has to work as the path segment
 * of `https://liff.line.me/<liffId>` without percent-encoding.
 */
const requireLiffId = (liffId: string | undefined, liffEndpointUrl: string | undefined) =>
  liffId === undefined
    ? Effect.void
    : liffEndpointUrl === undefined
      ? Effect.fail(new BadRequestError({ message: "liffId requires liffEndpointUrl" }))
      : /^[\w.~-]+$/.test(liffId) && !/^\.{1,2}$/.test(liffId)
        ? Effect.void
        : Effect.fail(
            new BadRequestError({
              message: "liffId must be letters, digits, and - . _ ~ only, and not . or ..",
            }),
          );

const SIMULATOR_CSP =
  "default-src 'self'; img-src * data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'";

const simulatorPage = Effect.tryPromise(() =>
  readFile(new URL("../ui/simulator.html", import.meta.url), "utf8"),
).pipe(
  Effect.map((html) =>
    HttpServerResponse.text(html, {
      contentType: "text/html; charset=utf-8",
      headers: { "content-security-policy": SIMULATOR_CSP },
    }),
  ),
  Effect.catch((error) =>
    Effect.as(
      Effect.logError("the simulator UI could not be read", error),
      json({ message: "The simulator UI is missing from this build" }, 500),
    ),
  ),
);

const routes = [
  route("GET", "/health", Effect.succeed(json({ ok: true, status: "ok" }))),
  route("GET", "/", simulatorPage),
  route(
    "POST",
    "/_sandbox/channels",
    Effect.gen(function* () {
      const store = yield* SandboxStore;
      const { liffEndpointUrl, liffId, ...input } = yield* body(CreateChannelBody);
      yield* requireHttpUrls({ webhookUrl: input.webhookUrl, liffEndpointUrl });
      yield* requireLiffId(liffId, liffEndpointUrl);
      const channel = yield* store.createChannel(input);
      const liffApp =
        liffEndpointUrl === undefined
          ? undefined
          : yield* (
              store
                .createLiffApp(
                  channel,
                  { view: { type: "full", url: liffEndpointUrl }, description: channel.name },
                  liffId,
                )
                // A taken LIFF ID must not leave the channel behind.
                .pipe(Effect.onError(() => Effect.ignore(store.deleteChannel(channel.channelId))))
            );
      return json({ ...(yield* channelView(channel)), liffId: liffApp?.liffId ?? null }, 201);
    }),
  ),
  route(
    "GET",
    "/_sandbox/channels",
    Effect.gen(function* () {
      const store = yield* SandboxStore;
      const channels = yield* store.listChannels();
      const apps = yield* store.listLiffApps();
      return json({ channels: channels.map((channel) => channelJson(channel, apps)) });
    }),
  ),
  route(
    "GET",
    "/_sandbox/channels/:channelId",
    Effect.gen(function* () {
      const store = yield* SandboxStore;
      const channel = yield* store.getChannel(yield* param("channelId"));
      return json(yield* channelView(channel));
    }),
  ),
  route(
    "PATCH",
    "/_sandbox/channels/:channelId",
    Effect.gen(function* () {
      const store = yield* SandboxStore;
      const patch = yield* body(UpdateChannelBody);
      yield* requireHttpUrls({ webhookUrl: patch.webhookUrl });
      const channel = yield* store.updateChannel(yield* param("channelId"), patch);
      return json(yield* channelView(channel));
    }),
  ),
  route(
    "DELETE",
    "/_sandbox/channels/:channelId",
    Effect.gen(function* () {
      const store = yield* SandboxStore;
      yield* store.deleteChannel(yield* param("channelId"));
      return json({});
    }),
  ),
  route(
    "POST",
    "/_sandbox/users",
    Effect.gen(function* () {
      const store = yield* SandboxStore;
      const user = yield* store.createUser(yield* body(CreateUserBody));
      return json(userJson(user), 201);
    }),
  ),
  route(
    "GET",
    "/_sandbox/users",
    Effect.gen(function* () {
      const store = yield* SandboxStore;
      const users = yield* store.listUsers({
        channelId: yield* query("channelId"),
        loginChannelId: yield* query("loginChannelId"),
      });
      return json({ users: users.map(userJson) });
    }),
  ),
  route(
    "GET",
    "/_sandbox/users/:userId",
    Effect.gen(function* () {
      const store = yield* SandboxStore;
      return json(userJson(yield* store.getUser(yield* param("userId"))));
    }),
  ),
  route(
    "DELETE",
    "/_sandbox/users/:userId",
    Effect.gen(function* () {
      const store = yield* SandboxStore;
      yield* store.deleteUser(yield* param("userId"));
      return json({});
    }),
  ),
  route(
    "POST",
    "/_sandbox/events",
    Effect.gen(function* () {
      return json(yield* simulateEvent(yield* body(EventBody)));
    }),
  ),
  route(
    "GET",
    "/_sandbox/messages",
    Effect.gen(function* () {
      const store = yield* SandboxStore;
      const direction = yield* query("direction");
      const messages = yield* store.listMessages({
        channelId: yield* query("channelId"),
        userId: yield* query("userId"),
        direction: direction === "inbound" || direction === "outbound" ? direction : undefined,
        limit: yield* queryLimit(100),
      });
      return json({ messages });
    }),
  ),
  route(
    "GET",
    "/_sandbox/messages/:messageId/content",
    Effect.gen(function* () {
      const store = yield* SandboxStore;
      const content = yield* store.getContent(yield* param("messageId"));
      return binary(content.data, content.contentType);
    }),
  ),
  route(
    "GET",
    "/_sandbox/webhooks",
    Effect.gen(function* () {
      const store = yield* SandboxStore;
      const deliveries = yield* store.listDeliveries({
        channelId: yield* query("channelId"),
        limit: yield* queryLimit(50),
      });
      return json({ deliveries });
    }),
  ),
  route(
    "GET",
    "/_sandbox/richmenus/active",
    Effect.gen(function* () {
      const store = yield* SandboxStore;
      const channelId = yield* query("channelId");
      const userId = yield* query("userId");
      if (channelId === undefined) {
        return json({ message: "channelId is required" }, 400);
      }
      const userMenuId =
        userId === undefined ? undefined : yield* store.getUserRichMenuId(channelId, userId);
      const richMenuId = userMenuId ?? (yield* store.getDefaultRichMenuId(channelId));
      if (richMenuId === undefined) {
        return json({ richMenu: null, source: null, imageUrl: null });
      }
      const menu = yield* store.getRichMenu(channelId, richMenuId);
      return json({
        richMenu: { richMenuId: menu.richMenuId, ...menu.body },
        source: userMenuId === undefined ? "default" : "user",
        // Relative, so the simulator loads it from whatever host serves the page.
        imageUrl: `/_sandbox/richmenus/${menu.richMenuId}/content`,
      });
    }),
  ),
  route(
    "GET",
    "/_sandbox/richmenus/:richMenuId/content",
    Effect.gen(function* () {
      const store = yield* SandboxStore;
      const image = yield* store.getRichMenuImage(yield* param("richMenuId"));
      return binary(image.data, image.contentType);
    }),
  ),
  route(
    "POST",
    "/_sandbox/reset",
    Effect.gen(function* () {
      const store = yield* SandboxStore;
      yield* store.reset();
      return json({});
    }),
  ),
];

// The simulator polls these every second or two; only LINE API calls are worth logging.
export const SandboxRoutes = HttpRouter.addAll(routes).pipe(
  Layer.provide(HttpRouter.disableLogger),
);
