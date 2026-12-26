# Notes for `install.sh`

This note records where the folders and formats in `install.sh` come from, the choices behind it, and a plan for an uninstall option. Sources were read in December 2026.

## Skill folders

| Target | Folder | Source |
|---|---|---|
| `global` | `~/.agents/skills` | Named by [Codex](https://learn.chatgpt.com/docs/build-skills.md), [pi](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/skills.md), [opencode](https://opencode.ai/v2/docs/skills.md) and [Antigravity](https://antigravity.google/docs/customization-discovery.md) |
| `claude` | `~/.claude/skills` | [Claude Code, skills](https://code.claude.com/docs/en/skills.md). The page also says that a skill folder can be a link. It does not mention `~/.agents/skills`, so the link is needed. |
| `codex` | `~/.codex/skills` | Not in its documentation, which names only `~/.agents/skills`. Checked by running `codex debug prompt-input` (0.180.0) in an empty home: it lists a skill that is only in `~/.codex/skills`. |
| `pi` | `~/.pi/agent/skills` | Its documentation says "your user skills directory" without a path. Checked by running pi 1.11.0 in an empty home: it loads a skill that is only in this folder. |
| `opencode` | `~/.config/opencode/skills` | [opencode, skills](https://opencode.ai/v2/docs/skills.md), listed as "Global" |
| `antigravity` | `~/.gemini/config/skills` | [Antigravity, customization discovery](https://antigravity.google/docs/customization-discovery.md): the folder for a personal skill in both the app and the CLI. The changelog of its CLI names links in this folder. |

Codex, pi, opencode and Antigravity also read `~/.agents/skills`. With a link they show the skill once: checked with Codex and pi. With `--copy`, Codex lists it twice.

Antigravity also has `~/.gemini/antigravity-cli/skills` and `~/.gemini/skills`. Its documentation says that the app does not read them, so they are not used.

## MCP settings

| Tool | Place | Source | Checked with the tool |
|---|---|---|---|
| Claude Code 2.1.358 | `claude mcp add` | [Claude Code, MCP](https://code.claude.com/docs/en/mcp.md) | It accepts the printed command |
| Codex 0.180.0 | `~/.codex/config.toml` | [Codex, MCP](https://learn.chatgpt.com/docs/extend/mcp.md) | It lists the printed block; `codex mcp add` writes the same |
| pi 1.11.0 | `~/.pi/agent/mcp.json` | [pi, MCP](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/mcp.md) | It connects with the printed text and finds the tools |
| opencode 2.6.7 | `~/.config/opencode/opencode.jsonc` | [opencode, MCP](https://opencode.ai/v2/docs/mcp-servers.md) | Not run. Version 1 has [another layout](https://opencode.ai/v1/docs/mcp-servers.md), and the script says so. |
| Antigravity CLI 1.6.4 | `~/.gemini/config/mcp_config.json` | [Antigravity, MCP](https://antigravity.google/docs/mcp) | It lists the printed text; `agy mcp add` writes the same keys |

## Choices

- **The release file is the bare binary.** `ci/package.mjs` names it `novalit-<tag>-<target>` and packs nothing else, so the skill comes from the checkout and the script needs one.
- **`NOVALIT_RELEASE_BASE` is the folder with the files**, for example `file://` and the output folder of a local build. The version comes from `Cargo.toml`.
- **A failed download does not start a build.** A build takes minutes and needs other tools, so the script names the option instead.
- **On Linux the gnu name is accepted too.** `ci/package.mjs` lists only musl, but `release.sh` on a machine without musl tools builds a file with the gnu name. For a download, `SHA256SUMS.txt` decides: musl if it is listed, else gnu, else the script stops. It also stops if the file to take is listed twice or in a wrong form, and does not take the other one instead. A gnu file needs glibc, and the script says so.
- **A release file must have the exact name**: `novalit-v`, a version such as `0.1.0-beta.1` or `0.1.0-rc.1`, and a target of this machine. `release.yml` starts on any `v` tag, but `ci/package.mjs` refuses a stable version, so the script does too. A test compares the two.
- **`--from-source` writes to `target/` in the checkout**, also if the checkout is outside the home folder. Cargo keeps its own cache as always.
- **Links are followed before a write.** The script stops, or skips the step, if a place that you did not choose leads outside the home folder. This includes `~/.local/bin` and `~/.novalit-backup`.
- **A dry run does not download or build.** If there is already a binary, it cannot know whether the new one is different, so the plan says what depends on that.
- **`EnvironmentFile` in the unit has no quotes.** systemd takes the rest of the line as the path, spaces included. With quotes, `systemd-analyze verify` (262) says "path is not absolute, ignoring", and the server would run without its token.
- **A different binary needs `--force`, like a different skill.** A newer binary changes the database for good on its first use.
- **An existing database is not opened**, for the same reason.
- **Backups are in `~/.novalit-backup`.** Next to the original, a tool would load the old skill as a second one.
- **`--service` writes files and starts nothing.** The unit has the name `novalit.service`, and a running service with that name must not change without a decision by its owner.
- **The token goes straight from the system into the file.** It is never in a variable, an argument or the output, also not with `bash -x`.

## Plan for `--uninstall`

Not built yet. It should:

1. Remove a skill entry only if it is a link to `~/.agents/skills/novalit`, or a copy with the same content as the checkout. Leave anything else and say so.
2. Remove `~/.agents/skills/novalit` last, and only if no link to it is left.
3. Remove the binary only if it answers to `novalit --version`. Stop if the service runs.
4. Remove the unit only if it is the one that the script writes. Print the commands to stop and disable it first.
5. Never remove the database, the token file or `~/.novalit-backup`. Print their paths.
6. Print how to remove the MCP setting of each tool, and change none.
7. Have the same `--dry-run`, and the same rule for paths outside the home folder.
