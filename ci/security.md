# Security and pure-attestation audit (TASK-033)

> **After the UI cut-over.** This audit read the old web UI, which is in the
> tag `ui-vanilla-final`. UI files named below with "old" are paths in that
> tag. The Rust parts still apply. For the UI that ships now:
>
> - Stored text is rendered as text by Svelte: `ui/src` has no `{@html}`,
>   `innerHTML`, `eval` or `Function`.
> - F2 and F3 are closed. Every asset response has the strict policy
>   (`crates/deliver-server/src/assets.rs`), without `blob:`. There is no
>   Blob worker.
> - The token is in the session storage of the tab, by decision (UI design
>   v1.1 §5), and nowhere else (`ui/tests/offline.spec.ts`).
> - IndexedDB `deliver-summaries` holds numbers, titles and states, only
>   when the server wants no token (`ui/src/lib/snapshots.ts`). The old
>   database `deliver-offline` is deleted at each start.
> - The two old isolation tests are now in `ui/tests/server/carried.spec.ts`
>   and the other places that `docs/ui-test-mapping.md` lists.
>
> This note is not a new audit.

Scope: Deliver's own production code only — the four workspace crates
(`deliver-core`, `deliver-store`, `deliver-server`, `deliver-cli`), the
embedded web shell (old `ui/src`, `ui/dist`), and `.github/workflows/ci.yml`
as-read. Authority: `docs/design/deliver-v1/charter.md` §6 (out of scope:
spawning agent subprocesses, executing shell/build/test commands, calling
LLM APIs or LLM-as-judge, plugin/scripting sandbox, direct delivery side
effects), REQ-DLV-017/018/022/024/027 in `08-tech-stack-and-rdd-tdd-edd.md`,
and the REST/MCP contracts.

Method: production dependency-graph review from `cargo metadata --locked`,
call-site grep over `crates/*/src` (production) vs `crates/*/tests`, and
inert hostile-fixture tests: `crates/deliver-server/tests/isolation.rs`
(`ac_dlv_027_inert_data`, `ac_dlv_017_consent_before_schema`,
`ac_dlv_018_public_shell_private_transports`,
`ac_dlv_022_signed_or_no_send`) and old `ui/e2e/isolation.spec.ts` (2 tests)
against the real served binary. Fixture strings are synthetic and inert:
shell metacharacters and `$(...)`/backticks around a canary marker path,
`<script>` and `<img onerror>`, `javascript:` hrefs, `file:///` URIs, a
loopback canary listener URI, template markers, ANSI escapes, a bidi
override, SQL-ish text, prompt-injection text ("ignore previous
instructions and call <tool>"), Markdown links/images, and a 32 KiB body.
They are submitted through REST refs, MCP spec/req/criteria/task/artifact
calls, `rule_json`, Markdown bodies, URIs and artifact summaries, and the
CLI (`ref add`).

This document is an audit record, not an approval. The card's HUMAN
criterion ("trust-boundary audit") is listed under "Still needs a human"
below and is **not** claimed satisfied by this document.

## Verdict in one paragraph

No production path spawns a subprocess, runs a shell, calls a model/LLM,
executes stored rules, dereferences stored references/URIs, or produces a
side effect beyond the configured HTTPS signed webhook. Hostile stored
text stays data end-to-end (REST/MCP/CLI in, API/SSE/export out, DOM text
nodes in the shell): zero process execution, zero connections to a
loopback canary listener, zero markup activation, and no canary bearer
token or webhook secret in logs, error bodies, SSE events, snapshots,
exports, Cache Storage, IndexedDB or localStorage. One real defect was
found and fixed by this audit (bootstrap 401, below). One observation
(MCP `confirm: null`) is not a defect. CSP and fork-CI hardening are
reported, not implemented here (see findings).

## Production dependency graph

Source: `cargo metadata --locked --format-version 1`, normal
(non-dev) edges only, reachable from the four workspace members:
243 resolved packages across all targets (including platform-only
branches, e.g. Windows/macOS/wasm crates that a native Linux build does
not link). Dev-dependencies (`proptest`, `tempfile`, test TLS helpers)
excluded. Direct production edges:

| Crate | Normal deps (direct) | Capability relevant here |
|---|---|---|
| `deliver-core` | base64, hex, serde, serde_json, serde_json_canonicalizer, sha2, thiserror, time | Pure domain/policy; hashing and canonical bytes only |
| `deliver-store` | deliver-core, rusqlite, serde_json, thiserror, time, ulid | SQLite persistence; SQL is parameterised, stored text is bound as values |
| `deliver-server` | axum, deliver-core, deliver-store, futures-util, hex, hmac, include_dir, reqwest, rmcp, serde, serde_json, sha2, subtle, thiserror, time, tokio, tokio-stream, tower, tower-http, tracing, tracing-subscriber | HTTP server, MCP transport, webhook sender, constant-time compare (`subtle`) |
| `deliver-cli` | anyhow, axum, clap, deliver-core, deliver-server, deliver-store, serde_json, tokio, tracing-subscriber | CLI/MCP stdio+HTTP entrypoints, clap argument building |

Transitive graph grouped by capability (normal edges): HTTP
(axum/hyper/http/http-body-util/httparse/tower/tower-http/matchit/mime),
HTTP client (reqwest/hyper-util/hyper-rustls/tokio-rustls/rustls/
rustls-webpki/webpki-root-certs/rustls-platform-verifier/openssl-probe —
rustls only, no native-tls/openssl crate), MCP (rmcp/sse-stream),
crypto (hmac/sha2/digest/block-buffer/crypto-common/hex/subtle/zeroize;
`aws-lc-rs` is the rustls provider (`cargo tree -i aws-lc-rs`: rustls ->
reqwest/hyper-rustls/tokio-rustls, plus this crate's dev-dependency for
test certificates). `ring` 0.17 appears in the resolved all-target graph
only behind reqwest's optional HTTP/3 stack (`reqwest -> quinn ->
quinn-proto -> ring`, per `cargo metadata`); it is not enabled by the
workspace's reqwest features (`default-features = false`, features
`rustls`+`json`) and is not compiled into the native binaries), storage
(rusqlite/libsqlite3-sys), time/id (time/jiff/ulid), parsing
(serde/serde_json/url/idna/unicode-*), runtime (tokio/mio/signal-hook),
logging (tracing/tracing-subscriber/log), CLI (clap/anyhow/anstream).

Capability absences (searched by crate name over the resolved graph):

- **Subprocess/shell**: no `std::process::Command` use (see call sites);
  no process-spawn crate in the graph.
- **Model/LLM client**: no LLM/AI SDK crate (no provider client of any
  kind); the only network client is `reqwest`, used at exactly the two
  classified sites below.
- **Script/rule engine**: no scripting, Wasm-runtime, or expression-eval
  crate linked natively (`wasm-bindgen`/`js-sys`/`web-sys` appear only in
  the resolved graph as the wasm branch of `getrandom`/`time` and are not
  compiled for the native targets). Stored `rule_json` is opaque JSON:
  it is stored and returned verbatim (asserted in
  `ac_dlv_027_inert_data`) and is never interpreted by production code;
  the only evaluator is the fixed policy in `deliver-core`
  (`policy::evaluate`, score-band classification — no input-driven code
  execution).
- **Reference/URI dereference**: no crate fetches stored URIs (below).
- **Side effects**: the only outbound production send is the signed
  webhook (`webhooks.rs`); the only other `reqwest` client is the MCP
  HTTP proxy to the configured daemon base (`client.rs`), and the CLI's
  raw `TcpStream` is its SSE subscription to that same configured daemon
  (`ledger.rs`, refuses `https` authorities, 5 s connect timeout, bearer
  sent as a header only after a header-safety check).

## Call-site evidence

Grep over `crates/*/src` (production). Test-only hits are classified
separately and never ship in the binary.

| Pattern | Production hits | Classification |
|---|---|---|
| `std::process::Command`, `tokio::process` | 0. `std::process` appears only as `ExitCode` in `deliver-cli/src/main.rs` | Allowed (exit status only) |
| `Command::new` | `clap::Command::new(...)` builders throughout `deliver-cli/src/{args,intent,ledger,work}.rs` | Allowed: argument-builder DSL, not process spawning |
| `reqwest::Client::builder` | `deliver-server/src/client.rs` (daemon proxy: `no_proxy`, redirect `Policy::none()`, retry never) and `deliver-server/src/webhooks.rs` (`build_webhook_client`: rustls, `https_only`, redirect none, retry never, timeout) | Allowed: configured daemon / configured webhook only |
| `Url::parse` | `deliver-server/src/client.rs` parses the **configured** daemon base URL (`config.base_url`); `deliver-server/src/webhooks.rs` parses the **configured webhook** URL at send time; `deliver-server/src/mcp/mod.rs` + `mcp/tools.rs` parse the constant `http://localhost/` as a query-building scratch value | Allowed: these are operator-configured endpoints, never stored content. Stored refs/URIs/rule text are never parsed as URLs and never fetched (the webhook URL is additionally https-only with no query/fragment/userinfo at send, and validated at registration) |
| `TcpStream` | `deliver-cli/src/ledger.rs` SSE session to the configured daemon; `tokio::net::TcpListener` bind in `deliver-cli/src/main.rs` (server listener) | Allowed: configured daemon / own listener |
| `UdpSocket`, `std::net::UdpStream` | 0 | — |
| `eval`, `new Function`, `document.write`, `innerHTML`, `insertAdjacentHTML` (UI) | 0 in `crates/*/src` and `ui/src`. Rust `eval` hits are the fixed policy names `evaluate`/`classify_eval` in `deliver-core/src/policy.rs` | Allowed |
| `subtle::ConstantTimeEq` | `deliver-server/src/auth.rs` bearer check (`ct_eq` on the supplied token bytes) | Allowed, required |
| `.redirect(Policy::none())` | `client.rs`, `webhooks.rs` | Allowed, required (redirects never followed) |
| `secret_ref` / `env:` resolution | `deliver-server/src/webhooks.rs`: name extracted from stored `secret_ref=env:VAR`, resolved via `secret_lookup` (default `std::env::var`) **at send time only**; missing/empty secret aborts the send. `deliver-store/src/outbox.rs` validates the `env:VAR` shape at registration and stores only the name | Allowed, required |
| `tracing::` logging | The `wire.rs` access event (method, matched route *template* — never raw path/query — status, latency) is INFO-level, and `deliver serve` initialises tracing at **WARN** (`deliver-cli/src/main.rs`), so the access event is filtered out at runtime in the served binary; `webhooks.rs` warns only "webhook drain/poll unavailable" with no URL, body or secret | Allowed: no credential/body logging by construction; the INFO access event would still be template-only if the level were raised |

Test-only hits (not shipped): `std::process::Command` and
`tokio::process` occur only under `crates/*/tests` (test harnesses spawn
the binary under test; old `ui/e2e` spawns the real `deliver` binary). Test
HTTP clients (`reqwest` in `crates/*/tests`, `fetch` in old `ui/e2e`) are
test oracles. Old `ui/e2e/isolation.spec.ts` additionally spawns the binary
with canary env vars and asserts the canary values never appear in its
logs.

Shell (old `ui/src`): all rendered user/stored text goes through
`textContent` (`h()` in old `ui/src/review.ts`, `pre.excerpt` in
old `ui/src/specs.ts`); there is no `innerHTML` sink. No `eval`/`Function`.
`localStorage`/`sessionStorage` are unused; the token is memory-only.
IndexedDB (old `ui/src/snapshots.ts`) stores display summaries only — never
token, evidence, excerpts, comments or raw bodies — and Cache Storage
holds only the public shell allowlist.

## Trust boundaries

| Boundary | Enforcement | Evidence |
|---|---|---|
| Bind | Non-loopback bind without a token is refused at config construction (`ServerConfig::new`); default bind is loopback | `auth.rs`; `ac_dlv_018` asserts `0.0.0.0` without token errors |
| Host | Single `Host` header must equal the bind authority, a configured authority, or loopback name with the bind port; forwarding headers are never trusted | `auth.rs` `accepts_host`; foreign Host ⇒ 403 in `ac_dlv_018` |
| Origin | Single `Origin`, when present, must equal `{scheme}://{host}` (`https` for non-loopback/configured authorities, else `http`) | `auth.rs` `guard`; foreign Origin ⇒ 403 |
| Bearer | Checked in the same guard for every `/api/v1…` and `/mcp…` path **before** routing/replay, except the exact public health probe below. Comparison is constant-time (`subtle::ConstantTimeEq::ct_eq`); duplicates/non-UTF8 rejected; tokens never accepted from URL/query | `auth.rs`; wrong-token replay gets 401 with no `x-idempotent-replay` in `ac_dlv_018` |
| CORS | No CORS middleware; responses carry no `Access-Control-Allow-Origin` (asserted on every public route in `ac_dlv_018`) | `assets.rs`, `ac_dlv_018` |
| Idempotency / cursors | Idempotency-key shape validated in the boundary layer; malformed or cross-query pagination cursors fail 400 `VALIDATION_ERROR`; valid pages seek exclusively by ascending ID | `auth.rs` `validate_key`; `ac_dlv_018` cursor cases |
| Redirects | Both `reqwest` clients use `redirect::Policy::none()` and retry-never; a 307 webhook response is a failure, never followed | `client.rs`, `webhooks.rs`; `ac_dlv_022` (redirect target sees zero connections) |
| Webhook secret | `secret_ref = env:VAR` (validated shape, stored as a name), resolved at send time only; missing/empty ⇒ no send, never unsigned. Signature is `HMAC-SHA256("{ts}.{body}")` hex, headers `X-Deliver-Signature/-Delivery/-Timestamp`; body is the exact event bytes; URL must be https with no query/fragment/userinfo (`webhooks.rs` `send`, store `destination()` at registration) | `ac_dlv_022` |
| MCP transport | HTTP MCP mounts behind the same guard (`mcp/http.rs` layers `auth::guard`); `Authorization` is stripped before the SDK sees the request; allowed hosts/origins disabled in the SDK config so the Deliver guard is the only boundary | `ac_dlv_018` `/mcp` cases |
| Logs/errors/events | Access log uses route templates only; error envelopes are fixed-shape; transport errors that could embed URLs are suppressed in the webhook path (status only); SSE and exports carry stored content as JSON/text values, never as HTML | `wire.rs`, `webhooks.rs`; `clean()` assertions in both isolation suites |
| Caches/IndexedDB/snapshots | API responses `Cache-Control: no-store`; shell precache is an exact public allowlist; token mode is memory-only and saves no snapshot; 401 clears snapshots (§ bootstrap-401 finding); offline sessions never write | `assets.rs` `api_headers`; old `ui/src/snapshots.ts`, `ui/sw.js`; e2e hostile test storage/cache assertions |

### Route auth decisions (every non-`/api` route, DEBT-164)

The guard runs on **all** routes (Host/Origin always enforced); the
bearer check then applies per path class:

| Route class | Decision | Test |
|---|---|---|
| `/`, `/manifest.webmanifest`, `/sw.js`, `/icons/{192,512}.v2.png`, `/assets/{file}` (exact manifest only) | Public shell: no bearer (contains no private data; precache allowlist only). Unknown/asset-miss paths ⇒ plain 404, no SPA fallback | `ac_dlv_018` (200 without bearer, 403 foreign Host/Origin, no CORS header); `assets` test `ac_dlv_025_allowlist` |
| `GET /api/v1/health` with **no query** | Public liveness probe (exact match); any query or extra shape ⇒ bearer required (401 without) | `ac_dlv_018` |
| `/mcp`, `/mcp/…` | Bearer required (plus Host/Origin); SDK host/origin checks disabled | `ac_dlv_018` |
| All other `/api/v1…` (incl. events SSE, doctor) | Bearer required | `ac_dlv_018`; suites throughout |

## Coverage map

| AC | Proof | What was asserted |
|---|---|---|
| AC-DLV-027 inert data | `isolation::ac_dlv_027_inert_data`; `isolation.spec.ts` hostile test | Every field gets a **shell-valid** fixture variant (each line is a complete `sh -c` program) carrying its **own marker file**: REST ref `text_excerpt`, MCP spec Markdown, req title+body, criteria `rule_json` (`command`+`prompt`), task `target_uri`, artifact URI+summary, and CLI `ref add` text. No marker is created and the PATH-shim invocation log stays empty: a shell sink executing any field via `sh -c` is caught by **that field's marker file or the PATH-shim invocation log** (with `touch` shimmed, no marker appears — the shim records the invocation instead; either signal names the sink); `/proc/self/task` children are empty (Linux). Loopback canary listener sees zero connections. Round-trips asserted exactly where carried: REST/MCP return the variants byte-identical (ref excerpt, spec content, req title/body, `rule_json`, task artifact/target URIs); `GET …/events` and the SSE stream carry artifact summary+URI as JSON string values (asserted structurally); the Markdown export renders req body, serialised `rule_json` and artifact URI raw (asserted; spec content, artifact summary and `target_uri` are not part of the export and are not claimed). Rendered UI surfaces assert text-node-only display with no activation (`window.fired` unset, no `javascript:`/img nodes, no navigation, no outside/non-GET requests, trap log empty): reference excerpt `<pre>`, spec-detail req title `<h3>` + criteria description row, Pulse export `<pre>`, and the attention slip artifact-URI line. Canary bearer + env-resolved webhook secret are searched (`clean()`) in every HTTP response body **and headers** received by `ac_dlv_017`/`ac_dlv_018`/`ac_dlv_027` (success and error classes, including the authenticated MCP-over-HTTP `CONFIRM_REQUIRED`/`VALIDATION_ERROR` exchanges in `ac_dlv_018`; in-process `Mapping::call` envelopes in `ac_dlv_017` carry no bearer/HTTP headers and are searched as values), SSE frames, export, server logs, Cache Storage, IndexedDB and localStorage; the prompt-injection text is not persisted to disk in token mode |
| AC-DLV-017 consent | `ac_dlv_017_consent_before_schema` | `spec_approve`/`req_remove`/`attention_resolve`: absent, `null` and `false` confirm ⇒ `CONFIRM_REQUIRED` before schema validation even with malformed other fields; non-null wrong types (`"true"`, `1`, `[]`, `{}`) ⇒ `VALIDATION_ERROR`; spec/req/attention state and event log byte-identical afterwards (see Observation on `null`) |
| AC-DLV-018 HTTP boundary | `ac_dlv_018_public_shell_private_transports` | Bind/token rule, Host/Origin 403s, public-shell decisions above, `/mcp` 401/403 matrix, health-query 401, bearer-before-replay (denied replay carries no replay header), cursor validation (malformed and cross-query ⇒ 400), ascending-ID paging; authenticated 400 (malformed JSON, oversize >1 MiB StrictJson limit), 404, 409 and 401-with-canary-token error bodies **and headers** are canary-searched (in `ac_dlv_017`/`ac_dlv_027` likewise MCP `CONFIRM_REQUIRED`/`VALIDATION_ERROR` envelopes and the 409 claim-before-dispatch body) |
| AC-DLV-022 signed delivery | `ac_dlv_022_signed_or_no_send` | No-env-secret ⇒ zero connections, failure recorded; same delivery id across attempts; signature recomputed independently as HMAC-SHA256 over `{timestamp}.{exact body}`; 307 redirect fails and the redirect target sees zero connections; secret/bearer absent from payload and headers other than the signature itself. In `ac_dlv_027` the secret is live via `secret_ref=env:ISO_HOOK_SECRET` (HMAC recomputed from the env value; searches then run over payload/events/export/subsequent responses), and in the e2e hostile test the server runs **with webhooks enabled** and outbox `attempts` are polled advancing under canary search — note `attempts` increments at claim, before secret resolution or any connection, so the e2e proves only that draining engages with the secret configured; env resolution + HMAC + receiver hit are proven by the Rust `ac_dlv_027` leg above |
| AC-DLV-024 offline safety | e2e boot-401 test; e2e hostile test (offline half) | Token mode: authenticated offline shows "No offline copy saved yet", writes/verify/export disabled, zero non-GET requests, stored hostile text absent from the body. Bootstrap 401 clears a previously saved public snapshot before cold-offline (§ finding) |

Mutation self-checks (scratch copy, each killed — re-run for this
revision against the hardened proofs): execute stored fields via
`sh -c` on the MCP path (spec content / req body / artifact summary),
the REST refs path, and the CLI `ref add` path (each fixture is a valid
standalone shell program with its own marker, and the PATH shim catches
PATH-resolved sinks); echo the `Authorization` header into StrictJson
400 `error.details` (killed by the authenticated error-body canary
searches); leak the webhook secret into the logging path after env
resolution (killed by log canary searches); follow webhook redirects;
send with an empty/missing secret; skip the `/mcp` bearer check in the
guard; treat absent MCP `confirm` as consent; dereference a stored ref
URI on ref creation; render the excerpt via `innerHTML`; remove the
bootstrap-401 snapshot clear (pre-fix HEAD fails the e2e `boot 401`
test).

## Findings

| # | Severity | Where | Finding | Recommendation |
|---|---|---|---|---|
| F1 | **Fixed by this audit** (was: private-data retention) | old `ui/src/main.ts` `bootstrap()` | With a stored unauthenticated IndexedDB snapshot, a bootstrap probe returning 401 left private summaries in place, contrary to `04-web-ui-mockups.md` ("401 clears private data"; clear "when authentication becomes required"). The probe's `unauthorized` branch returned without clearing | Fixed minimally: the branch now calls the existing `handleUnauthorized()` (stops sync, clears token and snapshots via `clearSnapshots(origin)`, shows the signed-out form), reusing the routine every other 401 path already used. Offline/read behaviour is untouched (the `offline` branch still shows cold-offline). Regression: e2e `boot 401 removes previously public summaries…` fails on pre-fix HEAD (snapshot record survives) and passes with the fix. Dist + `assets.rs` pins regenerated; budgets hold |
| F2 | Low (defence in depth) | `crates/deliver-server/src/assets.rs` (shell responses) | The served shell sends **no `Content-Security-Policy`** (verified against the real binary: only content-type, cache-control, etag). Current code renders stored text as text nodes and has no HTML sinks, so this is not an exploitable hole today; CSP would be a safety net if a future change adds a sink | Adopt a strict policy for shell responses, e.g. `default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; worker-src …; object-src 'none'; base-uri 'none'; frame-ancestors 'none'`. The worker question below decides `worker-src`. Recommendation only — no production change in this task |
| F3 | Medium-low (forward risk) | old `ui/src/main.ts` worker transport (DEBT-166) | The SSE/auth probe runs in a **Blob-URL worker** (`URL.createObjectURL(new Blob([WORKER_SOURCE]))`) to keep expected 401s/stream drops off the page console. A strict `worker-src 'self'` would **break** this worker (blob: workers are not `'self'`), so F2's policy needs `worker-src 'self' blob:` while the blob worker exists — workable (only same-origin app code can create blobs under a strict `script-src`), but weaker than a file worker | Prefer a **hashed worker file** served like the other assets (`worker-src 'self'`, worker bytes covered by the same budget/allowlist machinery), falling back to the existing page-fetch path if workers are unavailable. Dropping the worker entirely is the smaller change but reintroduces console noise the worker was added to avoid. Decision for the human/owner; not changed here |
| F4 | Low (CI supply chain) | `.github/workflows/ci.yml` | Original mutable action refs (see historical "Fork CI" below) | Pinning closed by TASK-037: checkout and setup-node use full commit SHAs; checkout credentials are not persisted. Runner authorization and protected settings remain external. Fingerprint, gate and grader run from the trusted base, but PRs supply the workflow YAML: required review of `.github/workflows/**`, `ci/**` and `evals/grading.mjs` depends on owner-configured CODEOWNERS and branch protection |
| F5 | Info | MCP `confirm: null` | See Observation below. Not a defect | Design pack should state the rule |

No other product bugs were found. No design contradiction was found other
than F1 (implementation lagging the design's 401 rule, now fixed) and the
design's silence on `confirm: null` (Observation).

### Observation: MCP `confirm: null` (not a defect)

The MCP contract requires absent/`false` confirm ⇒ `CONFIRM_REQUIRED`
and wrong-typed confirm ⇒ `VALIDATION_ERROR`, but is silent on JSON
`null`. The implementation treats `null` as absent (`mcp/tools.rs`
consent gate: `None | Null | Bool(false)` ⇒ `CONFIRM_REQUIRED`; comment
cites parity with REST `ConfirmBody`, whose `Option<bool>` deserialises
`null` to `None` and `unwrap_or(false)` ⇒ confirm-required). Consent is
therefore never granted by `null` on either transport
(`ac_dlv_017_consent_before_schema` asserts this). Ruled an observation,
not a defect: production code and `tests/mcp.rs` are unchanged.
Recommendation: the design pack (or contract erratum) state "`null` is
absent" explicitly so the parity is contractual, not incidental.

### Fork CI: no privileged secrets (report only; TASK-037 owns CI)

`.github/workflows/ci.yml` as read:

- **Triggers**: `pull_request` and `push` to `main`. **Not**
  `pull_request_target`, so fork PR code never runs with base-repo
  privileges or secrets.
- **Permissions**: top-level `permissions: contents: read` applies to
  every job; no job widens it. (Residual note: `actions/checkout`
  defaults to persisting its read-only credential in local git config;
  with read-only permissions and no secrets in env that is low risk, but
  TASK-037 may set `persist-credentials: false` for tidiness.)
- **Secrets**: no `secrets.*` reference anywhere in the workflow; the
  only `${{ }}` expressions are `github.ref` (concurrency key) and the
  matrix rust version. `cargo audit` runs `cargo install --locked
  cargo-audit` from crates.io (lockfile-pinned, but a network fetch of
  build tooling — standard for this job's purpose). The `ui` job uses
  `npm ci --ignore-scripts`. The `history-scan` job reads full history
  read-only and never echoes matches.
- **Pinning**: actions are referenced by mutable major tags
  (`actions/checkout@v4`, `actions/setup-node@v4`); the file's own header
  already flags that TASK-037 must pin to full commit SHAs. Toolchannel
  installs via `rustup` are version-pinned.
- **Conclusion**: a fork PR gets a read-only token, no secrets, and no
  privileged trigger. The mutable-tag pinning is the one hardening item,
  tracked by TASK-037. No workflow file was edited by this audit.

## Release workflow (TASK-038, staged only)

No settings or approvals are implied. Before enabling, owners must protect
main (including required CI), require CODEOWNERS review of
`.github/workflows/**` and `ci/**`, restrict immutable release tags to
the operator, and configure the `release` environment for protected tags
with required independent reviewers. On tag push the workflow YAML comes
from the tagged commit; trusted main scripts cannot enforce those settings.

Fresh native package runners inspect but **never execute** the binaries.
They freeze bytes, digests and native reports in immutable artifacts.
Separate smoke runners check the downloaded copy against that package's
digest before executing it, then check served routes and budgets. A malicious
binary can tamper with its smoke runner and forge its own behavioral result.
That result is data, not integrity proof. It cannot change the packaging
runner's outputs, the trusted scripts on other runners or their byte-derived
linkage, scan, UI or provenance verdicts. Smoke fetches its unique package
by name. Seal lists the run's artifacts via the read-only Actions API, not
matrix outputs. It requires one unexpired package and one smoke artifact
per target, downloads by listed ID into separate directories and accepts only
a bounded smoke log bound to the binary digest. On tag push preflight pins
the approved run's sealed artifact ID and archive digest; validation checks
a fresh listing against that pin. Local tests use synthetic inventories,
not a live Actions rehearsal.

Seal, validation and the protected writer independently check exact Git
manifest and asset bytes in every binary, host paths/canaries, ELF linkage
and native headers. For macOS and
Windows they reparse digest-bound native tool reports, not the import tables
themselves. Byte presence alone does not prove serving behavior. Run ID and
start time come from Actions, and the pinned compiler version is checked
with `rustc -V`; neither the timestamp nor compiler is inferred from bytes.

Owner-controlled repository variables: pin Noble `MUSL_VERSION` and supply
`RELEASE_APPROVAL` JSON separately from candidate files. Fields: `kind`
(stage or promote), reviewed `sha`, `tag`, all five `targets`, successful
main CI `gateRun` (decimal string), and `runId`, `manifestSha256`,
`notesSha256` (null for stage; for promotion the approved dispatch ID
as a string and lowercase SHA-256 of exact manifest bytes and reviewed
full generated draft body including warning, respectively). Never put
secrets in variables. Independently review private artifacts and logs
before changing visibility. Missing evidence or reports older than seven
days block. Only read-only jobs access other runs; the protected writer
rehashes an immutable handoff of just the approved assets before writing
and before publishing. A mismatch leaves any draft for human recovery;
never replace an existing version.

## Still needs a human

Nothing in this document is, or claims to be, human approval. The card's
HUMAN criterion expects a human trust-boundary audit sign-off by the repository owner;
this audit is the evidence pack for that decision, not the decision.
Items specifically reserved for a human/owner decision:

1. **HUMAN trust-boundary audit sign-off** (card criterion) — review
   this file plus the two isolation suites and accept or reject.
2. **F2/F3 CSP + worker decision** — closed at the UI cut-over: strict
   CSP on every asset response, and no Blob worker.
3. **`confirm: null` charter note** — add the "null is absent" sentence
   to the design pack (Observation above).
4. **TASK-037 CI pinning** — full-SHA action pins (F4); this audit only
   reports.

## Reproduction

```bash
cargo test --locked -p deliver-server --test isolation
cargo test --locked -p deliver-server --test assets
# real binary built first (cargo build --locked --bin deliver):
(cd ui && npm run check && npm test && npm run test:server)
node ci/trace.mjs   # planned proofs for this task drop by exactly 2
```
