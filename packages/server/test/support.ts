import { createHmac } from "node:crypto";
import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import type { Settings } from "../src/config.ts";
import { startSandbox, type RunningSandbox } from "../src/start.ts";

export interface Received {
  readonly path: string;
  readonly headers: IncomingHttpHeaders;
  readonly body: string;
}

/**
 * A local webhook endpoint that records every request it receives. `location` answers with a
 * redirect there; `hang` never answers.
 */
export const startReceiver = async (
  respond: { status?: number; body?: string; location?: string; hang?: boolean } = {},
) => {
  const received: Array<Received> = [];
  const server = createServer((request, response) => {
    const chunks: Array<Buffer> = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      received.push({
        path: request.url ?? "",
        headers: request.headers,
        body: Buffer.concat(chunks).toString("utf8"),
      });
      if (respond.hang === true) return;
      response.writeHead(respond.status ?? 200, {
        "content-type": "text/plain",
        ...(respond.location === undefined ? {} : { location: respond.location }),
      });
      response.end(respond.body ?? "ok");
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}/webhook`,
    received,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
};

export const isValidSignature = (secret: string, body: string, signature: unknown) =>
  createHmac("sha256", secret).update(body).digest("base64") === signature;

export interface Call {
  readonly status: number;
  readonly headers: Headers;
  readonly json: unknown;
}

export const client = (baseUrl: string) => {
  const call = async (
    method: string,
    path: string,
    options: { token?: string | undefined; body?: unknown; headers?: Record<string, string> } = {},
  ) => {
    const response = await fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        // The control API takes JSON on every write, bodiless ones included.
        ...(method === "GET" ? {} : { "content-type": "application/json" }),
        ...(options.token === undefined ? {} : { authorization: `Bearer ${options.token}` }),
        ...options.headers,
      },
      body: options.body === undefined ? null : JSON.stringify(options.body),
    });
    const text = await response.text();
    return {
      status: response.status,
      headers: response.headers,
      json: text === "" ? undefined : (JSON.parse(text) as unknown),
    };
  };
  return {
    get: (path: string, token?: string) => call("GET", path, { token }),
    delete: (path: string, token?: string) => call("DELETE", path, { token }),
    post: (path: string, body?: unknown, token?: string) => call("POST", path, { body, token }),
    put: (path: string, body?: unknown, token?: string) => call("PUT", path, { body, token }),
    patch: (path: string, body?: unknown, token?: string) => call("PATCH", path, { body, token }),
    call,
  };
};

/** Narrows an untyped JSON response for assertions. */
export const record = (value: unknown): Record<string, unknown> => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`expected a JSON object, got ${JSON.stringify(value)}`);
  }
  return Object.fromEntries(Object.entries(value));
};

export const list = (value: unknown): Array<Record<string, unknown>> => {
  if (!Array.isArray(value)) throw new Error(`expected a JSON array, got ${JSON.stringify(value)}`);
  return value.map(record);
};

export const text = (value: unknown): string => {
  if (typeof value !== "string") throw new Error(`expected a string, got ${JSON.stringify(value)}`);
  return value;
};

export interface Seeded {
  readonly sandbox: RunningSandbox;
  readonly api: ReturnType<typeof client>;
  readonly channel: {
    readonly channelId: string;
    readonly channelSecret: string;
    readonly channelAccessToken: string;
    readonly loginChannelId: string;
    readonly loginChannelAccessToken: string;
    readonly botUserId: string;
  };
  readonly user: { readonly userId: string; readonly accessToken: string };
}

/** A fresh in-memory sandbox with one channel and one user. */
export const seed = async (
  channel: Record<string, unknown> = {},
  settings: Partial<Settings> = {},
): Promise<Seeded> => {
  const sandbox = await startSandbox(settings);
  const api = client(sandbox.url);
  const created = record(
    (await api.post("/_sandbox/channels", { name: "Test Bot", ...channel })).json,
  );
  const user = record(
    (await api.post("/_sandbox/users", { channelId: created["channelId"], displayName: "Alice" }))
      .json,
  );
  return {
    sandbox,
    api,
    channel: {
      channelId: text(created["channelId"]),
      channelSecret: text(created["channelSecret"]),
      channelAccessToken: text(created["channelAccessToken"]),
      loginChannelId: text(created["loginChannelId"]),
      loginChannelAccessToken: text(created["loginChannelAccessToken"]),
      botUserId: text(created["botUserId"]),
    },
    user: { userId: text(user["userId"]), accessToken: text(user["accessToken"]) },
  };
};

export const PNG = new Uint8Array(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
    "base64",
  ),
);
