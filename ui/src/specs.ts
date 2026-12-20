// Specs & References view (TASK-029; REQ-DLV-023): spec list/detail
// with revision selector, lineage diff, typed ACs and EVAL
// threshold/band, draft approval with impacted-pin review, and
// read-only reference search/excerpts. No authoring, no draft
// deletion (04 §4 Specs and references).
import {
  apiGetBody,
  asString,
  dataOf,
  el,
  fetchAll,
  guardUnauthorized,
  h,
  HttpError,
  isRecord,
  openMessageDialog,
  openReviewDialog,
  projectBase,
  type HostContext,
} from "./review";

interface ViewState {
  segment: "specs" | "refs";
  refQuery: string;
  driftedTasks: string[];
}

const state: ViewState = { segment: "specs", refQuery: "", driftedTasks: [] };

export function resetSpecs(): void {
  state.segment = "specs";
  state.refQuery = "";
  state.driftedTasks = [];
}

function container(): HTMLElement {
  const host = el("view-body");
  let view = document.getElementById("specs-view");
  if (view === null) {
    view = h("section", "view-panel", "");
    view.id = "specs-view";
    host.replaceChildren(view);
  }
  return view;
}

function segmentBar(ctx: HostContext, rerender: () => void): HTMLElement {
  const bar = h("div", "segment-bar", "");
  bar.setAttribute("role", "group");
  bar.setAttribute("aria-label", "Specs or references");
  for (const seg of ["specs", "refs"] as const) {
    const btn = h("button", state.segment === seg ? "segment is-active" : "segment", seg === "specs" ? "Specs" : "References");
    btn.type = "button";
    btn.setAttribute("aria-pressed", state.segment === seg ? "true" : "false");
    btn.addEventListener("click", () => {
      state.segment = seg;
      void ctx; // navigation stays on #/specs*; segment is view state
      rerender();
    });
    bar.append(btn);
  }
  return bar;
}

interface SpecSummary {
  readonly specKey: string;
  readonly title: string | null;
  readonly rev: number | null;
  readonly state: string | null;
}

function parseSpecSummary(value: unknown): SpecSummary | null {
  if (!isRecord(value)) return null;
  const specKey = asString(value["spec_key"]);
  if (specKey === null) return null;
  const rev = typeof value["rev"] === "number" ? value["rev"] : null;
  return {
    specKey,
    title: asString(value["title"]),
    rev,
    state: asString(value["state"]) ?? asString(value["status"]),
  };
}

async function renderSpecList(ctx: HostContext, view: HTMLElement): Promise<boolean> {
  const base = projectBase(ctx);
  if (base === null) return false;
  const list = h("ul", "view-list", "");
  list.setAttribute("aria-label", "Specs");
  try {
    const raw = await fetchAll(ctx, `${base}/specs`);
    for (const entry of raw) {
      const spec = parseSpecSummary(entry);
      if (spec === null) continue;
      const li = document.createElement("li");
      const btn = h("button", "view-row", "");
      btn.type = "button";
      btn.append(
        h("span", "row-title", `${spec.specKey} · ${spec.title ?? ""}`),
        h("span", "row-keys mono", `rev ${spec.rev ?? "—"} · ${spec.state ?? ""}`),
      );
      btn.addEventListener("click", () => ctx.navigate(`#/specs/${encodeURIComponent(spec.specKey)}`));
      li.append(btn);
      list.append(li);
    }
  } catch (error) {
    if (guardUnauthorized(ctx, error)) return false;
    ctx.showLoadError("Could not load specs. Retry.");
    return false;
  }
  if (list.children.length === 0) {
    view.append(h("p", "empty-copy", "No specs in this project."));
  }
  view.append(list);
  return true;
}

async function renderRefs(ctx: HostContext, view: HTMLElement): Promise<boolean> {
  const base = projectBase(ctx);
  if (base === null) return false;
  const label = h("label", "field-label", "Search references");
  const input = h("input", "field-input", "");
  input.type = "search";
  input.value = state.refQuery;
  label.append(input);
  const listHost = h("div", "", "");
  view.append(label, listHost);
  const load = async (): Promise<boolean> => {
    listHost.replaceChildren();
    try {
      const path = state.refQuery.trim() === ""
        ? `${base}/refs`
        : `${base}/refs?q=${encodeURIComponent(state.refQuery.trim())}`;
      const body = await apiGetBody(ctx, path);
      const data = dataOf(body);
      const refs = data !== null && Array.isArray(data["refs"]) ? data["refs"] : [];
      const list = h("ul", "view-list", "");
      list.setAttribute("aria-label", "References");
      for (const entry of refs) {
        if (!isRecord(entry)) continue;
        const refKey = asString(entry["ref_key"]);
        if (refKey === null) continue;
        const li = document.createElement("li");
        const btn = h("button", "view-row", "");
        btn.type = "button";
        btn.append(
          h("span", "row-title", `${refKey} · ${asString(entry["title"]) ?? ""}`),
          h("span", "row-keys mono", `v${asString(entry["version"]) ?? "—"} · ${asString(entry["sha256"]) ?? ""}`),
        );
        btn.addEventListener("click", () => { void openRef(ctx, base, refKey); });
        li.append(btn);
        list.append(li);
      }
      listHost.append(list);
      if (refs.length === 0) listHost.append(h("p", "empty-copy", "No references match."));
      return true;
    } catch (error) {
      if (guardUnauthorized(ctx, error)) return false;
      listHost.append(h("p", "form-error", "Could not load references."));
      return false;
    }
  };
  input.addEventListener("input", () => {
    state.refQuery = input.value;
    void load();
  });
  return await load();
}

async function openRef(ctx: HostContext, base: string, refKey: string): Promise<void> {
  try {
    const body = await apiGetBody(ctx, `${base}/refs/${encodeURIComponent(refKey)}`);
    const data = dataOf(body);
    if (data === null) return;
    const excerpt = h("pre", "excerpt mono", asString(data["text_excerpt"]) ?? "");
    const meta = h("div", "review-summary", "");
    meta.append(
      h("p", "review-line mono", `Version ${asString(data["version"]) ?? "—"}`),
      h("p", "review-line mono", `URI ${asString(data["uri"]) ?? "—"}`),
      h("p", "review-line mono", `SHA-256 ${asString(data["sha256"]) ?? "—"}`),
    );
    const details = h("details", "slip-detail", "");
    details.setAttribute("open", "");
    details.append(h("summary", "", "Excerpt (read-only)"), excerpt);
    openMessageDialog(refKey, [meta, details]);
  } catch (error) {
    if (guardUnauthorized(ctx, error)) return;
    ctx.setStatus("Could not load this reference.");
  }
}

interface ReqLine {
  readonly reqKey: string;
  readonly title: string;
  readonly contentHash: string;
  readonly badge: string;
  readonly criteriaText: string[];
  readonly refs: string[];
}

function reqsOf(data: Record<string, unknown>): Record<string, unknown>[] {
  return Array.isArray(data["reqs"]) ? data["reqs"].filter(isRecord) : [];
}

function criteriaLines(req: Record<string, unknown>): string[] {
  const lines: string[] = [];
  const criteria = Array.isArray(req["criteria"]) ? req["criteria"] : [];
  for (const entry of criteria) {
    if (!isRecord(entry)) continue;
    const acKey = asString(entry["ac_key"]) ?? "";
    const kind = asString(entry["kind"]) ?? "";
    let line = `${acKey} · ${kind} — ${asString(entry["description"]) ?? ""}`;
    const threshold = entry["threshold"];
    const band = entry["borderline_min"];
    if (typeof threshold === "number") {
      line += ` · Threshold ${threshold}`;
      if (typeof band === "number") line += ` · Band ${band}–${threshold}`;
    }
    lines.push(line.trim());
  }
  return lines;
}

function refsOf(req: Record<string, unknown>): string[] {
  const refs = Array.isArray(req["refs"]) ? req["refs"] : [];
  const out: string[] = [];
  for (const entry of refs) {
    if (typeof entry === "string") out.push(entry);
    else if (isRecord(entry)) {
      const key = asString(entry["ref_key"]);
      if (key !== null) out.push(key);
    }
  }
  return out;
}

async function renderSpecDetail(ctx: HostContext, view: HTMLElement, specKey: string, rev: number | null): Promise<boolean> {
  const base = projectBase(ctx);
  if (base === null) return false;
  let data: Record<string, unknown> | null = null;
  let prev: Record<string, unknown> | null = null;
  try {
    const path = rev === null ? `${base}/specs/${encodeURIComponent(specKey)}` : `${base}/specs/${encodeURIComponent(specKey)}?rev=${rev}`;
    data = dataOf(await apiGetBody(ctx, path));
    if (data === null) throw new Error("bad spec");
    const chosenRev = typeof data["rev"] === "number" ? data["rev"] : rev;
    if (chosenRev !== null && chosenRev !== undefined && chosenRev > 1) {
      try {
        prev = dataOf(await apiGetBody(ctx, `${base}/specs/${encodeURIComponent(specKey)}?rev=${chosenRev - 1}`));
      } catch (error) {
        // Superseded/aborted prev fetch: this render cannot note.
        if (guardUnauthorized(ctx, error)) return false;
        if (error instanceof HttpError && error.status === 404) {
          // Legitimately absent previous revision (documented
          // no-such-revision answer): success with no lineage diff.
          prev = null;
        } else {
          // Any other prev-fetch failure leaves lineage badges
          // unverifiable: never badge current rows "Original" and
          // never note (F-R4-1). Honest degraded load error instead.
          ctx.showLoadError("Could not load previous revision. Lineage unavailable. Retry.");
          return false;
        }
      }
    }
  } catch (error) {
    if (guardUnauthorized(ctx, error)) return false;
    ctx.showLoadError("Could not load this spec. Retry.");
    return false;
  }
  const specState = asString(data["state"]) ?? asString(data["status"]) ?? "";
  const chosenRev = typeof data["rev"] === "number" ? data["rev"] : (rev ?? 0);
  const heading = h("h2", "", `${specKey} · ${asString(data["title"]) ?? ""}`);
  view.append(heading);

  const revLabel = h("label", "field-label", "Revision");
  const revSel = h("select", "field-input", "");
  const revisions = Array.isArray(data["revisions"]) ? data["revisions"] : [];
  const revNumbers: number[] = [];
  for (const entry of revisions) {
    if (!isRecord(entry) || typeof entry["rev"] !== "number") continue;
    revNumbers.push(entry["rev"]);
    const opt = h("option", "", `rev ${entry["rev"]} · ${asString(entry["state"]) ?? asString(entry["status"]) ?? ""}`);
    opt.value = String(entry["rev"]);
    revSel.append(opt);
  }
  if (revNumbers.length === 0 && chosenRev > 0) {
    const opt = h("option", "", `rev ${chosenRev} · ${specState}`);
    opt.value = String(chosenRev);
    revSel.append(opt);
  }
  revSel.value = String(chosenRev);
  revSel.addEventListener("change", () => {
    ctx.navigate(`#/specs/${encodeURIComponent(specKey)}?rev=${revSel.value}`);
  });
  revLabel.append(revSel);
  view.append(revLabel);
  view.append(h("p", "row-keys mono", `State ${specState} · rev ${chosenRev}`));

  const prevByKey = new Map<string, Record<string, unknown>>();
  if (prev !== null) {
    for (const req of reqsOf(prev)) {
      const key = asString(req["req_key"]);
      if (key !== null) prevByKey.set(key, req);
    }
  }
  const currentReqs = reqsOf(data);
  const lines: ReqLine[] = [];
  const seen = new Set<string>();
  for (const req of currentReqs) {
    const reqKey = asString(req["req_key"]) ?? "";
    seen.add(reqKey);
    const prevReq = prevByKey.get(reqKey);
    let badge = "Original";
    if (prevReq !== undefined) {
      const same = (asString(req["content_hash"]) ?? "") === (asString(prevReq["content_hash"]) ?? "")
        && (asString(req["title"]) ?? "") === (asString(prevReq["title"]) ?? "");
      badge = same ? "Unchanged" : "Changed in draft";
    }
    lines.push({
      reqKey,
      title: asString(req["title"]) ?? "",
      contentHash: asString(req["content_hash"]) ?? "",
      badge,
      criteriaText: criteriaLines(req),
      refs: refsOf(req),
    });
  }
  for (const [reqKey, prevReq] of prevByKey) {
    if (seen.has(reqKey)) continue;
    lines.push({
      reqKey,
      title: asString(prevReq["title"]) ?? "",
      contentHash: asString(prevReq["content_hash"]) ?? "",
      badge: "Removed in draft",
      criteriaText: criteriaLines(prevReq),
      refs: refsOf(prevReq),
    });
  }
  for (const line of lines) {
    const panel = h("div", "view-panel inset", "");
    panel.append(
      h("h3", "", `${line.reqKey} · ${line.title}`),
      h("span", "chip", line.badge),
    );
    for (const text of line.criteriaText) panel.append(h("p", "criterion-row mono", text));
    if (line.refs.length > 0) {
      panel.append(h("p", "row-keys mono", `References: ${line.refs.join(", ")}`));
    }
    view.append(panel);
  }

  if (state.driftedTasks.length > 0) {
    view.append(h("p", "review-line", `Drifted tasks: ${state.driftedTasks.join(", ")}`));
  }

  if (specState === "DRAFT") {
    const approve = h("button", "primary-button", "Approve draft");
    approve.type = "button";
    approve.addEventListener("click", () => { void openDraftApproval(ctx, base, specKey, chosenRev, approve); });
    view.append(approve);
  }
  const back = h("button", "back-button", "Back to specs");
  back.type = "button";
  back.addEventListener("click", () => ctx.navigate("#/specs"));
  view.append(back);
  ctx.noteDetailRefreshed();
  return true;
}

async function openDraftApproval(
  ctx: HostContext,
  base: string,
  specKey: string,
  rev: number,
  trigger: HTMLButtonElement,
): Promise<void> {
  let impacted: string[] = [];
  try {
    const raw = await fetchAll(ctx, `${base}/tasks?spec_key=${encodeURIComponent(specKey)}`);
    for (const entry of raw) {
      if (!isRecord(entry)) continue;
      const tk = asString(entry["task_key"]);
      const st = asString(entry["state"]) ?? "";
      if (tk !== null && st !== "DELIVERED" && st !== "REJECTED" && st !== "CANCELED") impacted.push(tk);
    }
  } catch (error) {
    if (guardUnauthorized(ctx, error)) return;
    impacted = [];
  }
  openReviewDialog(ctx, {
    title: "Approve draft",
    entityKey: specKey,
    trigger,
    summary: [
      `${specKey} rev ${rev}`,
      ...(impacted.length > 0
        ? impacted.map((tk) => `Impacted pin: ${tk}`)
        : ["No nonterminal tasks are pinned to this spec."]),
      "Approving supersedes the previous revision; affected tasks are flagged as drifted.",
    ],
    request: () => ({
      intent: "spec-approve",
      method: "POST",
      path: `${base}/specs/${encodeURIComponent(specKey)}/revisions/${rev}/approve`,
      body: { confirm: true },
      onSuccess: (data) => {
        const drifted = isRecord(data) && Array.isArray(data["drifted_tasks"])
          ? data["drifted_tasks"].filter((d): d is string => typeof d === "string")
          : [];
        state.driftedTasks = drifted;
        ctx.setStatus(drifted.length > 0 ? `Draft approved. Drifted tasks: ${drifted.join(", ")}` : "Draft approved.");
        void ctx.refreshVisible();
      },
    }),
  });
}

export async function renderSpecs(ctx: HostContext, specKey: string | null, rev: number | null): Promise<boolean> {
  const view = container();
  view.replaceChildren();
  ctx.clearLoadError();
  const rerender = (): void => { void renderSpecs(ctx, specKey, rev); };
  view.append(segmentBar(ctx, rerender));
  let ok = false;
  if (specKey !== null) {
    state.segment = "specs";
    ok = await renderSpecDetail(ctx, view, specKey, rev);
  } else if (state.segment === "refs") {
    ok = await renderRefs(ctx, view);
  } else {
    ok = await renderSpecList(ctx, view);
  }
  ctx.setStatus("");
  if (!ok) return false;
  ctx.noteDetailRefreshed();
  return true;
}
