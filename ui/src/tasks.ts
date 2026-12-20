// Tasks view (TASK-029; REQ-DLV-023): filters over every cursor
// page, READY multi-select retained across filter changes, partial
// dispatch reporting dispatched[]/blocked[] separately with blocked
// selections retained, detail with voided-inclusive attestations,
// and nonterminal cancel with reason + confirm.
import { gateLines } from "./attention";
import {
  apiGetBody,
  asString,
  dataOf,
  el,
  fetchAll,
  guardUnauthorized,
  h,
  isRecord,
  openReviewDialog,
  placeKeyedRow,
  projectBase,
  retainedBlockedSelection,
  type HostContext,
} from "./review";

interface TaskRow {
  readonly taskKey: string;
  readonly title: string | null;
  readonly state: string | null;
  readonly risk: string | null;
  readonly specKey: string | null;
}

interface TaskState {
  search: string;
  stateFilter: string;
  risk: string;
  specKey: string;
  selected: Set<string>;
  dispatchReport: { dispatched: string[]; blocked: { taskKey: string; reason: string }[] } | null;
  voidedFor: string | null;
}

const state: TaskState = {
  search: "", stateFilter: "", risk: "", specKey: "",
  selected: new Set(), dispatchReport: null, voidedFor: null,
};

export function resetTasks(): void {
  state.search = "";
  state.stateFilter = "";
  state.risk = "";
  state.specKey = "";
  state.selected = new Set();
  state.dispatchReport = null;
  state.voidedFor = null;
  detailSuppressed = false;
  selectedTaskKey = null;
  detailSeq += 1;
  keyedTaskList = null;
  keyedTaskRows.clear();
  activeSyncStart = undefined;
}

// Desktop master/detail (TASK-030): at >=1024px the task list stays
// beside the detail pane and the first listed task is shown
// without a click. Back/cancel is an explicit list-only return
// (suppressed, sticky until a row is picked or state resets).
let detailSuppressed = false;
let selectedTaskKey: string | null = null;
let detailSeq = 0;

// Keyed row reuse across list refreshes (TASK-034, AC-DLV-025):
// rebuilding every row DOM node on each SSE refresh put the
// receipt-to-paint budget at risk under the 4x CPU profile and
// dropped focus when a focused row was re-appended. Rows are now
// keyed by task key, updated in place, and placed by insertBefore
// at their index (placeKeyedRow, the attention list's pattern).
let keyedTaskList: HTMLElement | null = null;
const keyedTaskRows = new Map<string, HTMLLIElement>();
let activeSyncStart: (() => void) | undefined = undefined;

function isDesktopWidth(): boolean {
  return typeof window !== "undefined" &&
    window.matchMedia("(min-width: 1024px)").matches;
}

function markSelectedTaskRows(): void {
  const view = document.getElementById("tasks-view");
  if (view === null) return;
  for (const btn of view.querySelectorAll("button[data-task-key]")) {
    btn.classList.toggle(
      "is-selected",
      btn.getAttribute("data-task-key") === selectedTaskKey,
    );
  }
}

const TERMINAL = new Set(["DELIVERED", "REJECTED", "CANCELED"]);

function container(): HTMLElement {
  const host = el("view-body");
  let view = document.getElementById("tasks-view");
  if (view === null) {
    view = h("section", "view-panel", "");
    view.id = "tasks-view";
    host.replaceChildren(view);
  }
  return view;
}

function parseTaskRow(value: unknown): TaskRow | null {
  if (!isRecord(value)) return null;
  const taskKey = asString(value["task_key"]);
  if (taskKey === null) return null;
  return {
    taskKey,
    title: asString(value["title"]),
    state: asString(value["state"]) ?? asString(value["status"]),
    risk: asString(value["risk"]),
    specKey: asString(value["spec_key"]),
  };
}

async function loadTasks(ctx: HostContext): Promise<TaskRow[]> {
  const base = projectBase(ctx);
  if (base === null) return [];
  const params: string[] = [];
  const states = state.stateFilter.split(",").map((s) => s.trim()).filter((s) => s !== "");
  if (states.length === 1) params.push(`state=${encodeURIComponent(states[0] as string)}`);
  if (state.risk !== "") params.push(`risk=${encodeURIComponent(state.risk)}`);
  if (state.specKey.trim() !== "") params.push(`spec_key=${encodeURIComponent(state.specKey.trim())}`);
  const qs = params.length > 0 ? `?${params.join("&")}` : "";
  const raw = await fetchAll(ctx, `${base}/tasks${qs}`);
  const rows: TaskRow[] = [];
  for (const entry of raw) {
    const parsed = parseTaskRow(entry);
    if (parsed !== null) rows.push(parsed);
  }
  const q = state.search.trim().toLowerCase();
  return rows.filter((row) => {
    if (states.length > 1 && !states.includes(row.state ?? "")) return false;
    if (q === "") return true;
    return `${row.taskKey} ${row.title ?? ""}`.toLowerCase().includes(q);
  });
}

export async function renderTasks(ctx: HostContext, taskKey: string | null, statePreset: string | null): Promise<boolean> {
  if (statePreset !== null) state.stateFilter = statePreset;
  const desktop = isDesktopWidth();
  if (taskKey !== null && !desktop) {
    selectedTaskKey = taskKey;
    return renderTaskDetail(ctx, taskKey);
  }
  const view = container();
  // Focus preservation across the rebuild below (W2): replacing
  // the view subtree detaches the focused row control, so record
  // it now and restore it after the fresh list renders.
  const activeEl = document.activeElement as HTMLElement | null;
  let focusTaskKey: string | null = activeEl?.dataset?.["taskKey"] ?? null;
  let focusWasCheckbox = false;
  if (focusTaskKey === null && activeEl?.tagName === "INPUT") {
    const m = /Select (\S+)/.exec(activeEl.getAttribute("aria-label") ?? "");
    if (m) { focusTaskKey = m[1] ?? null; focusWasCheckbox = true; }
  }
  if (focusTaskKey !== null && !(activeEl !== null && view.contains(activeEl))) {
    focusTaskKey = null;
  }
  view.replaceChildren();
  ctx.clearLoadError();
  const rerender = (): void => { void renderTasks(ctx, null, null); };

  // Desktop master/detail hosts; on mobile/tablet the master
  // content goes straight into the view exactly as before.
  let masterHost: HTMLElement = view;
  let detailHost: HTMLElement | null = null;
  let splitEl: HTMLElement | null = null;
  if (desktop) {
    splitEl = h("div", "master-detail is-single", "");
    masterHost = h("div", "tasks-master", "");
    detailHost = h("div", "tasks-detail", "");
    detailHost.hidden = true;
    splitEl.append(masterHost, detailHost);
    view.append(splitEl);
  }
  const showDetail = async (key: string, silent: boolean): Promise<boolean> => {
    if (detailHost === null) return false;
    const myCall = detailSeq + 1;
    const ok = await renderTaskDetailInto(ctx, key, detailHost, silent);
    // A newer call owns the pane now; do not hide its result.
    if (detailSeq !== myCall) return false;
    if (ok) {
      selectedTaskKey = key;
      detailHost.hidden = false;
      splitEl?.classList.remove("is-single");
      markSelectedTaskRows();
    } else if (silent && detailHost !== null) {
      detailHost.hidden = true;
      splitEl?.classList.add("is-single");
    }
    return ok;
  };
  const hideDetail = (): void => {
    if (detailHost === null || splitEl === null) return;
    detailSeq += 1;
    selectedTaskKey = null;
    detailHost.hidden = true;
    detailHost.replaceChildren();
    splitEl.classList.add("is-single");
    markSelectedTaskRows();
  };
  const onRows = desktop
    ? (rows: TaskRow[]): void => {
        if (detailHost === null || splitEl === null) return;
        if (detailSuppressed) {
          hideDetail();
          return;
        }
        const first = rows[0];
        if (first === undefined) {
          // Zero matches: no stale detail beside "No tasks match."
          hideDetail();
          return;
        }
        if (first.taskKey === selectedTaskKey && !detailHost.hidden) return;
        void showDetail(first.taskKey, true);
      }
    : undefined;

  const filtersHost = h("div", "view-toolbar", "");
  const searchLabel = h("label", "field-label", "Search tasks");
  const search = h("input", "field-input", "");
  search.type = "search";
  search.value = state.search;
  search.addEventListener("input", () => { state.search = search.value; void refreshList(ctx, listHost, undefined, onRows); });
  searchLabel.append(search);

  const stateLabel = h("label", "field-label", "State");
  const stateSel = h("select", "field-input", "");
  for (const value of ["", "READY", "DISPATCHED", "IN_PROGRESS", "SUBMITTED", "EVALUATING", "NEEDS_ATTENTION", "DRAFT", "DELIVERED", "REJECTED", "CANCELED"]) {
    const opt = h("option", "", value === "" ? "All states" : value);
    opt.value = value;
    stateSel.append(opt);
  }
  stateSel.value = state.stateFilter.includes(",") ? "" : state.stateFilter;
  stateSel.addEventListener("change", () => { state.stateFilter = stateSel.value; void refreshList(ctx, listHost, undefined, onRows); });
  stateLabel.append(stateSel);

  const riskLabel = h("label", "field-label", "Risk");
  const riskSel = h("select", "field-input", "");
  for (const value of ["", "LOW", "MEDIUM", "HIGH"]) {
    const opt = h("option", "", value === "" ? "All risks" : value);
    opt.value = value;
    riskSel.append(opt);
  }
  riskSel.value = state.risk;
  riskSel.addEventListener("change", () => { state.risk = riskSel.value; void refreshList(ctx, listHost, undefined, onRows); });
  riskLabel.append(riskSel);

  const specLabel = h("label", "field-label", "Spec key");
  const specInput = h("input", "field-input", "");
  specInput.type = "search";
  specInput.value = state.specKey;
  specInput.addEventListener("input", () => { state.specKey = specInput.value; void refreshList(ctx, listHost, undefined, onRows); });
  specLabel.append(specInput);
  filtersHost.append(searchLabel, stateLabel, riskLabel, specLabel);

  const startBtn = h("button", "primary-button", "");
  startBtn.type = "button";
  const syncStart = (): void => {
    startBtn.textContent = `Start selected (${state.selected.size})`;
    startBtn.disabled = state.selected.size === 0;
  };
  startBtn.addEventListener("click", () => { void openDispatch(ctx, startBtn, rerender); });

  const reportHost = h("div", "dispatch-report", "");
  const listHost = h("div", "", "");
  const refreshListAndChrome = async (): Promise<void> => {
    await refreshList(ctx, listHost, syncStart);
    renderReport(reportHost);
  };
  void refreshListAndChrome;
  masterHost.append(filtersHost, startBtn, reportHost, listHost);
  const initialRows = await refreshList(ctx, listHost, syncStart);
  if (initialRows === null) {
    // Failed/aborted list load: error text is already visible and
    // this render must not note detail (C1: only successful
    // renders earn Live).
    renderReport(reportHost);
    ctx.setStatus("");
    return false;
  }
  let detailOk = true;
  if (desktop && detailHost !== null) {
    if (taskKey !== null) detailSuppressed = false;
    const wanted = taskKey ?? (detailSuppressed ? null : (initialRows[0]?.taskKey ?? null));
    if (wanted !== null) {
      detailOk = await showDetail(wanted, taskKey === null);
    } else {
      hideDetail();
    }
  }
  if (focusTaskKey !== null && document.activeElement === document.body) {
    const selector = focusWasCheckbox
      ? `input[aria-label="Select ${focusTaskKey}"]`
      : `button[data-task-key="${focusTaskKey}"]`;
    const target = view.querySelector(selector) as HTMLElement | null;
    target?.focus();
  }
  renderReport(reportHost);
  ctx.setStatus("");
  // F-R4-2: a failed/aborted visible desktop detail must not earn
  // Live (the pane did not refresh). No-detail-wanted paths keep
  // detailOk=true and succeed.
  if (!detailOk) return false;
  ctx.noteDetailRefreshed();
  return true;
}

function renderReport(host: HTMLElement): void {
  host.replaceChildren();
  const report = state.dispatchReport;
  if (report === null) return;
  host.append(h("p", "review-line", `Dispatched: ${report.dispatched.join(", ") || "none"}`));
  for (const blocked of report.blocked) {
    host.append(h("p", "review-line", `Blocked: ${blocked.taskKey} · ${blocked.reason}`));
  }
}

async function refreshList(
  ctx: HostContext,
  host: HTMLElement,
  syncStart?: () => void,
  onRows?: (rows: TaskRow[]) => void,
): Promise<TaskRow[] | null> {
  // A list reload is a new selection intent: invalidate any
  // in-flight detail call now (not when its replacement starts).
  // Every fetch aborts the previous one, so a superseded detail
  // call otherwise completes (as an abort) BEFORE its replacement
  // starts and the showDetail generation guard could never engage
  // (round-2 stale-guard test).
  detailSeq += 1;
  if (syncStart !== undefined) activeSyncStart = syncStart;
  let rows: TaskRow[];
  try {
    rows = await loadTasks(ctx);
  } catch (error) {
    if (guardUnauthorized(ctx, error)) return null;
    host.replaceChildren();
    host.append(h("p", "form-error", "Could not load tasks."));
    return null;
  }
  if (keyedTaskList === null) {
    keyedTaskList = h("ul", "view-list", "");
    keyedTaskList.setAttribute("aria-label", "Tasks");
  }
  const list = keyedTaskList;
  const seen = new Set<string>();
  rows.forEach((row, index) => {
    seen.add(row.taskKey);
    let li = keyedTaskRows.get(row.taskKey);
    if (li === undefined) {
      li = document.createElement("li");
      const wrap = h("div", "view-row-wrap", "");
      const btn = h("button", "view-row", "");
      btn.type = "button";
      btn.dataset["taskKey"] = row.taskKey;
      const captured = row.taskKey;
      btn.addEventListener("click", () => ctx.navigate(`#/tasks/${encodeURIComponent(captured)}`));
      btn.append(h("span", "row-title", ""), h("span", "row-keys mono", ""));
      wrap.append(btn);
      li.append(wrap);
      keyedTaskRows.set(row.taskKey, li);
    }
    const wrap = li.firstElementChild as HTMLElement;
    let cell = wrap.querySelector(".select-cell");
    const btn = wrap.querySelector("button.view-row") as HTMLButtonElement;
    if (row.state === "READY") {
      if (cell === null) {
        const label = h("label", "select-cell", "");
        const box = h("input", "", "");
        box.type = "checkbox";
        box.setAttribute("aria-label", `Select ${row.taskKey}`);
        box.addEventListener("change", () => {
          if (box.checked) state.selected.add(row.taskKey);
          else state.selected.delete(row.taskKey);
          if (activeSyncStart !== undefined) activeSyncStart();
        });
        label.append(box);
        wrap.prepend(label);
        cell = label;
      }
      const box = cell.querySelector("input") as HTMLInputElement;
      box.checked = state.selected.has(row.taskKey);
    } else if (cell !== null) {
      cell.remove();
    }
    btn.classList.toggle("is-selected", row.taskKey === selectedTaskKey);
    const titleEl = btn.querySelector(".row-title");
    if (titleEl !== null) titleEl.textContent = row.title ?? row.taskKey;
    const keysEl = btn.querySelector(".row-keys");
    if (keysEl !== null) keysEl.textContent = `${row.taskKey} · ${row.state ?? ""} · ${row.risk ?? ""}`;
    placeKeyedRow(list, li, index);
  });
  for (const [key, li] of keyedTaskRows) {
    if (!seen.has(key)) {
      li.remove();
      keyedTaskRows.delete(key);
    }
  }
  if (rows.length === 0) {
    const empty = h("p", "empty-copy", "No tasks match.");
    host.replaceChildren(list, empty);
  } else {
    host.replaceChildren(list);
  }
  if (onRows !== undefined) onRows(rows);
  if (syncStart !== undefined) syncStart();
  return rows;
}

async function openDispatch(ctx: HostContext, trigger: HTMLButtonElement, rerender: () => void): Promise<void> {
  const base = projectBase(ctx);
  if (base === null) return;
  const keys = [...state.selected];
  openReviewDialog(ctx, {
    title: "Start selected",
    entityKey: keys[0] ?? null,
    trigger,
    summary: [
      ...keys.map((k) => `Task ${k}`),
      "Eligible READY tasks are dispatched; blocked tasks stay selected and are reported separately.",
    ],
    request: () => ({
      intent: "task-dispatch",
      method: "POST",
      path: `${base}/tasks/dispatch`,
      body: { task_keys: keys },
      onSuccess: (data) => {
        const dispatched = isRecord(data) && Array.isArray(data["dispatched"])
          ? data["dispatched"].filter((d): d is string => typeof d === "string")
          : [];
        const blockedRaw = isRecord(data) && Array.isArray(data["blocked"]) ? data["blocked"] : [];
        const blocked = blockedRaw.map((entry) => {
          if (typeof entry === "string") return { taskKey: entry, reason: "BLOCKED" };
          if (isRecord(entry)) {
            return {
              taskKey: asString(entry["task_key"]) ?? "",
              reason: asString(entry["reason"]) ?? "BLOCKED",
            };
          }
          return { taskKey: "", reason: "BLOCKED" };
        }).filter((b) => b.taskKey !== "");
        state.dispatchReport = { dispatched, blocked };
        state.selected = new Set(retainedBlockedSelection(keys, dispatched));
        ctx.setStatus(`Dispatched ${dispatched.length}; blocked ${blocked.length}.`);
        rerender();
      },
    }),
  });
}

const VOID_LABELS: Readonly<Record<string, string>> = {
  ARTIFACT_HASH_CHANGED: "Outdated — file changed (ARTIFACT_HASH_CHANGED)",
  SUPERSEDED: "Replaced by newer check (SUPERSEDED)",
  REPIN_SPEC: "Cleared after spec update (REPIN_SPEC)",
};

async function renderTaskDetail(ctx: HostContext, taskKey: string): Promise<boolean> {
  return renderTaskDetailInto(ctx, taskKey, container(), false);
}

async function renderTaskDetailInto(
  ctx: HostContext,
  taskKey: string,
  view: HTMLElement,
  silent = false,
): Promise<boolean> {
  const mySeq = ++detailSeq;
  view.replaceChildren();
  ctx.clearLoadError();
  const base = projectBase(ctx);
  if (base === null) return false;
  let data: Record<string, unknown> | null = null;
  try {
    data = dataOf(await apiGetBody(ctx, `${base}/tasks/${encodeURIComponent(taskKey)}`));
  } catch (error) {
    if (guardUnauthorized(ctx, error)) return false;
    if (silent) return false;
    ctx.showLoadError("Could not load this task. Retry.");
    return false;
  }
  if (mySeq !== detailSeq) return false;
  if (data === null) {
    if (silent) return false;
    ctx.showLoadError("Could not load this task. Retry.");
    return false;
  }
  const taskState = asString(data["state"]) ?? "";
  view.append(h("h2", "", `${taskKey} · ${asString(data["title"]) ?? ""}`));
  const fields = h("dl", "slip-fields", "");
  const dependsRaw = data["depends_on"];
  const dependsOn = Array.isArray(dependsRaw)
    ? dependsRaw.map((d) => (typeof d === "string" ? d : isRecord(d) ? (asString(d["task_key"]) ?? "") : "")).filter((d) => d !== "")
    : [];
  const fieldRows: (readonly [string, string])[] = [
    ["State", taskState || "—"],
    ["Risk", asString(data["risk"]) ?? "—"],
    ["Pinned spec", `${asString(data["spec_key"]) ?? "—"} rev ${typeof data["rev"] === "number" ? data["rev"] : "—"}`],
    ["Artifact URI", asString(data["artifact_uri"]) ?? "—"],
    ["Artifact hash", asString(data["artifact_hash"]) ?? "—"],
    ["Depends on", dependsOn.length > 0 ? dependsOn.join(", ") : "—"],
  ];
  for (const [label, value] of fieldRows) {
    const dt = document.createElement("dt");
    dt.textContent = label;
    const dd = document.createElement("dd");
    dd.className = "mono wrap-anywhere";
    dd.textContent = value;
    fields.append(dt, dd);
  }
  view.append(fields);

  const criteriaRaw = Array.isArray(data["criteria"]) ? data["criteria"] : [];
  const criteria = criteriaRaw.filter(isRecord).map((c) => ({
    acKey: asString(c["ac_key"]) ?? "",
    kind: asString(c["kind"]) ?? "",
    description: asString(c["description"]),
  })).filter((c) => c.acKey !== "");
  const attsRaw = Array.isArray(data["attestations"]) ? data["attestations"] : [];
  const atts = attsRaw.filter(isRecord).map((a) => ({
    acKey: asString(a["ac_key"]) ?? "",
    kind: asString(a["kind"]) ?? "",
    status: asString(a["status"]) ?? "",
    voidedAt: asString(a["voided_at"]),
    voidReason: asString(a["void_reason"]),
    artifactHash: asString(a["artifact_hash"]),
    score: typeof a["score"] === "number" ? a["score"] : null,
  }));
  const gateHost = h("div", "gate-rows", "");
  for (const line of gateLines(criteria, atts)) gateHost.append(h("p", "gate-line", line));
  view.append(gateHost);

  const checkHost = h("div", "attestation-host", "");
  const renderChecks = (list: typeof atts): void => {
    checkHost.replaceChildren();
    for (const att of list) {
      const text = att.voidedAt !== null
        ? `${att.acKey} ${att.kind} ${att.status} — ${VOID_LABELS[att.voidReason ?? ""] ?? att.voidReason ?? "voided"}`
        : `${att.acKey} ${att.kind} ${att.status}`;
      checkHost.append(h("p", "mono wrap-anywhere", text));
    }
    if (list.length === 0) checkHost.append(h("p", "empty-copy", "No checks recorded."));
  };
  renderChecks(atts.filter((a) => a.voidedAt === null));
  const voidedBtn = h("button", "back-button", "Show all checks including voided");
  voidedBtn.type = "button";
  voidedBtn.addEventListener("click", () => {
    void (async () => {
      try {
        const body = await apiGetBody(ctx, `${base}/tasks/${encodeURIComponent(taskKey)}/attestations?include_voided=true`);
        const d = dataOf(body);
        const list = d !== null && Array.isArray(d["attestations"]) ? d["attestations"] : [];
        const parsed = list.filter(isRecord).map((a) => ({
          acKey: asString(a["ac_key"]) ?? "",
          kind: asString(a["kind"]) ?? "",
          status: asString(a["status"]) ?? "",
          voidedAt: asString(a["voided_at"]),
          voidReason: asString(a["void_reason"]),
          artifactHash: asString(a["artifact_hash"]),
          score: typeof a["score"] === "number" ? a["score"] : null,
        }));
        state.voidedFor = taskKey;
        renderChecks(parsed);
      } catch (error) {
        if (!guardUnauthorized(ctx, error)) ctx.setStatus("Could not load voided checks.");
      }
    })();
  });
  view.append(checkHost, voidedBtn);

  const attention = isRecord(data["attention"]) ? data["attention"] : null;
  const attentionKey = attention !== null ? asString(attention["attention_key"]) : null;
  if (attentionKey !== null) {
    const btn = h("button", "back-button", "Open attention");
    btn.type = "button";
    btn.addEventListener("click", () => ctx.navigate(`#/attention/${encodeURIComponent(attentionKey)}`));
    view.append(btn);
  }
  const grant = isRecord(data["grant"]) ? data["grant"] : null;
  const grantKey = grant !== null ? asString(grant["grant_key"]) : null;
  if (grantKey !== null) {
    const btn = h("button", "back-button", `Grant ${grantKey}`);
    btn.type = "button";
    btn.addEventListener("click", () => ctx.navigate(`#/ledger?task=${encodeURIComponent(taskKey)}`));
    view.append(btn);
  }
  if (!TERMINAL.has(taskState)) {
    const cancelBtn = h("button", "back-button", "Cancel task");
    cancelBtn.type = "button";
    cancelBtn.addEventListener("click", () => {
      let reason = "";
      openReviewDialog(ctx, {
        title: "Cancel task",
        entityKey: taskKey,
        trigger: cancelBtn,
        summary: [
          `Task ${taskKey} (${taskState})`,
          `Pinned spec ${asString(data["spec_key"]) ?? "—"} rev ${typeof data["rev"] === "number" ? data["rev"] : "—"}`,
          `Artifact hash ${asString(data["artifact_hash"]) ?? "none bound"}`,
          "Cancels this nonterminal task. This cannot be undone.",
        ],
        buildFields: (host, changed) => {
          const label = h("label", "field-label", "Reason");
          const area = h("textarea", "field-input", "");
          area.rows = 2;
          area.addEventListener("input", () => { reason = area.value; changed(); });
          label.append(area);
          host.append(label);
          return { validate: () => reason.trim() !== "", values: () => ({ reason: reason.trim() }) };
        },
        request: (values) => ({
          intent: "task-cancel",
          method: "POST",
          path: `${base}/tasks/${encodeURIComponent(taskKey)}/cancel`,
          body: { reason: String(values["reason"] ?? ""), confirm: true },
          onSuccess: () => { detailSuppressed = true; ctx.navigate("#/tasks"); },
        }),
      });
    });
    view.append(cancelBtn);
  }
  const back = h("button", "back-button", "Back to tasks");
  back.type = "button";
  back.addEventListener("click", () => { detailSuppressed = true; ctx.navigate("#/tasks"); });
  view.append(back);
  ctx.setStatus("");
  ctx.noteDetailRefreshed();
  return true;
}
