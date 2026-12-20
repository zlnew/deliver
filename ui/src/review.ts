// Shared write-review machinery for the five decision views
// (TASK-029; REQ-DLV-006/012/013/023/024). Pure policy helpers are
// exported for ui/tests/review.test.ts; the dialog/execute layer
// owns the invariants from 04 §4: revalidate online before every
// write (canWrite only), review current keys/pin/hash/consequences,
// a fresh Idempotency-Key per intent, controls disabled while in
// flight, UI updates only after server success, and dismissal of
// stale confirmations on relevant SSE events, 409 conflicts, or
// project switches. The bearer token stays in host memory: it is
// only ever placed in the Authorization header by the host context.
import {
  canWrite,
  type SyncEvent,
  type SyncState,
} from "./sync.ts";

export interface HostContext {
  slug: () => string | null;
  token: () => string;
  syncState: () => SyncState | null;
  dispatch: (event: SyncEvent) => void;
  generation: () => number;
  onUnauthorized: () => void | Promise<void>;
  nextSignal: () => AbortSignal;
  setStatus: (text: string) => void;
  showLoadError: (text: string) => void;
  clearLoadError: () => void;
  refreshVisible: () => Promise<void>;
  noteDetailRefreshed: () => void;
  navigate: (hash: string) => void;
  noteAttentionItems: (items: readonly AttentionSummary[], saveSnapshot: boolean) => void;
}

export interface AttentionReason {
  readonly code: string;
  readonly acKey: string | null;
  readonly detail: string | null;
}

export interface AttentionSummary {
  readonly attentionKey: string;
  readonly taskKey: string;
  readonly title: string | null;
  readonly status: string | null;
  readonly reasons: readonly AttentionReason[];
}

export class HttpError extends Error {
  readonly status: number;
  constructor(status: number) {
    super(`http ${status}`);
    this.status = status;
  }
}

// --- Pure policy (unit-tested) ---

export function canSendWrite(state: SyncState | null): boolean {
  return state !== null && canWrite(state) && state.pendingWrite === null;
}

export function newIdempotencyKey(): string {
  const cryptoObject = globalThis.crypto;
  if (cryptoObject !== undefined && typeof cryptoObject.randomUUID === "function") {
    return cryptoObject.randomUUID();
  }
  const bytes = new Uint8Array(16);
  cryptoObject.getRandomValues(bytes);
  let out = "";
  for (const byte of bytes) out += byte.toString(16).padStart(2, "0");
  return out;
}

export interface EvidenceItem {
  readonly acKey: string;
  readonly kind: string;
  readonly status: string;
}

export interface ApproveInput {
  readonly artifactHash: string | null;
  readonly hasDrift: boolean;
  readonly hasAmbiguity: boolean;
  readonly machineAcKeys: readonly string[];
  readonly attestations: readonly EvidenceItem[];
}

// Normal APPROVE (REST §3.10): bound artifact, no ambiguity, no
// drift, and complete fresh nonfailed machine evidence. BORDERLINE
// is nonfailed and does not block a normal approval.
export function approveEligibility(input: ApproveInput): { eligible: boolean; problems: string[] } {
  const problems: string[] = [];
  if (input.artifactHash === null || input.artifactHash === "") {
    problems.push("No bound artifact hash");
  }
  if (input.hasDrift) problems.push("Spec drift is unresolved");
  if (input.hasAmbiguity) problems.push("Ambiguity is unresolved");
  const byAc = new Map<string, EvidenceItem>();
  for (const att of input.attestations) byAc.set(att.acKey, att);
  for (const acKey of input.machineAcKeys) {
    const att = byAc.get(acKey);
    if (att === undefined) {
      problems.push(`${acKey} has no fresh check`);
    } else if (att.status === "FAIL") {
      problems.push(`${acKey} has a failed check`);
    } else if (att.status !== "PASS" && att.status !== "BORDERLINE") {
      problems.push(`${acKey} check is ${att.status}`);
    }
  }
  return { eligible: problems.length === 0, problems };
}

export interface OverrideInput {
  readonly artifactHash: string | null;
  readonly hasDrift: boolean;
  readonly comment: string;
  readonly reasons: readonly { readonly code: string }[];
}

// Explicit override (REST §3.10): APPROVE only, nonblank comment, a
// bound artifact hash, and never on unresolved drift. Every sealed
// reason is shown in the dialog; none are waived silently.
export function overrideEligibility(input: OverrideInput): { eligible: boolean; problems: string[] } {
  const problems: string[] = [];
  if (input.comment.trim() === "") problems.push("A nonblank comment is required for an override");
  if (input.artifactHash === null || input.artifactHash === "") {
    problems.push("No bound artifact hash — an override never waives the bound hash");
  }
  if (input.hasDrift) problems.push("Unresolved spec drift cannot be overridden");
  if (input.reasons.length === 0) problems.push("No sealed reasons to override");
  return { eligible: problems.length === 0, problems };
}

export function repinSelectionValid(selected: readonly string[]): boolean {
  return selected.length > 0;
}

export function retainedBlockedSelection(
  selected: readonly string[],
  dispatched: readonly string[],
): string[] {
  const gone = new Set(dispatched);
  return selected.filter((key) => !gone.has(key));
}

export function isRelevantToDialog(
  dialogEntityKey: string | null,
  eventEntityKey: string | null,
  relatedEntityKeys?: readonly string[],
): boolean {
  if (dialogEntityKey === null) return true;
  if (eventEntityKey === null) return true;
  if (dialogEntityKey === eventEntityKey) return true;
  // e.g. a REPIN dialog keyed by task also stales on spec.approved
  // for its pinned spec.
  return relatedEntityKeys !== undefined && relatedEntityKeys.includes(eventEntityKey);
}

// Follow cursor pagination to collect every page so local filtering
// also covers later pages (04 §4). Bounded by maxPages.
export async function fetchAllPages<T>(
  fetchPage: (cursor: string | null) => Promise<{ items: T[]; nextCursor: string | null }>,
  maxPages = 20,
): Promise<T[]> {
  const all: T[] = [];
  let cursor: string | null = null;
  for (let i = 0; i < maxPages; i += 1) {
    const result = await fetchPage(cursor);
    all.push(...result.items);
    if (result.nextCursor === null || result.nextCursor === "") break;
    cursor = result.nextCursor;
  }
  return all;
}

// --- DOM + API helpers ---

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className !== undefined && className !== "") node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export function el<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (node === null) throw new Error(`missing element ${id}`);
  return node as T;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function asString(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

export function asNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function dataOf(body: unknown): Record<string, unknown> | null {
  if (!isRecord(body) || body["ok"] !== true) return null;
  const data = body["data"];
  return isRecord(data) ? data : null;
}

export function nextCursorOf(body: unknown): string | null {
  if (!isRecord(body)) return null;
  const meta = body["meta"];
  if (!isRecord(meta)) return null;
  return asString(meta["next_cursor"]);
}

export function firstArray(record: Record<string, unknown>): unknown[] {
  for (const value of Object.values(record)) {
    if (Array.isArray(value)) return value;
  }
  return [];
}

export function projectBase(ctx: HostContext): string | null {
  const slug = ctx.slug();
  return slug === null ? null : `/api/v1/projects/${encodeURIComponent(slug)}`;
}

export async function apiGetBody(ctx: HostContext, path: string, signal?: AbortSignal): Promise<unknown> {
  const headers: Record<string, string> = { accept: "application/json" };
  const token = ctx.token();
  if (token !== "") headers["authorization"] = `Bearer ${token}`;
  const response = await fetch(path, { headers, signal: signal ?? ctx.nextSignal() });
  if (response.status === 401) throw new HttpError(401);
  if (!response.ok) throw new HttpError(response.status);
  return (await response.json()) as unknown;
}

export async function apiGetText(
  ctx: HostContext,
  path: string,
): Promise<{ status: number; text: string }> {
  const headers: Record<string, string> = { accept: "text/markdown" };
  const token = ctx.token();
  if (token !== "") headers["authorization"] = `Bearer ${token}`;
  const response = await fetch(path, { headers, signal: ctx.nextSignal() });
  return { status: response.status, text: await response.text() };
}

// Fetch every cursor page of a collection endpoint. The page size
// is the server cap (200, TASK-034): the design's first-50-rows
// budget then costs one request instead of a serial page chain,
// and later pages still follow cursors via fetchAllPages.
export async function fetchAll(ctx: HostContext, path: string): Promise<unknown[]> {
  const separator = path.includes("?") ? "&" : "?";
  const withLimit = path.includes("limit=") ? path : `${path}${separator}limit=200`;
  const sep2 = withLimit.includes("?") ? "&" : "?";
  return fetchAllPages(async (cursor) => {
    const url = cursor === null ? withLimit : `${withLimit}${sep2}cursor=${encodeURIComponent(cursor)}`;
    const body = await apiGetBody(ctx, url);
    const data = dataOf(body);
    return { items: data === null ? [] : firstArray(data), nextCursor: nextCursorOf(body) };
  });
}

export function guardUnauthorized(ctx: HostContext, error: unknown): boolean {
  if (error instanceof HttpError && error.status === 401) {
    void ctx.onUnauthorized();
    return true;
  }
  if (error instanceof DOMException && error.name === "AbortError") return true;
  return false;
}

// Per-render Live gate (TASK-034 rework F1): a render may satisfy
// replayDone/detailRefreshed only if IT began after authorization
// (same sync generation) and no event was buffered since ITS own
// start. A render with no captured start (null) never satisfies
// the gate. Pure decision extracted for unit tests.
export interface GateRenderSnapshot {
  readonly seqStart: number | null;
  readonly afterAuthorization: boolean;
  readonly generation: number | null;
}
export interface GateCurrentState {
  readonly status: string;
  readonly authorized: boolean;
  readonly generation: number;
}
export function gateAllowsNote(
  gate: GateRenderSnapshot,
  current: GateCurrentState,
  bufferedSeq: number,
): boolean {
  if (current.status !== "Syncing" && current.status !== "Live") return false;
  if (gate.seqStart === null) return false;
  if (gate.generation === null || gate.generation !== current.generation) return false;
  if (!gate.afterAuthorization) return false;
  if (bufferedSeq !== gate.seqStart) return false;
  return true;
}

// Refresh revalidation error decision (W4/F3): a superseded
// refresh (project switch / generation change) must never act on
// its error; aborts are ignored; only a current 401 signs out.
export type RefreshErrorAction = "ignore" | "sign-out" | "report";
export function refreshErrorAction(
  current: boolean,
  aborted: boolean,
  unauthorized: boolean,
): RefreshErrorAction {
  if (!current || aborted) return "ignore";
  if (unauthorized) return "sign-out";
  return "report";
}

// Place a keyed row at its desired index without corrupting order
// on removals/reorders (TASK-034 rework W2): insertBefore at the
// target index, never append-if-moved (appending out-of-place rows
// reverses survivors after a removal). A row already in place is
// not touched, so focus on it is never disturbed; if a focused row
// must move, focus is restored to the same descendant afterwards.
export function placeKeyedRow(list: HTMLElement, node: HTMLElement, index: number): void {
  const ref = list.children[index] ?? null;
  if (ref === node) return;
  const active = document.activeElement;
  const hadFocus = active instanceof HTMLElement && node.contains(active) ? active : null;
  list.insertBefore(node, ref);
  if (hadFocus !== null && document.activeElement !== hadFocus && document.contains(hadFocus)) {
    hadFocus.focus();
  }
}

// --- Write execution with pending-write registry ---

export interface ReviewRequest {
  readonly intent: string;
  readonly method: string;
  readonly path: string;
  readonly body: Record<string, unknown>;
  readonly reconcilePath?: string;
  readonly reconcileFound?: (data: Record<string, unknown> | null) => boolean;
  readonly onSuccess?: (data: Record<string, unknown> | null) => void | Promise<void>;
  readonly onConflict?: (details: Record<string, unknown>, code: string) => void;
}

interface PendingEntry {
  readonly key: string;
  readonly req: ReviewRequest;
}

const pendingByKey = new Map<string, PendingEntry>();

interface OpenDialog {
  readonly overlay: HTMLElement;
  readonly entityKey: string | null;
  readonly relatedEntityKeys: readonly string[];
  inFlight: boolean;
  close: () => void;
}
const openDialogs = new Set<OpenDialog>();

export function dismissAllDialogs(): void {
  for (const dialog of [...openDialogs]) dialog.close();
}

export function dismissDialogsForEvent(entityKey: string | null): number {
  let dismissed = 0;
  for (const dialog of [...openDialogs]) {
    if (!dialog.inFlight && isRelevantToDialog(dialog.entityKey, entityKey, dialog.relatedEntityKeys)) {
      dialog.close();
      dismissed += 1;
    }
  }
  return dismissed;
}

async function sendWithKey(
  ctx: HostContext,
  key: string,
  req: ReviewRequest,
  dialog: OpenDialog | null,
): Promise<boolean> {
  const generation = ctx.generation();
  const headers: Record<string, string> = {
    accept: "application/json",
    "content-type": "application/json",
    "idempotency-key": key,
  };
  const token = ctx.token();
  if (token !== "") headers["authorization"] = `Bearer ${token}`;
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 10_000);
  try {
    const init: RequestInit = { method: req.method, headers, signal: controller.signal };
    if (req.method !== "GET") init.body = JSON.stringify(req.body);
    const response = await fetch(req.path, init);
    if (response.status === 401) {
      pendingByKey.delete(key);
      ctx.dispatch({ type: "writeFailed", generation, key });
      await ctx.onUnauthorized();
      return false;
    }
    let parsed: unknown = null;
    try {
      parsed = (await response.json()) as unknown;
    } catch {
      parsed = null;
    }
    if (response.ok) {
      pendingByKey.delete(key);
      ctx.dispatch({ type: "writeSucceeded", generation, key });
      const data = dataOf(parsed);
      if (req.onSuccess !== undefined) await req.onSuccess(data);
      return true;
    }
    pendingByKey.delete(key);
    ctx.dispatch({ type: "writeFailed", generation, key });
    if (response.status === 409) {
      // Stale confirmation: dismiss and reload the latest state.
      if (dialog !== null) dialog.close();
      const record = isRecord(parsed) ? parsed : null;
      const error = record !== null && isRecord(record["error"]) ? record["error"] : null;
      const details = error !== null && isRecord(error["details"]) ? error["details"] : {};
      const code = error !== null ? (asString(error["code"]) ?? "CONFLICT") : "CONFLICT";
      if (req.onConflict !== undefined) req.onConflict(details, code);
      ctx.setStatus("Conflict — the record changed. Latest state reloaded.");
      void ctx.refreshVisible();
      return false;
    }
    ctx.setStatus(`Request failed (${response.status}).`);
    return false;
  } catch {
    // Uncertain outcome: stays pending with its original key. No
    // silent retry; the sync bar offers reconcile + explicit retry.
    ctx.dispatch({ type: "writeUncertain", generation, key });
    ctx.setStatus("Pending decision — outcome unknown.");
    return false;
  } finally {
    window.clearTimeout(timer);
  }
}

export async function executeWrite(
  ctx: HostContext,
  req: ReviewRequest,
  dialog: OpenDialog | null,
): Promise<boolean> {
  const state = ctx.syncState();
  if (!canSendWrite(state)) {
    ctx.setStatus("Offline — writes are disabled until sync is Live.");
    return false;
  }
  const generation = ctx.generation();
  const key = newIdempotencyKey();
  ctx.dispatch({
    type: "writeStarted",
    generation,
    key,
    intent: req.intent,
    at: new Date().toISOString(),
  });
  const after = ctx.syncState();
  if (after === null || after.pendingWrite === null || after.pendingWrite.key !== key) {
    return false;
  }
  pendingByKey.set(key, { key, req });
  return sendWithKey(ctx, key, req, dialog);
}

// Delegated pending retry (main.ts): resend the registered original
// request with its original key. Returns true when a registered
// entry owned the pending write (handled, whatever the outcome).
export async function resendRegistered(ctx: HostContext, key: string): Promise<boolean> {
  const entry = pendingByKey.get(key);
  if (entry === undefined) return false;
  const state = ctx.syncState();
  if (state === null || state.pendingWrite === null || state.pendingWrite.key !== key) return true;
  if (state.pendingWrite.phase !== "retryable") return true;
  if (!canWrite(state)) {
    // Offline/Syncing: never resend. The write stays pending with
    // its original key until an explicit retry from Live.
    ctx.setStatus("Offline — pending retry is disabled until sync is Live.");
    return true;
  }
  ctx.dispatch({
    type: "writeRetry",
    generation: ctx.generation(),
    key,
    at: new Date().toISOString(),
  });
  const after = ctx.syncState();
  if (after === null || after.pendingWrite === null || after.pendingWrite.phase !== "inflight") {
    return true;
  }
  await sendWithKey(ctx, key, entry.req, null);
  return true;
}

// Delegated reconcile (main.ts): GET the registered entity and
// report whether the intended effect is visible on the server.
export async function reconcileRegistered(ctx: HostContext, key: string): Promise<boolean> {
  const entry = pendingByKey.get(key);
  if (entry === undefined || entry.req.reconcilePath === undefined) return false;
  let found = false;
  let data: Record<string, unknown> | null = null;
  try {
    const body = await apiGetBody(ctx, entry.req.reconcilePath);
    data = dataOf(body);
    found = entry.req.reconcileFound !== undefined ? entry.req.reconcileFound(data) : data !== null;
  } catch (error) {
    if (guardUnauthorized(ctx, error)) return true;
    return true;
  }
  ctx.dispatch({
    type: "writeReconciled",
    generation: ctx.generation(),
    key,
    found,
  });
  if (found) {
    pendingByKey.delete(key);
    if (entry.req.onSuccess !== undefined) await entry.req.onSuccess(data);
  }
  return true;
}

// --- Confirmation dialog ---

export interface DialogFieldHandle {
  readonly validate: () => boolean;
  readonly values: () => Record<string, unknown>;
}

export interface ReviewDialogOptions {
  readonly title: string;
  readonly entityKey: string | null;
  readonly relatedEntityKeys?: readonly string[];
  readonly summary: readonly string[];
  readonly buildFields?: (host: HTMLElement, changed: () => void) => DialogFieldHandle;
  readonly request: (values: Record<string, unknown>) => ReviewRequest;
  readonly trigger?: HTMLButtonElement;
  readonly confirmLabel?: string;
}

// Focus trap/restore for modal review dialogs (TASK-034,
// AC-DLV-026): Tab cycles inside the panel, and closing returns
// focus to the invoking control when it is still mounted, enabled
// and visible. Pure DOM helpers over the live panel.
function dialogFocusables(panel: HTMLElement): HTMLElement[] {
  const found = panel.querySelectorAll<HTMLElement>(
    "button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex='-1'])",
  );
  return [...found].filter((el) => el.getClientRects().length > 0);
}

function trapDialogTab(event: KeyboardEvent, panel: HTMLElement): void {
  if (event.key !== "Tab") return;
  const items = dialogFocusables(panel);
  if (items.length === 0) {
    event.preventDefault();
    return;
  }
  const first = items[0] as HTMLElement;
  const last = items[items.length - 1] as HTMLElement;
  const active = document.activeElement as HTMLElement | null;
  if (event.shiftKey) {
    if (active === first || active === null || !panel.contains(active)) {
      event.preventDefault();
      last.focus();
    }
  } else if (active === last || active === null || !panel.contains(active)) {
    event.preventDefault();
    first.focus();
  }
}

function restoreInvokerFocus(invoker: HTMLElement | null): void {
  if (invoker === null) return;
  const button = invoker as HTMLButtonElement;
  if (!document.contains(invoker)) return;
  if (typeof button.disabled === "boolean" && button.disabled) return;
  if (invoker.getClientRects().length === 0) return;
  invoker.focus();
}

function activeInvoker(): HTMLElement | null {
  const active = document.activeElement;
  return active instanceof HTMLElement && active !== document.body ? active : null;
}

export function openReviewDialog(ctx: HostContext, opts: ReviewDialogOptions): boolean {
  const state = ctx.syncState();
  if (!canSendWrite(state)) {
    ctx.setStatus("Offline — writes are disabled until sync is Live.");
    return false;
  }
  dismissAllDialogs();
  const invoker = opts.trigger ?? activeInvoker();
  const overlay = h("div", "review-overlay");
  const panel = h("div", "review-dialog");
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-modal", "true");
  panel.setAttribute("aria-label", opts.title);
  panel.append(h("h2", "", opts.title));
  const summary = h("div", "review-summary");
  for (const line of opts.summary) summary.append(h("p", "review-line mono", line));
  panel.append(summary);
  const fieldsHost = h("div", "review-fields");
  panel.append(fieldsHost);
  const error = h("p", "form-error", "");
  error.hidden = true;
  error.setAttribute("role", "alert");
  panel.append(error);

  const confirm = h("button", "primary-button", opts.confirmLabel ?? "Confirm");
  confirm.type = "button";
  const cancel = h("button", "back-button", "Cancel");
  cancel.type = "button";
  const footer = h("div", "review-footer");
  footer.append(cancel, confirm);
  panel.append(footer);
  overlay.append(panel);
  document.body.append(overlay);

  const dialog: OpenDialog = {
    overlay,
    entityKey: opts.entityKey,
    relatedEntityKeys: opts.relatedEntityKeys ?? [],
    inFlight: false,
    close: () => {
      openDialogs.delete(dialog);
      overlay.remove();
      if (opts.trigger !== undefined) opts.trigger.disabled = false;
      restoreInvokerFocus(invoker);
    },
  };
  let fields: DialogFieldHandle | null = null;
  const refreshValidation = (): void => {
    confirm.disabled = dialog.inFlight || (fields !== null && !fields.validate());
  };
  if (opts.buildFields !== undefined) {
    fields = opts.buildFields(fieldsHost, refreshValidation);
  }
  refreshValidation();
  openDialogs.add(dialog);

  cancel.addEventListener("click", () => {
    if (!dialog.inFlight) dialog.close();
  });
  overlay.addEventListener("keydown", (event) => {
    const ev = event as KeyboardEvent;
    trapDialogTab(ev, panel);
    if (ev.key === "Escape" && !dialog.inFlight) dialog.close();
  });
  confirm.addEventListener("click", () => {
    void (async () => {
      if (dialog.inFlight) return;
      const current = ctx.syncState();
      if (!canSendWrite(current)) {
        ctx.setStatus("Offline — writes are disabled until sync is Live.");
        dialog.close();
        return;
      }
      dialog.inFlight = true;
      confirm.disabled = true;
      cancel.disabled = true;
      if (opts.trigger !== undefined) opts.trigger.disabled = true;
      const values = fields === null ? {} : fields.values();
      const req = opts.request(values);
      const ok = await executeWrite(ctx, req, dialog);
      dialog.inFlight = false;
      cancel.disabled = false;
      if (opts.trigger !== undefined && openDialogs.has(dialog) === false) opts.trigger.disabled = false;
      if (ok) {
        dialog.close();
        return;
      }
      const after = ctx.syncState();
      const pending = after?.pendingWrite ?? null;
      if (pending !== null && pending.key !== "" && pending.phase === "uncertain") {
        // Uncertain: the pending sync-bar entry owns the outcome.
        dialog.close();
        return;
      }
      if (openDialogs.has(dialog)) {
        error.textContent = "The server did not accept this request. Review the latest details and try again.";
        error.hidden = false;
        refreshValidation();
      }
    })();
  });
  cancel.focus();
  return true;
}

// Read-only message dialog (reference excerpts): no write, no
// confirmation button.
export function openMessageDialog(title: string, body: Node[]): void {
  dismissAllDialogs();
  const invoker = activeInvoker();
  const overlay = h("div", "review-overlay");
  const panel = h("div", "review-dialog");
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-modal", "true");
  panel.setAttribute("aria-label", title);
  panel.append(h("h2", "", title));
  for (const node of body) panel.append(node);
  const closeBtn = h("button", "primary-button", "Close");
  closeBtn.type = "button";
  const footer = h("div", "review-footer");
  footer.append(closeBtn);
  panel.append(footer);
  overlay.append(panel);
  document.body.append(overlay);
  const dialog: OpenDialog = {
    overlay,
    entityKey: null,
    relatedEntityKeys: [],
    inFlight: false,
    close: () => {
      openDialogs.delete(dialog);
      overlay.remove();
      restoreInvokerFocus(invoker);
    },
  };
  openDialogs.add(dialog);
  closeBtn.addEventListener("click", () => dialog.close());
  overlay.addEventListener("keydown", (event) => {
    const ev = event as KeyboardEvent;
    trapDialogTab(ev, panel);
    if (ev.key === "Escape") dialog.close();
  });
  closeBtn.focus();
}

export function resetReviewState(): void {
  dismissAllDialogs();
  pendingByKey.clear();
}
