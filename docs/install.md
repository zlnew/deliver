# Install NovaLit

NovaLit runs on Linux and macOS, on x86_64 and arm64. Release files exist only
for some of these systems; the others build from source. So far only Linux
x86_64 has been tried. Nobody has checked macOS, Linux arm64 or Windows yet.

Do you use Deliver, the old name of NovaLit? Read [how to move](upgrade.md#from-deliver-to-novalit).

## With one command

```sh
curl -fsSL https://raw.githubusercontent.com/zlnew/novalit/main/get.sh | bash
```

It takes the newest release with a file for your system (a beta only if there is no
finished version), checks it against
`SHA256SUMS.txt` and puts it in `~/.local/bin/novalit`. It installs nothing if the
checksum is wrong. A checksum finds a damaged file. It does not prove who made it.

To choose a version, set `NOVALIT_VERSION`:

```sh
curl -fsSL https://raw.githubusercontent.com/zlnew/novalit/main/get.sh | NOVALIT_VERSION=0.2.0-beta.4 bash
```

If NovaLit is already there, read [upgrade](upgrade.md) first.

## Build from source

This needs Rust 1.88 or newer and a C compiler. The web page is already built.

```sh
git clone https://github.com/zlnew/novalit.git
cd novalit
./install.sh --from-source
```

It builds in `target/` of this folder. Then it does all that is listed below.

## Add the agent skill

`install.sh` in a checkout of the repository installs the binary, the database and
the [agent skill](../skills/novalit/SKILL.md). Look at the plan first; this
writes nothing:

```sh
./install.sh --dry-run
```

Run it without `--dry-run` to download the release of this checkout, with
`--from-source` to build it, or with a release file that you already have:

```sh
./install.sh --archive <file> --checksums SHA256SUMS.txt
```

What the script does:

- It puts the binary in `~/.local/bin/novalit` and creates the database if there
  is none. If there is only a database of Deliver, it copies that one. It does
  not touch a NovaLit database that is already there.
- It copies the skill to `~/.agents/skills/novalit` and links it into each tool that
  has a config folder: Claude Code, Codex, pi, opencode and Antigravity. Use
  `--targets` or `--all` to choose, and `--copy` for copies instead of links.
- It prints the MCP setting for each tool. You add it yourself; the script never
  changes the settings of a tool.
- With `--service` it writes a systemd user unit and a token file (Linux). It does
  not start the server, but prints the command that does.
- It keeps anything of yours that is different and says so. With `--force` it moves
  the old one to `~/.novalit-backup` and then replaces it.
- It writes only in your home folder, in the folder that you choose with
  `--prefix`, and in `target/` with `--from-source`.

On Linux it takes the musl file, which does not need glibc. If the release has
only the gnu file, it takes that one and says so; it needs a Linux with glibc.

`./install.sh --help` lists all options. Why it works this way is in the
[install notes](install-notes.md).

## Check it

```sh
novalit doctor
```

`quick_check: ok` and `grant_chain_ok: true` mean that the database is healthy.
Without `NOVALIT_DB` or `--db`, the database is `novalit/novalit.db` in the data
folder of your user. The first command that needs it creates it.
