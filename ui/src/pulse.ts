// Pulse view (TASK-029; REQ-DLV-023): stats tiles linking to
// filtered lists, pending action, delivery summary, export
// preview/download, and system health from /doctor.
import {
  apiGetBody,
  apiGetText,
  asNumber,
  asString,
  canSendWrite,
  dataOf,
  el,
  fetchAll,
  firstArray,
  guardUnauthorized,
  h,
  isRecord,
  projectBase,
  type HostContext,
} from "./review";

interface PulseState {
  exportText: string | null;
}

const state: PulseState = { exportText: null };

export function resetPulse(): void {
  state.exportText = null;
}

function container(): HTMLElement {
  const host = el("view-body");
  let view = document.getElementById("pulse-view");
  if (view === null) {
    view = h("section", "view-panel", "");
    view.id = "pulse-view";
    host.replaceChildren(view);
  }
  return view;
}

async function safeGet(ctx: HostContext, path: string): Promise<Record<string, unknown> | null> {
  try {
    return dataOf(await apiGetBody(ctx, path));
  } catch (error) {
    // Any failure (401/abort already handled by guardUnauthorized)
    // propagates so the caller can mark the render failed.
    void guardUnauthorized(ctx, error);
    throw error;
  }
}

export async function renderPulse(ctx: HostContext): Promise<boolean> {
  const view = container();
  view.replaceChildren();
  ctx.clearLoadError();
  const base = projectBase(ctx);
  if (base === null) return false;

  let project: Record<string, unknown> | null = null;
  let doctor: Record<string, unknown> | null = null;
  let grants: Record<string, unknown>[] = [];
  let outbox: Record<string, unknown>[] = [];
  let openAttention: { attentionKey: string; taskKey: string }[] = [];
  let drafts: { specKey: string; rev: number | null }[] = [];
  let loadFailed = false;
  try {
    // Sequential: the host abort signal supersedes the previous
    // request, so parallel reads would abort each other.
    project = await safeGet(ctx, base);
    doctor = await safeGet(ctx, "/api/v1/doctor");
  } catch (error) {
    if (guardUnauthorized(ctx, error)) return false;
    loadFailed = true;
  }
  try {
    const raw = await fetchAll(ctx, `${base}/grants`);
    grants = raw.filter(isRecord);
  } catch (error) {
    if (guardUnauthorized(ctx, error)) return false;
    loadFailed = true;
  }
  try {
    const ob = dataOf(await apiGetBody(ctx, `${base}/webhooks/outbox`));
    outbox = ob !== null ? firstArray(ob).filter(isRecord) : [];
  } catch (error) {
    if (guardUnauthorized(ctx, error)) return false;
    loadFailed = true;
  }
  try {
    const raw = await fetchAll(ctx, `${base}/attention?status=OPEN`);
    for (const entry of raw) {
      if (!isRecord(entry)) continue;
      const ak = asString(entry["attention_key"]);
      const tk = asString(entry["task_key"]);
      if (ak !== null && tk !== null) openAttention.push({ attentionKey: ak, taskKey: tk });
      if (openAttention.length >= 3) break;
    }
  } catch (error) {
    if (guardUnauthorized(ctx, error)) return false;
    loadFailed = true;
  }
  try {
    const raw = await fetchAll(ctx, `${base}/specs?status=DRAFT`);
    for (const entry of raw) {
      if (!isRecord(entry)) continue;
      const sk = asString(entry["spec_key"]);
      if (sk !== null) drafts.push({ specKey: sk, rev: asNumber(entry["rev"]) });
    }
  } catch (error) {
    if (guardUnauthorized(ctx, error)) return false;
    loadFailed = true;
  }

  const stats = project !== null && isRecord(project["stats"]) ? project["stats"] : {};
  const byState = isRecord(stats["by_state"]) ? stats["by_state"] : {};
  const countOf = (key: string): number => asNumber(byState[key]) ?? 0;
  const openCount = asNumber(stats["open_attention"]) ?? openAttention.length;
  const inProgress = countOf("DISPATCHED") + countOf("IN_PROGRESS") + countOf("SUBMITTED") + countOf("EVALUATING");

  const healthy = doctor !== null
    && (asString(doctor["quick_check"]) === "ok" || doctor["quick_check"] === true)
    && doctor["grant_chain_ok"] !== false;
  const header = h("div", "pulse-header", "");
  const exportBtn = h("button", "primary-button", "Export report");
  exportBtn.type = "button";
  exportBtn.addEventListener("click", () => { void runExportPreview(ctx, base); });
  header.append(
    h("span", "health-line", healthy ? "System health · All good" : "System health · Check doctor"),
    exportBtn,
  );
  view.append(header);
  if (state.exportText !== null) {
    view.append(h("pre", "excerpt mono", state.exportText));
    const downloadBtn = h("button", "back-button", "Download export");
    downloadBtn.type = "button";
    downloadBtn.addEventListener("click", () => {
      if (state.exportText === null) return;
      const blob = new Blob([state.exportText], { type: "text/markdown" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = "deliver-export.md";
      link.click();
      URL.revokeObjectURL(url);
      ctx.setStatus("Export ready.");
    });
    const previewHost = h("div", "", "");
    previewHost.append(downloadBtn);
    view.append(previewHost);
  }
  const previewBtn = h("button", "back-button", "Preview export");
  previewBtn.type = "button";
  previewBtn.addEventListener("click", () => { void runExportPreview(ctx, base); });
  view.append(previewBtn);

  const tiles = h("div", "tile-grid", "");
  const tile = (count: number, label: string, hash: string): HTMLButtonElement => {
    const btn = h("button", "stat-tile", "");
    btn.type = "button";
    btn.append(h("span", "tile-count mono", String(count)), h("span", "tile-label", label));
    btn.addEventListener("click", () => ctx.navigate(hash));
    return btn;
  };
  tiles.append(
    tile(openCount, "Needs review", "#/attention"),
    tile(countOf("READY"), "Ready to start", "#/tasks?state=READY"),
    tile(inProgress, "In progress", "#/tasks?state=DISPATCHED,IN_PROGRESS,SUBMITTED,EVALUATING"),
    tile(countOf("DELIVERED"), "Completed", "#/tasks?state=DELIVERED"),
  );
  view.append(tiles);

  const pending = h("section", "pulse-panel", "");
  pending.append(h("h2", "", "Pending action"));
  let waiting = 0;
  for (const draft of drafts) {
    waiting += 1;
    const row = h("button", "view-row", "");
    row.type = "button";
    row.textContent = `Review draft ${draft.specKey}${draft.rev !== null ? ` rev ${draft.rev}` : ""}`;
    row.addEventListener("click", () => {
      ctx.navigate(draft.rev !== null
        ? `#/specs/${encodeURIComponent(draft.specKey)}?rev=${draft.rev}`
        : `#/specs/${encodeURIComponent(draft.specKey)}`);
    });
    pending.append(row);
  }
  for (const item of openAttention.slice(0, 3)) {
    waiting += 1;
    const row = h("button", "view-row", "");
    row.type = "button";
    row.textContent = `${item.attentionKey} · ${item.taskKey}`;
    row.addEventListener("click", () => ctx.navigate(`#/attention/${encodeURIComponent(item.attentionKey)}`));
    pending.append(row);
  }
  if (waiting === 0) pending.append(h("p", "", "All caught up — nothing waiting"));
  const openQueue = h("button", "back-button", "Open queue");
  openQueue.type = "button";
  openQueue.addEventListener("click", () => ctx.navigate("#/attention"));
  pending.append(openQueue);
  view.append(pending);

  const summary = h("section", "pulse-panel", "");
  summary.append(h("h2", "", "Delivery summary"));
  const modeCounts: Record<string, number> = {};
  for (const grant of grants) {
    const mode = asString(grant["mode"]) ?? "";
    modeCounts[mode] = (modeCounts[mode] ?? 0) + 1;
  }
  const modeLine = [
    `Auto-approved ${modeCounts["AUTO"] ?? 0}`,
    `Approved by you ${modeCounts["HUMAN_APPROVED"] ?? 0}`,
    `Approved with override ${modeCounts["HUMAN_OVERRIDE"] ?? 0}`,
  ].join(" · ");
  summary.append(h("p", "mono", modeLine));
  const latest = grants.length > 0 ? grants[grants.length - 1] : undefined;
  if (latest !== undefined) {
    const details = h("details", "slip-detail", "");
    details.append(h("summary", "", `Latest receipt ${asString(latest["grant_key"]) ?? ""}`));
    const well = h("div", "slip-well", "");
    well.append(
      h("p", "mono wrap-anywhere", `${asString(latest["task_key"]) ?? ""} · ${asString(latest["mode"]) ?? ""}`),
      h("p", "mono wrap-anywhere", `${asString(latest["prev_hash"]) ?? "—"} → ${asString(latest["grant_hash"]) ?? "—"}`),
    );
    details.append(well);
    summary.append(details);
  }
  const failed = outbox.filter((r) => asString(r["status"]) === "DEAD").length;
  const pendingCount = outbox.filter((r) => asString(r["status"]) === "PENDING").length;
  summary.append(h("p", "", failed === 0 && pendingCount === 0
    ? "Webhooks: All sent"
    : `Webhooks: ${failed} failed · ${pendingCount} pending`));
  const ledgerLink = h("button", "back-button", "Ledger");
  ledgerLink.type = "button";
  ledgerLink.addEventListener("click", () => ctx.navigate("#/ledger?seg=webhooks"));
  summary.append(ledgerLink);
  view.append(summary);

  ctx.setStatus("");
  if (loadFailed) return false;
  ctx.noteDetailRefreshed();
  return true;
}

async function runExportPreview(ctx: HostContext, base: string): Promise<void> {
  if (!canSendWrite(ctx.syncState())) {
    ctx.setStatus("Offline — export is disabled until sync is Live.");
    return;
  }
  try {
    const result = await apiGetText(ctx, `${base}/export/markdown`);
    if (result.status === 401) {
      await ctx.onUnauthorized();
      return;
    }
    if (result.status < 200 || result.status >= 300) {
      ctx.setStatus(`Export failed (${result.status}).`);
      return;
    }
    state.exportText = result.text;
    ctx.setStatus("Export ready.");
    void ctx.refreshVisible();
  } catch {
    ctx.setStatus("Export failed. Retry.");
  }
}
