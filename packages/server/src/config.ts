import { Config, Context, Effect, Layer, Option } from "effect";

/** Local dev servers on any port; set `CORS_ALLOWED_ORIGINS` to replace this list. */
export const DEFAULT_CORS_ORIGINS = ["http://localhost:*", "http://127.0.0.1:*", "http://[::1]:*"];

const SandboxConfig = Config.all({
  port: Config.Port("PORT").pipe(Config.withDefault(4568)),
  host: Config.String("HOST").pipe(Config.withDefault("127.0.0.1")),
  dbPath: Config.String("DB_PATH").pipe(Config.withDefault(":memory:")),
  webhookTimeoutMs: Config.Int("WEBHOOK_TIMEOUT_MS").pipe(Config.withDefault(10_000)),
  publicUrl: Config.option(Config.String("PUBLIC_URL")).pipe(
    Config.map(Option.map((url) => url.replace(/\/+$/, ""))),
  ),
  corsAllowedOrigins: Config.option(Config.String("CORS_ALLOWED_ORIGINS")).pipe(
    Config.map(
      Option.match({
        onNone: () => DEFAULT_CORS_ORIGINS,
        onSome: (value) =>
          value
            .split(",")
            .map((origin) => origin.trim().replace(/\/+$/, ""))
            .filter((origin) => origin !== ""),
      }),
    ),
  ),
});

export interface Settings {
  readonly port: number;
  readonly host: string;
  readonly dbPath: string;
  readonly webhookTimeoutMs: number;
  readonly publicUrl: Option.Option<string>;
  /** Exact origins, `scheme://host:*` for any port, or `*`. */
  readonly corsAllowedOrigins: ReadonlyArray<string>;
}

export class SandboxSettings extends Context.Service<SandboxSettings, Settings>()(
  "line-sandbox/SandboxSettings",
) {
  /** Reads `PORT`, `HOST`, `DB_PATH`, `WEBHOOK_TIMEOUT_MS`, `PUBLIC_URL` and `CORS_ALLOWED_ORIGINS`. */
  static readonly layer = Layer.effect(
    SandboxSettings,
    Effect.gen(function* () {
      return SandboxSettings.of(yield* SandboxConfig);
    }),
  );

  static readonly make = (settings: Partial<Settings> = {}) =>
    Layer.succeed(
      SandboxSettings,
      SandboxSettings.of({
        port: 0,
        host: "127.0.0.1",
        dbPath: ":memory:",
        webhookTimeoutMs: 10_000,
        publicUrl: Option.none(),
        corsAllowedOrigins: DEFAULT_CORS_ORIGINS,
        ...settings,
      }),
    );
}
