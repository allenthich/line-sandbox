import { afterEach, describe, expect, it } from "vitest";
import { list, PNG, record, seed, text, type Seeded } from "./support.ts";

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  await Promise.all(cleanups.splice(0).map((cleanup) => cleanup()));
});

const setup = async () => {
  const seeded = await seed();
  cleanups.push(seeded.sandbox.close);
  return seeded;
};

const richMenu = (name: string) => ({
  size: { width: 2500, height: 843 },
  selected: true,
  name,
  chatBarText: "Menu",
  areas: [
    {
      bounds: { x: 0, y: 0, width: 1250, height: 843 },
      action: { type: "postback", data: "action=left" },
    },
    {
      bounds: { x: 1250, y: 0, width: 1250, height: 843 },
      action: { type: "uri", uri: "https://example.com" },
    },
  ],
});

const uploadImage = (s: Seeded, richMenuId: string, contentType = "image/png") =>
  fetch(`${s.sandbox.url}/v2/bot/richmenu/${richMenuId}/content`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${s.channel.channelAccessToken}`,
      "content-type": contentType,
    },
    body: PNG,
  });

const createMenu = async (s: Seeded, name: string) =>
  text(
    record(
      (await s.api.post("/v2/bot/richmenu", richMenu(name), s.channel.channelAccessToken)).json,
    )["richMenuId"],
  );

describe("rich menus", () => {
  it("creates, lists, gets and stores images", async () => {
    const s = await setup();
    const token = s.channel.channelAccessToken;
    const richMenuId = await createMenu(s, "Main");
    expect(richMenuId).toMatch(/^richmenu-[0-9a-f]{32}$/);
    expect((await s.api.post("/v2/bot/richmenu", { name: "bad" }, token)).status).toBe(400);

    expect((await s.api.get(`/v2/bot/richmenu/${richMenuId}`, token)).json).toEqual({
      richMenuId,
      ...richMenu("Main"),
    });
    expect(
      list(record((await s.api.get("/v2/bot/richmenu/list", token)).json)["richmenus"]),
    ).toHaveLength(1);
    expect((await s.api.get("/v2/bot/richmenu/richmenu-missing", token)).status).toBe(404);

    expect((await uploadImage(s, richMenuId, "image/gif")).status).toBe(400);
    const oversized = await fetch(`${s.sandbox.url}/v2/bot/richmenu/${richMenuId}/content`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "image/png" },
      body: new Uint8Array(1024 * 1024 + 1),
    });
    expect(oversized.status).toBe(400);
    expect((await uploadImage(s, richMenuId)).status).toBe(200);
    expect((await uploadImage(s, richMenuId)).status).toBe(400);
    const image = await fetch(`${s.sandbox.url}/v2/bot/richmenu/${richMenuId}/content`, {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(image.headers.get("content-type")).toBe("image/png");
    expect(new Uint8Array(await image.arrayBuffer())).toEqual(PNG);
  });

  it("links default and per-user menus and resolves the active one", async () => {
    const s = await setup();
    const token = s.channel.channelAccessToken;
    const main = await createMenu(s, "Main");
    const vip = await createMenu(s, "VIP");
    const active = async () =>
      record(
        (
          await s.api.get(
            `/_sandbox/richmenus/active?channelId=${s.channel.channelId}&userId=${s.user.userId}`,
          )
        ).json,
      );

    expect(await active()).toEqual({ richMenu: null, source: null, imageUrl: null });
    expect((await s.api.post(`/v2/bot/user/all/richmenu/${main}`, {}, token)).status).toBe(400);
    await uploadImage(s, main);
    await uploadImage(s, vip);

    expect((await s.api.post(`/v2/bot/user/all/richmenu/${main}`, {}, token)).json).toEqual({});
    expect((await s.api.get("/v2/bot/user/all/richmenu", token)).json).toEqual({
      richMenuId: main,
    });
    expect(await active()).toMatchObject({
      richMenu: { richMenuId: main, name: "Main" },
      source: "default",
      imageUrl: `/_sandbox/richmenus/${main}/content`,
    });
    const image = await fetch(`${s.sandbox.url}/_sandbox/richmenus/${main}/content`);
    expect(new Uint8Array(await image.arrayBuffer())).toEqual(PNG);

    expect(
      (await s.api.post(`/v2/bot/user/${s.user.userId}/richmenu/${vip}`, {}, token)).json,
    ).toEqual({});
    expect((await s.api.get(`/v2/bot/user/${s.user.userId}/richmenu`, token)).json).toEqual({
      richMenuId: vip,
    });
    expect(await active()).toMatchObject({ richMenu: { richMenuId: vip }, source: "user" });

    expect((await s.api.delete(`/v2/bot/user/${s.user.userId}/richmenu`, token)).json).toEqual({});
    expect((await s.api.get(`/v2/bot/user/${s.user.userId}/richmenu`, token)).status).toBe(404);
    expect(await active()).toMatchObject({ source: "default" });

    expect((await s.api.delete("/v2/bot/user/all/richmenu", token)).json).toEqual({});
    expect((await s.api.get("/v2/bot/user/all/richmenu", token)).status).toBe(404);
  });

  it("links and unlinks menus for multiple users, rejecting the whole request on any error", async () => {
    const s = await setup();
    const token = s.channel.channelAccessToken;
    const main = await createMenu(s, "Main");
    const bare = await createMenu(s, "No image");
    await uploadImage(s, main);
    const other = record((await s.api.post("/_sandbox/channels", {})).json);
    const outsider = text(
      record((await s.api.post("/_sandbox/users", { channelId: other["channelId"] })).json)[
        "userId"
      ],
    );
    const unknown = `U${"0".repeat(32)}`;
    const linked = async (userId: string) =>
      (await s.api.get(`/v2/bot/user/${userId}/richmenu`, token)).status;
    const link = (body: unknown) => s.api.post("/v2/bot/richmenu/bulk/link", body, token);
    const unlink = (body: unknown) => s.api.post("/v2/bot/richmenu/bulk/unlink", body, token);
    const tooMany = Array.from({ length: 501 }, () => s.user.userId);
    const sizeError = { status: 400, json: { message: "Size must be between 1 and 500" } };

    expect(await link({ richMenuId: main, userIds: [] })).toMatchObject(sizeError);
    expect(await link({ richMenuId: main, userIds: tooMany })).toMatchObject(sizeError);
    expect(await link({ richMenuId: main, userIds: [s.user.userId, "alice"] })).toMatchObject({
      status: 400,
      json: {
        message: "The property, 'userIds[1]', in the request body is invalid (line: -, column: -)",
      },
    });
    expect(await link({ richMenuId: "main", userIds: [s.user.userId] })).toMatchObject({
      status: 400,
      json: { message: "The request body has 1 error(s)" },
    });
    expect(await link({ userIds: [s.user.userId] })).toMatchObject({ status: 400 });
    expect(
      await link({ richMenuId: `richmenu-${"0".repeat(32)}`, userIds: [s.user.userId] }),
    ).toMatchObject({ status: 404, json: { message: "richmenu not found" } });
    expect(await link({ richMenuId: bare, userIds: [s.user.userId] })).toMatchObject({
      status: 400,
      json: { message: "must upload richmenu image before applying it to user" },
    });
    expect(await linked(s.user.userId)).toBe(404);

    // LINE accepts IDs it cannot link (not a friend, another channel's user) and skips them.
    expect(
      await link({ richMenuId: main, userIds: [s.user.userId, outsider, unknown] }),
    ).toMatchObject({ status: 202, json: {} });
    expect((await s.api.get(`/v2/bot/user/${s.user.userId}/richmenu`, token)).json).toEqual({
      richMenuId: main,
    });
    expect(
      (
        await s.api.get(
          `/_sandbox/richmenus/active?channelId=${s.channel.channelId}&userId=${outsider}`,
        )
      ).json,
    ).toMatchObject({ richMenu: null });

    expect(await unlink({ userIds: [] })).toMatchObject(sizeError);
    expect(await unlink({ userIds: tooMany })).toMatchObject(sizeError);
    expect(await unlink({ userIds: [s.user.userId, "alice"] })).toMatchObject({
      status: 400,
      json: {
        message: "The property, 'userIds[1]', in the request body is invalid (line: -, column: -)",
      },
    });
    expect(await unlink({})).toMatchObject({ status: 400 });
    expect(await linked(s.user.userId)).toBe(200);
    expect(await unlink({ userIds: [s.user.userId, outsider, unknown] })).toMatchObject({
      status: 202,
      json: {},
    });
    expect(await linked(s.user.userId)).toBe(404);
  });

  it("unlinks default and user references when a menu is deleted", async () => {
    const s = await setup();
    const token = s.channel.channelAccessToken;
    const main = await createMenu(s, "Main");
    await uploadImage(s, main);
    await s.api.post(`/v2/bot/user/all/richmenu/${main}`, {}, token);
    await s.api.post(`/v2/bot/user/${s.user.userId}/richmenu/${main}`, {}, token);

    expect((await s.api.delete(`/v2/bot/richmenu/${main}`, token)).json).toEqual({});
    expect((await s.api.delete(`/v2/bot/richmenu/${main}`, token)).status).toBe(404);
    expect((await s.api.get("/v2/bot/user/all/richmenu", token)).status).toBe(404);
    expect((await s.api.get(`/v2/bot/user/${s.user.userId}/richmenu`, token)).status).toBe(404);
    expect(
      list(record((await s.api.get("/v2/bot/richmenu/list", token)).json)["richmenus"]),
    ).toEqual([]);
  });

  it("keeps menus private to their channel", async () => {
    const s = await setup();
    const main = await createMenu(s, "Main");
    const other = record((await s.api.post("/_sandbox/channels", {})).json);
    expect(
      (await s.api.get(`/v2/bot/richmenu/${main}`, text(other["channelAccessToken"]))).status,
    ).toBe(404);
  });
});

describe("audience groups", () => {
  it("uploads, appends, lists, gets and deletes", async () => {
    const s = await setup();
    const token = s.channel.channelAccessToken;
    const created = record(
      (
        await s.api.post(
          "/v2/bot/audienceGroup/upload",
          { description: "VIP", audiences: [{ id: s.user.userId }] },
          token,
        )
      ).json,
    );
    expect(created).toMatchObject({
      description: "VIP",
      type: "UPLOAD",
      createRoute: "MESSAGING_API",
      permission: "READ_WRITE",
      isIfaAudience: false,
    });
    const id = Number(created["audienceGroupId"]);
    expect(Number.isInteger(id)).toBe(true);
    expect(
      (await s.api.post("/v2/bot/audienceGroup/upload", { description: "" }, token)).status,
    ).toBe(400);

    expect(
      (
        await s.api.put(
          "/v2/bot/audienceGroup/upload",
          { audienceGroupId: id, audiences: [{ id: s.user.userId }, { id: `U${"1".repeat(32)}` }] },
          token,
        )
      ).json,
    ).toEqual({});

    expect((await s.api.get(`/v2/bot/audienceGroup/${id}`, token)).json).toMatchObject({
      audienceGroup: { audienceGroupId: id, audienceCount: 2, status: "READY" },
      jobs: [],
    });
    const listed = record((await s.api.get("/v2/bot/audienceGroup/list", token)).json);
    expect(listed).toMatchObject({ totalCount: 1, hasNextPage: false, page: 1 });
    expect(
      record((await s.api.get("/v2/bot/audienceGroup/list?description=nomatch", token)).json)[
        "totalCount"
      ],
    ).toBe(0);

    expect((await s.api.delete(`/v2/bot/audienceGroup/${id}`, token)).json).toEqual({});
    expect((await s.api.get(`/v2/bot/audienceGroup/${id}`, token)).status).toBe(404);
    expect((await s.api.get("/v2/bot/audienceGroup/abc", token)).status).toBe(404);
  });
});

describe("LINE Login", () => {
  it("verifies user access tokens against the login channel", async () => {
    const s = await setup();
    expect(
      (
        await s.api.get(
          `/oauth2/v2.1/verify?access_token=${encodeURIComponent(s.user.accessToken)}`,
        )
      ).json,
    ).toEqual({
      scope: "profile openid",
      client_id: s.channel.loginChannelId,
      expires_in: 2592000,
    });
    for (const path of ["/oauth2/v2.1/verify?access_token=invalid", "/oauth2/v2.1/verify"]) {
      const invalid = await s.api.get(path);
      expect(invalid.status).toBe(400);
      expect(invalid.json).toEqual({
        error: "invalid_request",
        error_description: "access token expired or invalid",
      });
    }
  });

  it("returns the profile for a user access token", async () => {
    const s = await setup();
    expect((await s.api.get("/v2/profile", s.user.accessToken)).json).toEqual({
      userId: s.user.userId,
      displayName: "Alice",
    });
    expect((await s.api.get("/v2/profile", "invalid")).status).toBe(401);
    expect((await s.api.get("/v2/profile", s.channel.channelAccessToken)).status).toBe(401);
  });
});

describe("LIFF apps", () => {
  it("authenticates with the LINE Login channel's access token only", async () => {
    const s = await setup();
    expect((await s.api.get("/liff/v1/apps", s.channel.loginChannelAccessToken)).status).toBe(404);
    const withMessagingToken = await s.api.post(
      "/liff/v1/apps",
      { view: { type: "full", url: "https://example.com/liff" } },
      s.channel.channelAccessToken,
    );
    expect(withMessagingToken.status).toBe(401);
    expect((await s.api.get("/liff/v1/apps", s.channel.channelAccessToken)).status).toBe(401);
  });

  it("creates, lists, updates and deletes", async () => {
    const s = await setup();
    const token = s.channel.loginChannelAccessToken;
    expect((await s.api.get("/liff/v1/apps", token)).status).toBe(404);
    const { liffId } = record(
      (
        await s.api.post(
          "/liff/v1/apps",
          { view: { type: "tall", url: "https://example.com/liff" }, description: "Shop" },
          token,
        )
      ).json,
    );
    expect(liffId).toMatch(new RegExp(`^${s.channel.loginChannelId}-`));
    expect(
      (await s.api.post("/liff/v1/apps", { view: { type: "huge", url: "x" } }, token)).status,
    ).toBe(400);

    const updated = await s.api.put(
      `/liff/v1/apps/${text(liffId)}`,
      { view: { url: "https://example.com/v2" } },
      token,
    );
    expect(updated.status).toBe(200);
    expect(list(record((await s.api.get("/liff/v1/apps", token)).json)["apps"])).toEqual([
      { liffId, view: { type: "tall", url: "https://example.com/v2" }, description: "Shop" },
    ]);

    expect((await s.api.delete(`/liff/v1/apps/${text(liffId)}`, token)).status).toBe(200);
    expect((await s.api.delete(`/liff/v1/apps/${text(liffId)}`, token)).status).toBe(404);
    expect((await s.api.get("/liff/v1/apps")).status).toBe(401);
  });
});
