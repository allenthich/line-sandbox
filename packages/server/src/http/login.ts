import { Effect, Schema } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
import { SandboxStore, type LiffApp } from "../store.ts";
import {
  authenticatedLoginChannel,
  authenticatedUser,
  body,
  json,
  JsonObject,
  param,
  query,
  route,
  warnRejectedToken,
} from "./support.ts";

const LiffView = Schema.Struct({
  type: Schema.Literals(["compact", "tall", "full"]),
  url: Schema.String,
  moduleMode: Schema.optional(Schema.Boolean),
});
const CreateLiffBody = Schema.Struct({
  view: LiffView,
  description: Schema.optional(Schema.String),
  features: Schema.optional(JsonObject),
  permanentLinkPattern: Schema.optional(Schema.String),
  scope: Schema.optional(Schema.Array(Schema.String)),
  botPrompt: Schema.optional(Schema.String),
});

const UpdateLiffBody = Schema.Struct({
  view: Schema.optional(
    Schema.Struct({
      type: Schema.optional(LiffView.fields.type),
      url: Schema.optional(Schema.String),
      moduleMode: Schema.optional(Schema.Boolean),
    }),
  ),
  description: Schema.optional(Schema.String),
  features: Schema.optional(JsonObject),
  permanentLinkPattern: Schema.optional(Schema.String),
  scope: Schema.optional(Schema.Array(Schema.String)),
  botPrompt: Schema.optional(Schema.String),
});

const LOGIN_TOKEN_TTL_SECONDS = 30 * 24 * 60 * 60;

export const liffAppJson = (app: LiffApp) => ({ liffId: app.liffId, ...app.body });

const loginRoutes = [
  route(
    "GET",
    "/oauth2/v2.1/verify",
    Effect.gen(function* () {
      const store = yield* SandboxStore;
      const token = yield* query("access_token");
      const user = token === undefined ? undefined : yield* store.findUserByToken(token);
      if (user === undefined) {
        const missing = '"access_token" query parameter';
        yield* warnRejectedToken({ status: 400, expected: "user", token, missing });
        return json(
          { error: "invalid_request", error_description: "access token expired or invalid" },
          400,
        );
      }
      return json({
        scope: "profile openid",
        client_id: user.loginChannelId,
        expires_in: LOGIN_TOKEN_TTL_SECONDS,
      });
    }),
  ),
  route(
    "GET",
    "/v2/profile",
    Effect.gen(function* () {
      const user = yield* authenticatedUser;
      return json({
        userId: user.userId,
        displayName: user.displayName,
        ...(user.pictureUrl === null ? {} : { pictureUrl: user.pictureUrl }),
        ...(user.statusMessage === null ? {} : { statusMessage: user.statusMessage }),
      });
    }),
  ),
];

// The LIFF server API authenticates with the LINE Login channel's access token, not the
// Messaging API channel's.
const liffRoutes = [
  route(
    "GET",
    "/liff/v1/apps",
    Effect.gen(function* () {
      const channel = yield* authenticatedLoginChannel;
      const store = yield* SandboxStore;
      const apps = yield* store.listLiffApps(channel.loginChannelId);
      // LINE answers 404, not an empty list, when the channel has no LIFF apps.
      return apps.length === 0
        ? json({ message: "no LIFF app found" }, 404)
        : json({ apps: apps.map(liffAppJson) });
    }),
  ),
  route(
    "POST",
    "/liff/v1/apps",
    Effect.gen(function* () {
      const channel = yield* authenticatedLoginChannel;
      const store = yield* SandboxStore;
      const request = yield* body(CreateLiffBody);
      const app = yield* store.createLiffApp(channel.loginChannelId, request);
      return json({ liffId: app.liffId });
    }),
  ),
  route(
    "PUT",
    "/liff/v1/apps/:liffId",
    Effect.gen(function* () {
      const channel = yield* authenticatedLoginChannel;
      const store = yield* SandboxStore;
      const patch = yield* body(UpdateLiffBody);
      yield* store.updateLiffApp(channel.loginChannelId, yield* param("liffId"), patch);
      return HttpServerResponse.empty({ status: 200 });
    }),
  ),
  route(
    "DELETE",
    "/liff/v1/apps/:liffId",
    Effect.gen(function* () {
      const channel = yield* authenticatedLoginChannel;
      const store = yield* SandboxStore;
      yield* store.deleteLiffApp(channel.loginChannelId, yield* param("liffId"));
      return HttpServerResponse.empty({ status: 200 });
    }),
  ),
];

export const LoginRoutes = HttpRouter.addAll([...loginRoutes, ...liffRoutes]);
