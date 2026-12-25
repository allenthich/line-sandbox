import { Browser } from "happy-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { startSandbox, type RunningSandbox } from "../src/start.ts";
import { client, list, record, seed, startReceiver, text } from "./support.ts";

const running: Array<RunningSandbox> = [];
const browsers: Array<Browser> = [];
const receivers: Array<Awaited<ReturnType<typeof startReceiver>>> = [];
afterEach(async () => {
  for (const browser of browsers.splice(0)) {
    await browser.waitUntilComplete();
    await browser.close();
  }
  await Promise.all([...running.splice(0), ...receivers.splice(0)].map((it) => it.close()));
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

type Page = Awaited<ReturnType<typeof browse>>;

interface Interception {
  /** The part of the URL that names the responses to intercept. */
  readonly path: string;
  /** Edits the JSON that the page gets, or holds it back. */
  readonly respond: (body: string) => string | Promise<string>;
}

/** Loads a page of the sandbox and runs its scripts. */
const browse = async (url: string, width = 1280, intercept?: Interception) => {
  const browser = new Browser({
    settings: {
      enableJavaScriptEvaluation: true,
      suppressInsecureJavaScriptEnvironmentWarning: true,
      ...(intercept === undefined
        ? {}
        : {
            fetch: {
              interceptor: {
                afterAsyncResponse: async ({ request, response, window }) =>
                  request.url.includes(intercept.path)
                    ? new window.Response(await intercept.respond(await response.text()))
                    : response,
              },
            },
          }),
    },
  });
  browsers.push(browser);
  const page = browser.newPage();
  page.setViewport({ width, height: 800 });
  let poll = () => {};
  await page.goto(url, {
    // No polling and no toast timeout, so a page settles once its requests are done.
    beforeContentCallback: (window) => {
      Object.assign(window, {
        setInterval: (callback: () => void) => {
          poll = callback;
          return 0;
        },
        setTimeout: () => 0,
      });
    },
  });
  const { document, window } = page.mainFrame;
  const all = (selector: string) => [...document.querySelectorAll(selector)];
  const texts = (selector: string) => all(selector).map((element) => element.textContent);
  const attributes = (selector: string, name: string) =>
    all(selector).map((el) => el.getAttribute(name));
  const hrefs = (selector: string) => attributes(selector, "href");
  const titles = (selector: string) => attributes(selector, "title");
  const input = (selector: string) => {
    const element = document.querySelector(selector);
    if (!(element instanceof window.HTMLInputElement)) throw new Error(`no input ${selector}`);
    return element;
  };
  const value = (selector: string) => input(selector).value;
  const type = (selector: string, text: string) => {
    const element = input(selector);
    element.value = text;
    element.dispatchEvent(new window.Event("input"));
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
  return {
    document,
    window,
    texts,
    hrefs,
    titles,
    value,
    type,
    click,
    choose,
    poll: () => poll(),
  };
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
  const header = (page: Page) => page.texts("[data-key=persona]")[0];
  const details = (page: Page) => page.texts("#details .panel-head strong")[0];

  /** The simulator with its first chat loaded. */
  const simulate = async (url: string, hash = "", width?: number) => {
    const page = await browse(`${url}/${hash}`, width);
    await vi.waitFor(() => expect(page.texts("#outliner .provider").length).toBeGreaterThan(0));
    await vi.waitFor(() => expect(page.texts("#stage")[0]).not.toContain("Loading…"));
    return page;
  };

  it("opens and shares the LIFF app as the acting user, without a token", async () => {
    const { api, url, user, channel } = await start();
    const bob = record(
      (await api.post("/_sandbox/users", { channelId: channel.channelId, displayName: "Bob" }))
        .json,
    );
    const page = await simulate(url);
    const link = `${url}/_sandbox/liff/${LIFF_ID}?userId=${user.userId}`;
    expect(header(page)).toBe("Test Botas Alice · Friend ▾");
    expect(page.hrefs("#header a")).toEqual([link]);

    page.click("#header button", "Copy link");
    await vi.waitFor(() =>
      expect(page.texts("#toast")).toEqual(["Copied a link that opens the app as Alice"]),
    );
    expect(await page.window.navigator.clipboard.readText()).toBe(link);

    page.click("#header button", "Test Bot");
    page.click("#personas button", "Bob");
    await vi.waitFor(() => expect(header(page)).toBe("Test Botas Bob · Friend ▾"));
    expect(page.hrefs("#header a")).toEqual([
      `${url}/_sandbox/liff/${LIFF_ID}?userId=${text(bob["userId"])}`,
    ]);
    expect(page.window.location.hash).toBe(`#/bot/${channel.channelId}?as=${text(bob["userId"])}`);
  });

  it("offers a picker for several LIFF apps, and nothing without one", async () => {
    const { api, url, user, channel } = await start({ name: "Shop" });
    const coupons = await addLiffApp(
      api,
      channel.loginChannelAccessToken,
      "http://localhost:5173/coupons",
      "Coupons",
    );
    const second = record((await api.post("/_sandbox/channels", { name: "No LIFF" })).json);
    await api.post("/_sandbox/users", { channelId: second["channelId"], displayName: "Carol" });

    const page = await simulate(url);
    page.click("#header button", "LIFF");
    expect(page.hrefs("#picker a")).toEqual(
      [LIFF_ID, coupons].map((id) => `${url}/_sandbox/liff/${id}?userId=${user.userId}`),
    );
    expect(page.texts("#picker .app .mono")).toEqual(["/liff?tab=home#top", "/coupons"]);
    page.click(`#picker [aria-label="Copy link to Coupons (${coupons})"]`, "Copy link");
    await vi.waitFor(async () =>
      expect(await page.window.navigator.clipboard.readText()).toBe(
        `${url}/_sandbox/liff/${coupons}?userId=${user.userId}`,
      ),
    );

    page.click("#outliner button", "No LIFF");
    await vi.waitFor(() => expect(header(page)).toBe("No LIFFas Carol · Friend ▾"));
    expect(page.texts("#header button, #header a").join()).not.toMatch(/LIFF [↗▾]/);
    expect(page.document.querySelector("#sheet")?.hasAttribute("open")).toBe(false);
  });

  it("filters the users, and inspects and deletes one", async () => {
    const { api, url, user } = await start();
    const providerId = record((await api.get(`/_sandbox/users/${user.userId}`)).json)["providerId"];
    for (let i = 1; i <= 51; i++) {
      await api.post("/_sandbox/users", { providerId, displayName: `Guest ${i}` });
    }
    const page = await simulate(url, `#/users/${text(providerId)}`);
    expect(page.texts("#users li")).toHaveLength(50);
    expect(page.texts("#stage [role=status]")).toEqual(["Showing 50 of 52, type to narrow"]);

    page.type("#stage [type=search]", user.userId);
    expect(page.texts("#users .name")).toEqual(["Alice"]);
    page.click("#users button", "Alice");
    expect(details(page)).toBe("Alice");
    expect(page.texts("#details code")).toEqual([user.userId, user.accessToken]);
    page.click("#details button", "Block");
    await vi.waitFor(() => expect(page.texts("#users .small")).toEqual(["Friend of 0 bots"]));
    expect(
      record((await api.get(`/_sandbox/users/${user.userId}`)).json)["followedChannelIds"],
    ).toEqual([]);

    Object.assign(page.window, { confirm: () => true });
    page.click("#details button", "Delete user");
    await vi.waitFor(() => expect(page.texts("#users li")).toEqual([]));
    expect((await api.get(`/_sandbox/users/${user.userId}`)).status).toBe(404);
  });

  it("shows the setup of the open channel or provider beside the stage", async () => {
    const { api, url, channel } = await start();
    await api.post("/_sandbox/providers", { name: "Workspace" });
    const page = await simulate(url);
    expect(details(page)).toBe("Test Bot · Setup");
    expect(page.texts("#details code")).toContain(channel.channelSecret);
    expect(page.texts("#details details:not([open]) code")).toEqual([
      channel.channelId,
      channel.botUserId,
    ]);
    page.click("#details button", "Copy bot .env");
    await vi.waitFor(async () =>
      expect(await page.window.navigator.clipboard.readText()).toContain(
        `LINE_CHANNEL_ACCESS_TOKEN=${channel.channelAccessToken}\n`,
      ),
    );

    page.click("#details button", "Linked login");
    await vi.waitFor(() => expect(details(page)).toMatch(/ · Setup$/));
    await vi.waitFor(() => expect(page.texts("#details code")).toContain(channel.loginChannelId));
    expect(page.texts("#apps code")).toContain(`${url}/_sandbox/liff/${LIFF_ID}`);

    page.click("#outliner button", "Workspace");
    await vi.waitFor(() => expect(details(page)).toBe("Workspace"));
    expect(page.texts("#header .who")).toEqual(["Users (0)Workspace"]);
  });

  it("saves and verifies the webhook, and keeps an unsaved URL when it is turned off", async () => {
    const receiver = await startReceiver();
    receivers.push(receiver);
    const { api, url, channel } = await start({ webhookUrl: "http://127.0.0.1:1/webhook" });
    const page = await simulate(url);
    const saved = async () =>
      record((await api.get(`/_sandbox/channels/${channel.channelId}`)).json);

    page.type("[name=webhookUrl]", receiver.url);
    page.click("[name=webhookActive]", "");
    await vi.waitFor(() => expect(page.texts("#status")[0]).toContain("Webhook off"));
    expect(page.value("[name=webhookUrl]")).toBe(receiver.url);
    expect((await saved())["webhookUrl"]).toBe("http://127.0.0.1:1/webhook");
    page.click("#status button", "Turn on");
    await vi.waitFor(() => expect(page.texts("#status")).toEqual(["▴ Log"]));

    page.click("#details button", "Save & verify");
    await vi.waitFor(() => expect(page.texts("#verified")).toEqual(["✓ Verified · 200"]));
    expect(await saved()).toMatchObject({ webhookUrl: receiver.url, webhookActive: true });
    expect(receiver.received.map(({ body }) => record(JSON.parse(body))["events"])).toEqual([[]]);

    page.type("[name=webhookUrl]", "http://127.0.0.1:1/webhook");
    expect(page.texts("#verified")).toEqual([]);
    page.click("#details button", "Save & verify");
    await vi.waitFor(() => expect(page.texts("#verified")[0]).toContain("✗ no connection"));
    expect(page.texts("#verified .hint")[0]).toContain("host.docker.internal");
  });

  it("chats, and opens a failed turn on the bot's response to send it again", async () => {
    const receiver = await startReceiver({ status: 500, body: "TypeError: no sku" });
    receivers.push(receiver);
    const { api, url, user, channel } = await start({ webhookUrl: receiver.url });
    const bob = record(
      (await api.post("/_sandbox/users", { channelId: channel.channelId, displayName: "Bob" }))
        .json,
    );
    // Before the server filtered deliveries by user, they all came back.
    await api.post("/_sandbox/events", {
      channelId: channel.channelId,
      userId: bob["userId"],
      type: "postback",
      data: "bob=1",
    });
    const page = await simulate(url);
    expect(page.texts("#feed [data-turn]")).toEqual([]);

    page.type("#text", "<b>hi</b>");
    page.click("#send", "Send");
    await vi.waitFor(() => expect(page.texts("#feed .pill")).toEqual(["✗ 500"]));
    expect(page.texts("#feed .bubble")).toEqual(["<b>hi</b>"]);
    expect(page.value("#text")).toBe("");

    page.click("#status button", "✗ 500");
    expect(details(page)).toBe("Message");
    expect(page.texts("#details details[open] pre")).toEqual(["TypeError: no sku"]);
    expect(page.texts("#details summary")).toEqual(["Response body", "Event JSON"]);
    page.click("#details button", "Send again");
    await vi.waitFor(() => expect(page.texts("#feed .bubble")).toHaveLength(2));
    const events = receiver.received
      .slice(1)
      .flatMap(({ body }) => list(record(JSON.parse(body))["events"]));
    expect(events.map((event) => event["message"])).toMatchObject([
      { text: "<b>hi</b>" },
      { text: "<b>hi</b>" },
    ]);
    expect(new Set(events.map((event) => event["replyToken"])).size).toBe(2);

    page.click("#details button", "Copy as curl");
    await vi.waitFor(async () =>
      expect(await page.window.navigator.clipboard.readText()).toContain(
        JSON.stringify({
          channelId: channel.channelId,
          userId: user.userId,
          type: "text",
          text: "<b>hi</b>",
        }),
      ),
    );

    page.click("#details button", "← Log");
    expect(details(page)).toBe("Test Bot · Setup");
    await vi.waitFor(() => expect(page.texts("#deliveries li")).toHaveLength(3));
    page.click("#log button", "This user");
    expect(page.texts("#deliveries li")).toHaveLength(2);
    page.click("#log button", "All");
    page.click("#deliveries button", "bob=1");
    page.click("#details button", "Show in chat as Bob");
    await vi.waitFor(() =>
      expect(page.texts("#feed .event.flash")).toEqual(["postback · bob=1✗ 500"]),
    );
    expect(header(page)).toContain("as Bob");
  });

  it("sends the date that a datetimepicker action asks for", async () => {
    const receiver = await startReceiver();
    receivers.push(receiver);
    const { api, url, user, channel } = await start({ webhookUrl: receiver.url });
    const action = { type: "datetimepicker", label: "When?", data: "when", mode: "date" };
    const template = { type: "buttons", text: "Delivery", actions: [action] };
    await api.post(
      "/v2/bot/message/push",
      { to: user.userId, messages: [{ type: "template", altText: "Delivery", template }] },
      channel.channelAccessToken,
    );
    const page = await simulate(url);
    page.click("#feed .actions button", "When?");
    page.type("#picker [type=date]", "2026-01-31");
    page.click("#picker button", "Send");
    await vi.waitFor(() =>
      expect(page.texts("#feed .event")[0]).toContain('postback · when · {"date":"2026-01-31"}'),
    );
    const [event] = list(record(JSON.parse(receiver.received[0]?.body ?? ""))["events"]);
    expect(event?.["postback"]).toEqual({ data: "when", params: { date: "2026-01-31" } });
  });

  it("tells a user who blocked the bot from one who never added it", async () => {
    const { url, channel } = await start();
    // The user as the server sends them after a block, whether or not it sends the field yet.
    const blocked = { followedChannelIds: [], blockedChannelIds: [channel.channelId] };
    const respond = (body: string) => {
      const users = list(record(JSON.parse(body))["users"]);
      return JSON.stringify({ users: users.map((user) => ({ ...user, ...blocked })) });
    };
    const page = await browse(`${url}/`, undefined, { path: "/_sandbox/users", respond });
    await vi.waitFor(() => expect(page.texts(".banner span")).toEqual(["Alice blocked Test Bot."]));
    expect(header(page)).toBe("Test Botas Alice · Blocked ▾");
    expect(page.texts(".banner button")).toEqual(["Unblock"]);
    expect(page.document.querySelector("#text")?.hasAttribute("disabled")).toBe(false);
  });

  it("starts an empty sandbox with a checklist, up to the first message", async () => {
    const sandbox = await startSandbox({});
    running.push(sandbox);
    const page = await browse(`${sandbox.url}/`);
    await vi.waitFor(() =>
      expect(page.texts("#stage .step strong")).toEqual([
        "Create a provider",
        "Copy .env",
        "Add a user",
        'Send "hi"',
      ]),
    );
    expect(page.texts("#outliner .notice")[0]).toContain("Unofficial development tool.");
    page.click("#stage button", "Create provider");
    page.type("#picker [name=name]", "Shop");
    page.click("#picker button", "Create provider");
    await vi.waitFor(() => expect(details(page)).toBe("Shop · Setup"));
    await vi.waitFor(() =>
      expect(page.texts("#stage .step button")).toEqual(["Copy .env", "Add user"]),
    );

    page.click("#stage button", "Add user");
    page.type("#picker [name=displayName]", "Alice");
    page.click("#picker button", "Create user");
    await vi.waitFor(() =>
      expect(page.texts("#feed .event")).toEqual(["FollowedNot sent · webhook off"]),
    );
    expect(header(page)).toBe("Shopas Alice · Friend ▾");
  });

  it("starts a provider with a bot and a login channel, or with neither on an error", async () => {
    const { api, url } = await start();
    const page = await simulate(url);
    page.click("#outliner button", "+ New Provider");
    page.type("#picker [name=name]", "Shop");
    page.type("#picker [name=webhookUrl]", "http://localhost:3000/webhook");
    page.type("#picker [name=liffEndpointUrl]", "nope");
    page.click("#picker button", "Create provider");
    await vi.waitFor(() => expect(page.texts("#picker .error")[0]).toContain("liffEndpointUrl"));
    expect(record((await api.get("/_sandbox/providers")).json)["providers"]).toHaveLength(1);

    page.type("#picker [name=liffEndpointUrl]", "http://localhost:5173/");
    page.click("#picker button", "Create provider");
    await vi.waitFor(() => expect(details(page)).toBe("Shop · Setup"));
    await vi.waitFor(() =>
      expect(page.titles("#outliner [role=group]:last-child .node")).toEqual([
        "Shop",
        "Shop",
        "Shop",
        "Users",
      ]),
    );
    expect(page.value("#details [name=webhookUrl]")).toBe("http://localhost:3000/webhook");
    page.click("#details button", "Linked login");
    await vi.waitFor(() => expect(page.texts("#apps code")).toContain("http://localhost:5173/"));
  });

  it("numbers the names it suggests for more channels of a provider", async () => {
    const { url } = await start({ name: "Shop" });
    const page = await simulate(url);
    const providerName = page.titles("#outliner .provider .node")[0];
    if (!providerName) throw new Error("no provider");
    const add = async (kind: string, created: string) => {
      page.click("#outliner button", "⋯");
      page.choose("#details select", kind);
      page.click("#details button", "Create");
      await vi.waitFor(() => expect(details(page)).toBe(`${created} · Setup`));
      await vi.waitFor(() => expect(page.document.title).toContain(created));
    };
    // The bot is named Shop, and so is the provider that was made for it.
    await add("messaging", `${providerName} 2`);
    await add("messaging", `${providerName} 3`);
    await add("login", `${providerName} 2`);
    expect(page.titles("#outliner .node")).toEqual([
      providerName,
      "Shop",
      `${providerName} 2`,
      `${providerName} 3`,
      "Shop",
      `${providerName} 2`,
      "Users",
    ]);
  });

  it("creates another channel while the chat of the last one still loads", async () => {
    const { api, url } = await start({ name: "Shop" });
    let held: Promise<void> | undefined;
    let release = () => {};
    const respond = async (body: string) => {
      await held;
      return body;
    };
    const page = await browse(`${url}/`, undefined, { path: "/_sandbox/webhooks", respond });
    await vi.waitFor(() => expect(page.texts("#feed")[0]).toContain("No messages"));
    held = new Promise((resolve) => {
      release = resolve;
    });
    try {
      for (const name of ["Shop 2", "Shop 3"]) {
        page.click("#outliner button", "⋯");
        page.click("#details button", "Create Messaging API channel");
        await vi.waitFor(() => expect(details(page)).toBe(`${name} · Setup`));
      }
    } finally {
      release();
    }
    const channels = list(record((await api.get("/_sandbox/channels")).json)["channels"]);
    expect(channels.map((channel) => channel["name"])).toEqual(["Shop", "Shop 2", "Shop 3"]);
  });

  it("moves the outliner and details into dialogs on a phone", async () => {
    const { api, url, channel } = await start();
    await api.post("/_sandbox/channels", { name: "Second" });
    const page = await simulate(url, "", 390);
    const inside = (panel: string) => page.document.querySelector(panel)?.closest("dialog");
    expect(inside("#outliner")?.id).toBe("drawer");
    expect(inside("#details")?.id).toBe("sheet");

    page.click("#header button", "Setup");
    expect(inside("#details")?.hasAttribute("open")).toBe(true);
    expect(page.texts("#details code")).toContain(channel.channelSecret);
    page.click("#details button", "Close");
    expect(inside("#details")?.hasAttribute("open")).toBe(false);

    page.click("#header button", "☰");
    expect(inside("#outliner")?.hasAttribute("open")).toBe(true);
    page.click("#outliner button", "Second");
    await vi.waitFor(() => expect(page.document.title).toContain("Second"));
    expect(inside("#outliner")?.hasAttribute("open")).toBe(false);
  });

  it("updates the chat without replacing the input that has the focus", async () => {
    const { api, url, user, channel } = await start();
    const page = await simulate(url);
    const input = page.document.querySelector("#text");
    if (!(input instanceof page.window.HTMLInputElement)) throw new Error("no #text");
    input.focus();
    page.type("#text", "half a sent");
    await api.post(
      "/v2/bot/message/push",
      { to: user.userId, messages: [{ type: "text", text: "pushed" }] },
      channel.channelAccessToken,
    );
    page.poll();
    await vi.waitFor(() => expect(page.texts("#feed .bubble")).toEqual(["pushed"]));
    expect(page.document.activeElement).toBe(input);
    expect(page.document.querySelector("#text")).toBe(input);
    expect(input.value).toBe("half a sent");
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
