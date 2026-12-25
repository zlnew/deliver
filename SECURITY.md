# Security policy

**Supported versions: latest beta only.** v0.1.0-beta.1 is the first and only
supported beta line. Earlier builds and development snapshots have no support
commitment.

## Private reports

Use GitHub private vulnerability reporting in this repository:
**Security → Advisories → Report a vulnerability**. Do not open a public
issue or pull request with details. If the Report-a-vulnerability button is
unavailable, open a minimal public issue asking for a private contact,
without any details of the vulnerability.

Include the affected revision, impact, expected behavior and minimal synthetic
reproduction. Send no credentials, real databases, personal data or raw logs.
For ordinary bugs, see [contributing](CONTRIBUTING.md).

## Local database permissions

The database can contain submitted file text. On Unix, Deliver creates new
database files with mode 0600 and new data directories with mode 0700
(subject to a more restrictive umask). It does not change permissions on
existing files or directories. Check existing installations and backups
and restrict their access before storing sensitive data.

## Scope

Report unauthorized access, unintended network exposure, credential leaks,
evidence tampering or failures to invalidate a grant after a revision change.
The v1 design is loopback-only by default; remote access requires a token and
trusted TLS termination. Do not expose development builds to a network.

Trust-on-submit in v1 does not verify the truth of external test results.
A dishonest runner or a compromised host is outside that guarantee. A bypass
of revision or evidence binding is still in scope. Interfaces and migrations
are experimental; use disposable projects or verified backups.
