// Static server for the committed ui/dist build, mirroring the Rust
// asset contract (REST §3.11): /, manifest, sw.js revalidated-style
// bodies; hashed /assets/* and /icons/* with immutable cache headers;
// 404 for everything else (no SPA fallback). API fixtures live in the
// spec files via page.route; this helper additionally serves a
// controllable fixture SSE stream at /api/v1/events for
// offline.spec.ts (mode ok|down|invalid|unauthorized, push/drop, and
// a request log). Real-server E2E is TASK-032.
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { dirname } from "node:path";

const distDir = join(dirname(fileURLToPath(import.meta.url)), "..", "dist");
const types = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".css": "text/css; charset=utf-8",
  ".png": "image/png",
  ".webmanifest": "application/manifest+json",
  ".json": "application/json",
};

export function startDistServer() {
  const sseStreams = new Set();
  const sseRequests = [];
  const sseState = { mode: "ok" };
  // Service-worker fixture toggles (SW fetches bypass page.route):
  // serve the v2 worker script, or drop a precache icon.
  const fixture = { swVersion: "v3", missingIcon: false, apiCounter: false, apiCounterHits: 0 };
  // Shared monotonic sequence over every request this server sees
  // (kind "http"/"sse") plus requests the spec records from its
  // page.route fixtures via recordRequest (kind "api"), so tests
  // can assert cross-channel ordering (SSE vs visible-record GETs).
  let requestSeq = 0;
  const requestLog = [];
  function recordRequest(kind, detail = {}) {
    const entry = { seq: ++requestSeq, kind, ...detail };
    requestLog.push(entry);
    return entry.seq;
  }

  const sse = {
    requests: sseRequests,
    setMode(mode) {
      sseState.mode = mode;
    },
    clearRequests() {
      sseRequests.length = 0;
    },
    activeProjects() {
      return [...sseStreams].map((s) => s.project);
    },
    push(event) {
      const frame = `id: ${event.event_id}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
      for (const stream of sseStreams) {
        try {
          stream.res.write(frame);
        } catch {
          // Stream closed mid-push; its close handler cleans up.
        }
      }
    },
    drop() {
      for (const stream of [...sseStreams]) {
        clearInterval(stream.keepalive);
        try {
          stream.res.end();
        } catch {
          // Already closed.
        }
        sseStreams.delete(stream);
      }
    },
  };

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      let pathname = url.pathname;
      const seq = recordRequest("http", { method: req.method ?? "GET", path: pathname });

      if (pathname === "/api/v1/events" && req.method === "GET") {
        const project = url.searchParams.get("project") ?? "";
        recordRequest("sse", { project });
        sseRequests.push({
          seq,
          project,
          authorization: req.headers["authorization"] ?? null,
          lastEventId: req.headers["last-event-id"] ?? null,
          since: url.searchParams.get("since"),
        });
        if (sseState.mode === "invalid") {
          res.writeHead(400, { "content-type": "application/json", "cache-control": "no-store" });
          res.end(
            JSON.stringify({
              ok: false,
              error: { code: "VALIDATION_ERROR", message: "unknown cursor" },
            }),
          );
          return;
        }
        if (sseState.mode === "unauthorized") {
          res.writeHead(401, { "content-type": "application/json", "cache-control": "no-store" });
          res.end(
            JSON.stringify({
              ok: false,
              error: { code: "UNAUTHORIZED", message: "unauthorized" },
            }),
          );
          return;
        }
        if (sseState.mode === "down") {
          res.writeHead(503, { "content-type": "application/json", "cache-control": "no-store" });
          res.end(
            JSON.stringify({
              ok: false,
              error: { code: "INTERNAL_ERROR", message: "fixture down" },
            }),
          );
          return;
        }
        res.writeHead(200, {
          "content-type": "text/event-stream",
          "cache-control": "no-store",
        });
        res.flushHeaders();
        const stream = { res, project, keepalive: null };
        stream.keepalive = setInterval(() => {
          try {
            res.write(": keepalive\n\n");
          } catch {
            // Closed; cleanup happens on close.
          }
        }, 15_000);
        sseStreams.add(stream);
        req.on("close", () => {
          clearInterval(stream.keepalive);
          sseStreams.delete(stream);
        });
        return;
      }

      if (pathname === "/api/v1/projects" && req.method === "GET" && fixture.apiCounter) {
        fixture.apiCounterHits += 1;
        res.writeHead(200, {
          "content-type": "application/json",
          "cache-control": "no-store",
        });
        res.end(
          JSON.stringify({
            ok: true,
            data: {
              projects: [
                {
                  id: "01J00000000000000000000001",
                  slug: "billing",
                  name: "Payments",
                  stats: { open_attention: 0, by_state: {} },
                },
              ],
              counter: fixture.apiCounterHits,
            },
            meta: { project: null, next_cursor: null },
          }),
        );
        return;
      }

      if (pathname === "/icons/192.v2.png" && fixture.missingIcon) {
        res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
        res.end("Not Found\n");
        return;
      }
      if (pathname === "/sw.js" && fixture.swVersion === "v2") {
        const text = (await readFile(join(distDir, "sw.js"), "utf8")).replaceAll(
          "deliver-shell-v3",
          "deliver-shell-v2",
        );
        res.writeHead(200, {
          "content-type": "text/javascript",
          "cache-control": "no-cache",
        });
        res.end(text);
        return;
      }

      if (pathname === "/") pathname = "/index.html";
      const allowed =
        pathname === "/index.html" ||
        pathname === "/manifest.webmanifest" ||
        pathname === "/sw.js" ||
        pathname.startsWith("/assets/") ||
        pathname.startsWith("/icons/");
      if (!allowed || req.method !== "GET") {
        res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
        res.end("Not Found\n");
        return;
      }
      const filePath = join(distDir, normalize(pathname).replace(/^(\.\.[/\\])+/, ""));
      const bytes = await readFile(filePath);
      const immutable = pathname.startsWith("/assets/") || pathname.startsWith("/icons/");
      res.writeHead(200, {
        "content-type": types[extname(pathname)] ?? "application/octet-stream",
        "cache-control": immutable ? "public, max-age=31536000, immutable" : "no-cache",
      });
      res.end(bytes);
    } catch {
      res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
      res.end("Not Found\n");
    }
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const port = server.address().port;
      resolve({
        base: `http://127.0.0.1:${port}`,
        sse,
        requestLog,
        recordRequest,
        resetRequestLog() {
          requestLog.length = 0;
          requestSeq = 0;
          fixture.apiCounterHits = 0;
        },
        setApiCounter(enabled) {
          fixture.apiCounter = enabled;
        },
        apiCounterHits() {
          return fixture.apiCounterHits;
        },
        setSwVersion(version) {
          fixture.swVersion = version;
        },
        setMissingIcon(missing) {
          fixture.missingIcon = missing;
        },
        close: () =>
          new Promise((done) => {
            sse.drop();
            server.close(done);
          }),
      });
    });
  });
}
