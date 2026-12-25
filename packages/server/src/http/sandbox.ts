import { readFile } from "node:fs/promises";
import { Effect, Layer, Predicate, Schema } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { BadRequestError, NotFoundError } from "../errors.ts";
import { simulateEvent } from "../messaging.ts";
import { SandboxStore, type Channel, type LiffApp, type LoginChannel } from "../store.ts";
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

const ProviderId = Schema.String.check(Schema.isPattern(/^[\w~-]+$/));

const CreateProviderBody = Schema.Struct({
  name: Schema.optional(Schema.String),
  providerId: Schema.optional(ProviderId),
});

const UpdateProviderBody = Schema.Struct({ name: Schema.optional(Schema.String) });

const CreateLoginChannelBody = Schema.Struct({
  providerId: Schema.String,
  name: Schema.optional(Schema.String),
  loginChannelId: Schema.optional(Schema.String),
  loginChannelAccessToken: Schema.optional(Schema.String),
  linkedChannelId: Nullable(Schema.String),
  liffEndpointUrl: Schema.optional(Schema.String),
  liffId: Schema.optional(Schema.String),
});

const UpdateLoginChannelBody = Schema.Struct({
  providerId: Schema.optional(Schema.String),
  name: Schema.optional(Schema.String),
  linkedChannelId: Nullable(Schema.String),
});

const CreateChannelBody = Schema.Struct({
  providerId: Schema.optional(Schema.String),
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
  providerId: Schema.optional(Schema.String),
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
  providerId: Schema.optional(Schema.String),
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

/** Adds the LIFF apps of the login channel, or of the login channel linked to a bot. */
const withLiffApps = <A extends Channel | LoginChannel>(
  channel: A,
  apps: ReadonlyArray<LiffApp>,
) => ({
  ...channel,
  liffApps: apps
    .filter((app) => app.loginChannelId === channel.loginChannelId)
    .map((app) => ({ ...liffAppJson(app), liffUrl: `https://liff.line.me/${app.liffId}` })),
});

const channelView = Effect.fn("Sandbox.channelView")(function* <A extends Channel | LoginChannel>(
  channel: A,
) {
  const store = yield* SandboxStore;
  const apps =
    channel.loginChannelId === null ? [] : yield* store.listLiffApps(channel.loginChannelId);
  return withLiffApps(channel, apps);
});

/** The response to a creation, which made at most one LIFF app. */
const createdView = Effect.fn("Sandbox.createdView")(function* (channel: Channel | LoginChannel) {
  const view = yield* channelView(channel);
  return json({ ...view, liffId: view.liffApps[0]?.liffId ?? null }, 201);
});

/**
 * Nothing moves between providers, but a `providerId` that matches is fine: scripts may GET an
 * object, edit it, and PATCH all of it back.
 */
const requireSameProvider = (
  what: "channel" | "login channel",
  current: { readonly providerId: string },
  providerId: string | undefined,
) =>
  providerId === undefined || providerId === current.providerId
    ? Effect.void
    : Effect.fail(
        new BadRequestError({
          message: `providerId can't be changed: this ${what} belongs to provider ${current.providerId}. Create a new ${what} under the other provider.`,
        }),
      );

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

const UI_CSP =
  "default-src 'self'; img-src * data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'";

const uiPage = (file: string) =>
  Effect.tryPromise(() => readFile(new URL(`../ui/${file}`, import.meta.url), "utf8")).pipe(
    Effect.map((html) =>
      HttpServerResponse.text(html, {
        contentType: "text/html; charset=utf-8",
        headers: { "content-security-policy": UI_CSP },
      }),
    ),
    Effect.catch((error) =>
      Effect.as(
        Effect.logError(`the simulator UI (${file}) could not be read`, error),
        json({ message: "The simulator UI is missing from this build" }, 500),
      ),
    ),
  );

/** The app's endpoint signed in as the user, like a LIFF link that the user taps in LINE. */
const signedInEndpoint = Effect.fn("Sandbox.signedInEndpoint")(function* (
  app: LiffApp,
  userId: string,
) {
  const store = yield* SandboxStore;
  const user = yield* store
    .getUser(userId)
    .pipe(
      Effect.catchTag("NotFoundError", () =>
        Effect.fail(new NotFoundError({ message: `User ${userId} is not in this sandbox` })),
      ),
    );
  const token = user.loginTokens.find((t) => t.loginChannelId === app.loginChannelId)?.accessToken;
  if (token === undefined) {
    return yield* new BadRequestError({
      message: `LIFF app ${app.liffId} belongs to another provider. ${user.displayName} has no account there.`,
    });
  }
  // The LIFF server API stores any string as the endpoint.
  const endpoint = Predicate.isObject(app.body["view"]) ? app.body["view"]["url"] : undefined;
  if (typeof endpoint !== "string" || !isHttpUrl(endpoint)) {
    return yield* new BadRequestError({
      message: `The endpoint of LIFF app ${app.liffId} is not an http(s) URL`,
    });
  }
  const url = new URL(endpoint);
  const { userId: _, ...extra } = yield* HttpServerRequest.ParsedSearchParams;
  for (const [key, value] of Object.entries(extra)) {
    url.searchParams.delete(key);
    for (const item of [value].flat()) url.searchParams.append(key, item);
  }
  url.searchParams.set("sandbox_token", token);
  url.searchParams.set("sandbox_user_id", user.userId);
  return url;
});

const routes = [
  route("GET", "/health", Effect.succeed(json({ ok: true, status: "ok" }))),
  route("GET", "/", uiPage("simulator.html")),
  // Under /_sandbox/, so a proxy that forwards only the control API serves it too.
  route(
    "GET",
    "/_sandbox/liff/:liffId",
    Effect.gen(function* () {
      const store = yield* SandboxStore;
      const liffId = yield* param("liffId");
      const app = (yield* store.listLiffApps()).find((a) => a.liffId === liffId);
      if (app === undefined) return yield* new NotFoundError({ message: "LIFF app not found" });
      const userId = yield* query("userId");
      if (userId === undefined) return yield* uiPage("open-as.html");
      return HttpServerResponse.redirect(yield* signedInEndpoint(app, userId), {
        headers: { "cache-control": "no-store" },
      });
    }),
  ),
  route(
    "POST",
    "/_sandbox/providers",
    Effect.gen(function* () {
      const store = yield* SandboxStore;
      return json(yield* store.createProvider(yield* body(CreateProviderBody)), 201);
    }),
  ),
  route(
    "GET",
    "/_sandbox/providers",
    Effect.gen(function* () {
      const store = yield* SandboxStore;
      return json({ providers: yield* store.listProviders() });
    }),
  ),
  route(
    "GET",
    "/_sandbox/providers/:providerId",
    Effect.gen(function* () {
      const store = yield* SandboxStore;
      return json(yield* store.getProvider(yield* param("providerId")));
    }),
  ),
  route(
    "PATCH",
    "/_sandbox/providers/:providerId",
    Effect.gen(function* () {
      const store = yield* SandboxStore;
      const patch = yield* body(UpdateProviderBody);
      return json(yield* store.updateProvider(yield* param("providerId"), patch));
    }),
  ),
  route(
    "DELETE",
    "/_sandbox/providers/:providerId",
    Effect.gen(function* () {
      const store = yield* SandboxStore;
      yield* store.deleteProvider(yield* param("providerId"));
      return json({});
    }),
  ),
  route(
    "POST",
    "/_sandbox/login-channels",
    Effect.gen(function* () {
      const store = yield* SandboxStore;
      const input = yield* body(CreateLoginChannelBody);
      yield* requireHttpUrls({ liffEndpointUrl: input.liffEndpointUrl });
      yield* requireLiffId(input.liffId, input.liffEndpointUrl);
      return yield* createdView(yield* store.createLoginChannel(input));
    }),
  ),
  route(
    "GET",
    "/_sandbox/login-channels",
    Effect.gen(function* () {
      const store = yield* SandboxStore;
      const channels = yield* store.listLoginChannels({ providerId: yield* query("providerId") });
      const apps = yield* store.listLiffApps();
      return json({ loginChannels: channels.map((channel) => withLiffApps(channel, apps)) });
    }),
  ),
  route(
    "GET",
    "/_sandbox/login-channels/:loginChannelId",
    Effect.gen(function* () {
      const store = yield* SandboxStore;
      const channel = yield* store.getLoginChannel(yield* param("loginChannelId"));
      return json(yield* channelView(channel));
    }),
  ),
  route(
    "PATCH",
    "/_sandbox/login-channels/:loginChannelId",
    Effect.gen(function* () {
      const store = yield* SandboxStore;
      const { providerId, ...patch } = yield* body(UpdateLoginChannelBody);
      const current = yield* store.getLoginChannel(yield* param("loginChannelId"));
      yield* requireSameProvider("login channel", current, providerId);
      const channel = yield* store.updateLoginChannel(current.loginChannelId, patch);
      return json(yield* channelView(channel));
    }),
  ),
  route(
    "DELETE",
    "/_sandbox/login-channels/:loginChannelId",
    Effect.gen(function* () {
      const store = yield* SandboxStore;
      yield* store.deleteLoginChannel(yield* param("loginChannelId"));
      return json({});
    }),
  ),
  route(
    "POST",
    "/_sandbox/channels",
    Effect.gen(function* () {
      const store = yield* SandboxStore;
      const input = yield* body(CreateChannelBody);
      yield* requireHttpUrls({
        webhookUrl: input.webhookUrl,
        liffEndpointUrl: input.liffEndpointUrl,
      });
      yield* requireLiffId(input.liffId, input.liffEndpointUrl);
      return yield* createdView(yield* store.createChannel(input));
    }),
  ),
  route(
    "GET",
    "/_sandbox/channels",
    Effect.gen(function* () {
      const store = yield* SandboxStore;
      const channels = yield* store.listChannels({ providerId: yield* query("providerId") });
      const apps = yield* store.listLiffApps();
      return json({ channels: channels.map((channel) => withLiffApps(channel, apps)) });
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
      const { providerId, ...patch } = yield* body(UpdateChannelBody);
      yield* requireHttpUrls({ webhookUrl: patch.webhookUrl });
      const current = yield* store.getChannel(yield* param("channelId"));
      yield* requireSameProvider("channel", current, providerId);
      const channel = yield* store.updateChannel(current.channelId, patch);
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
      return json(yield* store.createUser(yield* body(CreateUserBody)), 201);
    }),
  ),
  route(
    "GET",
    "/_sandbox/users",
    Effect.gen(function* () {
      const store = yield* SandboxStore;
      const users = yield* store.listUsers({
        providerId: yield* query("providerId"),
        channelId: yield* query("channelId"),
        loginChannelId: yield* query("loginChannelId"),
      });
      return json({ users });
    }),
  ),
  route(
    "GET",
    "/_sandbox/users/:userId",
    Effect.gen(function* () {
      const store = yield* SandboxStore;
      return json(yield* store.getUser(yield* param("userId")));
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
        userId: yield* query("userId"),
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
