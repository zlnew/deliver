// Offline display summaries in IndexedDB (REQ-DLV-024 / AC-DLV-024).
//
// Only unauthenticated loopback sessions may persist anything at
// all: a timestamped display summary plus the last applied event
// id, keyed by origin + project ULID. Token-authenticated sessions
// are memory-only. Records never carry tokens, evidence, excerpts,
// comments or raw bodies: rows pass through sanitizeSummaryRows,
// which keeps only the display fields the shell renders offline.
export interface SummaryRow {
  readonly attentionKey: string;
  readonly taskKey: string;
  readonly title: string | null;
  readonly status: string | null;
  readonly reason: string | null;
}

export interface SnapshotRecord {
  readonly key: string;
  readonly origin: string;
  readonly projectId: string;
  readonly slug: string;
  readonly syncedAt: string;
  readonly lastEventId: string | null;
  readonly rows: readonly SummaryRow[];
}

const DB_NAME = "deliver-offline";
const STORE_NAME = "snapshots";

export function isLoopbackHostname(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return (
    host === "localhost" ||
    host === "127.0.0.1" ||
    host === "::1" ||
    host === "[::1]"
  );
}

export function snapshotsAllowed(input: {
  readonly authenticated: boolean;
  readonly hostname: string;
}): boolean {
  return !input.authenticated && isLoopbackHostname(input.hostname);
}

export function snapshotKey(origin: string, projectId: string): string {
  return `${origin}|${projectId}`;
}

function asNonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

function asStringOrNull(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

// Keep ONLY display-summary fields. Anything else on the source row
// (token, evidence, excerpts, comments, raw bodies, hashes) is
// dropped on the floor, never copied into IndexedDB.
export function sanitizeSummaryRows(raw: readonly unknown[]): SummaryRow[] {
  const rows: SummaryRow[] = [];
  for (const entry of raw) {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) continue;
    const record = entry as Record<string, unknown>;
    const attentionKey =
      asNonEmptyString(record["attentionKey"]) ?? asNonEmptyString(record["attention_key"]);
    const taskKey =
      asNonEmptyString(record["taskKey"]) ?? asNonEmptyString(record["task_key"]);
    if (attentionKey === null || taskKey === null) continue;
    rows.push({
      attentionKey,
      taskKey,
      title: asStringOrNull(record["title"]),
      status: asStringOrNull(record["status"]) ?? asStringOrNull(record["attentionStatus"]),
      reason: asStringOrNull(record["reason"]),
    });
  }
  return rows;
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: "key" });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function requestToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function toSnapshotRecord(value: unknown): SnapshotRecord | null {
  if (!isRecord(value)) return null;
  const key = asNonEmptyString(value["key"]);
  const origin = asNonEmptyString(value["origin"]);
  const projectId = asNonEmptyString(value["projectId"]);
  const slug = asNonEmptyString(value["slug"]);
  const syncedAt = asNonEmptyString(value["syncedAt"]);
  if (key === null || origin === null || projectId === null || slug === null || syncedAt === null) {
    return null;
  }
  const rawRows = value["rows"];
  return {
    key,
    origin,
    projectId,
    slug,
    syncedAt,
    lastEventId: asStringOrNull(value["lastEventId"]),
    rows: Array.isArray(rawRows) ? sanitizeSummaryRows(rawRows) : [],
  };
}

export async function saveSnapshot(record: SnapshotRecord): Promise<void> {
  const clean: SnapshotRecord = {
    key: record.key,
    origin: record.origin,
    projectId: record.projectId,
    slug: record.slug,
    syncedAt: record.syncedAt,
    lastEventId: record.lastEventId,
    rows: sanitizeSummaryRows(record.rows),
  };
  const db = await openDb();
  try {
    const tx = db.transaction(STORE_NAME, "readwrite");
    tx.objectStore(STORE_NAME).put(clean);
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

export async function loadSnapshot(
  origin: string,
  projectId: string,
): Promise<SnapshotRecord | null> {
  const db = await openDb();
  try {
    const tx = db.transaction(STORE_NAME, "readonly");
    const value = await requestToPromise(
      tx.objectStore(STORE_NAME).get(snapshotKey(origin, projectId)),
    );
    return toSnapshotRecord(value);
  } finally {
    db.close();
  }
}

export async function loadLatestSnapshot(origin: string): Promise<SnapshotRecord | null> {
  const db = await openDb();
  try {
    const tx = db.transaction(STORE_NAME, "readonly");
    const values = await requestToPromise(tx.objectStore(STORE_NAME).getAll());
    let latest: SnapshotRecord | null = null;
    for (const value of values) {
      const record = toSnapshotRecord(value);
      if (record === null || record.origin !== origin) continue;
      if (latest === null || record.syncedAt > latest.syncedAt) latest = record;
    }
    return latest;
  } finally {
    db.close();
  }
}

async function deleteByKey(key: string): Promise<void> {
  const db = await openDb();
  try {
    const tx = db.transaction(STORE_NAME, "readwrite");
    tx.objectStore(STORE_NAME).delete(key);
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

export async function clearSnapshot(origin: string, projectId: string): Promise<void> {
  await deleteByKey(snapshotKey(origin, projectId));
}

export async function clearSnapshots(origin: string): Promise<void> {
  const db = await openDb();
  try {
    const tx = db.transaction(STORE_NAME, "readwrite");
    const store = tx.objectStore(STORE_NAME);
    const keys = await requestToPromise(store.getAllKeys());
    for (const key of keys) {
      if (typeof key === "string" && key.startsWith(`${origin}|`)) {
        store.delete(key);
      }
    }
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}
