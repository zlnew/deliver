// Attention view (TASK-029; REQ-DLV-012/013/006, AC-DLV-012/013/006):
// queue with search/filter over every cursor page, and the decision
// slip with explicit APPROVE / override / REQUEST_REVISION / REJECT /
// CANCEL and drift REPIN_SPEC. Every write goes through review.ts.
import {
  apiGetBody,
  approveEligibility,
  asNumber,
  asString,
  dataOf,
  el,
  fetchAll,
  guardUnauthorized,
  h,
  isRecord,
  openReviewDialog,
  placeKeyedRow,
  overrideEligibility,
  projectBase,
  repinSelectionValid,
  type AttentionReason,
  type AttentionSummary,
  type EvidenceItem,
  type HostContext,
} from "./review";

export const REASON_LABELS: Readonly<Record<string, string>> = {
  SPEC_DRIFT: "Spec changed",
  GATE_FAILED: "Check failed",
  LOW_RISK_REQUIRED: "High risk",
  EVAL_BORDERLINE: "Borderline score",
  HUMAN_CRITERION: "Needs sign-off",
  AMBIGUITY_FLAGGED: "Needs clarification",
  MISSING_EVIDENCE: "Missing check",
  STALE_EVIDENCE: "Outdated check",
};

// Drift, failed gate and high risk surface before ambiguity,
// borderline and HUMAN sign-off (04 §4 Attention).
const REASON_PRIORITY: Readonly<Record<string, number>> = {
  SPEC_DRIFT: 0,
  GATE_FAILED: 1,
  MISSING_EVIDENCE: 1,
  STALE_EVIDENCE: 2,
  LOW_RISK_REQUIRED: 2,
  AMBIGUITY_FLAGGED: 3,
  EVAL_BORDERLINE: 4,
  HUMAN_CRITERION: 5,
};

interface FilterState {
  search: string;
  status: string;
  reason: string;
  toolbarOpen: boolean;
}

const filters: FilterState = { search: "", status: "OPEN", reason: "", toolbarOpen: false };
let cachedItems: AttentionSummary[] = [];
let keyedRows = new Map<string, HTMLLIElement>();
let toolbarEl: HTMLElement | null = null;

// Desktop master/detail (TASK-030): at >=1024px the list stays
// visible beside the decision slip and the first filtered match is
// shown without a click. Explicitly returning via Back or a
// resolved decision suppresses the auto-detail (sticky until the
// user leaves Attention context via reset or picks a row) so the
// list-only return the mobile flow promises is preserved.
let selectedKey: string | null = null;
let autoSuppressed = false;
let suspendAuto = false;
let slipSeq = 0;

export function suppressAttentionAutoDetail(): void {
  autoSuppressed = true;
}

function isDesktopWidth(): boolean {
  return typeof window !== "undefined" &&
    window.matchMedia("(min-width: 1024px)").matches;
}

function setSplit(on: boolean): void {
  el("main").classList.toggle("layout-split", on);
}

function hideSlipPane(): void {
  el("decision-slip").hidden = true;
  selectedKey = null;
  setSplit(false);
  markSelectedRows();
}

function markSelectedRows(): void {
  for (const btn of el("rows").querySelectorAll(
    "button[data-attention-key]",
  )) {
    const on = btn.getAttribute("data-attention-key") === selectedKey;
    btn.classList.toggle("is-selected", on);
    if (on) btn.setAttribute("aria-current", "true");
    else btn.removeAttribute("aria-current");
  }
}

function hashSlipKey(): string | null {
  const m = /^#\/attention\/([^/?]+)/.exec(window.location.hash);
  if (m === null) return null;
  try { return decodeURIComponent(m[1] as string); } catch { return m[1] as string; }
}

function maybeAutoDetail(ctx: HostContext): void {
  if (suspendAuto || autoSuppressed || !isDesktopWidth()) return;
  const items = filteredItems();
  if (items.length === 0) { hideSlipPane(); return; }
  const fromHash = hashSlipKey();
  const wanted = fromHash !== null && items.some((i) => i.attentionKey === fromHash)
    ? fromHash
    : (items[0] as AttentionSummary).attentionKey;
  if (wanted === selectedKey && !el("decision-slip").hidden) {
    markSelectedRows();
    return;
  }
  void renderSlip(ctx, wanted, { keepList: true, silent: true });
}

export function resetAttention(): void {
  filters.search = "";
  filters.status = "OPEN";
  filters.reason = "";
  filters.toolbarOpen = false;
  cachedItems = [];
  keyedRows = new Map();
  selectedKey = null;
  autoSuppressed = false;
  suspendAuto = false;
  slipSeq += 1;
  setSplit(false);
  if (toolbarEl !== null) {
    toolbarEl.remove();
    toolbarEl = null;
  }
}

export function clearAttentionRows(): void {
  keyedRows = new Map();
  el("rows").replaceChildren();
}

export function parseReasons(value: unknown): AttentionReason[] {
  if (!Array.isArray(value)) return [];
  const reasons: AttentionReason[] = [];
  for (const entry of value) {
    if (!isRecord(entry)) continue;
    const code = asString(entry["code"]);
    if (code === null) continue;
    reasons.push({ code, acKey: asString(entry["ac_key"]), detail: asString(entry["detail"]) });
  }
  return reasons;
}

export function parseAttentionRow(value: unknown): AttentionSummary | null {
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

export function reasonLabel(row: AttentionSummary): string {
  const first = row.reasons[0];
  const base = first ? (REASON_LABELS[first.code] ?? first.code) : "Needs review";
  const extra = row.reasons.length > 1 ? ` +${row.reasons.length - 1}` : "";
  return `${base}${extra}`;
}

function priorityOf(row: AttentionSummary): number {
  let best = 9;
  for (const reason of row.reasons) {
    const p = REASON_PRIORITY[reason.code] ?? 6;
    if (p < best) best = p;
  }
  return best;
}

function filteredItems(): AttentionSummary[] {
  const q = filters.search.trim().toLowerCase();
  const out = cachedItems.filter((item) => {
    if (filters.reason !== "" && !item.reasons.some((r) => r.code === filters.reason)) return false;
    if (q === "") return true;
    const hay = `${item.attentionKey} ${item.taskKey} ${item.title ?? ""}`.toLowerCase();
    return hay.includes(q);
  });
  out.sort((a, b) => priorityOf(a) - priorityOf(b));
  return out;
}

function ensureToolbar(ctx: HostContext): void {
  if (toolbarEl !== null) return;
  const bar = h("div", "view-toolbar panel-flat", "");
  bar.id = "attention-toolbar";
  const toggle = h("button", "toolbar-toggle", "Search and filter");
  toggle.type = "button";
  toggle.setAttribute("aria-expanded", filters.toolbarOpen ? "true" : "false");
  toggle.addEventListener("click", () => {
    filters.toolbarOpen = !filters.toolbarOpen;
    toggle.setAttribute("aria-expanded", filters.toolbarOpen ? "true" : "false");
    body.hidden = !filters.toolbarOpen;
  });
  const body = h("div", "toolbar-body", "");
  body.hidden = !filters.toolbarOpen;

  const searchLabel = h("label", "", "Search attention");
  const search = h("input", "field-input", "");
  search.type = "search";
  search.value = filters.search;
  search.addEventListener("input", () => {
    filters.search = search.value;
    renderRows(ctx);
  });
  searchLabel.append(search);

  const statusLabel = h("label", "", "Status");
  const statusSel = h("select", "field-input", "");
  for (const value of ["OPEN", "RESOLVED"]) {
    const opt = h("option", "", value === "OPEN" ? "Open" : "Resolved");
    opt.value = value;
    statusSel.append(opt);
  }
  statusSel.value = filters.status;
  statusSel.addEventListener("change", () => {
    filters.status = statusSel.value;
    void loadAndRender(ctx);
  });
  statusLabel.append(statusSel);

  const reasonLabelEl = h("label", "", "Filter by reason");
  const reasonSel = h("select", "field-input", "");
  const allOpt = h("option", "", "All reasons");
  allOpt.value = "";
  reasonSel.append(allOpt);
  const codes = [...new Set(cachedItems.flatMap((i) => i.reasons.map((r) => r.code)))];
  for (const code of codes) {
    const opt = h("option", "", REASON_LABELS[code] ?? code);
    opt.value = code;
    reasonSel.append(opt);
  }
  reasonSel.value = filters.reason;
  reasonSel.addEventListener("change", () => {
    filters.reason = reasonSel.value;
    renderRows(ctx);
  });
  reasonLabelEl.append(reasonSel);

  const clear = h("button", "back-button", "Clear filters");
  clear.type = "button";
  clear.addEventListener("click", () => {
    filters.search = "";
    filters.reason = "";
    search.value = "";
    reasonSel.value = "";
    renderRows(ctx);
  });
  body.append(searchLabel, statusLabel, reasonLabelEl, clear);
  bar.append(toggle, body);
  toolbarEl = bar;
  const rows = el("rows");
  rows.before(bar);
}

function renderRows(ctx: HostContext): void {
  const items = filteredItems();
  const list = el("rows");
  list.setAttribute("aria-label", "Attention queue");
  // Bugfix (TASK-027 review): rows rendered by other views into this
  // list must not survive a navigation back to Attention. Prune any
  // child that is not a keyed attention row before appending ours.
  const keyedSet = new Set(keyedRows.values());
  for (const child of [...list.children]) {
    if (!keyedSet.has(child as HTMLLIElement)) child.remove();
  }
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
      const title = h("span", "row-title", "");
      title.dataset["role"] = "title";
      const reason = h("span", "row-reason", "");
      reason.dataset["role"] = "reason";
      const metaLine = h("span", "row-meta-line", "");
      const keys = h("span", "row-keys mono", "");
      keys.dataset["role"] = "keys";
      const status = h("span", "row-status", "");
      status.dataset["role"] = "status";
      const strip = h("span", "gate-strip", "");
      strip.setAttribute("role", "img");
      strip.setAttribute("aria-label", "Gate strip: not required");
      for (let i = 0; i < 4; i += 1) strip.append(document.createElement("i"));
      metaLine.append(keys, status, strip);
      button.append(title, reason, metaLine);
      const captured = item.attentionKey;
      button.addEventListener("click", () => {
        ctx.navigate(`#/attention/${encodeURIComponent(captured)}`);
      });
      li.append(button);
      keyedRows.set(item.attentionKey, li);
    }
    const button = li.querySelector("button");
    if (button !== null) {
      button.dataset["attentionKey"] = item.attentionKey;
      const isSel = item.attentionKey === selectedKey;
      button.classList.toggle("is-selected", isSel);
      if (isSel) button.setAttribute("aria-current", "true");
      else button.removeAttribute("aria-current");
      const title = button.querySelector('[data-role="title"]');
      if (title !== null) title.textContent = item.title ?? item.taskKey;
      const reason = button.querySelector('[data-role="reason"]');
      if (reason !== null) reason.textContent = reasonLabel(item);
      const keys = button.querySelector('[data-role="keys"]');
      if (keys !== null) keys.textContent = `${item.attentionKey} · ${item.taskKey}`;
      const status = button.querySelector('[data-role="status"]');
      if (status !== null) status.textContent = item.status === "OPEN" ? "Needs review" : (item.status ?? "");
    }
    placeKeyedRow(list, li, seen.size - 1);
  }
  for (const [key, li] of keyedRows) {
    if (!seen.has(key)) {
      li.remove();
      keyedRows.delete(key);
    }
  }
  const empty = el("empty-state");
  if (cachedItems.length === 0) {
    for (const child of [...list.children]) child.remove();
    keyedRows = new Map();
    el("empty-heading").textContent = "All caught up — nothing waiting";
    el("empty-copy").textContent = "No open attention for this project.";
    empty.hidden = false;
    let links = document.getElementById("empty-links");
    if (links === null) {
      links = h("div", "empty-links", "");
      links.id = "empty-links";
      empty.append(links);
    }
    links.replaceChildren();
    for (const [label, hash] of [["Ready work", "#/tasks"], ["Pending approvals", "#/specs"], ["Ledger", "#/ledger"]] as const) {
      const a = h("a", "empty-link", label);
      a.href = hash;
      links.append(a);
    }
  } else if (items.length === 0) {
    el("empty-heading").textContent = "No matches";
    el("empty-copy").textContent = "No attention items match the current filters.";
    empty.hidden = false;
    let links = document.getElementById("empty-links");
    if (links === null) {
      links = h("div", "empty-links", "");
      links.id = "empty-links";
      empty.append(links);
    }
    links.replaceChildren();
    const clear = h("button", "back-button", "Clear filters");
    clear.type = "button";
    clear.addEventListener("click", () => {
      filters.search = "";
      filters.reason = "";
      if (toolbarEl !== null) toolbarEl.remove();
      toolbarEl = null;
      ensureToolbar(ctx);
      renderRows(ctx);
    });
    links.append(clear);
  } else {
    empty.hidden = true;
  }
  maybeAutoDetail(ctx);
}

async function loadAndRender(ctx: HostContext, deferNote = false): Promise<boolean> {
  const base = projectBase(ctx);
  if (base === null) return false;
  ctx.clearLoadError();
  try {
    const raw = await fetchAll(ctx, `${base}/attention?status=${encodeURIComponent(filters.status)}`);
    const items: AttentionSummary[] = [];
    for (const entry of raw) {
      const parsed = parseAttentionRow(entry);
      if (parsed !== null) items.push(parsed);
    }
    cachedItems = items;
    if (toolbarEl !== null) {
      // Rebuild so the reason options reflect the fetched page set.
      toolbarEl.remove();
      toolbarEl = null;
    }
    ensureToolbar(ctx);
    const toolbarNow = document.getElementById("attention-toolbar");
    if (toolbarNow !== null) toolbarNow.hidden = false;
    ctx.noteAttentionItems(items, filters.status === "OPEN");
    renderRows(ctx);
    ctx.setStatus("");
    if (!deferNote) ctx.noteDetailRefreshed();
    return true;
  } catch (error) {
    if (guardUnauthorized(ctx, error)) return false;
    ctx.showLoadError("Could not load. Your last view is preserved above. Retry.");
    return false;
  }
}

// --- Decision slip ---

interface AttestationView extends EvidenceItem {
  readonly voidedAt: string | null;
  readonly voidReason: string | null;
  readonly artifactHash: string | null;
  readonly score: number | null;
}

interface CriterionView {
  readonly acKey: string;
  readonly kind: string;
  readonly description: string | null;
}

function parseAttestations(value: unknown): AttestationView[] {
  if (!Array.isArray(value)) return [];
  const out: AttestationView[] = [];
  for (const entry of value) {
    if (!isRecord(entry)) continue;
    const acKey = asString(entry["ac_key"]) ?? "";
    const kind = asString(entry["kind"]) ?? "";
    const status = asString(entry["status"]) ?? "";
    if (acKey === "" || status === "") continue;
    out.push({
      acKey, kind, status,
      voidedAt: asString(entry["voided_at"]),
      voidReason: asString(entry["void_reason"]),
      artifactHash: asString(entry["artifact_hash"]),
      score: asNumber(entry["score"]),
    });
  }
  return out;
}

function parseCriteria(owner: Record<string, unknown>): CriterionView[] {
  const raw = owner["criteria"];
  if (!Array.isArray(raw)) return [];
  const out: CriterionView[] = [];
  for (const entry of raw) {
    if (!isRecord(entry)) continue;
    const acKey = asString(entry["ac_key"]);
    if (acKey === null) continue;
    out.push({ acKey, kind: asString(entry["kind"]) ?? "", description: asString(entry["description"]) });
  }
  return out;
}

const KIND_ROWS: readonly (readonly [string, string, string])[] = [
  ["R", "SPEC", "Requirement"],
  ["T", "DETERMINISTIC", "Automated check"],
  ["E", "EVAL", "Score"],
  ["H", "HUMAN", "Sign-off"],
];

export function gateLines(criteria: readonly CriterionView[], atts: readonly AttestationView[]): string[] {
  const active = atts.filter((a) => a.voidedAt === null);
  return KIND_ROWS.map(([letter, kind, label]) => {
    const required = criteria.filter((c) => c.kind === kind).map((c) => c.acKey);
    if (required.length === 0) return `${letter} · ${label} — —`;
    const mine = active.filter((a) => required.includes(a.acKey));
    if (mine.some((a) => a.status === "FAIL")) return `${letter} · ${label} — Fail`;
    if (mine.some((a) => a.status === "BORDERLINE")) return `${letter} · ${label} — Band`;
    if (required.every((ac) => mine.some((a) => a.acKey === ac && a.status === "PASS"))) {
      return `${letter} · ${label} — Pass`;
    }
    return `${letter} · ${label} — Wait`;
  });
}

const VOID_LABELS: Readonly<Record<string, string>> = {
  ARTIFACT_HASH_CHANGED: "Outdated — file changed (ARTIFACT_HASH_CHANGED)",
  SUPERSEDED: "Replaced by newer check (SUPERSEDED)",
  REPIN_SPEC: "Cleared after spec update (REPIN_SPEC)",
};

interface SlipData {
  readonly attentionKey: string;
  readonly taskKey: string;
  readonly title: string | null;
  readonly status: string | null;
  readonly reasons: readonly AttentionReason[];
  readonly specKey: string | null;
  readonly rev: number | null;
  readonly artifactUri: string | null;
  readonly artifactHash: string | null;
  readonly criteria: readonly CriterionView[];
  readonly attestations: readonly AttestationView[];
  readonly dependsOn: readonly string[];
  readonly grantOverrideReasons: readonly AttentionReason[];
}

function parseSlip(data: Record<string, unknown>, fallbackKey: string): SlipData {
  const task = isRecord(data["task"]) ? data["task"] : {};
  const grant = isRecord(task["grant"]) ? task["grant"] : {};
  const dependsRaw = task["depends_on"];
  const dependsOn = Array.isArray(dependsRaw)
    ? dependsRaw.map((d) => (typeof d === "string" ? d : isRecord(d) ? (asString(d["task_key"]) ?? "") : "")).filter((d) => d !== "")
    : [];
  return {
    attentionKey: asString(data["attention_key"]) ?? fallbackKey,
    taskKey: asString(task["task_key"]) ?? asString(data["task_key"]) ?? "",
    title: asString(task["title"]) ?? asString(data["title"]),
    status: asString(data["status"]),
    reasons: parseReasons(data["reasons"]),
    specKey: asString(task["spec_key"]),
    rev: asNumber(task["rev"]),
    artifactUri: asString(task["artifact_uri"]),
    artifactHash: asString(task["artifact_hash"]),
    criteria: parseCriteria(task),
    attestations: parseAttestations(data["attestations"] ?? task["attestations"]),
    dependsOn,
    grantOverrideReasons: parseReasons(grant["override_reasons_json"] ?? grant["override_reasons"]),
  };
}

async function fetchSlip(ctx: HostContext, attentionKey: string): Promise<SlipData | null> {
  const base = projectBase(ctx);
  if (base === null) return null;
  const body = await apiGetBody(ctx, `${base}/attention/${encodeURIComponent(attentionKey)}`);
  const data = dataOf(body);
  if (data === null) return null;
  return parseSlip(data, attentionKey);
}

function detailBlock(title: string, lines: readonly string[]): HTMLDetailsElement {
  const details = h("details", "slip-detail", "");
  const summary = h("summary", "", title);
  details.append(summary);
  const well = h("div", "slip-well", "");
  for (const line of lines) well.append(h("p", "mono wrap-anywhere", line));
  details.append(well);
  return details;
}

interface DecisionSpec {
  readonly decision: string;
  readonly title: string;
  readonly consequences: string[];
  readonly extraFields?: "comment-optional" | "override-comment" | "repin";
  readonly buildRequest: (values: Record<string, unknown>) => Record<string, unknown>;
}

export async function renderAttention(ctx: HostContext, slipKey: string | null): Promise<boolean> {
  if (!isDesktopWidth()) {
    selectedKey = null;
    setSplit(false);
    if (slipKey !== null) return renderSlip(ctx, slipKey);
    el("decision-slip").hidden = true;
    return loadAndRender(ctx);
  }
  // Desktop: list master stays mounted; the slip is the detail
  // pane beside it. Auto-select the first filtered match unless
  // the user explicitly returned to the list (Back / resolved).
  suspendAuto = true;
  // F-R4-2: the desktop note is deferred until the visible slip
  // (explicit or auto-selected) has itself refreshed successfully;
  // a failed/aborted slip must not earn Live on the list alone.
  const ok = await loadAndRender(ctx, true);
  suspendAuto = false;
  if (!ok) return false;
  if (slipKey !== null) {
    autoSuppressed = false;
    const slipOk = await renderSlip(ctx, slipKey, { keepList: true });
    if (slipOk) ctx.noteDetailRefreshed();
    return slipOk;
  }
  if (autoSuppressed) {
    selectedKey = null;
    el("decision-slip").hidden = true;
    setSplit(false);
    markSelectedRows();
    ctx.noteDetailRefreshed();
    return true;
  }
  const first = filteredItems()[0];
  if (first !== undefined) {
    const slipOk = await renderSlip(ctx, first.attentionKey, { keepList: true, silent: true });
    if (!slipOk) return false;
    ctx.noteDetailRefreshed();
  } else {
    // Zero items / zero filter matches after a refresh (e.g. an SSE
    // event emptied the queue while suspendAuto suppressed the
    // in-render auto-detail): never leave a stale slip beside the
    // empty state (round-2 critical). Matches hideSlipPane/hideDetail.
    hideSlipPane();
    ctx.noteDetailRefreshed();
  }
  return true;
}

interface SlipRenderOpts {
  readonly keepList?: boolean;
  readonly silent?: boolean;
}

async function renderSlip(
  ctx: HostContext,
  attentionKey: string,
  opts: SlipRenderOpts = {},
): Promise<boolean> {
  const mySeq = ++slipSeq;
  ctx.clearLoadError();
  let slip: SlipData | null = null;
  try {
    slip = await fetchSlip(ctx, attentionKey);
  } catch (error) {
    if (guardUnauthorized(ctx, error)) return false;
    if (opts.silent) { hideSlipPane(); return false; }
    // Explicit desktop key whose item disappeared: the list was
    // just re-rendered beside the pane, so a stale slip must not
    // remain visible next to it (round-2 audit).
    if (opts.keepList) hideSlipPane();
    ctx.showLoadError("Could not load this decision. Retry.");
    return false;
  }
  if (mySeq !== slipSeq) return false;
  if (slip === null) {
    if (opts.silent) { hideSlipPane(); return false; }
    if (opts.keepList) hideSlipPane();
    ctx.showLoadError("Could not load this decision. Retry.");
    return false;
  }
  if (!opts.keepList) {
    el("rows").replaceChildren();
    keyedRows = new Map();
    if (toolbarEl !== null) toolbarEl.hidden = true;
    setSplit(false);
  } else if (toolbarEl !== null) {
    toolbarEl.hidden = false;
  }
  el("empty-state").hidden = true;
  const slipEl = el("decision-slip");
  slipEl.hidden = false;
  el("slip-title").textContent = slip.title ?? slip.taskKey;
  const firstReason = slip.reasons[0];
  el("slip-reason").textContent = firstReason ? (REASON_LABELS[firstReason.code] ?? firstReason.code) : "";
  const fields = el("slip-fields");
  fields.replaceChildren();
  const rows: readonly (readonly [string, string])[] = [
    ["Attention key", slip.attentionKey],
    ["Task key", slip.taskKey],
    ["Spec", slip.specKey ?? "—"],
    ["Revision", slip.rev !== null ? String(slip.rev) : "—"],
    ["Status", slip.status ?? "—"],
    ["Artifact URI", slip.artifactUri ?? "—"],
    ["Artifact hash", slip.artifactHash ?? "—"],
  ];
  for (const [label, value] of rows) {
    const dt = document.createElement("dt");
    dt.textContent = label;
    const dd = document.createElement("dd");
    dd.className = "mono wrap-anywhere";
    dd.textContent = value;
    fields.append(dt, dd);
  }
  // Proof well: why paused, gate rows, then closed disclosures.
  const well = el("slip-well");
  well.replaceChildren();
  const why = h("p", "why-paused", "");
  const whyText = slip.reasons
    .map((r) => r.detail ?? (REASON_LABELS[r.code] ?? r.code))
    .join(" ");
  why.append(h("strong", "", "Why paused. "), document.createTextNode(whyText || "Needs review."));
  well.append(why);
  const gateHost = h("div", "gate-rows", "");
  for (const line of gateLines(slip.criteria, slip.attestations)) {
    gateHost.append(h("p", "gate-line", line));
  }
  well.append(gateHost);
  const active = slip.attestations.filter((a) => a.voidedAt === null);
  const voided = slip.attestations.filter((a) => a.voidedAt !== null);
  well.append(detailBlock("File & fingerprint", [
    `URI: ${slip.artifactUri ?? "—"}`,
    `SHA-256: ${slip.artifactHash ?? "—"}`,
  ]));
  well.append(detailBlock(`Check results (${active.length})`, active.map(
    (a) => `${a.acKey} ${a.kind} ${a.status}${a.score !== null ? ` score ${a.score}` : ""} ${a.artifactHash ?? ""}`.trim(),
  )));
  well.append(detailBlock(`Earlier checks (${voided.length})`, voided.map(
    (a) => `${a.acKey} ${VOID_LABELS[a.voidReason ?? ""] ?? a.voidReason ?? "voided"} — original ${a.artifactHash ?? "—"}`,
  )));
  well.append(detailBlock("Requirements & dependencies", [
    ...slip.criteria.map((c) => `${c.acKey} ${c.kind} ${c.description ?? ""}`.trim()),
    ...(slip.dependsOn.length > 0 ? [`Depends on: ${slip.dependsOn.join(", ")}`] : []),
  ]));
  if (slip.grantOverrideReasons.length > 0) {
    well.append(detailBlock("Override notes", slip.grantOverrideReasons.map(
      (r) => `${r.code} — ${r.detail ?? ""}`,
    )));
  }
  well.append(detailBlock("Technical details", slip.reasons.map((r) => r.code)));

  buildDock(ctx, slip);
  selectedKey = slip.attentionKey;
  markSelectedRows();
  if (opts.keepList) setSplit(true);
  ctx.setStatus("");
  ctx.noteDetailRefreshed();
  return true;
}

function buildDock(ctx: HostContext, slip: SlipData): void {
  const dock = slipElDock();
  dock.replaceChildren();
  dock.removeAttribute("aria-hidden");
  const codes = new Set(slip.reasons.map((r) => r.code));
  const hasDrift = codes.has("SPEC_DRIFT");
  const hasAmbiguity = codes.has("AMBIGUITY_FLAGGED");
  const machineAcKeys = slip.criteria.length > 0
    ? slip.criteria.filter((c) => c.kind !== "HUMAN").map((c) => c.acKey)
    : [...new Set(slip.attestations.filter((a) => a.kind !== "HUMAN").map((a) => a.acKey))];
  const eligibility = approveEligibility({
    artifactHash: slip.artifactHash,
    hasDrift,
    hasAmbiguity,
    machineAcKeys,
    attestations: slip.attestations.filter((a) => a.voidedAt === null),
  });
  const overrideBase = overrideEligibility({
    artifactHash: slip.artifactHash,
    hasDrift,
    comment: "placeholder",
    reasons: slip.reasons,
  });

  const base = projectBase(ctx);
  const backToList = (): void => {
    // Returning from a decision (or its resolution) is an explicit
    // list-only return on desktop: do not auto-reopen a detail.
    autoSuppressed = true;
    ctx.navigate("#/attention");
  };

  const openDecision = (spec: DecisionSpec, trigger: HTMLButtonElement, extraSummary: readonly string[] = []): void => {
    void (async () => {
      // Revalidate: re-fetch current keys/pin/hash before reviewing.
      let fresh = slip;
      try {
        const fetched = await fetchSlip(ctx, slip.attentionKey);
        if (fetched !== null) fresh = fetched;
      } catch (error) {
        if (guardUnauthorized(ctx, error)) return;
        ctx.setStatus("Could not refresh the latest details. Nothing was sent.");
        return;
      }
      if (base === null) return;
      // Recompute eligibility from the freshly fetched slip, not
      // the dock snapshot: a stale Approve/override must refuse
      // here, before any dialog or request.
      const freshCodes = new Set(fresh.reasons.map((r) => r.code));
      const freshMachine = fresh.criteria.length > 0
        ? fresh.criteria.filter((c) => c.kind !== "HUMAN").map((c) => c.acKey)
        : [...new Set(fresh.attestations.filter((a) => a.kind !== "HUMAN").map((a) => a.acKey))];
      if (spec.decision === "APPROVE" && spec.extraFields !== "override-comment") {
        const elig = approveEligibility({
          artifactHash: fresh.artifactHash,
          hasDrift: freshCodes.has("SPEC_DRIFT"),
          hasAmbiguity: freshCodes.has("AMBIGUITY_FLAGGED"),
          machineAcKeys: freshMachine,
          attestations: fresh.attestations.filter((a) => a.voidedAt === null),
        });
        if (!elig.eligible) {
          ctx.setStatus(`Approval unavailable: ${elig.problems.join("; ")}. Nothing was sent.`);
          return;
        }
      }
      let sealedFresh: readonly string[] = extraSummary;
      if (spec.extraFields === "override-comment") {
        const ov = overrideEligibility({
          artifactHash: fresh.artifactHash,
          hasDrift: freshCodes.has("SPEC_DRIFT"),
          comment: "placeholder",
          reasons: fresh.reasons,
        });
        if (!ov.eligible) {
          ctx.setStatus(`Override unavailable: ${ov.problems.join("; ")}. Nothing was sent.`);
          return;
        }
        sealedFresh = fresh.reasons.map(
          (r) => `Sealed reason: ${r.code}${r.acKey ? ` ${r.acKey}` : ""} — ${r.detail ?? ""}`,
        );
      }
      const summary: string[] = [
        `${fresh.attentionKey} · ${fresh.taskKey}`,
        `Pinned spec ${fresh.specKey ?? "—"} rev ${fresh.rev !== null ? String(fresh.rev) : "—"}`,
        `Artifact hash ${fresh.artifactHash ?? "none bound"}`,
        ...sealedFresh,
        ...spec.consequences,
      ];
      openReviewDialog(ctx, {
        title: spec.title,
        entityKey: fresh.taskKey,
        summary,
        trigger,
        ...(spec.extraFields === undefined
          ? {}
          : { buildFields: (host: HTMLElement, changed: () => void) => buildDecisionFields(spec, undefined, host, changed, fresh) }),
        request: (values) => ({
          intent: `attention-${spec.decision.toLowerCase()}`,
          method: "POST",
          path: `${base}/attention/${encodeURIComponent(fresh.attentionKey)}/resolve`,
          body: { ...spec.buildRequest(values), confirm: true },
          reconcilePath: `${base}/attention/${encodeURIComponent(fresh.attentionKey)}`,
          reconcileFound: (data) => isRecord(data) && data["status"] === "RESOLVED",
          onSuccess: () => { backToList(); },
        }),
      });
    })();
  };

  const mkButton = (label: string, onClick: (btn: HTMLButtonElement) => void, disabled = false): HTMLButtonElement => {
    const btn = h("button", label === "Approve and finish" || label === "Update to latest spec" ? "primary-button" : "back-button", label);
    btn.type = "button";
    btn.disabled = disabled;
    btn.addEventListener("click", () => onClick(btn));
    return btn;
  };

  if (hasDrift) {
    const repinBtn = mkButton("Update to latest spec", (btn) => { void openRepin(ctx, slip, base, btn, backToList); });
    dock.append(repinBtn);
    dock.append(mkButton("Cancel task", (btn) => {
      openDecision({
        decision: "CANCEL", title: "Cancel task",
        consequences: ["Cancels the task and resolves this attention as CANCELED."],
        buildRequest: () => ({ decision: "CANCEL" }),
      }, btn);
    }));
    return;
  }

  const approveBtn = mkButton("Approve and finish", (btn) => {
    openDecision({
      decision: "APPROVE", title: "Approve and finish",
      consequences: ["Finishes the task and seals a HUMAN_APPROVED receipt. Requires complete fresh nonfailed machine evidence, no ambiguity and no drift."],
      buildRequest: () => ({ decision: "APPROVE" }),
    }, btn);
  }, !eligibility.eligible);
  if (!eligibility.eligible) {
    approveBtn.title = eligibility.problems.join("; ");
  }
  dock.append(approveBtn);
  const overrideBtn = mkButton("Approve with override", (btn) => {
    // Sealed lines are computed once, from the freshly re-fetched
    // slip inside openDecision — never from this dock snapshot.
    openDecision({
      decision: "APPROVE", title: "Approve with override",
      extraFields: "override-comment",
      consequences: [
        "Issues a HUMAN_OVERRIDE receipt with every reason below sealed in the grant hash.",
        "An override never waives the bound artifact hash or unresolved spec drift.",
      ],
      buildRequest: (values) => ({ decision: "APPROVE", override: true, comment: String(values["comment"] ?? "") }),
    }, btn);
  }, !overrideBase.eligible);
  dock.append(overrideBtn);
  if (!overrideBase.eligible) {
    dock.append(h("p", "dock-note", `Override unavailable: ${overrideBase.problems.join("; ")}.`));
  }
  if (!eligibility.eligible) {
    dock.append(h("p", "dock-note", `Approval unavailable: ${eligibility.problems.join("; ")}.`));
  }
  dock.append(mkButton("Ask for changes", (btn) => {
    openDecision({
      decision: "REQUEST_REVISION", title: "Ask for changes",
      consequences: ["Returns the claimed work to IN_PROGRESS and clears ambiguity."],
      buildRequest: () => ({ decision: "REQUEST_REVISION" }),
    }, btn);
  }));
  dock.append(mkButton("Reject", (btn) => {
    openDecision({
      decision: "REJECT", title: "Reject",
      consequences: ["Resolves this attention as REJECTED; the task is terminal."],
      buildRequest: () => ({ decision: "REJECT" }),
    }, btn);
  }));
  dock.append(mkButton("Cancel task", (btn) => {
    openDecision({
      decision: "CANCEL", title: "Cancel task",
      consequences: ["Resolves this attention as CANCELED; the task is terminal."],
      buildRequest: () => ({ decision: "CANCEL" }),
    }, btn);
  }));
}

function slipElDock(): HTMLElement {
  const slipEl = el("decision-slip");
  const dock = slipEl.querySelector<HTMLElement>(".slip-dock");
  if (dock === null) throw new Error("missing slip dock");
  return dock;
}

function buildDecisionFields(
  spec: DecisionSpec,
  repinData: { rev: number; acKeys: { acKey: string; label: string }[] } | undefined,
  host: HTMLElement,
  changed: () => void,
  fresh: SlipData,
): { validate: () => boolean; values: () => Record<string, unknown> } {
  void repinData;
  if (spec.extraFields === "override-comment") {
    const label = h("label", "field-label", "Comment (required for override)");
    const area = h("textarea", "field-input", "");
    area.rows = 3;
    area.addEventListener("input", () => changed());
    label.append(area);
    host.append(label);
    return {
      validate: () => overrideEligibility({
        artifactHash: fresh.artifactHash,
        hasDrift: fresh.reasons.some((r) => r.code === "SPEC_DRIFT"),
        comment: area.value, reasons: fresh.reasons,
      }).eligible,
      values: () => ({ comment: area.value }),
    };
  }
  return { validate: () => true, values: () => ({}) };
}

async function openRepin(
  ctx: HostContext,
  slip: SlipData,
  base: string | null,
  trigger: HTMLButtonElement,
  backToList: () => void,
): Promise<void> {
  if (base === null) return;
  try {
    const specKey = slip.specKey ?? "";
    const detailBody = await apiGetBody(ctx, `${base}/specs/${encodeURIComponent(specKey)}`);
    const detail = dataOf(detailBody);
    const revisions = isRecord(detail) && Array.isArray(detail["revisions"]) ? detail["revisions"] : [];
    let latestApproved: number | null = null;
    for (const entry of revisions) {
      if (!isRecord(entry)) continue;
      const state = asString(entry["state"]) ?? asString(entry["status"]);
      const rev = asNumber(entry["rev"]);
      if (state === "APPROVED" && rev !== null && (latestApproved === null || rev > latestApproved)) {
        latestApproved = rev;
      }
    }
    if (latestApproved === null) {
      ctx.setStatus("No approved revision is available to repin to.");
      return;
    }
    const revBody = await apiGetBody(
      ctx, `${base}/specs/${encodeURIComponent(specKey)}?rev=${latestApproved}`,
    );
    const revData = dataOf(revBody);
    const acOptions: { acKey: string; label: string }[] = [];
    const reqs = isRecord(revData) && Array.isArray(revData["reqs"]) ? revData["reqs"] : [];
    for (const req of reqs) {
      if (!isRecord(req) || !Array.isArray(req["criteria"])) continue;
      for (const crit of req["criteria"]) {
        if (!isRecord(crit)) continue;
        const acKey = asString(crit["ac_key"]);
        if (acKey === null) continue;
        acOptions.push({ acKey, label: `${acKey} · ${asString(crit["kind"]) ?? ""} ${asString(crit["description"]) ?? ""}` });
      }
    }
    const selected = new Set<string>();
    openReviewDialog(ctx, {
      title: "Update to latest spec",
      entityKey: slip.taskKey,
      relatedEntityKeys: specKey !== "" ? [specKey] : [],
      trigger,
      summary: [
        `${slip.attentionKey} · ${slip.taskKey}`,
        `Pinned spec ${specKey} rev ${slip.rev !== null ? String(slip.rev) : "—"}`,
        `Latest approved revision: rev ${latestApproved}`,
        `Artifact hash ${slip.artifactHash ?? "none bound"}`,
        "The task returns to DRAFT; its claim and bound artifact are cleared and its active evidence is voided.",
        "Choose the replacement acceptance criteria for the new pin.",
      ],
      buildFields: (host, changed) => {
        for (const opt of acOptions) {
          const label = h("label", "check-row", "");
          const box = h("input", "", "");
          box.type = "checkbox";
          box.addEventListener("change", () => {
            if (box.checked) selected.add(opt.acKey);
            else selected.delete(opt.acKey);
            changed();
          });
          label.append(box, document.createTextNode(opt.label));
          host.append(label);
        }
        return {
          validate: () => repinSelectionValid([...selected]),
          values: () => ({ ac_keys: acOptions.map((o) => o.acKey).filter((k) => selected.has(k)) }),
        };
      },
      request: (values) => ({
        intent: "attention-repin_spec",
        method: "POST",
        path: `${base}/attention/${encodeURIComponent(slip.attentionKey)}/resolve`,
        body: {
          decision: "REPIN_SPEC",
          to_rev: latestApproved,
          ac_keys: values["ac_keys"] ?? [],
          confirm: true,
        },
        reconcilePath: `${base}/attention/${encodeURIComponent(slip.attentionKey)}`,
        reconcileFound: (data) => isRecord(data) && data["status"] === "RESOLVED",
        onSuccess: () => { backToList(); },
      }),
    });
  } catch (error) {
    if (guardUnauthorized(ctx, error)) return;
    ctx.setStatus("Could not load the latest approved revision. Nothing was sent.");
  }
}
