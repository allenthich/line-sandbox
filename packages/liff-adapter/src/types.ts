export interface LiffProfile {
  readonly userId: string;
  readonly displayName: string;
  readonly pictureUrl?: string | undefined;
  readonly statusMessage?: string | undefined;
}

export interface LiffDecodedIdToken {
  readonly iss?: string | undefined;
  readonly sub?: string | undefined;
  readonly aud?: string | undefined;
  readonly exp?: number | undefined;
  readonly iat?: number | undefined;
  readonly name?: string | undefined;
  readonly picture?: string | undefined;
}

export interface LiffContext {
  readonly type: string;
  readonly liffId: string | null;
  readonly viewType?: string | undefined;
  readonly userId?: string | undefined;
  readonly endpointUrl?: string | undefined;
}

export type LiffOS = "ios" | "android" | "web";

export interface LiffMessage {
  readonly type: string;
  readonly text?: string | undefined;
}

export interface LiffLoginOptions {
  /** Where the page goes after signing in. Sandbox: defaults to the current page. */
  readonly redirectUri?: string | undefined;
}

export interface LiffOpenWindowParams {
  readonly url: string;
  readonly external?: boolean | undefined;
}

/** The part of the `@line/liff` SDK this adapter uses; the real default export satisfies it. */
export interface LiveLiff {
  init(config: { liffId: string; withLoginOnExternalBrowser?: boolean }): Promise<void>;
  isLoggedIn(): boolean;
  login(options?: LiffLoginOptions): void;
  logout(): void;
  getAccessToken(): string | null;
  getIDToken(): string | null;
  getDecodedIDToken(): LiffDecodedIdToken | null;
  getProfile(): Promise<LiffProfile>;
  isInClient(): boolean;
  getOS(): LiffOS | undefined;
  getLanguage(): string;
  getVersion(): string;
  closeWindow(): void;
  openWindow(params: LiffOpenWindowParams): void;
  sendMessages(messages: Array<LiffMessage>): Promise<void>;
  getContext(): LiffContext | null;
}

export interface LiffClient {
  /** `"live"` delegates to `@line/liff`; `"sandbox"` talks to a line-sandbox server. */
  readonly mode: "live" | "sandbox";
  init(): Promise<void>;
  isLoggedIn(): boolean;
  login(options?: LiffLoginOptions): Promise<void>;
  logout(): void;
  getAccessToken(): string | null;
  getIDToken(): string | null;
  getDecodedIDToken(): LiffDecodedIdToken | null;
  getProfile(): Promise<LiffProfile>;
  isInClient(): boolean;
  getOS(): LiffOS | undefined;
  getLanguage(): string;
  getVersion(): string;
  closeWindow(): void;
  openWindow(params: LiffOpenWindowParams): void;
  sendMessages(messages: ReadonlyArray<LiffMessage>): Promise<void>;
  getContext(): LiffContext | null;
}

/** A virtual user as `GET <sandboxUrl>/_sandbox/users` returns it. */
export interface SandboxUser {
  readonly userId: string;
  readonly displayName: string;
  readonly pictureUrl: string | null;
  readonly statusMessage: string | null;
  readonly accessToken: string;
  readonly channelId: string | null;
  readonly loginChannelId: string | null;
}

export interface SessionStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/** Browser globals, injectable for tests and non-browser runtimes. */
export interface LiffEnvironment {
  readonly fetch: typeof globalThis.fetch;
  readonly location: { readonly href: string };
  readonly replaceUrl: (url: string) => void;
  /** Loads `url` in this page, as `login()` does. */
  readonly navigate: (url: string) => void;
  readonly storage: SessionStore | undefined;
  readonly open: (url: string, target: string) => void;
  readonly close: () => void;
  readonly language: string | undefined;
}

export interface LiffInitConfig {
  readonly liffId: string;
  readonly withLoginOnExternalBrowser?: boolean | undefined;
}

/** Module-level configuration for the drop-in default `liff` export (`configureLiff`). */
export type LiffConfig = Omit<LiffAdapterOptions, "liffId" | "withLoginOnExternalBrowser">;

/** Drop-in replacement for `@line/liff`'s default export (`import liff from "@line-sandbox/liff"`). */
export interface DropInLiff {
  /** `"live"` delegates to `@line/liff`; `"sandbox"` talks to a line-sandbox server. */
  readonly mode: "live" | "sandbox";
  /** The LIFF ID passed to `init()`, or `null` before initialization succeeds. */
  readonly id: string | null;
  /** Resolves once `init()` succeeds. */
  readonly ready: Promise<void>;
  init(config: LiffInitConfig): Promise<void>;
  isLoggedIn(): boolean;
  login(options?: LiffLoginOptions): Promise<void>;
  logout(): void;
  getAccessToken(): string | null;
  getIDToken(): string | null;
  getDecodedIDToken(): LiffDecodedIdToken | null;
  getProfile(): Promise<LiffProfile>;
  isInClient(): boolean;
  getOS(): LiffOS | undefined;
  getLanguage(): string;
  getVersion(): string;
  closeWindow(): void;
  openWindow(params: LiffOpenWindowParams): void;
  sendMessages(messages: ReadonlyArray<LiffMessage>): Promise<void>;
  getContext(): LiffContext | null;
}

export interface LiffAdapterOptions {
  readonly liffId: string;
  /** Set (local, CI, QA) to run against line-sandbox; leave empty in production. */
  readonly sandboxUrl?: string | undefined;
  readonly withLoginOnExternalBrowser?: boolean | undefined;
  /** The `@line/liff` SDK or a loader for it; defaults to `import("@line/liff")`. */
  readonly liveLiff?: LiveLiff | (() => Promise<LiveLiff>) | undefined;
  /** Sandbox: the messaging channel for `sendMessages` and user lookup. */
  readonly channelId?: string | undefined;
  /** Sandbox: the LINE Login channel of the LIFF app; picks users and tokens for it. */
  readonly loginChannelId?: string | undefined;
  /** Sandbox: the user `login()` picks when no token is present. */
  readonly defaultUserId?: string | undefined;
  /** Sandbox: choose the user `login()` signs in as (a persona picker). */
  readonly onSelectUser?:
    | ((
        users: ReadonlyArray<SandboxUser>,
      ) => SandboxUser | undefined | Promise<SandboxUser | undefined>)
    | undefined;
  /** Sandbox: remove `sandbox_token` / `sandbox_user_id` from the address bar (default true). */
  readonly cleanUrl?: boolean | undefined;
  /**
   * Sandbox: run on a page served from a host other than localhost, 127.0.0.1 or [::1]
   * (a shared QA deployment). Without it, sandbox mode refuses such hosts.
   */
  readonly allowNonLocalhost?: boolean | undefined;
  /** Sandbox: what `isInClient()` reports (default false). */
  readonly inClient?: boolean | undefined;
  readonly environment?: Partial<LiffEnvironment> | undefined;
}
