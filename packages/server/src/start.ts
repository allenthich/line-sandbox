import { Effect, Layer, ManagedRuntime } from "effect";
import { HttpServer } from "effect/http";
import { makeServer } from "./app.ts";
import { SandboxSettings, type Settings } from "./config.ts";

export interface RunningSandbox {
  readonly url: string;
  readonly close: () => Promise<void>;
}

/** Starts a quiet sandbox (default: in-memory, random port) for tests and scripts. */
export const startSandbox = async (settings: Partial<Settings> = {}): Promise<RunningSandbox> => {
  const runtime = ManagedRuntime.make(
    makeServer({ quiet: true }).pipe(Layer.provide(SandboxSettings.make(settings))),
  );
  const address = await runtime.runPromise(
    Effect.gen(function* () {
      const server = yield* HttpServer.HttpServer;
      return server.address;
    }),
  );
  if (address._tag === "UnixPathAddress") {
    await runtime.dispose();
    throw new Error("line-sandbox did not bind a TCP address");
  }
  return { url: `http://127.0.0.1:${address.port}`, close: () => runtime.dispose() };
};
