import { createServer } from "node:http";
import { NodeHttpServer } from "@effect/platform-node";
import { Effect, Layer } from "effect";
import { HttpRouter } from "effect/http";
import { SandboxSettings } from "./config.ts";
import { BotRoutes } from "./http/bot.ts";
import { Cors } from "./http/cors.ts";
import { LoginRoutes } from "./http/login.ts";
import { SandboxRoutes } from "./http/sandbox.ts";
import { Defaults } from "./http/support.ts";
import { SandboxStore } from "./store.ts";
import { WebhookDispatcher } from "./webhook.ts";

export const Routes = Layer.mergeAll(BotRoutes, LoginRoutes, SandboxRoutes, Cors, Defaults);

export const ServicesLive = WebhookDispatcher.layer.pipe(Layer.provideMerge(SandboxStore.layer));

/** The HTTP server on `settings.host:settings.port`; requires only `SandboxSettings`. */
export const makeServer = (options: { readonly quiet?: boolean } = {}) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const settings = yield* SandboxSettings;
      return HttpRouter.serve(Routes, {
        disableLogger: options.quiet ?? false,
        disableListenLog: options.quiet ?? false,
      }).pipe(
        Layer.provide(ServicesLive),
        Layer.provideMerge(
          NodeHttpServer.layer(createServer, { port: settings.port, host: settings.host }),
        ),
      );
    }),
  );
