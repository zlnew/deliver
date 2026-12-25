# The official MCP registry

**When to publish:** when you have used Deliver on a real project for a while and
agree with every sentence. See [the full list](README.md#when-to-post). Nothing has
been published. This page was written from the registry's own documentation on
26 December 2026.

The [registry](https://modelcontextprotocol.io/registry/about) is a public list of
MCP servers. It stores a description and where to get the server, not the program.
It is still in preview: its documentation says that breaking changes or data resets
may happen.

## What it needs

- **A name that you own.** With a GitHub login it starts with `io.github.zlnew/`.
  See [authentication](https://modelcontextprotocol.io/registry/authentication).
- **A `server.json`** with a name, a description of
  [100 characters at most](https://modelcontextprotocol.io/registry/quickstart), and
  a version.
- **A way to get it.** This is a package, a public server address, or
  [an HTTPS page with instructions](https://github.com/modelcontextprotocol/registry/blob/main/docs/reference/server-json/official-registry-requirements.md)
  for a server that people set up by hand.
- **A new version for each change.** A published version
  [can not be changed](https://modelcontextprotocol.io/registry/versioning). Beta
  versions such as `1.0.0-beta.1` are fine.

## What is missing here

There is no `server.json`, and no package of a
[type that the registry knows](https://modelcontextprotocol.io/registry/package-types).
Our release file is the bare program, and that is not one of them.

| Way | What is missing | Good to know |
|---|---|---|
| Page with instructions | Only `server.json` | People install Deliver as the README says |
| MCPB file on a GitHub release | A `.mcpb` file (a zip with the program and a `manifest.json`), its SHA-256, and a step in the release script | No Rust needed, but one program for each system |
| Cargo | All crates on crates.io (now `publish = false`), and a visible `mcp-name:` line in the package README | The name `deliver-cli` is already taken there. People need Rust |
| Docker image | An image with a label that holds the server name | The database must be kept outside the container |
| Public server | Not for us | Deliver runs on your own computer |

With a package there is one more gap. A project can be created only with the
command line, not over MCP. Somebody who gets Deliver only through an MCP tool
can not start.

## The simplest way

Start with the page with instructions. It needs no new package and nothing in
the release. This is the whole file; put in the version that is released:

```json
{
  "$schema": "https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json",
  "name": "io.github.zlnew/deliver",
  "title": "Deliver",
  "description": "Asks for proof of this exact version when an agent says the work is done.",
  "repository": {
    "url": "https://github.com/zlnew/deliver",
    "source": "github"
  },
  "version": "0.2.0-beta.3",
  "websiteUrl": "https://github.com/zlnew/deliver#connect-an-agent"
}
```

Decide first if the name Deliver stays. The name in the list is part of what can
not be changed later.

Then the owner, and only the owner, installs `mcp-publisher` as the
[quickstart](https://modelcontextprotocol.io/registry/quickstart) says, and runs this in
the folder with `server.json`:

```sh
mcp-publisher validate
mcp-publisher login github
mcp-publisher publish
```
