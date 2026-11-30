import { suggestSlug } from "../shared/slug.ts";
import css from "./dashboard.css";

interface SessionRow {
  id: string;
  title: string;
  deckId: string;
  deckTitle: string;
  active: boolean;
  items: number;
  questions: number;
  viewers: number;
  presenters: number;
}

interface CodeRow {
  id: number;
  slug: string;
  sessions: SessionRow[];
}

interface DeckRow {
  id: string;
  title: string;
  filename: string;
  size: number;
  sessions: { id: string; code: string; title: string; items: number }[];
}

interface State {
  origin: string;
  codes: CodeRow[];
  decks: DeckRow[];
}

const POLL_MS = 4000;

type Child = Node | string | null | undefined | false;

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Partial<HTMLElementTagNameMap[K]> & { class?: string } = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  const { class: className, ...rest } = props;
  if (className) node.className = className;
  Object.assign(node, rest);
  for (const child of children) if (child) node.append(child);
  return node;
}

async function api(method: string, url: string, body?: unknown): Promise<Response> {
  const init: RequestInit = { method };
  if (body instanceof FormData) init.body = body;
  else if (body !== undefined) {
    init.body = JSON.stringify(body);
    init.headers = { "Content-Type": "application/json" };
  }
  return fetch(url, init);
}

async function errorText(response: Response): Promise<string> {
  const body = (await response.json().catch(() => null)) as { error?: string } | null;
  return body?.error ?? `Request failed (${response.status}).`;
}

const style = document.createElement("style");
style.textContent = css;
document.head.append(style);

let state: State = { origin: location.origin, codes: [], decks: [] };
let lastJson = "";

const codesBox = el("div");
const decksBox = el("div");
const notice = el("p", { class: "notice" });
const deckSelect = el("select", { name: "deck", required: true });
const fileInput = el("input", { type: "file", accept: ".html,.htm,text/html,.pdf,application/pdf" });
const codeList = el("datalist", { id: "codes" });
const codeInput = el("input", {
  type: "text",
  name: "code",
  required: true,
  pattern: "[a-z0-9][a-z0-9\\-]{1,40}",
  autocapitalize: "off",
  spellcheck: false,
});
codeInput.setAttribute("list", "codes");
const titleInput = el("input", { type: "text", name: "title", maxLength: 200 });
const activeInput = el("input", { type: "checkbox", name: "active", checked: true });
const createButton = el("button", { type: "submit", class: "primary" }, "Create session");

function say(text: string, error = false): void {
  notice.textContent = text;
  notice.className = error ? "notice error" : "notice";
}

/** Fills the title from the deck, and the code only when none is typed yet. */
function suggestFromDeck(): void {
  const deck = state.decks.find((d) => d.id === deckSelect.value);
  if (!deck) return;
  if (!codeInput.value) {
    const taken = new Set(state.codes.map((c) => c.slug));
    codeInput.value = suggestSlug(deck.filename.replace(/\.pdf$/i, ""), deck.title, taken);
  }
  titleInput.value = deck.title;
}

function showQr(slug: string): void {
  const dialog = el("dialog", { class: "qr-large" }, el("img", { src: `/${slug}/qr.svg`, alt: `QR code for ${slug}` }));
  dialog.addEventListener("click", () => dialog.close());
  dialog.addEventListener("close", () => dialog.remove());
  document.body.append(dialog);
  dialog.showModal();
}

/**
 * Asks before something that can't be undone. With a `word`, the button only
 * works once that word is typed. `run` returns an error to show, or nothing.
 */
function confirmDialog(options: {
  heading: string;
  body: Child[];
  word?: string;
  action: string;
  run: (typed: string) => Promise<string | undefined>;
}): void {
  const typed = el("input", {
    type: "text",
    autocomplete: "off",
    autocapitalize: "off",
    spellcheck: false,
    ariaLabel: "Confirmation",
  });
  const error = el("p", { class: "notice error" });
  const go = el("button", { class: "danger", disabled: !!options.word }, options.action);
  const cancel = el("button", {}, "Cancel");
  const dialog = el(
    "dialog",
    {},
    el("h3", {}, options.heading),
    ...options.body,
    options.word && el("label", {}, `Type ${options.word} to confirm`, typed),
    error,
    el("div", { class: "actions" }, cancel, go),
  );
  typed.addEventListener("input", () => {
    go.disabled = typed.value !== options.word;
  });
  cancel.addEventListener("click", () => dialog.close());
  go.addEventListener("click", async () => {
    const problem = await options.run(typed.value);
    if (problem) {
      error.textContent = problem;
      return;
    }
    dialog.close();
    await refresh();
  });
  dialog.addEventListener("close", () => dialog.remove());
  document.body.append(dialog);
  dialog.showModal();
}

/** Sends one change and refreshes, or shows why it failed. */
async function change(method: string, url: string, body?: unknown): Promise<void> {
  const response = await api(method, url, body);
  if (!response.ok) say(await errorText(response), true);
  await refresh();
}

function rename(label: string, current: string, send: (value: string) => Promise<void>): void {
  const value = window.prompt(label, current)?.trim();
  if (value && value !== current) void send(value);
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

function sessionRow(code: CodeRow, session: SessionRow): HTMLElement {
  const toggle = el("button", {}, session.active ? "Deactivate" : "Activate");
  toggle.title = session.active
    ? "Stop showing it. Ink and questions stay."
    : `Show it at /${code.slug}, instead of what shows there now.`;
  toggle.addEventListener("click", () => change("PATCH", `/api/sessions/${session.id}`, { active: !session.active }));
  const renameButton = el("button", { class: "linklike" }, "Rename");
  renameButton.addEventListener("click", () =>
    rename("Session title", session.title, (title) => change("PATCH", `/api/sessions/${session.id}`, { title })),
  );
  const remove = el("button", { class: "linklike danger" }, "Delete");
  remove.addEventListener("click", () =>
    confirmDialog({
      heading: `Delete “${session.title}”?`,
      body: [
        el(
          "p",
          {},
          `This permanently deletes the session, its ${plural(session.items, "ink item")} and ${plural(session.questions, "question")}. The deck stays. `,
          el("a", { href: `/api/sessions/${session.id}/export` }, "Download the annotated deck first"),
          ".",
        ),
      ],
      word: code.slug,
      action: "Delete session",
      run: async (typed) => {
        const response = await api("DELETE", `/api/sessions/${session.id}`, { confirm: typed });
        return response.ok ? undefined : errorText(response);
      },
    }),
  );
  const status = session.active
    ? `Active · ${plural(session.viewers, "viewer")}`
    : "Inactive";
  const row = el(
    "div",
    { class: session.active ? "session-row active" : "session-row" },
    el(
      "div",
      {},
      el("div", { class: "title" }, session.title),
      el(
        "div",
        { class: "meta" },
        `${status} · ${session.deckTitle} · ${plural(session.items, "ink item")} · ${plural(session.questions, "question")}`,
      ),
      el(
        "div",
        { class: "links" },
        session.active && el("a", { href: `/controls/${code.slug}`, target: "_blank" }, "Controls"),
        el("a", { href: `/api/sessions/${session.id}/export` }, "Export"),
        renameButton,
        remove,
      ),
    ),
    toggle,
  );
  row.dataset.session = session.id;
  return row;
}

function codeCard(code: CodeRow): HTMLElement {
  const url = `${state.origin}/${code.slug}`;
  const qr = el(
    "button",
    { class: "qr", title: "Show a large QR code", ariaLabel: `Show QR code for ${code.slug}` },
    el("img", { src: `/${code.slug}/qr.svg`, alt: "" }),
  );
  qr.addEventListener("click", () => showQr(code.slug));
  const renameButton = el("button", { class: "linklike" }, "Rename code");
  renameButton.addEventListener("click", () =>
    rename(
      `New code for ${code.slug}. The old address and its QR code stop working, and anyone watching is disconnected.`,
      code.slug,
      (slug) => change("PATCH", `/api/codes/${code.id}`, { slug }),
    ),
  );
  const items = code.sessions.reduce((sum, s) => sum + s.items, 0);
  const remove = el("button", { class: "linklike danger" }, "Delete code");
  remove.addEventListener("click", () =>
    confirmDialog({
      heading: `Delete ${code.slug}?`,
      body: [
        el(
          "p",
          {},
          `This permanently deletes the code and its ${plural(code.sessions.length, "session")}, with ${plural(items, "ink item")} and all their questions. The decks stay.`,
        ),
      ],
      word: code.slug,
      action: "Delete code",
      run: async (typed) => {
        const response = await api("DELETE", `/api/codes/${code.id}`, { confirm: typed });
        return response.ok ? undefined : errorText(response);
      },
    }),
  );
  const active = code.sessions.find((s) => s.active);
  const card = el(
    "article",
    { class: "card code" },
    el(
      "div",
      { class: "session" },
      qr,
      el(
        "div",
        {},
        el("div", { class: "title code-slug" }, code.slug),
        el("div", { class: "meta" }, active ? `Showing ${active.title}` : "Shows nothing now"),
        el(
          "div",
          { class: "links" },
          el("a", { href: `/${code.slug}`, target: "_blank", rel: "noopener" }, url.replace(/^https?:\/\//, "")),
          renameButton,
          remove,
        ),
      ),
    ),
    ...(code.sessions.length
      ? code.sessions.map((session) => sessionRow(code, session))
      : [el("p", { class: "empty" }, "No sessions.")]),
  );
  card.dataset.code = code.slug;
  return card;
}

function deckCard(deck: DeckRow): HTMLElement {
  const renameButton = el("button", { class: "linklike" }, "Rename");
  renameButton.addEventListener("click", () =>
    rename("Deck title", deck.title, (title) => change("PATCH", `/api/decks/${deck.id}`, { title })),
  );
  const remove = el("button", { class: "linklike danger" }, "Delete");
  remove.addEventListener("click", () => {
    const used = deck.sessions.length > 0;
    confirmDialog({
      heading: `Delete “${deck.title}”?`,
      body: used
        ? [
            el("p", {}, "These sessions use it, and are deleted with it, with their ink and questions:"),
            el(
              "ul",
              {},
              ...deck.sessions.map((s) => el("li", {}, `${s.code} · ${s.title} · ${plural(s.items, "ink item")}`)),
            ),
          ]
        : [el("p", {}, "No session uses this deck.")],
      word: used ? "delete" : undefined,
      action: "Delete deck",
      run: async (typed) => {
        const response = await api("DELETE", `/api/decks/${deck.id}`, { confirm: typed });
        return response.ok ? undefined : errorText(response);
      },
    });
  });
  const megabytes = (deck.size / 1024 / 1024).toFixed(1);
  const card = el(
    "article",
    { class: "card row deck" },
    el(
      "div",
      {},
      el("div", { class: "title" }, deck.title),
      el("div", { class: "meta" }, `${deck.filename} · ${megabytes} MB · ${plural(deck.sessions.length, "session")}`),
    ),
    el("div", { class: "links" }, renameButton, remove),
  );
  card.dataset.deck = deck.id;
  return card;
}

function render(): void {
  codesBox.replaceChildren(
    ...(state.codes.length ? state.codes.map(codeCard) : [el("p", { class: "empty" }, "No codes yet.")]),
  );
  decksBox.replaceChildren(
    ...(state.decks.length ? state.decks.map(deckCard) : [el("p", { class: "empty" }, "No decks uploaded.")]),
  );
  codeList.replaceChildren(...state.codes.map((code) => el("option", { value: code.slug })));
  const chosen = deckSelect.value;
  deckSelect.replaceChildren(
    el("option", { value: "", disabled: true, selected: !chosen }, "Choose a deck"),
    ...state.decks.map((deck) => el("option", { value: deck.id }, `${deck.title} (${deck.filename})`)),
  );
  if (chosen) deckSelect.value = chosen;
}

async function refresh(): Promise<void> {
  const response = await fetch("/api/state").catch(() => null);
  if (!response?.ok) return;
  const json = await response.text();
  if (json === lastJson) return;
  lastJson = json;
  state = JSON.parse(json) as State;
  render();
}

async function upload(): Promise<void> {
  const file = fileInput.files?.[0];
  if (!file) return;
  const form = new FormData();
  form.append("file", file);
  say(`Uploading ${file.name}…`);
  const response = await api("POST", "/api/decks", form);
  fileInput.value = "";
  if (!response.ok) {
    say(await errorText(response), true);
    return;
  }
  const result = (await response.json()) as { deck: DeckRow; existing: boolean; warnings: string[] };
  await refresh();
  deckSelect.value = result.deck.id;
  suggestFromDeck();
  const warnings = result.warnings.join(" ");
  say(warnings || (result.existing ? "This exact deck was already uploaded, so it was reused." : "Deck uploaded."));
}

async function create(event: Event): Promise<void> {
  event.preventDefault();
  const response = await api("POST", "/api/sessions", {
    code: codeInput.value,
    deckId: deckSelect.value,
    title: titleInput.value,
    active: activeInput.checked,
  });
  if (!response.ok) {
    say(await errorText(response), true);
    return;
  }
  say(`Session created under ${codeInput.value}.`);
  await refresh();
}

fileInput.addEventListener("change", upload);
deckSelect.addEventListener("change", suggestFromDeck);

const form = el(
  "form",
  { class: "card new" },
  el("label", {}, "Upload a deck: built HTML or a PDF", fileInput),
  el("label", {}, "Deck", deckSelect),
  el("label", {}, "Code (an existing one, or a new one)", codeInput, codeList),
  el("label", {}, "Title", titleInput),
  el("label", { class: "check" }, activeInput, "Show it now, instead of what the code shows"),
  el("div", {}, createButton),
  notice,
);
form.addEventListener("submit", create);

document
  .getElementById("app")!
  .append(
    el("h1", {}, "live"),
    el("h2", {}, "Codes"),
    codesBox,
    el("h2", {}, "New session"),
    form,
    el("h2", {}, "Decks"),
    decksBox,
  );

void refresh();
setInterval(refresh, POLL_MS);
