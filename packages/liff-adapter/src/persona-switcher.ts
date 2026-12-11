import {
  isRecord,
  sessionStorageOf,
  TOKEN_KEY,
  TOKEN_PARAM,
  USER_ID_KEY,
  USER_ID_PARAM,
} from "./shared.ts";

export interface PersonaSwitcherOptions {
  readonly sandboxUrl: string;
  readonly channelId?: string | undefined;
  readonly document?: Document | undefined;
}

interface Persona {
  readonly userId: string;
  readonly displayName: string;
  readonly accessToken: string;
}

const toPersonas = (value: unknown): ReadonlyArray<Persona> => {
  const users: unknown = isRecord(value) ? value["users"] : [];
  return Array.isArray(users)
    ? users.filter(isRecord).map((user) => ({
        userId: String(user["userId"]),
        displayName: String(user["displayName"]),
        accessToken: String(user["accessToken"]),
      }))
    : [];
};

/**
 * A floating pill for dev browsers that switches the virtual user: it reloads the page
 * with the chosen user's `sandbox_token`. Returns a function that removes it.
 */
export const mountPersonaSwitcher = (options: PersonaSwitcherOptions): (() => void) => {
  const doc = options.document ?? globalThis.document;
  const view = doc.defaultView ?? globalThis.window;
  const baseUrl = options.sandboxUrl.replace(/\/+$/, "");
  const storage = sessionStorageOf(view);
  const currentUserId = storage?.getItem(USER_ID_KEY) ?? null;

  const select = doc.createElement("select");
  select.title = "line-sandbox user";
  Object.assign(select.style, {
    font: "12px system-ui, sans-serif",
    border: "none",
    background: "transparent",
    color: "inherit",
    maxWidth: "180px",
  });
  const pill = doc.createElement("div");
  pill.setAttribute("data-line-sandbox", "persona-switcher");
  Object.assign(pill.style, {
    position: "fixed",
    right: "12px",
    bottom: "12px",
    zIndex: "2147483647",
    padding: "4px 10px",
    borderRadius: "999px",
    background: "#06c755",
    color: "#fff",
    boxShadow: "0 2px 8px rgba(0,0,0,.25)",
    font: "12px system-ui, sans-serif",
  });
  pill.append("👤 ", select);
  doc.body.append(pill);

  let personas: ReadonlyArray<Persona> = [];
  select.addEventListener("change", () => {
    const persona = personas.find((candidate) => candidate.userId === select.value);
    if (persona === undefined) return;
    storage?.setItem(TOKEN_KEY, persona.accessToken);
    storage?.setItem(USER_ID_KEY, persona.userId);
    const url = new URL(view.location.href);
    url.searchParams.set(TOKEN_PARAM, persona.accessToken);
    url.searchParams.set(USER_ID_PARAM, persona.userId);
    view.location.assign(url.toString());
  });

  const query =
    options.channelId === undefined ? "" : `?channelId=${encodeURIComponent(options.channelId)}`;
  void view
    .fetch(`${baseUrl}/_sandbox/users${query}`)
    .then((response) => response.json())
    .then((body: unknown) => {
      personas = toPersonas(body);
      const placeholder = doc.createElement("option");
      placeholder.textContent = "Choose user…";
      placeholder.value = "";
      select.replaceChildren(
        placeholder,
        ...personas.map((persona) => {
          const option = doc.createElement("option");
          option.value = persona.userId;
          option.textContent = persona.displayName;
          return option;
        }),
      );
      select.value = personas.some((persona) => persona.userId === currentUserId)
        ? (currentUserId ?? "")
        : "";
    })
    .catch(() => {
      select.replaceChildren();
      pill.title = `line-sandbox is not reachable at ${baseUrl}`;
    });

  return () => pill.remove();
};
