import { Effect, Option } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { SandboxSettings } from "../config.ts";
import { json } from "./support.ts";

// Browser-facing surfaces only: LINE Login and the sandbox control API. The LIFF server API
// (`/liff/v1/apps`) is server-to-server, as on LINE.
const CORS_PREFIXES = ["/oauth2/", "/v2/profile", "/_sandbox/"];

const CORS_HEADERS = {
  "access-control-allow-methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
  "access-control-allow-headers": "authorization, content-type",
  "access-control-max-age": "600",
};

const WRITE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

const pathOf = (url: string) => url.split("?")[0] ?? "";

const isCorsPath = (path: string) =>
  CORS_PREFIXES.some((prefix) => path === prefix || path.startsWith(prefix));

const originOf = (url: string) => {
  try {
    return new URL(url).origin;
  } catch {
    return undefined;
  }
};

/** Matches `origin` against exact entries, `scheme://host:*` (any or no port) and `*`. */
const isAllowedOrigin = (allowed: ReadonlyArray<string>, origin: string) =>
  allowed.some((entry) => {
    if (entry === "*" || entry === origin) return true;
    if (!entry.endsWith(":*")) return false;
    const base = entry.slice(0, -2);
    return (
      origin === base ||
      (origin.startsWith(`${base}:`) && /^\d+$/.test(origin.slice(base.length + 1)))
    );
  });

const isJson = (contentType: string | undefined) =>
  (contentType ?? "").split(";")[0]?.trim().toLowerCase() === "application/json";

/**
 * CORS for an origin allowlist, and `application/json` on every control-API write: a
 * cross-origin page can send a `text/plain` or bodiless POST without a preflight, but not
 * a JSON one, so the allowlist really guards `/_sandbox/*`.
 */
export const Cors = HttpRouter.middleware(
  Effect.gen(function* () {
    const settings = yield* SandboxSettings;
    const allowed = [
      ...settings.corsAllowedOrigins,
      ...Option.toArray(Option.flatMapNullishOr(settings.publicUrl, originOf)),
    ];
    return (app) =>
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const path = pathOf(request.url);
        if (!isCorsPath(path)) {
          return yield* app;
        }
        const origin = request.headers["origin"];
        const headers: Record<string, string> =
          origin !== undefined && isAllowedOrigin(allowed, origin)
            ? { ...CORS_HEADERS, "access-control-allow-origin": origin, vary: "Origin" }
            : { vary: "Origin" };
        if (request.method === "OPTIONS") {
          return HttpServerResponse.empty({ status: 204, headers });
        }
        if (
          path.startsWith("/_sandbox/") &&
          WRITE_METHODS.has(request.method) &&
          !isJson(request.headers["content-type"])
        ) {
          return HttpServerResponse.setHeaders(
            json({ message: "Content-Type must be application/json" }, 415),
            headers,
          );
        }
        return HttpServerResponse.setHeaders(yield* app, headers);
      });
  }),
  { global: true },
);
