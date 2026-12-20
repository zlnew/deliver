# Public visibility preflight (TASK-039)

Run from a complete, trusted local checkout, still private. No installation,
network, tag, push, history edit or visibility change. Compare the printed
HEAD with the intended candidate independently.

```sh
node --test ci/public-audit.test.mjs
node ci/public-audit.mjs --history --json
node ci/public-audit.mjs --freeze --settings ../settings.json --binary ../candidate
```

Without history this is only a working-copy check. It reads tracked and
nonignored untracked files, including hidden workflow files, manifests,
README, changelog, examples and docs. Symlink text is data. History adds
all locally reachable commits (including HEAD), every snapshot's paths and
blobs, author, committer, body and subject, refs, annotated tags including
tagger, and direct tree/blob targets. Freeze includes history and rejects
staged, unstaged and nonignored untracked changes. Repeat `--binary` for
each actual executable: check UTF-8 and both UTF-16LE alignments, including
canary markers. Binaries are read, never executed.

Exit 0 requires zero findings in requested scope and every setting PASS;
1 means NOT READY; 2 means invalid input or incomplete scan. Missing export
or field is UNKNOWN, not a pass. JSON has `head`, `ready`, `settings`,
`findings` and `byRef`. Findings count once per class per line per scanned
location, **not** distinct incidents. Repeated snapshots count again.
Ref totals include shared ancestors once per ref; do not add them. Inspect
commit/path/line locally; excerpts and suspicious names are redacted.

## Policy

| Class | Blocking rule |
| --- | --- |
| secret | The approved scanner here is the built-in pattern scanner, not an external service. Private-key headers, cloud, GitHub, API and Slack token shapes, bearer credentials, JWT shapes, or key/secret/token/password assignments with at least 16 token characters and Shannon entropy ≥3.5 bits per character. |
| host-path | Unix home and root directories, macOS user homes, Windows user and drive-letter runner roots, and recognizable temporary agent/scratch directories. |
| email | Dotted-domain addresses except numeric ID plus login at GitHub's users no-reply domain, noreply@github.com and noreply@anthropic.com. Repeat `--allow-email ADDRESS` for individually reviewed exact exceptions only. |
| workspace | Private memory, delivery-card and worktree paths, workspace dev command, agent instruction filename, private owner alias and TASK-0NN explicitly qualified by workspace, task-card or private-card wording. Bare task IDs are product trace keys used in code, commits, docs and `ci/trace.json`; they alone do not identify a private workspace. |
| version | Workspace package and local crate versions and Deliver lock entries must agree on `0.1.0-beta.1`; the changelog needs that exact bracketed second-level heading. The UI version must agree if present. Uses this project's single-line Cargo conventions; still run locked Cargo checks. |

These are heuristic matches, including possible test data and identifiers,
not verified leaks or a guarantee of absence. Review positives privately.
No coverage of unreachable objects, uncollected remote refs, ignored files
unless supplied, archives inside blobs, submodule contents or arbitrary
encodings. Shallow history or exceeding the 256 MiB Git batch limit blocks
completion. Use a full checkout with trusted Git configuration.

## Independent settings evidence

Have a second operator inspect live settings and provide this JSON outside
the checkout. This is a schema example, **not evidence**. Use booleans only
for confirmed facts, positive integer reviewer counts and arrays containing
at least the listed entries. Omit unknowns. The tool neither obtains nor
authenticates this export.

```json
{
  "visibility": "private", "defaultBranch": "main",
  "branchProtected": true, "requiredReviews": 1,
  "requiredChecks": ["release-readiness"],
  "codeowners": [".github/workflows/**", "ci/**"],
  "protectedTags": "v*", "releaseProtected": true, "releaseReviewers": 1,
  "dependabot": true, "secretScanning": true, "pushProtection": true,
  "actionsDefault": "read", "prSecretsDisabled": true
}
```

Branch protection means reviewed PRs, stale review dismissal, current-SHA
checks and no direct/force/deletion bypass. Confirm effective code owners,
operator-only immutable version tags, required human reviewers on the
`release` environment, Dependabot alerts and security/version updates,
read-only Actions defaults and no secrets exposed to PR workflows.

**Human gate:** inspect CI logs and artifacts with live Actions access,
prove enforcement with a blocked test PR, verify release access and confirm
secret scanning and push protection. Recheck protections after any approved
visibility change, before tagging. History cleanup, credential rotation,
new review and publication are separate owner decisions. Do not freeze or
publish based on this document.

## Local snapshot, not clearance

Before the audit commit, base `f63752c`, 250 commits, 155 refs and the
candidate working changes: **NOT READY**, all 14 settings UNKNOWN. Counts
including working files: email 420, host-path 561, workspace 1,059, secret
pattern 1,241. Working files alone: 0, 7, 8, 14 respectively. No binary
supplied. Ref counts below are anonymized, in Git refname order, 20 per
line except the last. Local checkpoint refs are included; this is not a
claim about what is hosted. Rerun for current named totals.

```text
397 397 397 184 36 4 4 210 135 276 280 24 422 191 346 28 303 8 82 26
141 6 196 6 144 451 97 70 6 6 76 115 16 394 370 135 12 81 488 56
30 397 97 105 36 42 276 297 66 72 72 80 80 89 89 97 97 105 105 113
113 131 144 144 157 157 176 176 192 192 208 208 234 234 255 255 276 276 297 297
320 320 346 346 370 370 394 394 428 4 4 4 4 4 4 4 4 4 4 4
4 4 12 12 16 16 20 20 24 24 28 28 36 42 42 48 48 54 54 60
60 66 144 176 144 157 276 297 113 131 144 105 113 80 89 276 320 97 113 176
192 192 208 24 28 192 208 97 105 192 208 28 36 80 89
```
