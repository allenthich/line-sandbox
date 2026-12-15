import { randomBytes, randomInt } from "node:crypto";

const LOWER_ALNUM = "abcdefghijklmnopqrstuvwxyz0123456789";
const UPPER_ALNUM = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

const hex = (bytes: number) => randomBytes(bytes).toString("hex");
const digits = (length: number) =>
  Array.from({ length }, (_, index) => randomInt(index === 0 ? 1 : 0, 10)).join("");
const pick = (alphabet: string, length: number) =>
  Array.from({ length }, () => alphabet[randomInt(alphabet.length)]).join("");

const token = () => randomBytes(48).toString("base64url");

// LINE's own values carry no prefix, so a sandbox credential is recognizable wherever it ends up.
export const newProviderId = () => `prov_${hex(8)}`;
export const newChannelSecret = () => `sb_secret_${hex(16)}`;
export const newChannelAccessToken = () => `sb_token_${token()}`;
export const newLoginChannelAccessToken = () => `sb_login_${token()}`;
export const newUserAccessToken = () => `sb_utok_${token()}`;
export const newChannelId = () => digits(10);
export const newUserId = () => `U${hex(16)}`;
export const newBasicId = () => `@${pick(LOWER_ALNUM, 7)}`;
export const newReplyToken = () => hex(16);
export const newMessageId = () => digits(18);
export const newQuoteToken = () => randomBytes(24).toString("base64url");
export const newWebhookEventId = () => pick(UPPER_ALNUM, 26);
export const newRichMenuId = () => `richmenu-${hex(16)}`;
export const newLiffId = (loginChannelId: string) => `${loginChannelId}-${pick(LOWER_ALNUM, 8)}`;
export const newAudienceGroupId = () => Number(digits(13));
