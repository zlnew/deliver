# NovaLit

**“Done” is a word. Proof is light.**

Your agent says the work is done. You do not know if that is true. Maybe the
tests never ran. Maybe they ran, and the agent changed the code afterwards. To
find out, you have to check everything yourself.

With NovaLit you write down what should be true and what counts as proof. NovaLit
shows what is proven, lets you decide, and calls out so your own tools can act.
Proof counts for one exact version of the work. The rest is only said.

![The first page of NovaLit with an example project, an expense tracker. It says: 6 of 12 planets are lit. The rest is dark: said, not proven. 1 thing waits for your eyes. Under it is a map with stars around a black hole, and three lists: what waits for you, the tasks that are not done, and how much of each plan is proven.](docs/images/sky.webp)

*An example project. A planet is something you asked for. It is lit when it is proven.*

## A short example

A shop must show the right total. You write that down with one check, and you
approve it. The keys such as `SPEC-001` come from NovaLit.

```bash
cd "$(mktemp -d)"
export NOVALIT_DB="$PWD/shop.db" NOVALIT_PROJECT=shop
novalit project create shop --name Shop
novalit spec create --title Checkout --content "Show the total"
novalit req add SPEC-001 --rev 1 --title Total --body "Add both prices"
novalit ac add REQ-001 --description "2 + 3 shows 5"
novalit spec approve SPEC-001 --rev 1 --confirm
novalit task create --spec SPEC-001 --rev 1 --title Total --criteria AC-001
```

```text
status: APPROVED
state: OPEN
```

The agent hands in its work and says it is done. NovaLit says what is missing:

```bash
echo "total = 2 + 3" > total.txt
hash=$(sha256sum total.txt | cut -c1-64)
novalit task submit TASK-001 --artifact-uri total.txt --artifact-hash "$hash" --actor agent
novalit task show TASK-001
```

```text
state: OPEN
AC-001 MISSING 2 + 3 shows 5
```

Now somebody checks the sum and sends the result for this exact file, with its
**light**. Light is what they really saw: the output of a test, or a screenshot.
A PASS without light is refused, because a word proves nothing. Look for secrets
before you send it: NovaLit keeps the copy, and nobody can take it out later.

```bash
printf '%s\n' "$((2 + 3))" | novalit attest TASK-001 --criterion AC-001 --artifact-hash "$hash" --status PASS --light - --attestor tester
novalit task show TASK-001
novalit spec show SPEC-001
novalit light ATT-001
```

```text
task_state: DELIVERED
AC-001 PASSED 2 + 3 shows 5 (sent by tester)
REQ-001 proven Total
5
```

The last line is the light. Everybody can look at it again and judge for themselves.
It can be text up to 256 KB, or a PNG, JPEG or WebP picture up to 512 KB. Use
`--light PATH` for a file and `--light -` for a pipe. A FAIL can come without it.

These are the important lines of the real output. To try it, [install](#install)
first, and close the window to leave it. No `sha256sum`? Use `shasum -a 256`.

## How it works

Agents or scripts do the work and send the results. A task is complete when every
result is there, passed, and belongs to this exact version. New work needs new
proof.

You decide. When an agent proposes a plan, you approve it, ask for changes or
reject it. When it has a question, the task can not finish until you answer. Some
checks can be only yours: then NovaLit waits for your yes. You can also accept
work without proof, but it is never shown as proven.

NovaLit calls out. `novalit listen` runs a command of yours when something happens,
such as a question or a finished task. That command can send you a message or start
the next step: [how to listen](skills/novalit/references/events-and-listeners.md).

Everything is in one SQLite file on your own computer. There is also a web page,
in a browser or on a phone: [start it](docs/server.md) with `novalit serve`.

![One plan of the example: a rising star, 1 of 4 planets lit. The numbers stay right: lit. The page is fast: eclipsed, it opens in 0.9 seconds. The other two are dark: for one there is no work yet, and one waits for your eyes. Beside them are the four tasks. One is complete.](docs/images/plan.webp)

The page has its own words. Lit means proven, eclipsed means failed, and dark
means that no proof is there yet:

| On the page | What it is | In commands |
|---|---|---|
| Star | A plan. It shines as much as is proven, and stays | `spec` |
| Planet | One thing you asked for | `req` |
| Probe | A task for an agent | `task` |
| Signal | A result that was sent as proof | `attest` |
| Horizon | The records of complete tasks. NovaLit can see if one was changed | `grant` |
| Beacon | A command of yours that runs when something happens | `listen` |

## Who it is for

- **For you** if you give work to agents and want to know what is proven without
  checking all of it again.
- **Not for you** if you read every change yourself, or if you want a tool that
  runs agents, runs tests or deploys.

## What it can not do

- **It believes the result it gets.** Anybody can send "passed" with a false output,
  and anybody can write a name. NovaLit shows you the light and the name that sent
  it, and says so when the same name did the work. You judge.
- **It runs no test.** You, an agent or a script runs it and sends the result.
- **It ends at "complete".** Merging and releasing are yours, or your tools'.
- **It is a beta.** Commands and data can still change, so back up your database.
  One person has used it so far. Nobody has measured yet how often it catches a
  "done" that was not true.

## Install

On Linux or macOS:

```sh
curl -fsSL https://raw.githubusercontent.com/zlnew/novalit/main/get.sh | bash
export PATH="$HOME/.local/bin:$PATH"
novalit --version
```

This checks the checksum and puts one file in `~/.local/bin`. If it says that your
system has no release file, [build it from source](docs/install.md#build-from-source).
Did you use Deliver? That was the old name: [move your data](docs/upgrade.md#from-deliver-to-novalit).

## Connect an agent

With MCP, here for Claude Code. Create a project first:

```sh
novalit project create example --name "Example"
claude mcp add --scope user novalit -- "$HOME/.local/bin/novalit" --project example mcp stdio
```

In another tool, add a local MCP server with the command `novalit` and the
arguments `--project example mcp stdio`. Or let your agent run the commands: the
[agent skill](skills/novalit/SKILL.md) teaches it the rules, such as never to
approve its own work. [Add the skill](docs/install.md#add-the-agent-skill).

Then ask your agent: "Write a plan in NovaLit for this work, and show it to me
before you start."

## Read more

- [A longer first try](docs/first-try.md), with a change after the proof
- [Install in detail](docs/install.md)
- [Run a server](docs/server.md) for the web page, or for several agents
- [Upgrade, go back, or move from Deliver](docs/upgrade.md)
- [All commands](skills/novalit/references/cli-reference.md) and
  [MCP tools](skills/novalit/references/mcp-reference.md)
- [Contribute](CONTRIBUTING.md), [make a release](docs/release.md),
  [report a security problem](SECURITY.md), [changes](CHANGELOG.md)

License: [MIT OR Apache-2.0](LICENSE), your choice. Parts from others have
[their own terms](THIRD_PARTY_NOTICES.md).
