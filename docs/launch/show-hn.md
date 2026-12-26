# Show HN

**When to post:** when you have used NovaLit on a real project for a while and agree
with every sentence. See [the full list](README.md#when-to-post).

**Write it again in your own words first.** Hacker News asks for
[no generated or AI-edited text](https://news.ycombinator.com/newsguidelines.html).
This draft was written by an agent, so do not paste it. Use it as a list of what
to say. Read the [Show HN rules](https://news.ycombinator.com/showhn.html) too: be
there to answer, and do not ask friends for votes.

## Title

```text
Show HN: NovaLit – Ask for proof when an agent says it is done
```

## Link

```text
https://github.com/zlnew/novalit
```

## First comment

```text
My agents say "done". I could not trust that without checking everything myself. Maybe the tests never ran. Maybe they ran, and the agent changed the code afterwards.

So I built NovaLit. I write what should be true and what counts as proof. The agent hands in its work with a SHA-256 hash. Whoever runs a check sends the result for that same hash. The task is complete when every result is there, passed, and belongs to this exact version. New work needs new proof. Some checks can be only mine: then NovaLit waits for my yes. I can accept work without proof too, but then it is never shown as proven.

It is one Rust program with a SQLite file on your own computer. Agents use it through MCP or the command line. There is also a web page. It shows each plan as a star that shines as much as is proven, never more.

What it can not do: it runs no tests, and it believes the result it gets. If an agent sends "passed" and that is a lie, NovaLit does not know. It shows the name that sent the result, and says so when the same name did the work. But anybody can write a name.

It is a beta and I am the only user so far. I have not measured how often it catches a "done" that was not true. I have only tried it on Linux x86_64.

The README has a short example you can run in a temporary folder. I would most like to hear where it is only in the way.
```
