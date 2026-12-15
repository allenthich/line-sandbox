import { Window } from "happy-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mountPersonaSwitcher, TOKEN_KEY, USER_ID_KEY } from "../src/sandbox.ts";

const users = [
  { userId: "U1", displayName: "Alice", accessToken: "alice-token" },
  { userId: "U2", displayName: "Bob", accessToken: "bob-token" },
];

const windows: Array<Window> = [];
afterEach(async () => {
  await Promise.all(windows.splice(0).map((window) => window.happyDOM.close()));
});

const page = (
  options: { readonly blockStorage?: boolean; readonly users?: ReadonlyArray<unknown> } = {},
) => {
  const window = new Window({ url: "http://localhost:5173/shop?item=1" });
  windows.push(window);
  const requested: Array<string> = [];
  window.fetch = async (input) => {
    requested.push(String(input));
    return new window.Response(JSON.stringify({ users: options.users ?? users }));
  };
  const assigned: Array<string> = [];
  vi.spyOn(window.location, "assign").mockImplementation((url) => void assigned.push(String(url)));
  if (options.blockStorage === true) {
    Object.defineProperty(window, "sessionStorage", {
      get: () => {
        throw new window.DOMException("storage is blocked", "SecurityError");
      },
    });
  } else {
    window.sessionStorage.setItem(USER_ID_KEY, "U2");
  }
  // happy-dom's Document implements the DOM interfaces the switcher uses.
  const document = window.document as unknown as Document;
  const select = () => document.querySelector("[data-line-sandbox] select") as HTMLSelectElement;
  const choose = (userId: string) => {
    select().value = userId;
    select().dispatchEvent(new window.Event("change") as unknown as Event);
  };
  return { window, document, requested, assigned, select, choose };
};

describe("mountPersonaSwitcher", () => {
  it("lists the channel's users and reloads the page as the chosen one", async () => {
    const p = page();
    const remove = mountPersonaSwitcher({
      sandboxUrl: "http://localhost:4568/",
      channelId: "12 34",
      document: p.document,
    });
    expect(p.requested).toEqual(["http://localhost:4568/_sandbox/users?channelId=12%2034"]);
    await vi.waitFor(() => expect(p.select().options).toHaveLength(3));
    expect([...p.select().options].map((option) => option.textContent)).toEqual([
      "Choose user…",
      "Alice",
      "Bob",
    ]);
    expect(p.select().value).toBe("U2");

    p.choose("U1");
    expect(p.window.sessionStorage.getItem(TOKEN_KEY)).toBe("alice-token");
    expect(p.window.sessionStorage.getItem(USER_ID_KEY)).toBe("U1");
    expect(p.assigned).toEqual([
      "http://localhost:5173/shop?item=1&sandbox_token=alice-token&sandbox_user_id=U1",
    ]);

    remove();
    expect(p.document.querySelector("[data-line-sandbox]")).toBeNull();
  });

  it("still switches users where session storage is blocked", async () => {
    const p = page({ blockStorage: true });
    mountPersonaSwitcher({ sandboxUrl: "http://localhost:4568", document: p.document });
    await vi.waitFor(() => expect(p.select().options).toHaveLength(3));
    p.choose("U2");
    expect(p.assigned).toEqual([
      "http://localhost:5173/shop?item=1&sandbox_token=bob-token&sandbox_user_id=U2",
    ]);
  });

  it("looks users up by login channel, alone or with the Messaging API channel", () => {
    const p = page();
    const sandboxUrl = "http://localhost:4568";
    mountPersonaSwitcher({ sandboxUrl, loginChannelId: "56 78", document: p.document });
    mountPersonaSwitcher({
      sandboxUrl,
      channelId: "12 34",
      loginChannelId: "56 78",
      document: p.document,
    });
    expect(p.requested).toEqual([
      "http://localhost:4568/_sandbox/users?loginChannelId=56%2078",
      "http://localhost:4568/_sandbox/users?channelId=12%2034&loginChannelId=56%2078",
    ]);
  });

  it("drops users without a token and explains when none has one", async () => {
    const tokenless = { userId: "U3", displayName: "Carol", accessToken: null };
    const some = page({ users: [...users, tokenless] });
    mountPersonaSwitcher({ sandboxUrl: "http://localhost:4568", document: some.document });
    await vi.waitFor(() => expect(some.select().options).toHaveLength(3));
    const pill = (p: typeof some) => p.document.querySelector("[data-line-sandbox]") as HTMLElement;
    expect(pill(some).title).toBe("");

    const none = page({ users: [tokenless] });
    mountPersonaSwitcher({ sandboxUrl: "http://localhost:4568", document: none.document });
    await vi.waitFor(() => expect(none.select().options).toHaveLength(1));
    const message =
      "These sandbox users have no token for a single LINE Login channel. Set loginChannelId to your LIFF app's LINE Login channel ID.";
    expect(pill(none).title).toBe(message);
    // The select covers most of the pill, so its own tooltip has to say the same.
    expect(none.select().title).toBe(message);
  });
});
