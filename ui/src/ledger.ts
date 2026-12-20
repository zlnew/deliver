// Ledger view (TASK-029; REQ-DLV-023): grants with receipt-chain
// verification, audit events with expandable JSON, and webhook
// controls (flush with optional retry_dead, delete with confirm).
// The webhook secret itself is never displayed — only secret_ref.
import {
  apiGetBody,
  asString,
  dataOf,
  el,
  fetchAll,
  firstArray,
  guardUnauthorized,
  h,
  isRecord,
  openReviewDialog,
  projectBase,
  type HostContext,
} from "./review";

type Segment = "grants" | "events" | "webhooks";

interface LedgerState {
  segment: Segment;
  grantTaskFilter: string;
  eventSearch: string;
  eventType: string;
  outboxStatus: string;
  expandedEventId: string | null;
  verifyResult: string | null;
  flushResult: string | null;
}

const state: LedgerState = {
  segment: "grants", grantTaskFilter: "", eventSearch: "", eventType: "",
  outboxStatus: "", expandedEventId: null, verifyResult: null, flushResult: null,
};

export function resetLedger(): void {
  state.segment = "grants";
  state.grantTaskFilter = "";
  state.eventSearch = "";
  state.eventType = "";
  state.outboxStatus = "";
  state.expandedEventId = null;
  state.verifyResult = null;
  state.flushResult = null;
}

function container(): HTMLElement {
  const host = el("view-body");
  let view = document.getElementById("ledger-view");
  if (view === null) {
    view = h("section", "view-panel", "");
    view.id = "ledger-view";
    host.replaceChildren(view);
  }
  return view;
}

const MODE_LABELS: Readonly<Record<string, string>> = {
  AUTO: "Auto-approved",
  HUMAN_APPROVED: "Approved by you",
  HUMAN_OVERRIDE: "Approved with override",
};

const EVENT_LABELS: Readonly<Record<string, string>> = {
  "attention.opened": "Review requested",
  "attention.updated": "Review updated",
  "attention.resolved": "Decision recorded",
  "grant.issued": "Receipt issued",
  "task.delivered": "Task completed",
  "task.dispatched": "Task started",
  "task.canceled": "Task canceled",
  "task.rejected": "Task rejected",
  "attestation.voided": "Check cleared",
  "spec.approved": "Spec approved",
  "spec.drift_detected": "Spec changed for a task",
  "webhook.removed": "Webhook turned off",
  "webhook.flushed": "Webhook deliveries sent",
};

function segmentBar(rerender: () => void): HTMLElement {
  const bar = h("div", "segment-bar", "");
  bar.setAttribute("role", "group");
  bar.setAttribute("aria-label", "Ledger sections");
  const entries: readonly (readonly [Segment, string])[] = [
    ["grants", "Grants"],
    ["events", "Audit Events"],
    ["webhooks", "Webhooks"],
  ];
  for (const [seg, label] of entries) {
    const btn = h("button", state.segment === seg ? "segment is-active" : "segment", label);
    btn.type = "button";
    btn.setAttribute("aria-pressed", state.segment === seg ? "true" : "false");
    btn.addEventListener("click", () => {
      state.segment = seg;
      rerender();
    });
    bar.append(btn);
  }
  return bar;
}

async function renderGrants(ctx: HostContext, view: HTMLElement): Promise<boolean> {
  const base = projectBase(ctx);
  if (base === null) return false;
  const controls = h("div", "view-toolbar", "");
  const filterLabel = h("label", "field-label", "Filter by task");
  const filter = h("input", "field-input", "");
  filter.type = "search";
  filter.value = state.grantTaskFilter;
  filterLabel.append(filter);
  const verifyBtn = h("button", "primary-button", "Verify receipt chain");
  verifyBtn.type = "button";
  verifyBtn.addEventListener("click", () => {
    openReviewDialog(ctx, {
      title: "Verify receipt chain",
      entityKey: null,
      trigger: verifyBtn,
      summary: [
        "Verify the receipt chain for this project.",
        "Read-only check over sealed grant hashes; no records are written.",
      ],
      request: () => ({
        intent: "verify-chain",
        method: "POST",
        path: `${base}/grants/verify`,
        body: {},
        onSuccess: (data) => {
          const verified = isRecord(data) && typeof data["verified"] === "number" ? data["verified"] : 0;
          state.verifyResult = `Receipt chain verified ${verified}.`;
          ctx.setStatus(state.verifyResult);
          void ctx.refreshVisible();
        },
        onConflict: (details) => {
          const broken = asString(details["grant_key"]) ?? "unknown";
          state.verifyResult = `Receipt chain broken at ${broken}.`;
          ctx.setStatus(state.verifyResult);
        },
      }),
    });
  });
  filter.addEventListener("input", () => {
    state.grantTaskFilter = filter.value;
  });
  filter.addEventListener("change", () => {
    void ctx.refreshVisible();
  });
  controls.append(filterLabel, verifyBtn);
  view.append(controls);
  if (state.verifyResult !== null) view.append(h("p", "review-line", state.verifyResult));

  const listHost = h("div", "", "");
  view.append(listHost);
  try {
    const qs = state.grantTaskFilter.trim() === "" ? "" : `?task_key=${encodeURIComponent(state.grantTaskFilter.trim())}`;
    const raw = await fetchAll(ctx, `${base}/grants${qs}`);
    const list = h("ul", "view-list", "");
    list.setAttribute("aria-label", "Grants");
    for (const entry of raw) {
      if (!isRecord(entry)) continue;
      const grantKey = asString(entry["grant_key"]);
      if (grantKey === null) continue;
      const mode = asString(entry["mode"]) ?? "";
      const li = document.createElement("li");
      const card = h("article", "grant-card", "");
      card.append(
        h("p", "row-title", `${grantKey} · ${asString(entry["task_key"]) ?? ""}`),
        h("span", "chip", MODE_LABELS[mode] ?? mode),
      );
      const title = asString(entry["title"]);
      if (title !== null) card.append(h("p", "", title));
      const details = h("details", "slip-detail", "");
      details.append(h("summary", "", "Receipt details"));
      const well = h("div", "slip-well", "");
      const overrideRaw = entry["override_reasons_json"] ?? entry["override_reasons"];
      const checks: string[] = [];
      if (Array.isArray(entry["checks"])) {
        for (const c of entry["checks"]) if (typeof c === "string") checks.push(c);
      } else if (Array.isArray(entry["attestation_ids"])) {
        for (const c of entry["attestation_ids"]) if (typeof c === "string") checks.push(c);
      }
      const lines: string[] = [
        `Spec & file: ${asString(entry["spec_key"]) ?? "—"} rev ${typeof entry["rev"] === "number" ? entry["rev"] : "—"} · ${asString(entry["artifact_uri"]) ?? "—"}`,
        `Artifact hash: ${asString(entry["artifact_hash"]) ?? "—"}`,
        `Checks used: ${checks.join(", ") || "—"}`,
        `Previous receipt → This receipt: ${asString(entry["prev_hash"]) ?? "—"} → ${asString(entry["grant_hash"]) ?? "—"}`,
      ];
      if (Array.isArray(overrideRaw) && overrideRaw.length > 0) {
        lines.push("Overridden checks saved permanently:");
        for (const reason of overrideRaw) {
          if (!isRecord(reason)) continue;
          lines.push(`${asString(reason["code"]) ?? ""} — ${asString(reason["detail"]) ?? ""}`);
        }
      } else if (typeof overrideRaw === "string" && overrideRaw !== "") {
        lines.push(`Overridden checks saved permanently: ${overrideRaw}`);
      }
      for (const line of lines) well.append(h("p", "mono wrap-anywhere", line));
      details.append(well);
      card.append(details);
      li.append(card);
      list.append(li);
    }
    listHost.append(list);
    if (raw.length === 0) listHost.append(h("p", "empty-copy", "No grants match."));
  } catch (error) {
    if (guardUnauthorized(ctx, error)) return false;
    listHost.append(h("p", "form-error", "Could not load grants."));
    return false;
  }
  return true;
}

async function renderEvents(ctx: HostContext, view: HTMLElement): Promise<boolean> {
  const base = projectBase(ctx);
  if (base === null) return false;
  const controls = h("div", "view-toolbar", "");
  const searchLabel = h("label", "field-label", "Search events");
  const search = h("input", "field-input", "");
  search.type = "search";
  search.value = state.eventSearch;
  searchLabel.append(search);
  const typeLabel = h("label", "field-label", "Event type");
  const typeSel = h("select", "field-input", "");
  const allOpt = h("option", "", "All events");
  allOpt.value = "";
  typeSel.append(allOpt);
  controls.append(searchLabel, typeLabel);
  const listHost = h("div", "", "");
  view.append(controls, listHost);

  let events: Record<string, unknown>[] = [];
  try {
    const raw = await fetchAll(ctx, `${base}/events`);
    events = raw.filter(isRecord);
  } catch (error) {
    if (guardUnauthorized(ctx, error)) return false;
    listHost.append(h("p", "form-error", "Could not load events."));
    return false;
  }
  const types = [...new Set(events.map((e) => asString(e["type"]) ?? "").filter((t) => t !== ""))];
  for (const type of types) {
    const opt = h("option", "", EVENT_LABELS[type] ?? type);
    opt.value = type;
    typeSel.append(opt);
  }
  typeSel.value = state.eventType;
  typeLabel.append(typeSel);
  const render = (): void => {
    listHost.replaceChildren();
    const q = state.eventSearch.trim().toLowerCase();
    const filtered = events.filter((event) => {
      if (state.eventType !== "" && (asString(event["type"]) ?? "") !== state.eventType) return false;
      if (q === "") return true;
      return JSON.stringify(event).toLowerCase().includes(q);
    });
    const list = h("ul", "view-list", "");
    list.setAttribute("aria-label", "Audit events");
    for (const event of filtered) {
      const eventId = asString(event["event_id"]) ?? "";
      const type = asString(event["type"]) ?? "";
      const li = document.createElement("li");
      const btn = h("button", "view-row", "");
      btn.type = "button";
      btn.setAttribute("aria-expanded", state.expandedEventId === eventId ? "true" : "false");
      btn.append(h(
        "span", "row-title",
        `${EVENT_LABELS[type] ?? type} · ${asString(event["entity_key"]) ?? ""} · ${asString(event["actor"]) ?? ""}/${asString(event["source"]) ?? ""} · ${localTime(event)} · ${eventId}`,
      ));
      btn.addEventListener("click", () => {
        state.expandedEventId = state.expandedEventId === eventId ? null : eventId;
        render();
      });
      li.append(btn);
      if (state.expandedEventId === eventId) {
        const pre = h("pre", "excerpt mono", JSON.stringify(event, null, 2));
        li.append(pre);
      }
      list.append(li);
    }
    listHost.append(list);
    if (filtered.length === 0) listHost.append(h("p", "empty-copy", "No events match."));
  };
  search.addEventListener("input", () => { state.eventSearch = search.value; render(); });
  typeSel.addEventListener("change", () => { state.eventType = typeSel.value; render(); });
  render();
  return true;
}

function localTime(event: Record<string, unknown>): string {
  const raw = asString(event["created_at"]) ?? "";
  if (raw === "") return "";
  const date = new Date(raw);
  return Number.isNaN(date.getTime()) ? raw : date.toLocaleString();
}

async function renderWebhooks(ctx: HostContext, view: HTMLElement): Promise<boolean> {
  const base = projectBase(ctx);
  if (base === null) return false;
  let webhooks: Record<string, unknown>[] = [];
  let outbox: Record<string, unknown>[] = [];
  try {
    const whBody = dataOf(await apiGetBody(ctx, `${base}/webhooks`));
    webhooks = whBody !== null ? firstArray(whBody).filter(isRecord) : [];
    const obBody = dataOf(await apiGetBody(ctx, `${base}/webhooks/outbox`));
    outbox = obBody !== null ? firstArray(obBody).filter(isRecord) : [];
  } catch (error) {
    if (guardUnauthorized(ctx, error)) return false;
    view.append(h("p", "form-error", "Could not load webhooks."));
    return false;
  }
  const counts: Record<string, number> = { PENDING: 0, DELIVERING: 0, SENT: 0, DEAD: 0 };
  for (const row of outbox) {
    const status = asString(row["status"]) ?? "";
    if (status in counts) counts[status] = (counts[status] ?? 0) + 1;
  }
  if (state.flushResult !== null) view.append(h("p", "review-line", state.flushResult));
  for (const wh of webhooks) {
    const whKey = asString(wh["wh_key"]) ?? "";
    const enabled = wh["enabled"] !== false && (asString(wh["state"]) ?? "ON") !== "OFF";
    const panel = h("div", "view-panel inset", "");
    panel.append(
      h("p", "row-title mono", asString(wh["url"]) ?? whKey),
      h("span", "chip", enabled ? "On" : "Off"),
      h("p", "row-keys mono", `Events: ${Array.isArray(wh["events"]) ? wh["events"].join(", ") : ""}`),
      h("p", "row-keys mono", `Secret reference: ${asString(wh["secret_ref"]) ?? "—"}`),
    );
    const strip = h("div", "count-strip", "");
    for (const [label, status] of [["Waiting", "PENDING"], ["Sending", "DELIVERING"], ["Delivered", "SENT"], ["Failed", "DEAD"]] as const) {
      const cell = h("div", "count-cell", "");
      cell.append(h("span", "count-num mono", String(counts[status] ?? 0)), h("span", "count-label", label));
      strip.append(cell);
    }
    panel.append(strip);

    const details = h("details", "slip-detail", "");
    details.append(h("summary", "", "Delivery details"));
    const statusLabel = h("label", "field-label", "Delivery status");
    const statusSel = h("select", "field-input", "");
    for (const value of ["", "PENDING", "DELIVERING", "SENT", "DEAD"]) {
      const opt = h("option", "", value === "" ? "All deliveries" : value);
      opt.value = value;
      statusSel.append(opt);
    }
    statusSel.value = state.outboxStatus;
    statusLabel.append(statusSel);
    const rowsHost = h("div", "", "");
    const renderRows = (rows: Record<string, unknown>[]): void => {
      rowsHost.replaceChildren();
      for (const row of rows) {
        rowsHost.append(h("p", "mono wrap-anywhere",
          `${asString(row["outbox_id"]) ?? ""} · ${asString(row["event_type"]) ?? ""} · ${asString(row["status"]) ?? ""}`));
      }
      if (rows.length === 0) rowsHost.append(h("p", "empty-copy", "No deliveries in this state."));
    };
    renderRows(state.outboxStatus === "" ? outbox : outbox.filter((r) => asString(r["status"]) === state.outboxStatus));
    statusSel.addEventListener("change", () => {
      state.outboxStatus = statusSel.value;
      void (async () => {
        try {
          const path = state.outboxStatus === "" ? `${base}/webhooks/outbox` : `${base}/webhooks/outbox?status=${encodeURIComponent(state.outboxStatus)}`;
          const body = dataOf(await apiGetBody(ctx, path));
          renderRows(body !== null ? firstArray(body).filter(isRecord) : []);
        } catch (error) {
          if (!guardUnauthorized(ctx, error)) rowsHost.replaceChildren();
        }
      })();
    });
    details.append(statusLabel, rowsHost);
    panel.append(details);

    const actions = h("div", "review-footer", "");
    const sendBtn = h("button", "primary-button", "Send pending");
    sendBtn.type = "button";
    sendBtn.disabled = !enabled;
    sendBtn.addEventListener("click", () => {
      openReviewDialog(ctx, {
        title: "Send pending",
        entityKey: whKey,
        trigger: sendBtn,
        summary: [`Webhook ${whKey}`, `Waiting deliveries: ${counts["PENDING"] ?? 0}.`, "Claims due pending deliveries now."],
        request: () => ({
          intent: "webhook-flush",
          method: "POST",
          path: `${base}/webhooks/flush`,
          body: {},
          onSuccess: (data) => {
            const queued = isRecord(data) && typeof data["queued"] === "number" ? data["queued"] : 0;
            state.flushResult = `Flush queued ${queued}.`;
            ctx.setStatus(state.flushResult);
            void ctx.refreshVisible();
          },
        }),
      });
    });
    const retryBtn = h("button", "back-button", "Retry failed");
    retryBtn.type = "button";
    retryBtn.disabled = !enabled;
    retryBtn.addEventListener("click", () => {
      openReviewDialog(ctx, {
        title: "Retry failed",
        entityKey: whKey,
        trigger: retryBtn,
        summary: [`Webhook ${whKey}`, `Failed deliveries: ${counts["DEAD"] ?? 0}.`, "Resets dead deliveries and retries them."],
        request: () => ({
          intent: "webhook-flush-retry",
          method: "POST",
          path: `${base}/webhooks/flush`,
          body: { retry_dead: true },
          onSuccess: (data) => {
            const queued = isRecord(data) && typeof data["queued"] === "number" ? data["queued"] : 0;
            state.flushResult = `Flush queued ${queued}.`;
            ctx.setStatus(state.flushResult);
            void ctx.refreshVisible();
          },
        }),
      });
    });
    const deleteBtn = h("button", "back-button", "Turn off webhook");
    deleteBtn.type = "button";
    deleteBtn.disabled = !enabled;
    deleteBtn.addEventListener("click", () => {
      openReviewDialog(ctx, {
        title: "Turn off webhook",
        entityKey: whKey,
        trigger: deleteBtn,
        summary: [
          `Webhook ${whKey} (${asString(wh["url"]) ?? ""})`,
          "Disables future claims and marks pending deliveries DEAD.",
        ],
        request: () => ({
          intent: "webhook-delete",
          method: "DELETE",
          path: `${base}/webhooks/${encodeURIComponent(whKey)}`,
          body: { confirm: true },
          onSuccess: () => {
            ctx.setStatus("Webhook turned off.");
            void ctx.refreshVisible();
          },
        }),
      });
    });
    actions.append(sendBtn, retryBtn, deleteBtn);
    panel.append(actions);
    view.append(panel);
  }
  if (webhooks.length === 0) view.append(h("p", "empty-copy", "No webhooks registered."));
  return true;
}

export async function renderLedger(ctx: HostContext, segmentPreset: string | null, taskPreset: string | null): Promise<boolean> {
  if (segmentPreset === "grants" || segmentPreset === "events" || segmentPreset === "webhooks") {
    state.segment = segmentPreset;
  }
  if (taskPreset !== null) state.grantTaskFilter = taskPreset;
  const view = container();
  view.replaceChildren();
  ctx.clearLoadError();
  const rerender = (): void => { void renderLedger(ctx, null, null); };
  view.append(segmentBar(rerender));
  let ok = false;
  if (state.segment === "grants") ok = await renderGrants(ctx, view);
  else if (state.segment === "events") ok = await renderEvents(ctx, view);
  else ok = await renderWebhooks(ctx, view);
  ctx.setStatus("");
  if (!ok) return false;
  ctx.noteDetailRefreshed();
  return true;
}
