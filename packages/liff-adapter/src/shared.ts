export const TOKEN_PARAM = "sandbox_token";
export const USER_ID_PARAM = "sandbox_user_id";
export const TOKEN_KEY = "line-sandbox:token";
export const USER_ID_KEY = "line-sandbox:user-id";

export class LiffSandboxError extends Error {
  readonly status: number | undefined;

  constructor(message: string, status?: number) {
    super(message);
    this.name = "LiffSandboxError";
    this.status = status;
  }
}

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Built with `encodeURIComponent`, as `URLSearchParams` would write a space as `+`. */
export const usersPath = ({
  channelId,
  loginChannelId,
}: {
  readonly channelId?: string | undefined;
  readonly loginChannelId?: string | undefined;
}) => {
  const query = Object.entries({ channelId, loginChannelId })
    .flatMap(([name, value]) =>
      value === undefined || value === "" ? [] : [`${name}=${encodeURIComponent(value)}`],
    )
    .join("&");
  return query === "" ? "/_sandbox/users" : `/_sandbox/users?${query}`;
};

/** `accessToken` is null when the user has several login channels and the request named none. */
export const hasAccessToken = (
  user: Record<string, unknown>,
): user is Record<string, unknown> & { readonly accessToken: string } =>
  typeof user["accessToken"] === "string";

export const NO_ACCESS_TOKEN =
  "These sandbox users have no token for a single LINE Login channel. Set loginChannelId to your LIFF app's LINE Login channel ID.";

/** `sessionStorage` throws, not returns undefined, where storage is blocked (sandboxed frames). */
export const sessionStorageOf = (scope: { readonly sessionStorage?: Storage | undefined }) => {
  try {
    return scope.sessionStorage;
  } catch {
    return undefined;
  }
};
