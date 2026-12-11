import { ByteSize, Effect, Schema } from "effect";
import {
  HttpIncomingMessage,
  HttpRouter,
  HttpServerError,
  HttpServerRequest,
  HttpServerResponse,
  type HttpMethod,
} from "effect/http";
import {
  BadRequestError,
  ConflictError,
  NotFoundError,
  RetryKeyAcceptedError,
  StoreError,
  UnauthorizedError,
} from "../errors.ts";
import { SandboxStore } from "../store.ts";

export type RouteError =
  | BadRequestError
  | ConflictError
  | NotFoundError
  | StoreError
  | UnauthorizedError
  | RetryKeyAcceptedError
  | Schema.SchemaError
  | HttpServerError.HttpServerError;

export const INVALID_TOKEN = "Authentication failed due to the following reason: invalid token.";

export const json = (body: unknown, status = 200) =>
  HttpServerResponse.jsonUnsafe(body, { status });

export const binary = (data: Uint8Array, contentType: string) =>
  HttpServerResponse.uint8Array(data, { contentType });

/** Above every LINE request limit (rich menu images 1 MB, simulated images 10 MB in base64). */
export const MAX_BODY_SIZE = ByteSize.mebibytes(15);

const PAYLOAD_TOO_LARGE = json({ message: "Payload too large" }, 413);

const isBodyTooLarge = (error: HttpServerError.HttpServerError) =>
  error.reason._tag === "RequestParseError" && error.reason.reason === "BodyTooLarge";

const toErrorResponse = (error: RouteError) =>
  Effect.gen(function* () {
    switch (error._tag) {
      case "BadRequestError":
        return json({ message: error.message }, 400);
      case "NotFoundError":
        return json({ message: error.message }, 404);
      case "UnauthorizedError":
        return json({ message: error.message }, 401);
      case "ConflictError":
        return json({ message: error.message }, 409);
      case "RetryKeyAcceptedError":
        return HttpServerResponse.setHeader(
          json({ message: "The retry key is already accepted" }, 409),
          "x-line-accepted-request-id",
          error.acceptedRequestId,
        );
      case "SchemaError":
        return json(
          {
            message: "The request body has 1 error(s)",
            details: [{ message: error.message }],
          },
          400,
        );
      case "HttpServerError":
        return isBodyTooLarge(error)
          ? PAYLOAD_TOO_LARGE
          : json({ message: "The request body could not be read" }, 400);
      case "StoreError":
        yield* Effect.logError("store failure", error.cause);
        return json({ message: "Internal server error" }, 500);
    }
  });

/** A route whose typed failures become LINE-formatted JSON error responses. */
export const route = <R>(
  method: HttpMethod.HttpMethod,
  path: HttpRouter.PathInput,
  handler: Effect.Effect<HttpServerResponse.HttpServerResponse, RouteError, R>,
) => HttpRouter.route(method, path, Effect.catch(handler, toErrorResponse));

/**
 * Caps every request body while it streams (`route` answers a breach with 413), and
 * answers unknown routes with LINE-style JSON instead of an empty 404.
 */
export const Defaults = HttpRouter.middleware(
  (app) =>
    app.pipe(
      Effect.provideService(HttpIncomingMessage.MaxBodySize, MAX_BODY_SIZE),
      Effect.catchIf(
        (error) => HttpServerError.isHttpServerError(error),
        (error) =>
          error.reason._tag === "RouteNotFound"
            ? Effect.succeed(json({ message: "Not found" }, 404))
            : Effect.fail(error),
      ),
    ),
  { global: true },
);

export const param = (name: string) =>
  Effect.flatMap(HttpRouter.params, (params) => {
    const value = params[name];
    return value === undefined || value === ""
      ? Effect.fail(new NotFoundError({ message: "Not found" }))
      : Effect.succeed(value);
  });

export const query = (name: string) =>
  Effect.map(HttpServerRequest.ParsedSearchParams, (params): string | undefined => {
    const value = params[name];
    const first = Array.isArray(value) ? value[0] : value;
    return first === undefined || first === "" ? undefined : first;
  });

export const queryLimit = (fallback: number) =>
  Effect.map(query("limit"), (value) => {
    const limit = Number(value);
    return Number.isInteger(limit) && limit > 0 ? Math.min(limit, 1000) : fallback;
  });

export const bearerToken = Effect.map(HttpServerRequest.HttpServerRequest, (request) => {
  const match = /^Bearer\s+(\S+)\s*$/i.exec(request.headers["authorization"] ?? "");
  return match?.[1];
});

/** Resolves the channel from `Authorization: Bearer <channelAccessToken>`. */
export const authenticatedChannel = Effect.gen(function* () {
  const token = yield* bearerToken;
  const store = yield* SandboxStore;
  const channel = token === undefined ? undefined : yield* store.findChannelByToken(token);
  if (channel === undefined) {
    return yield* new UnauthorizedError({ message: INVALID_TOKEN });
  }
  return channel;
});

/** Resolves the channel from `Authorization: Bearer <loginChannelAccessToken>` (LIFF server API). */
export const authenticatedLoginChannel = Effect.gen(function* () {
  const token = yield* bearerToken;
  const store = yield* SandboxStore;
  const channel = token === undefined ? undefined : yield* store.findChannelByLoginToken(token);
  if (channel === undefined) {
    return yield* new UnauthorizedError({ message: INVALID_TOKEN });
  }
  return channel;
});

export const isHttpUrl = (value: string) => {
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:";
  } catch {
    return false;
  }
};

/** Decodes a JSON body (an empty body reads as `{}`) with a schema. */
export const body = <S extends Schema.Decoder<unknown>>(schema: S) =>
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const text = yield* request.text;
    const value = yield* Effect.try({
      try: (): unknown => (text.trim() === "" ? {} : JSON.parse(text)),
      catch: () => new BadRequestError({ message: "The request body is not valid JSON" }),
    });
    return yield* Schema.decodeUnknownEffect(schema)(value);
  });

export const rawBody = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const buffer = yield* request.arrayBuffer;
  return {
    contentType: (request.headers["content-type"] ?? "").split(";")[0]?.trim().toLowerCase() ?? "",
    data: new Uint8Array(buffer),
  };
});

export const JsonObject = Schema.Record(Schema.String, Schema.Unknown);
