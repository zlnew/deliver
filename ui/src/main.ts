// Deliver mobile shell (REQ-DLV-023 / AC-DLV-023, REQ-DLV-025 /
// AC-DLV-025). Strict vanilla TS, DOM APIs only (no data-bearing
// markup injection). The bearer token lives in memory only: never
// persisted, never placed in a URL, never logged.
type DestinationId = "attention" | "specs" | "tasks" | "ledger" | "pulse";

interface Destination {
  readonly id: DestinationId;
  readonly label: string;
}

const DESTINATIONS: readonly Destination[] = [
  { id: "attention", label: "Attention" },
  { id: "specs", label: "Specs" },
  { id: "tasks", label: "Tasks" },
  { id: "ledger", label: "Ledger" },
  { id: "pulse", label: "Pulse" },
];

interface Project {
  readonly slug: string;
  readonly name: string;
  readonly openAttention: number;
}

interface Reason {
  readonly code: string;
  readonly acKey: string | null;
}

interface AttentionRow {
  readonly attentionKey: string;
  readonly taskKey: string;
  readonly title: string | null;
  readonly status: string | null;
  readonly reasons: readonly Reason[];
}

interface SlipDetail {
  readonly attentionKey: string;
  readonly taskKey: string;
  readonly title: string | null;
  readonly status: string | null;
  readonly reasons: readonly Reason[];
  readonly specKey: string | null;
  readonly rev: number | null;
  readonly artifactUri: string | null;
  readonly artifactHash: string | null;
}

const REASON_LABELS: Readonly<Record<string, string>> = {
  SPEC_DRIFT: "Spec changed",
  GATE_FAILED: "Check failed",
  LOW_RISK_REQUIRED: "High risk",
  EVAL_BORDERLINE: "Borderline score",
  HUMAN_CRITERION: "Needs sign-off",
  AMBIGUITY_FLAGGED: "Needs clarification",
  MISSING_EVIDENCE: "Missing check",
  STALE_EVIDENCE: "Outdated check",
};

const state = {
  token: "",
  signedOut: true,
  projects: [] as Project[],
  projectSlug: null as string | null,
  destination: "attention" as DestinationId,
  slipKey: null as string | null,
  slipReturnHash: "#/attention",
  abort: null as AbortController | null,
};

function el<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (node === null) {
    throw new Error(`missing element ${id}`);
  }
  return node as T;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asString(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

function asNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function dataOf(body: unknown): Record<string, unknown> | null {
  if (!isRecord(body) || body["ok"] !== true) return null;
  const data = body["data"];
  return isRecord(data) ? data : null;
}

function firstArray(record: Record<string, unknown>): unknown[] {
  for (const value of Object.values(record)) {
    if (Array.isArray(value)) return value;
  }
  return [];
}

class HttpError extends Error {
  readonly status: number;
  constructor(status: number) {
    super(`http ${status}`);
    this.status = status;
  }
}

async function apiGet(path: string, signal: AbortSignal): Promise<unknown> {
  const headers: Record<string, string> = { accept: "application/json" };
  if (state.token !== "") {
    headers["authorization"] = `Bearer ${state.token}`;
  }
  const response = await fetch(path, { headers, signal });
  if (response.status === 401) {
    throw new HttpError(401);
  }
  if (!response.ok) {
    throw new HttpError(response.status);
  }
  return (await response.json()) as unknown;
}

function parseReasons(value: unknown): Reason[] {
  if (!Array.isArray(value)) return [];
  const reasons: Reason[] = [];
  for (const entry of value) {
    if (!isRecord(entry)) continue;
    const code = asString(entry["code"]);
    if (code === null) continue;
    reasons.push({ code, acKey: asString(entry["ac_key"]) });
  }
  return reasons;
}

function parseAttentionRow(value: unknown): AttentionRow | null {
  if (!isRecord(value)) return null;
  const attentionKey = asString(value["attention_key"]);
  const taskKey = asString(value["task_key"]);
  if (attentionKey === null || taskKey === null) return null;
  return {
    attentionKey,
    taskKey,
    title: asString(value["title"]),
    status: asString(value["status"]),
    reasons: parseReasons(value["reasons"]),
  };
}

function parseGenericRow(value: unknown, keys: readonly string[]): { title: string; meta: string } | null {
  if (!isRecord(value)) return null;
  const parts: string[] = [];
  for (const key of keys) {
    const text = asString(value[key]);
    if (text !== null) parts.push(text);
  }
  if (parts.length === 0) return null;
  return { title: parts[0] ?? "", meta: parts.slice(1).join(" · ") };
}

function setStatus(text: string): void {
  el("view-status").textContent = text;
}

function showSignedOut(message: string | null): void {
  state.signedOut = true;
  state.token = "";
  el("signed-out").hidden = false;
  el("rows").replaceChildren();
  el("decision-slip").hidden = true;
  el("empty-state").hidden = true;
  el("connection-status").textContent = "Not signed in";
  const main = el("main");
  main.setAttribute("aria-busy", "false");
  main.setAttribute("aria-label", "Signed out");
  main.removeAttribute("aria-label");
  const error = el("token-error");
  if (message !== null) {
    error.textContent = message;
    error.hidden = false;
  } else {
    error.hidden = true;
    error.textContent = "";
  }
}

function showSignedIn(): void {
  state.signedOut = false;
  el("signed-out").hidden = true;
  el("token-error").hidden = true;
  el("connection-status").textContent = "Signed in";
}

function updateSwitcherLabel(): void {
  const slugSpan = el("current-project-slug");
  slugSpan.textContent = state.projectSlug ?? "select project";
}

function setBusy(busy: boolean): void {
  el("main").setAttribute("aria-busy", busy ? "true" : "false");
  if (busy) setStatus("Loading…");
}

function clearLoadError(): void {
  el("load-error").hidden = true;
  el("retry-button").hidden = true;
  el("load-error").textContent = "";
}

function showLoadError(text: string): void {
  const error = el("load-error");
  error.textContent = text;
  error.hidden = false;
  el("retry-button").hidden = false;
  setStatus(text);
}

function reasonLabel(row: AttentionRow): string {
  const first = row.reasons[0];
  const base = first ? (REASON_LABELS[first.code] ?? first.code) : "Needs review";
  const extra = row.reasons.length > 1 ? ` +${row.reasons.length - 1}` : "";
  return `${base}${extra}`;
}

const keyedRows = new Map<string, HTMLLIElement>();

function renderAttentionRows(items: readonly AttentionRow[]): void {
  const list = el("rows");
  list.setAttribute("aria-label", "Attention queue");
  const seen = new Set<string>();
  for (const item of items) {
    seen.add(item.attentionKey);
    let li = keyedRows.get(item.attentionKey);
    if (li === undefined) {
      li = document.createElement("li");
      const button = document.createElement("button");
      button.type = "button";
      button.className = "attention-row";
      button.dataset["attentionKey"] = item.attentionKey;
      const title = document.createElement("span");
      title.className = "row-title";
      title.dataset["role"] = "title";
      const reason = document.createElement("span");
      reason.className = "row-reason";
      reason.dataset["role"] = "reason";
      const metaLine = document.createElement("span");
      metaLine.className = "row-meta-line";
      const keys = document.createElement("span");
      keys.className = "row-keys mono";
      keys.dataset["role"] = "keys";
      const status = document.createElement("span");
      status.className = "row-status";
      status.dataset["role"] = "status";
      const strip = document.createElement("span");
      strip.className = "gate-strip";
      strip.setAttribute("role", "img");
      strip.setAttribute("aria-label", "Gate strip: not required");
      for (let i = 0; i < 4; i += 1) {
        strip.append(document.createElement("i"));
      }
      metaLine.append(keys, status, strip);
      button.append(title, reason, metaLine);
      button.addEventListener("click", () => {
        openSlip(item.attentionKey);
      });
      li.append(button);
      keyedRows.set(item.attentionKey, li);
    }
    const button = li.querySelector("button");
    if (button !== null) {
      button.dataset["attentionKey"] = item.attentionKey;
      const title = button.querySelector('[data-role="title"]');
      if (title !== null) title.textContent = item.title ?? item.taskKey;
      const reason = button.querySelector('[data-role="reason"]');
      if (reason !== null) reason.textContent = reasonLabel(item);
      const keys = button.querySelector('[data-role="keys"]');
      if (keys !== null) keys.textContent = `${item.attentionKey} · ${item.taskKey}`;
      const status = button.querySelector('[data-role="status"]');
      if (status !== null) status.textContent = item.status === "OPEN" ? "Needs review" : (item.status ?? "");
    }
    list.append(li);
  }
  for (const [key, li] of keyedRows) {
    if (!seen.has(key)) {
      li.remove();
      keyedRows.delete(key);
    }
  }
}

function renderGenericRows(rows: { title: string; meta: string }[]): void {
  keyedRows.clear();
  const list = el("rows");
  list.replaceChildren();
  list.setAttribute("aria-label", `${destinationLabel(state.destination)} list`);
  for (const row of rows) {
    const li = document.createElement("li");
    const wrap = document.createElement("div");
    wrap.className = "generic-row";
    const title = document.createElement("span");
    title.className = "row-title";
    title.textContent = row.title;
    const meta = document.createElement("span");
    meta.className = "row-keys mono";
    meta.textContent = row.meta;
    wrap.append(title, meta);
    li.append(wrap);
    list.append(li);
  }
}

function destinationLabel(id: DestinationId): string {
  const found = DESTINATIONS.find((d) => d.id === id);
  return found ? found.label : "Attention";
}

function updateNav(): void {
  const nav = el("destinations");
  for (const link of nav.querySelectorAll<HTMLAnchorElement>("a[data-destination]")) {
    const id = link.dataset["destination"];
    if (id === state.destination && state.slipKey === null) {
      link.setAttribute("aria-current", "page");
    } else if (id === "attention" && state.slipKey !== null) {
      link.setAttribute("aria-current", "page");
    } else {
      link.removeAttribute("aria-current");
    }
  }
  el("view-title").textContent = destinationLabel(state.destination);
  document.title = `Deliver — ${destinationLabel(state.destination)}`;
}

function setEmpty(heading: string, copy: string): void {
  el("empty-heading").textContent = heading;
  el("empty-copy").textContent = copy;
  el("empty-state").hidden = false;
}

function nextAbort(): AbortSignal {
  if (state.abort !== null) state.abort.abort();
  state.abort = new AbortController();
  return state.abort.signal;
}

async function loadProjects(): Promise<Project[]> {
  const signal = nextAbort();
  const body = await apiGet("/api/v1/projects", signal);
  const data = dataOf(body);
  const raw = data === null ? [] : firstArray(data);
  const projects: Project[] = [];
  for (const entry of raw) {
    if (!isRecord(entry)) continue;
    const slug = asString(entry["slug"]);
    const name = asString(entry["name"]);
    if (slug === null || name === null) continue;
    let openAttention = 0;
    const stats = entry["stats"];
    if (isRecord(stats)) {
      openAttention = asNumber(stats["open_attention"]) ?? 0;
    }
    projects.push({ slug, name, openAttention });
  }
  state.projects = projects;
  return projects;
}

function renderProjectOptions(): void {
  const box = el("project-options");
  box.replaceChildren();
  for (const project of state.projects) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "project-option";
    const label = document.createElement("span");
    label.textContent = `${project.slug} · ${project.name}`;
    const count = document.createElement("span");
    count.className = project.openAttention === 0 ? "count is-cleared" : "count";
    count.textContent = String(project.openAttention);
    button.append(label, count);
    button.addEventListener("click", () => {
      void switchProject(project.slug);
    });
    box.append(button);
  }
}

function closeSwitcher(restoreFocus: boolean): void {
  el("project-switcher-panel").hidden = true;
  el("project-switcher").setAttribute("aria-expanded", "false");
  if (restoreFocus) el("project-switcher").focus();
}

function openSwitcher(): void {
  renderProjectOptions();
  el("project-switcher-panel").hidden = false;
  el("project-switcher").setAttribute("aria-expanded", "true");
}

async function switchProject(slug: string): Promise<void> {
  if (state.abort !== null) state.abort.abort();
  state.token = "";
  state.projectSlug = slug;
  state.slipKey = null;
  keyedRows.clear();
  el("rows").replaceChildren();
  el("decision-slip").hidden = true;
  closeSwitcher(false);
  updateSwitcherLabel();
  showSignedOut(null);
  if (window.location.hash !== "#/attention") {
    window.location.hash = "#/attention";
  } else {
    state.destination = "attention";
    updateNav();
  }
  el("view-status").textContent = "";
}

function openSlip(attentionKey: string): void {
  state.slipReturnHash = window.location.hash === "" ? "#/attention" : window.location.hash;
  const target = `#/attention/${encodeURIComponent(attentionKey)}`;
  if (window.location.hash === target) {
    void renderRoute();
  } else {
    window.location.hash = target;
  }
}

async function loadSlip(attentionKey: string): Promise<void> {
  const slug = state.projectSlug;
  if (slug === null) return;
  setBusy(true);
  try {
    const signal = nextAbort();
    const body = await apiGet(
      `/api/v1/projects/${encodeURIComponent(slug)}/attention/${encodeURIComponent(attentionKey)}`,
      signal,
    );
    const data = dataOf(body);
    if (data === null) throw new HttpError(500);
    const taskValue = data["task"];
    const task = isRecord(taskValue) ? taskValue : null;
    const detail: SlipDetail = {
      attentionKey: asString(data["attention_key"]) ?? attentionKey,
      taskKey: asString(task?.["task_key"]) ?? asString(data["task_key"]) ?? "",
      title: asString(task?.["title"]) ?? asString(data["title"]),
      status: asString(data["status"]),
      reasons: parseReasons(data["reasons"]),
      specKey: asString(task?.["spec_key"]),
      rev: asNumber(task?.["rev"]),
      artifactUri: asString(task?.["artifact_uri"]),
      artifactHash: asString(task?.["artifact_hash"]),
    };
    el("rows").replaceChildren();
    el("empty-state").hidden = true;
    const slip = el("decision-slip");
    slip.hidden = false;
    el("slip-title").textContent = detail.title ?? detail.taskKey;
    const firstReason = detail.reasons[0];
    el("slip-reason").textContent = firstReason
      ? (REASON_LABELS[firstReason.code] ?? firstReason.code)
      : "";
    const fields = el("slip-fields");
    fields.replaceChildren();
    const rows: readonly (readonly [string, string])[] = [
      ["Attention key", detail.attentionKey],
      ["Task key", detail.taskKey],
      ["Spec", detail.specKey ?? "—"],
      ["Revision", detail.rev !== null ? String(detail.rev) : "—"],
      ["Status", detail.status ?? "—"],
      ["Artifact URI", detail.artifactUri ?? "—"],
      ["Artifact hash", detail.artifactHash ?? "—"],
    ];
    for (const [label, value] of rows) {
      const dt = document.createElement("dt");
      dt.textContent = label;
      const dd = document.createElement("dd");
      dd.className = "mono wrap-anywhere";
      dd.textContent = value;
      fields.append(dt, dd);
    }
    setStatus("");
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") return;
    if (error instanceof HttpError && error.status === 401) {
      showSignedOut("Signed out — enter access token");
      return;
    }
    showLoadError("Could not load this decision. Retry.");
  } finally {
    setBusy(false);
  }
}

async function loadList(): Promise<void> {
  const slug = state.projectSlug;
  if (slug === null) return;
  clearLoadError();
  el("decision-slip").hidden = true;
  setBusy(true);
  try {
    const signal = nextAbort();
    const base = `/api/v1/projects/${encodeURIComponent(slug)}`;
    if (state.destination === "pulse") {
      const body = await apiGet(base, signal);
      const data = dataOf(body);
      let openAttention = 0;
      if (data !== null && isRecord(data["stats"])) {
        const stats = data["stats"] as Record<string, unknown>;
        openAttention = asNumber(stats["open_attention"]) ?? 0;
      }
      keyedRows.clear();
      renderGenericRows([
        {
          title: `${slug}`,
          meta: `Open attention ${openAttention}`,
        },
      ]);
      setStatus("");
      return;
    }
    const path =
      state.destination === "attention"
        ? `${base}/attention?status=OPEN`
        : state.destination === "specs"
          ? `${base}/specs`
          : state.destination === "tasks"
            ? `${base}/tasks`
            : `${base}/grants`;
    const body = await apiGet(path, signal);
    const data = dataOf(body);
    const raw = data === null ? [] : firstArray(data);
    if (state.destination === "attention") {
      const items: AttentionRow[] = [];
      for (const entry of raw) {
        const parsed = parseAttentionRow(entry);
        if (parsed !== null) items.push(parsed);
      }
      if (items.length === 0) {
        keyedRows.clear();
        el("rows").replaceChildren();
        setEmpty("All caught up — nothing waiting", "No open attention for this project.");
      } else {
        el("empty-state").hidden = true;
        renderAttentionRows(items);
      }
    } else {
      el("empty-state").hidden = true;
      const keys =
        state.destination === "specs"
          ? (["title", "spec_key", "state"] as const)
          : state.destination === "tasks"
            ? (["title", "task_key", "state"] as const)
            : (["grant_key", "task_key", "mode"] as const);
      const rows: { title: string; meta: string }[] = [];
      for (const entry of raw) {
        const parsed: { title: string; meta: string } | null = parseGenericRow(entry, keys);
        if (parsed !== null) rows.push(parsed);
      }
      renderGenericRows(rows);
    }
    setStatus("");
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") return;
    if (error instanceof HttpError && error.status === 401) {
      showSignedOut("Signed out — enter access token");
      return;
    }
    showLoadError("Could not load. Your last view is preserved above. Retry.");
  } finally {
    setBusy(false);
  }
}

function parseHash(): { destination: DestinationId; slipKey: string | null } {
  const raw = window.location.hash.replace(/^#\/?/, "");
  const parts = raw.split("/").filter((part) => part !== "");
  const first = parts[0] ?? "attention";
  const destination = DESTINATIONS.find((d) => d.id === first)?.id ?? "attention";
  const slipPart = destination === "attention" ? parts[1] : undefined;
  let slipKey: string | null = null;
  if (slipPart !== undefined && slipPart !== "") {
    try {
      slipKey = decodeURIComponent(slipPart);
    } catch {
      slipKey = slipPart;
    }
  }
  return { destination, slipKey };
}

async function renderRoute(): Promise<void> {
  const route = parseHash();
  state.destination = route.destination;
  state.slipKey = route.slipKey;
  updateNav();
  if (state.signedOut || state.projectSlug === null) {
    el("signed-out").hidden = false;
    el("decision-slip").hidden = true;
    return;
  }
  el("signed-out").hidden = true;
  if (state.slipKey !== null) {
    await loadSlip(state.slipKey);
  } else {
    await loadList();
  }
  updateNav();
}

async function bootstrap(): Promise<void> {
  // No eager unauthenticated fetch: the signed-out state is the
  // initial view, and a token is only sent after the user enters it.
  // A 401 on an authenticated request returns here via showSignedOut.
  showSignedOut(null);
}

function wireEvents(): void {
  el("token-form").addEventListener("submit", (event) => {
    event.preventDefault();
    const input = el<HTMLInputElement>("token-input");
    state.token = input.value.trim();
    input.value = "";
    if (state.token === "") return;
    void (async () => {
      try {
        const projects = await loadProjects();
        if (projects.length === 0) {
          showSignedOut("Signed out — enter access token");
          return;
        }
        const current = state.projectSlug;
        const stillThere = projects.some((p) => p.slug === current);
        if (!stillThere) {
          const first = projects[0];
          if (first !== undefined) state.projectSlug = first.slug;
        }
        updateSwitcherLabel();
        showSignedIn();
        await renderRoute();
      } catch (error) {
        if (error instanceof DOMException && error.name === "AbortError") return;
        state.token = "";
        showSignedOut("Signed out — enter access token");
      }
    })();
  });

  el("project-switcher").addEventListener("click", () => {
    const panel = el("project-switcher-panel");
    if (panel.hidden) {
      openSwitcher();
    } else {
      closeSwitcher(true);
    }
  });

  el("back-button").addEventListener("click", () => {
    if (window.location.hash !== state.slipReturnHash) {
      window.location.hash = state.slipReturnHash;
    } else {
      window.location.hash = "#/attention";
    }
  });

  el("retry-button").addEventListener("click", () => {
    void renderRoute();
  });

  window.addEventListener("hashchange", () => {
    void renderRoute();
  });

  document.addEventListener("keydown", (event) => {
    const target = event.target;
    const tag = target instanceof HTMLElement ? target.tagName : "";
    const editable = tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
    if (event.key === "Escape") {
      const panel = el("project-switcher-panel");
      if (!panel.hidden) closeSwitcher(true);
      return;
    }
    if (editable) return;
    if ((event.metaKey || event.ctrlKey) && (event.key === "k" || event.key === "K")) {
      event.preventDefault();
      openSwitcher();
      return;
    }
    if (event.key.toLowerCase() === "p" && !event.metaKey && !event.ctrlKey && !event.altKey) {
      openSwitcher();
      return;
    }
    if (event.altKey && ["1", "2", "3", "4", "5"].includes(event.key)) {
      const dest = DESTINATIONS[Number(event.key) - 1];
      if (dest !== undefined) {
        event.preventDefault();
        window.location.hash = `#/${dest.id}`;
      }
    }
  });
}

wireEvents();
updateSwitcherLabel();
updateNav();
void bootstrap();

if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js").catch(() => {
      // Shell works without a service worker; registration is best-effort.
    });
  });
}
