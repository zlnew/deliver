# Research for the agent skill

This note records which sources shaped `skills/deliver/`, which rules came out of them, and why the unclear choices went the way they did. It is not part of the installed skill. Sources were read in December 2026.

## Sources

| Source | Used for |
|---|---|
| [Agent Skills specification](https://agentskills.io/specification.md) | Format, name and description limits, folder layout |
| [Agent Skills, best practices](https://agentskills.io/skill-creation/best-practices.md) | What belongs in the main file, when to load a reference |
| [Agent Skills, optimizing descriptions](https://agentskills.io/skill-creation/optimizing-descriptions.md) | Trigger lists with near misses |
| [Anthropic, skill authoring best practices](https://platform.claude.com/docs/en/agents-and-tools/agent-skills/best-practices.md) | Third person, contents lists, checklists, degrees of freedom |
| [Anthropic, agent skills in the real world](https://www.anthropic.com/engineering/equipping-agents-for-the-real-world-with-agent-skills) | Progressive disclosure |
| [Anthropic, writing tools for agents](https://www.anthropic.com/engineering/writing-tools-for-agents) | Errors that say what to do next |
| [github.com/anthropics/skills](https://github.com/anthropics/skills) | `skill-creator` and `webapp-testing` as examples |
| [Claude Code, skills](https://code.claude.com/docs/en/skills.md) | How Claude Code loads skills |
| [Codex, skills](https://learn.chatgpt.com/docs/build-skills.md) | How Codex loads skills |
| [pi, skills](https://raw.githubusercontent.com/badlogic/pi-mono/main/packages/coding-agent/docs/skills.md) (`pi-mono`) | How pi loads skills |
| [opencode, skills](https://opencode.ai/docs/skills.md) | How opencode loads skills |
| [Antigravity, skills](https://antigravity.google/docs/skills) and its [codelab](https://codelabs.developers.google.com/getting-started-with-antigravity-skills) | How Antigravity loads skills |
| [openai/skills](https://github.com/openai/skills), [vercel-labs/agent-browser](https://github.com/vercel-labs/agent-browser), [microsoft/playwright-cli](https://github.com/microsoft/playwright-cli) | Skills that wrap a command-line tool |

## How the five tools read a skill

| Tool | Folders in its documentation | Frontmatter and limits |
|---|---|---|
| Claude Code | `.claude/skills` in the project or the home folder | The opening `---` must be line 1. With broken YAML the body loads without metadata. The listing cuts a description at 1,536 characters. After compaction it keeps the first 5,000 tokens of a skill. |
| Codex | `.agents/skills` from the working folder up to the repository root, `.agents/skills` in the home folder, and a system folder | Needs `name` and `description`. From CLI 0.176.0 the first list has no descriptions by default. |
| pi | `.agents/skills` in the project or the home folder, and its own folders | Does not load a file that is malformed or has no description. Reads `allowed-tools` but ignores it. |
| opencode | Its own folders, `.claude/skills` and `.agents/skills` | The id comes from the path. Without a description the skill is not offered. Other fields have no effect. |
| Antigravity | `.agents/skills` in the workspace or the home folder, and its own folders | Needs `description`; `name` is optional. Reads at most 800 lines or 46,080 bytes of a file, and cuts the body at 24,000 bytes. |

Two points need attention from whoever installs the skill:

- The Claude Code page does not mention `.agents/skills`, so one shared folder does not reach all five tools.
- Codex picks a skill by its name alone when descriptions are left out. The name `deliver` is a common verb, so a user may have to mention the skill by name.

Unconfirmed: a search result said that Codex also reads a `skills` folder inside its own home folder. The page above does not say so.

## Rules that were applied

| Rule | From | Where a test holds it |
|---|---|---|
| `name` equals the folder, lowercase | Specification | `format.test.mjs` |
| Description says what and when, at most 1,024 characters | Specification, Anthropic | `format.test.mjs` |
| Main file short, details in references, one level deep | Specification, Anthropic | `format.test.mjs` |
| Contents list in a reference of more than 100 lines | Anthropic | `format.test.mjs` |
| No text that gets old | Anthropic | `format.test.mjs`, for common words |
| Say when to read each reference | Agent Skills best practices | By reading |
| Exact commands for fragile steps, free text for judgement | Anthropic | By reading |
| One word per thing: receipt, attention item, grant | Anthropic | By reading |

## Decisions

- **Third person in the description.** The Agent Skills page prefers a command ("Use this skill when"), Anthropic asks for third person. The text says what the skill does in third person and then "Use when", which fits both.
- **The Never list comes first.** Claude Code can drop the end of a long skill, and Antigravity cuts it. The rules that protect a human decision must survive that.
- **Plain YAML.** The description has no colon followed by a space, no `#` after a space and no angle brackets. It then means the same in every YAML reader.
- **Only `name` and `description`.** Other fields work in one tool and do nothing, or worse, in another.
- **Planning is in the main file.** The planned references have no page for it, and it is short.
- **`--json` everywhere.** The text output of the CLI leaves out lists such as criteria and task keys. An agent that reads it misses facts.
- **Hash inside the submit command.** A hash that is computed earlier can be out of date, and one that is typed can be invented.
- **Placeholders for the hash in MCP examples.** MCP arguments cannot compute a value, and a made-up digest in an example invites copying.
- **The owner's name is recorded for a human decision.** When an agent runs a decision the owner made and told it to run, `--actor` is the owner's name, and the comment or note quotes that explicit, current instruction. The agent never decides for the owner on its own, never approves or overrides its own work, and never treats an old or general instruction as permission. It uses its own name only for what it does itself, such as claim, submit or attest. If the owner's name is unknown, the agent asks; it does not guess or use its own name.
- **`install.sh` is named, not linked.** Each tool is configured in another way, and the skill must stay the same for all.
- **Short error text is explained by code.** The messages of Deliver are general on purpose, so the troubleshooting page is sorted by error code and says what to do.
- **Every command example runs in the tests.** The tests use the built binary, a new database per example, and the real MCP tool list. A changed flag, argument, error code or event type breaks them.

## Not covered

- Whether a model really loads the skill for the requests in `skills/deliver/tests/triggers.json`. The list has near misses on purpose, but judging it needs model runs.
- Behaviour that only shows under load, such as a busy database, comes from reading the code.
