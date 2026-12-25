# Deliver

Your agent says the work is done. You do not know if that is true.

Maybe the tests never ran. Maybe they ran, and the agent changed the code
afterwards. To find out, you have to check everything yourself.

**Your agent says it is done. Deliver shows the proof.**

![The first page of Deliver with an example project, an expense tracker. It says: 6 of 12 planets are lit, the rest is dark: said, not proven, 2 things need you. A star map is under it, and then the two things: a page to look at and a plan to read.](docs/images/sky.webp)

*An example project. A planet is something you asked for. It is lit when it is proven.*

## A short example

A shop must show the right total. You write that down with one check, and you
approve it. The keys such as `SPEC-001` come from Deliver.

```bash
cd "$(mktemp -d)"
export DELIVER_DB="$PWD/shop.db" DELIVER_PROJECT=shop
deliver project create shop --name Shop
deliver spec create --title Checkout --content "Show the total"
deliver req add SPEC-001 --rev 1 --title Total --body "Add both prices"
deliver ac add REQ-001 --description "2 + 3 shows 5"
deliver spec approve SPEC-001 --rev 1 --confirm
deliver task create --spec SPEC-001 --rev 1 --title Total --criteria AC-001
```

```text
status: APPROVED
state: OPEN
```

The agent hands in its work and says it is done. Deliver says what is missing:

```bash
echo "total = 2 + 3" > total.txt
hash=$(sha256sum total.txt | cut -c1-64)
deliver task submit TASK-001 --artifact-uri total.txt --artifact-hash "$hash" --actor agent
deliver task show TASK-001
```

```text
state: OPEN
AC-001 MISSING 2 + 3 shows 5
```

Now somebody runs the check and sends the result for this exact file:

```bash
deliver attest TASK-001 --criterion AC-001 --artifact-hash "$hash" --status PASS --attestor tester
deliver task show TASK-001
deliver spec show SPEC-001
```

```text
task_state: DELIVERED
AC-001 PASSED 2 + 3 shows 5 (sent by tester)
REQ-001 proven Total
```

These are the important lines of the real output. To try it, install Deliver
first. The example uses a temporary folder; close the terminal window to leave
it. If your system has no `sha256sum`, use `shasum -a 256`.

## How it works

You write what should be true and what counts as proof. Agents or scripts do the
work and send the results. Deliver checks that every result is there, passed,
and belongs to this exact version of the work; new work needs new proof. Some
checks can be only yours: then Deliver waits for your yes.

Everything is in one SQLite file on your own computer.

There is also a web page, in a browser or on a phone. It shows each plan as a
star that gets brighter with every proof, and what waits for you. You
[start it](docs/server.md) with `deliver serve`.

![One plan of the example with four things that were asked for. The numbers stay right: proven. The page is fast: failed, because it opens in 0.9 seconds and not in half a second. The other two are open: one has no work yet, and one waits for the yes of the owner.](docs/images/plan.webp)

*One plan of the example. One thing is proven, one failed, and two are open.*

## Who it is for

- **For you** if you give work to agents and want to know what is proven without
  checking all of it again.
- **Not for you** if you read every change yourself, or if you want a tool that
  runs agents, runs tests or deploys.

## What it can not do

- **It believes the result it gets.** Anybody can send "passed", and anybody can
  write a name. Deliver shows the name that sent a result, and says so when the
  same name did the work.
- **It runs no test.** You, an agent or a script runs it and sends the result.
- **It ends at "complete".** Merging and releasing are yours. A
  [webhook](skills/deliver/references/events-and-webhooks.md) can tell your tools.
- **It is a beta.** Commands and data can still change, so back up your database.
  One person has used it so far. Nobody has measured yet how often it catches a
  "done" that was not true.

## Install

On Linux or macOS:

```sh
curl -fsSL https://raw.githubusercontent.com/zlnew/deliver/main/get.sh | bash
export PATH="$HOME/.local/bin:$PATH"
deliver --version
```

This downloads one file, compares its checksum and puts it in `~/.local/bin`.
Not every system has a release file yet. If the script says that yours has none,
[build it from source](docs/install.md#build-from-source).

## Connect an agent

Create a project first:

```sh
deliver project create example --name "Example"
```

**With MCP.** For Claude Code:

```sh
claude mcp add --scope user deliver -- "$HOME/.local/bin/deliver" --project example mcp stdio
```

In another tool, add a local MCP server with the command `deliver` and the
arguments `--project example mcp stdio`.

**With the command line.** An agent that can run commands can use `deliver`
directly. The [agent skill](skills/deliver/SKILL.md) teaches it the rules, such
as never to approve its own work. [How to install the skill](docs/install.md#add-the-agent-skill).

Then ask your agent: "Write a plan in Deliver for this work, and show it to me
before you start."

## Read more

- [A longer first try](docs/first-try.md), with a change after the proof
- [Install in detail](docs/install.md)
- [Run a server](docs/server.md) for the web page, or for several agents
- [Upgrade and go back](docs/upgrade.md)
- [All commands](skills/deliver/references/cli-reference.md) and
  [MCP tools](skills/deliver/references/mcp-reference.md)
- [Contribute](CONTRIBUTING.md), [make a release](docs/release.md),
  [report a security problem](SECURITY.md), [changes](CHANGELOG.md)

License: [MIT OR Apache-2.0](LICENSE), your choice. Parts from others have
[their own terms](THIRD_PARTY_NOTICES.md).
