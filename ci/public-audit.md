# Public visibility preflight (TASK-039)

Run from a complete, trusted local checkout, still private. No installation,
network, tag, push, history edit or visibility change. Compare the printed
HEAD with the intended candidate independently.

```sh
node --test ci/public-audit.test.mjs
node ci/public-audit.mjs --history --json
node ci/public-audit.mjs --history --suggest-exceptions
node ci/public-audit.mjs --freeze --settings ../settings.json --binary ../candidate
```

Without history this is only a working-copy check. It reads tracked and
nonignored untracked files, including hidden workflow files, manifests,
README, changelog, examples and docs. Symlink text is data. History adds
all locally reachable commits (including HEAD), every snapshot's paths and
blobs, complete raw commit text (including every header and continuation
line, signatures, embedded tags, identities and messages), refs, annotated
tags including tagger, and direct tree/blob targets. Working and historical
blobs are also decoded as UTF-16LE on a BOM or four consecutive printable
ASCII characters with zero high bytes. Freeze includes history and rejects
staged, unstaged and nonignored untracked changes. Repeat `--binary` for
each actual executable: check UTF-8 and both UTF-16LE alignments, including
canary markers. Binaries are read, never executed.

Exit 0 requires zero findings in requested scope and every setting PASS;
1 means NOT READY; 2 means invalid input or incomplete scan. Missing export
or field is UNKNOWN, not a pass. JSON has `head`, `ready`, `settings`,
`findings` and `byRef`. `totalMatches` includes waived occurrences and repeated
snapshots. Only identical class, location, source kind and trimmed-line
hash hits count once. Pathnames and blob contents are distinct sources.
Ref totals include shared ancestors once per ref; do not add them.
Unwaived findings group by class, source kind, path and SHA-256 of the exact trimmed line.
Metadata uses the header/field or ref instead of a file path. Identity lines
include timestamps: these are not counts of people. `firstSeen` is the first
commit in parent-first topological traversal, `commits` counts distinct
commits, `atHead` marks the HEAD snapshot and `workingLocations` lists current
locations. Inspect locally; matching text and suspicious names are redacted.

## Human review of exceptions

No exceptions are approved here. The committed default
`ci/public-audit.exceptions.json` is an empty array. Override with
`--exceptions FILE`. `--suggest-exceptions` returns a JSON report with a
`suggestions` array, never writes or approves entries, and still fails on
findings. Each suggestion's `locations` lists every matching commit and
line and every working occurrence, not just the first `location`. A single
exception waives the exact trimmed line at that path for that class in
**all commits, snapshots and the working tree**. Review every occurrence
privately before approval. Only a human reviewer should
copy the exact `class`, repository-relative `path` and lowercase
64-hex `lineSha256` into the array and add a nonempty `reason`. Do not
copy redacted path placeholders or sensitive values. Invalid entries,
including entries with any extra keys, fail with exit 2. Changing the trimmed line, path or class invalidates coverage.
`waived` counts waived matches; `waivedHashes` identifies applied entries.
Unused entries are `stale` and block readiness even with no findings.
Only blob and pathname lines qualify, never commit or tag metadata,
ref names, standalone binaries or private-key headers. The exceptions
file itself is scanned. Waiving a line inside it requires explicit review
and an entry for that file, class and exact line hash. The scanner cannot
prove that a human reviewed the list.

## Policy

| Class | Blocking rule |
| --- | --- |
| secret | Built-in pattern scanner (heuristic), not an external service. Private-key headers, cloud, GitHub, API and Slack token shapes, bearer credentials, JWT shapes, or key/secret/token/password assignments with at least 16 token characters and Shannon entropy ≥3.5 bits per character. Excludes product task identifiers in task keys, numeric spec query pairs and unquoted member expressions in exactly `machineAcKeys`, `relatedEntityKeys`, `specKey` and `acKey` from entropy scoring, not from credential-shape checks. |
| host-path | Unix home and root directories, macOS user homes, Windows user and drive-letter runner roots, and recognizable temporary agent/scratch directories. |
| email | Dotted-domain addresses except numeric ID plus login at GitHub's users no-reply domain, noreply@github.com and noreply@anthropic.com. Repeat `--allow-email ADDRESS` for individually reviewed case-insensitive exact exceptions only. ASCII-oriented; Unicode domains need human review. |
| workspace | Private memory, delivery-card and worktree paths, workspace dev command, agent instruction filename, private owner alias and TASK-0NN explicitly qualified by workspace, task-card or private-card wording. Bare task IDs are product trace keys used in code, commits, docs and `ci/trace.json`; they alone do not identify a private workspace. |
| version | Versions must agree with `[workspace.package] version` in `Cargo.toml`, which must be `X.Y.Z`, `X.Y.Z-beta.N` or `X.Y.Z-rc.N` (no leading zeros); local crate versions, Deliver lock entries and the changelog's exact bracketed second-level heading must agree. The UI versions in `ui/package.json` and `ui/package-lock.json` must agree if present. Uses this project's single-line Cargo conventions; still run locked Cargo checks. |

For the Unix root user's directory, a slash followed by `root` starts
an absolute path only if it is not preceded by an ASCII letter, digit,
underscore, dot or hyphen. Thus `foo/root` and `./root` are relative.
A following ASCII letter, digit, underscore or hyphen continues a name;
so does a dot immediately followed by one of those characters. Thus
`rooted`, `root-dir` and `root.txt` are different names. A trailing period,
colon or other punctuation does not hide the directory. The API prefix
`sk-` is case-sensitive and may follow any non-alphanumeric delimiter,
including an underscore.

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

**Human gate:** the owner must review every `--allow-email` decision.
This separate case-insensitive exact-address allowance suppresses matching
emails even in commit and tag metadata. It is not a line waiver.
Obtain owner approval of a secret scanner and run an
approved external scanner. Inspect CI logs and artifacts with live Actions access,
prove enforcement with a blocked test PR, verify release access and confirm
secret scanning and push protection. Recheck protections after any approved
visibility change, before tagging. History cleanup, credential rotation,
new review and publication are separate owner decisions. Do not freeze or
publish based on this document.

## Local snapshot, not clearance

Second rework scan before commit, base `2cad5c9`, 252 commits, 155 refs,
no binary: **NOT READY**, all 14 settings UNKNOWN, zero waivers. Compared
with the prior scanner at that base, distinct groups: email 370 → 370,
host-path 4 → 6, workspace 6 → 6, secret pattern 4 → 5. Total: 1,813
matches in 387 groups. Working files alone: 16 locations in 14 groups.
These counts include local checkpoint refs and do not describe the hosted
repository. Ref totals in Git refname order, 20 per line except the last;
rerun for named totals.

```text
230 195 195 102 32 4 4 110 90 138 142 24 207 102 170 28 155 8 64 26
86 6 106 6 84 223 68 56 6 6 60 86 16 196 184 94 12 60 247 46
28 195 68 72 32 36 138 147 52 56 56 60 60 64 64 68 68 72 72 76
76 80 84 84 88 88 96 96 102 102 108 108 120 120 129 129 138 138 147 147
158 158 170 170 181 181 192 192 213 4 4 4 4 4 4 4 4 4 4 4
4 4 12 12 16 16 20 20 24 24 28 28 32 36 36 40 40 44 44 48
48 52 84 96 84 88 138 147 76 80 84 72 76 60 64 138 158 68 76 96
102 102 108 24 28 102 108 68 72 102 108 28 32 60 64
```
