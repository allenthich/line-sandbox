import { Browser } from "happy-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type RunningSandbox } from "../src/start.ts";
import { client, record, seed, text } from "./support.ts";

const running: Array<RunningSandbox> = [];
const browsers: Array<Browser> = [];
afterEach(async () => {
  for (const browser of browsers.splice(0)) {
    await browser.waitUntilComplete();
    await browser.close();
  }
  await Promise.all(running.splice(0).map((sandbox) => sandbox.close()));
});

const LIFF_ID = "2000000000-Member01";

const start = async (channel: Record<string, unknown> = {}) => {
  const seeded = await seed({
    liffId: LIFF_ID,
    liffEndpointUrl: "http://localhost:5173/liff?tab=home#top",
    ...channel,
  });
  running.push(seeded.sandbox);
  return { ...seeded, url: seeded.sandbox.url };
};

const open = (url: string) => fetch(url, { redirect: "manual" });

const addLiffApp = async (
  api: ReturnType<typeof client>,
  loginChannelAccessToken: string,
  url: string,
  description: string,
) => {
  const body = { view: { type: "full", url }, description };
  return text(
    record((await api.post("/liff/v1/apps", body, loginChannelAccessToken)).json)["liffId"],
  );
};

/** Loads a page of the sandbox and runs its scripts. */
const browse = async (url: string) => {
  const browser = new Browser({
    settings: {
      enableJavaScriptEvaluation: true,
      suppressInsecureJavaScriptEnvironmentWarning: true,
    },
  });
  browsers.push(browser);
  const page = browser.newPage();
  await page.goto(url, {
    // No polling and no toast timeout, so a page settles once its requests are done.
    beforeContentCallback: (window) => {
      Object.assign(window, { setInterval: () => 0, setTimeout: () => 0 });
    },
  });
  const { document, window } = page.mainFrame;
  const all = (selector: string) => [...document.querySelectorAll(selector)];
  const texts = (selector: string) => all(selector).map((element) => element.textContent);
  const hrefs = (selector: string) => all(selector).map((el) => el.getAttribute("href"));
  const type = (selector: string, value: string) => {
    const input = document.querySelector(selector);
    if (!(input instanceof window.HTMLInputElement)) throw new Error(`no input ${selector}`);
    input.value = value;
    input.dispatchEvent(new window.Event("input"));
  };
  const click = (selector: string, label: string) => {
    const element = all(selector).find((el) => el.textContent.includes(label));
    if (!(element instanceof window.HTMLElement)) throw new Error(`no ${selector} "${label}"`);
    element.click();
  };
  const choose = (selector: string, value: string) => {
    const select = document.querySelector(selector);
    if (!(select instanceof window.HTMLSelectElement)) throw new Error(`no select ${selector}`);
    select.value = value;
    select.dispatchEvent(new window.Event("change"));
  };
  return { document, window, texts, hrefs, type, click, choose };
};

describe("GET /_sandbox/liff/:liffId", () => {
  it("opens the app's endpoint signed in as the user", async () => {
    const { api, url, user } = await start();
    const response = await open(
      `${url}/_sandbox/liff/${LIFF_ID}?userId=${user.userId}&tab=points&from=qr&sandbox_token=x`,
    );
    expect(response.status).toBe(302);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const location = new URL(response.headers.get("location") ?? "");
    expect(location.origin + location.pathname + location.hash).toBe(
      "http://localhost:5173/liff#top",
    );
    expect(Object.fromEntries(location.searchParams)).toEqual({
      tab: "points",
      from: "qr",
      sandbox_token: user.accessToken,
      sandbox_user_id: user.userId,
    });
    expect(
      (await api.get("/v2/profile", location.searchParams.get("sandbox_token") ?? "")).json,
    ).toMatchObject({ userId: user.userId });
  });

  it("uses the token of the login channel that owns the app", async () => {
    const { api, url, user, channel } = await start();
    const providerId = record((await api.get(`/_sandbox/users/${user.userId}`)).json)["providerId"];
    const other = record(
      (
        await api.post("/_sandbox/login-channels", {
          providerId,
          liffEndpointUrl: "http://localhost:5174/",
        })
      ).json,
    );
    const response = await open(
      `${url}/_sandbox/liff/${text(other["liffId"])}?userId=${user.userId}`,
    );
    const token = new URL(response.headers.get("location") ?? "").searchParams.get("sandbox_token");
    const verified = record((await api.get(`/oauth2/v2.1/verify?access_token=${token}`)).json);
    expect(verified["client_id"]).toBe(other["loginChannelId"]);
    expect(verified["client_id"]).not.toBe(channel.loginChannelId);
  });

  it("rejects unknown apps and users, users of another provider, and unsafe endpoints", async () => {
    const { api, url, user, channel } = await start();
    expect((await open(`${url}/_sandbox/liff/nope`)).status).toBe(404);

    const unknown = await open(`${url}/_sandbox/liff/${LIFF_ID}?userId=nope`);
    expect(unknown.status).toBe(404);
    expect(await unknown.json()).toEqual({ message: "User nope is not in this sandbox" });

    const elsewhere = record((await api.post("/_sandbox/channels", { name: "Other" })).json);
    const stranger = record(
      (await api.post("/_sandbox/users", { channelId: elsewhere["channelId"] })).json,
    );
    const foreign = await open(
      `${url}/_sandbox/liff/${LIFF_ID}?userId=${text(stranger["userId"])}`,
    );
    expect(foreign.status).toBe(400);
    expect(record(await foreign.json())["message"]).toContain("belongs to another provider");

    const unsafe = await addLiffApp(api, channel.loginChannelAccessToken, "javascript:1", "Unsafe");
    const refused = await open(`${url}/_sandbox/liff/${unsafe}?userId=${user.userId}`);
    expect(refused.status).toBe(400);
    expect(refused.headers.get("location")).toBeNull();
  });

  it("asks who to open the app as when the link names no user", async () => {
    const { api, url, user } = await start({ name: "Member app" });
    const provider = record((await api.get(`/_sandbox/users/${user.userId}`)).json);
    const markup = "<img src=x onerror=alert(1)>";
    const bob = record(
      (
        await api.post("/_sandbox/users", {
          providerId: provider["providerId"],
          displayName: markup,
        })
      ).json,
    );
    const page = await browse(`${url}/_sandbox/liff/${LIFF_ID}?from=qr#/points`);
    await vi.waitFor(() => expect(page.texts("#users li")).toHaveLength(2));
    expect(page.document.title).toBe("Open Member app as…");
    expect(page.texts("#users .name")).toEqual(["Alice", markup]);
    expect(page.texts("#users .badge")).toEqual(["Friend", "Not a friend"]);
    expect(page.document.querySelector("#users img")).toBeNull();

    page.type("#filter", "ONERROR");
    expect(page.hrefs("#users a")).toEqual([
      `/_sandbox/liff/${LIFF_ID}?from=qr&userId=${text(bob["userId"])}#/points`,
    ]);
    page.type("#filter", "nobody");
    expect(page.texts("#users li")).toEqual([]);
    expect(page.texts("#status")).toEqual(["No user matches."]);
  });
});

describe("simulator", () => {
  it("opens and shares the LIFF app as the selected user, without a token", async () => {
    const { api, url, user, channel } = await start();
    const bob = record(
      (await api.post("/_sandbox/users", { channelId: channel.channelId, displayName: "Bob" }))
        .json,
    );
    const page = await browse(`${url}/`);
    await vi.waitFor(() => expect(page.texts("#users li")).toHaveLength(2));
    const link = `${url}/_sandbox/liff/${LIFF_ID}?userId=${user.userId}`;
    expect(page.hrefs("#open-liff a")).toEqual([link]);

    page.click("#open-liff button", "Copy link");
    await vi.waitFor(() =>
      expect(page.texts("#toast")).toEqual(["Copied a link that opens the app as Alice"]),
    );
    expect(await page.window.navigator.clipboard.readText()).toBe(link);

    page.type("#user-filter", "bo");
    expect(page.texts("#users .name")).toEqual(["Bob"]);
    page.click("#users button", "Bob");
    expect(page.texts("#chat-title")).toEqual(["Bob ↔ Test Bot"]);
    expect(page.hrefs("#open-liff a")).toEqual([
      `${url}/_sandbox/liff/${LIFF_ID}?userId=${text(bob["userId"])}`,
    ]);
    expect(page.texts("#users .name")).toEqual(["Bob"]);
  });

  it("offers a menu for several LIFF apps, and nothing without one", async () => {
    const { api, url, user, channel } = await start({ name: "Shop" });
    const coupons = await addLiffApp(
      api,
      channel.loginChannelAccessToken,
      "http://localhost:5173/coupons",
      "Coupons",
    );
    const second = record((await api.post("/_sandbox/channels", { name: "No LIFF" })).json);
    await api.post("/_sandbox/users", { channelId: second["channelId"], displayName: "Carol" });

    const page = await browse(`${url}/`);
    await vi.waitFor(() => expect(page.texts("#users li")).toHaveLength(1));
    expect(page.hrefs("#open-liff li a")).toEqual(
      [LIFF_ID, coupons].map((id) => `${url}/_sandbox/liff/${id}?userId=${user.userId}`),
    );

    const menu = () => page.document.querySelector("#open-liff .menu");
    const pressEscapeIn = (selector: string) => {
      menu()?.setAttribute("open", "");
      const focused = page.document.querySelector(selector);
      if (!(focused instanceof page.window.HTMLElement)) throw new Error(`no ${selector}`);
      focused.focus();
      focused.dispatchEvent(
        new page.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      );
      expect(menu()?.hasAttribute("open")).toBe(false);
      return page.document.activeElement;
    };
    expect(pressEscapeIn("#open-liff li a")).toBe(page.document.querySelector(".menu summary"));
    expect(pressEscapeIn("#text")).toBe(page.document.querySelector("#text"));

    // Another provider has other users, so a filter for the first one's would hide them.
    page.type("#user-filter", "alice");
    page.click("#channels ul button", "No LIFF");
    await vi.waitFor(() => expect(page.texts("#chat-title")).toEqual(["Carol ↔ No LIFF"]));
    expect(page.texts("#users .name")).toEqual(["Carol"]);
    expect(page.texts("#open-liff > *")).toEqual([]);
  });

  it("shows the selected channel's settings in their own tab", async () => {
    const { api, url } = await start();
    await api.post("/_sandbox/channels", { name: "Second" });
    await api.post("/_sandbox/providers", { name: "Workspace" });
    const page = await browse(`${url}/`);
    await vi.waitFor(() => expect(page.texts("#users li")).toHaveLength(1));
    const visible = () => page.texts(".view:not([hidden]) h3");
    expect(visible()).toEqual([]);

    page.click("[data-tab]", "Settings");
    expect(visible()).toEqual(["Messaging API channel", "LINE Login channel"]);
    expect(page.texts("#chat-title")).toEqual(["Test Bot"]);
    expect(page.texts("#details code")).toContain(`${url}/_sandbox/liff/${LIFF_ID}`);
    expect(page.texts("#open-liff > *")).toEqual([]);

    page.click("#channels ul button", "Second");
    expect(visible()).toEqual(["Messaging API channel", "LINE Login channel"]);
    expect(page.texts("#chat-title")).toEqual(["Second"]);
    page.click("#channels button", "Workspace");
    expect(visible()).toEqual(["Provider"]);
    expect(page.texts("#chat-title")).toEqual(["Workspace"]);

    page.click("#channels ul button", "Test Bot");
    page.click("[data-tab]", "Chat");
    expect(visible()).toEqual([]);
    await vi.waitFor(() => expect(page.texts("#chat-title")).toEqual(["Alice ↔ Test Bot"]));
  });

  it("starts a provider with a bot and a login channel, and opens the bot's settings", async () => {
    const { api, url } = await start();
    const page = await browse(`${url}/`);
    await vi.waitFor(() => expect(page.texts("#users li")).toHaveLength(1));
    page.type("#provider-form [name=name]", "Shop");
    page.type("#provider-form [name=webhookUrl]", "http://localhost:3000/webhook");
    page.type("#provider-form [name=liffEndpointUrl]", "nope");
    page.click("#provider-form button", "Create provider");
    await vi.waitFor(() => expect(page.texts("#toast")[0]).toContain("liffEndpointUrl"));
    await vi.waitFor(async () =>
      expect(record((await api.get("/_sandbox/providers")).json)["providers"]).toHaveLength(1),
    );

    page.type("#provider-form [name=liffEndpointUrl]", "http://localhost:5173/");
    page.click("#provider-form button", "Create provider");
    await vi.waitFor(() => expect(page.texts("#chat-title")).toEqual(["Shop"]));
    expect(page.texts("#channels > li:last-child .name")).toEqual(["Shop", "Shop", "Shop"]);
    expect(page.texts("#channels > li:last-child .kind")).toEqual(["Messaging API", "LINE Login"]);
    expect(page.texts("#view-settings:not([hidden]) h3")).toEqual([
      "Messaging API channel",
      "LINE Login channel",
    ]);
    expect(page.texts("#details code")).toContain("http://localhost:5173/");
  });

  it("numbers the names it suggests for more channels of a provider", async () => {
    const { url } = await start({ name: "Shop" });
    const page = await browse(`${url}/`);
    await vi.waitFor(() => expect(page.texts("#users li")).toHaveLength(1));
    const add = async (kind: string, created: string) => {
      page.click("#channels button", "+ Add channel");
      page.choose("#channels select[aria-label='Channel type']", kind);
      page.click("#channels form button", "Create");
      await vi.waitFor(() => expect(page.texts("#chat-title")).toEqual([created]));
    };
    await add("messaging", "Shop 2");
    await add("messaging", "Shop 3");
    await add("login", "Shop 2");
    expect(page.texts("#channels ul .name")).toEqual([
      "Shop",
      "Shop 2",
      "Shop 3",
      "Shop",
      "Shop 2",
    ]);
  });
});

it("serves UI pages that never turn names and bot payloads into markup", async () => {
  const { url } = await start();
  for (const path of ["/", `/_sandbox/liff/${LIFF_ID}`]) {
    const html = await (await fetch(`${url}${path}`)).text();
    for (const sink of ["innerHTML", "outerHTML", "insertAdjacentHTML", "document.write"]) {
      expect(html).not.toContain(sink);
    }
  }
});
