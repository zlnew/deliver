// Static server for the committed ui/dist build, mirroring the Rust
// asset contract (REST §3.11): /, manifest, sw.js revalidated-style
// bodies; hashed /assets/* and /icons/* with immutable cache headers;
// 404 for everything else (no SPA fallback). API fixtures live only in
// mobile.spec.ts via page.route; real-server E2E is TASK-032.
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
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      let pathname = url.pathname;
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
        close: () => new Promise((done) => server.close(done)),
      });
    });
  });
}
