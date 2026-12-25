import { createHmac } from "node:crypto";
import { Cause, Clock, Context, Duration, Effect, Layer, Result } from "effect";
import { FetchHttpClient, HttpClient, HttpClientError, HttpClientRequest } from "effect/http";
import { SandboxSettings } from "./config.ts";
import type { StoreError } from "./errors.ts";
import { SandboxStore, type Channel, type DeliveryReason, type WebhookDelivery } from "./store.ts";

export interface WebhookPayload {
  readonly destination: string;
  readonly events: ReadonlyArray<unknown>;
}

/** The `X-Line-Signature` value: base64 HMAC-SHA256 of the exact request body. */
export const signBody = (channelSecret: string, body: string) =>
  createHmac("sha256", channelSecret).update(body).digest("base64");

const MAX_RESPONSE_BODY = 4096;

const classify = (
  error: HttpClientError.HttpClientError | Cause.TimeoutError,
): { reason: DeliveryReason; message: string } => {
  if (Cause.isTimeoutError(error)) {
    return { reason: "REQUEST_TIMEOUT", message: "The webhook request timed out" };
  }
  return {
    reason: error.reason._tag === "TransportError" ? "COULD_NOT_CONNECT" : "UNCLASSIFIED",
    message: error.message,
  };
};

export class WebhookDispatcher extends Context.Service<
  WebhookDispatcher,
  {
    readonly deliver: (
      channel: Channel,
      payload: WebhookPayload,
      url: string,
      userId: string | null,
    ) => Effect.Effect<WebhookDelivery, StoreError>;
  }
>()("line-sandbox/WebhookDispatcher") {
  static readonly layer = Layer.effect(
    WebhookDispatcher,
    Effect.gen(function* () {
      const settings = yield* SandboxSettings;
      const store = yield* SandboxStore;
      const client = yield* HttpClient.HttpClient;
      const timeout = Duration.millis(settings.webhookTimeoutMs);

      const deliver = Effect.fn("WebhookDispatcher.deliver")(function* (
        channel: Channel,
        payload: WebhookPayload,
        url: string,
        userId: string | null,
      ) {
        const body = JSON.stringify(payload);
        const request = HttpClientRequest.post(url).pipe(
          HttpClientRequest.setHeaders({
            "user-agent": "LineBotWebhook/2.0",
            "x-line-signature": signBody(channel.channelSecret, body),
          }),
          HttpClientRequest.bodyText(body, "application/json; charset=utf-8"),
        );
        const started = yield* Clock.currentTimeMillis;
        const result = yield* client.execute(request).pipe(
          Effect.flatMap((response) =>
            Effect.map(response.text, (text) => ({ status: response.status, text })),
          ),
          Effect.timeout(timeout),
          // LINE does not follow redirects: a 3xx is a failed delivery with that status code.
          Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
          Effect.result,
        );
        const latencyMs = (yield* Clock.currentTimeMillis) - started;
        if (Result.isSuccess(result)) {
          const { status, text } = result.success;
          const success = status >= 200 && status < 300;
          return yield* store.insertDelivery({
            channelId: channel.channelId,
            userId,
            url,
            requestBody: payload,
            statusCode: status,
            success,
            reason: success ? "OK" : "ERROR_STATUS_CODE",
            latencyMs,
            responseBody: text.slice(0, MAX_RESPONSE_BODY),
            error: success ? null : `The webhook returned an HTTP status code other than 200.`,
          });
        }
        const failure = classify(result.failure);
        return yield* store.insertDelivery({
          channelId: channel.channelId,
          userId,
          url,
          requestBody: payload,
          statusCode: null,
          success: false,
          reason: failure.reason,
          latencyMs,
          responseBody: null,
          error: failure.message,
        });
      });

      return WebhookDispatcher.of({ deliver });
    }),
  ).pipe(Layer.provide(FetchHttpClient.layer));
}
