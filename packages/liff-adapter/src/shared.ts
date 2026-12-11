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

/** `sessionStorage` throws, not returns undefined, where storage is blocked (sandboxed frames). */
export const sessionStorageOf = (scope: { readonly sessionStorage?: Storage | undefined }) => {
  try {
    return scope.sessionStorage;
  } catch {
    return undefined;
  }
};
