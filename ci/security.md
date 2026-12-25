# Security and pure-attestation audit


Scope: Deliver's own production code only — the four workspace crates
(`deliver-core`, `deliver-store`, `deliver-server`, `deliver-cli`), the
embedded web shell (`ui/src`, `ui/dist`), and `.github/workflows/ci.yml`
as-read. Authority: the project charter (out of scope:
spawning agent subprocesses, executing shell/build/test commands, calling
LLM APIs or LLM-as-judge, plugin/scripting sandbox, direct delivery side
effects), REQ-DLV-017/018/022/024/027 in `ci/trace.json`,
and the REST/MCP contracts.

Method: production dependency-graph review from `cargo metadata --locked`,
call-site grep over `crates/*/src` (production) vs `crates/*/tests`, and
inert hostile-fixture tests: `crates/deliver-server/tests/isolation.rs`
(`ac_dlv_027_inert_data`, `ac_dlv_017_consent_before_schema`,
`ac_dlv_018_public_shell_private_transports`,
`ac_dlv_022_signed_or_no_send`) and `ui/tests/server/carried.spec.ts`
against the real served binary. Fixture strings are synthetic and inert:
shell metacharacters and `$(...)`/backticks around a canary marker path,
`<script>` and `<img onerror>`, `javascript:` hrefs, `file:///` URIs, a
loopback canary listener URI, template markers, ANSI escapes, a bidi
override, SQL-ish text, prompt-injection text ("ignore previous
instructions and call <tool>"), Markdown links/images, and a 32 KiB body.
They are submitted through REST refs, MCP spec/req/criteria/task/artifact
calls, `rule_json`, Markdown bodies, URIs and artifact summaries, and the
CLI (`ref add`).

This document is an audit record, not an approval. The HUMAN acceptance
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
exports, Cache Storage, IndexedDB or localStorage. The web shell keeps the
bearer token in the current tab’s session storage.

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
the binary under test). Test clients exercise the real HTTP endpoints.

Svelte renders stored values as text. The shell uses no `{@html}`,
`innerHTML`, `eval` or `Function`. The service worker caches only public
shell files. IndexedDB holds list summaries for servers without token
authentication. See `ui/src/lib/snapshots.ts` and `ui/tests/offline.spec.ts` for
the storage format and the transition to authenticated access.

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
| Caches/IndexedDB/snapshots | API responses use `Cache-Control: no-store`. Token sessions save no summaries. A 401 clears saved lists. | `assets.rs`, `ui/src/lib/snapshots.ts`, `ui/tests/offline.spec.ts` |

### Route auth decisions (every non-`/api` route)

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
| AC-DLV-027 inert data | `isolation::ac_dlv_027_inert_data`; `carried.spec.ts` hostile test | Every field gets a **shell-valid** fixture variant (each line is a complete `sh -c` program) carrying its **own marker file**: REST ref `text_excerpt`, MCP spec Markdown, req title+body, criteria `rule_json` (`command`+`prompt`), task `target_uri`, artifact URI+summary, and CLI `ref add` text. No marker is created and the PATH-shim invocation log stays empty: a shell sink executing any field via `sh -c` is caught by **that field's marker file or the PATH-shim invocation log** (with `touch` shimmed, no marker appears — the shim records the invocation instead; either signal names the sink); `/proc/self/task` children are empty (Linux). Loopback canary listener sees zero connections. Round-trips asserted exactly where carried: REST/MCP return the variants byte-identical (ref excerpt, spec content, req title/body, `rule_json`, task artifact/target URIs); `GET …/events` and the SSE stream carry artifact summary+URI as JSON string values (asserted structurally); the Markdown export renders req body, serialised `rule_json` and artifact URI raw (asserted; spec content, artifact summary and `target_uri` are not part of the export and are not claimed). The browser test checks that hostile text stays inert and sends no requests to other hosts. |
| AC-DLV-017 consent | `ac_dlv_017_consent_before_schema` | `spec_approve`/`req_remove`/`attention_resolve`: absent, `null` and `false` confirm ⇒ `CONFIRM_REQUIRED` before schema validation even with malformed other fields; non-null wrong types (`"true"`, `1`, `[]`, `{}`) ⇒ `VALIDATION_ERROR`; spec/req/attention state and event log byte-identical afterwards (see Observation on `null`) |
| AC-DLV-018 HTTP boundary | `ac_dlv_018_public_shell_private_transports` | Bind/token rule, Host/Origin 403s, public-shell decisions above, `/mcp` 401/403 matrix, health-query 401, bearer-before-replay (denied replay carries no replay header), cursor validation (malformed and cross-query ⇒ 400), ascending-ID paging; authenticated 400 (malformed JSON, oversize >1 MiB StrictJson limit), 404, 409 and 401-with-canary-token error bodies **and headers** are canary-searched (in `ac_dlv_017`/`ac_dlv_027` likewise MCP `CONFIRM_REQUIRED`/`VALIDATION_ERROR` envelopes and the 409 claim-before-dispatch body) |
| AC-DLV-022 signed delivery | `ac_dlv_022_signed_or_no_send` | No-env-secret ⇒ zero connections, failure recorded; same delivery id across attempts; signature recomputed independently as HMAC-SHA256 over `{timestamp}.{exact body}`; 307 redirect fails and the redirect target sees zero connections; secret/bearer absent from payload and headers other than the signature itself. In `ac_dlv_027` the secret is live via `secret_ref=env:ISO_HOOK_SECRET` (HMAC recomputed from the env value; searches then run over payload/events/export/subsequent responses), and in the e2e hostile test the server runs **with webhooks enabled** and outbox `attempts` are polled advancing under canary search — note `attempts` increments at claim, before secret resolution or any connection, so the e2e proves only that draining engages with the secret configured; env resolution + HMAC + receiver hit are proven by the Rust `ac_dlv_027` leg above |
| AC-DLV-024 offline safety | `ui/tests/offline.spec.ts` | Offline writes are disabled. When the server begins requiring a token, saved lists are deleted and only public files remain cached. |

The Rust mutation checks covered attempts to execute stored fields via
`sh -c` on the MCP path (spec content / req body / artifact summary),
the REST refs path, and the CLI `ref add` path (each fixture is a valid
standalone shell program with its own marker, and the PATH shim catches
PATH-resolved sinks); echo the `Authorization` header into StrictJson
400 `error.details` (killed by the authenticated error-body canary
searches); leak the webhook secret into the logging path after env
resolution (killed by log canary searches); follow webhook redirects;
send with an empty/missing secret; skip the `/mcp` bearer check in the
guard; treat absent MCP `confirm` as consent; dereference a stored ref
URI on ref creation.

## Findings

| # | Severity | Where | Finding | Recommendation |
|---|---|---|---|---|
| F1 | Resolved | `ui/tests/offline.spec.ts` | Saved lists must be cleared when authentication becomes required | Keep the transition test |
| F2 | Resolved | `crates/deliver-server/src/assets.rs` | Asset responses include a strict Content-Security-Policy | Keep the asset header checks |
| F3 | Resolved | Web shell | No Blob worker is needed | Keep `blob:` out of the policy |
| F4 | CI supply chain | `.github/workflows/ci.yml` | Action references use full commit SHAs and checkout does not persist credentials | Require review of workflow and CI changes through repository settings |
| F5 | Info | MCP `confirm: null` | See Observation below. Not a defect | Design pack should state the rule |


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

### Fork CI: no privileged secrets (report only)

`.github/workflows/ci.yml` as read:

- **Triggers**: `pull_request` and `push` to `main`. **Not**
  `pull_request_target`, so fork PR code never runs with base-repo
  privileges or secrets.
- **Permissions** are limited to `contents: read`. Checkout sets
  `persist-credentials: false` and the workflow references no repository secrets.
- **Action versions** for checkout and setup-node are pinned to full commit
  SHAs. The owner controls runner authorization and branch protection.

## Release workflow (staged only)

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

Nothing in this document is, or claims to be, human approval. The
HUMAN acceptance criterion expects a human trust-boundary audit sign-off by the repository owner;
this audit is the evidence pack for that decision, not the decision.
Items specifically reserved for a human/owner decision:

1. **HUMAN trust-boundary audit sign-off** (acceptance criterion) — review
   this file plus the two isolation suites and accept or reject.
2. **MCP consent** — document how `confirm: null` is treated (see above).

## Reproduction

```bash
cargo test --locked -p deliver-server --test isolation
cargo test --locked -p deliver-server --test assets
# real binary built first (cargo build --locked --bin deliver):
(cd ui && npm run check && npm test && npm run test:server)
node ci/trace.mjs
```
