# MCP server (local agent support)

`flowlane mcp` starts a [Model Context Protocol](https://modelcontextprotocol.io) server on stdio so a local
AI agent — Claude Code, Cursor, Claude Desktop, Zed, or any other MCP client — can list tickets, start work on
one, open the pull request, and work through review threads without shelling out and parsing terminal output.

The server is **local only**: it speaks JSON-RPC 2.0 over the stdin/stdout of the process the MCP client spawns.
It opens no port and accepts no network connections. Credentials and provider settings come from the same
`~/.config/flowlane/config.json` (or repo `.flowlane`) the CLI uses, so nothing new needs to be stored.

---

## Which approach, and why

Four ways to give an agent access to flowlane were on the table.

| Option | What it means | Why it was not chosen |
|--------|---------------|-----------------------|
| **Built-in stdio MCP server** (`flowlane mcp`) | One subcommand inside the existing package that reuses the DI container and provider services | — **(chosen)** |
| Separate `flowlane-mcp` package | A second npm package wrapping the CLI | A second release surface and version drift against the CLI it wraps; the CLI already owns the config, the provider services, and the error messages |
| Generic shell-command MCP bridge | Point a third-party "run a command" MCP server at `flowlane ... --json` | Pushes the work onto the agent: it has to compose CLI strings, quote arguments, and parse `--json` output, and the tools are untyped; also adds a third-party dependency to the loop |
| Agent instructions only (`AGENTS.md` + `--json`) | Document the CLI as the agent interface | No protocol, so no tool schemas and no structured errors; it is a supplement to MCP, not a replacement (see [Scripting & automation](../README.md#scripting--automation)) |

The built-in server won because it adds no dependency (`dependencies` is unchanged — the JSON-RPC layer is ~350
lines), it reuses the provider services directly instead of re-running the binary, and it keeps today's behaviour
for scripts: the CLI is untouched apart from one new subcommand.

---

## Use it

```bash
flowlane mcp          # speaks MCP on stdio; run it from the repository you want it to act on
```

Register it with a client. Claude Code:

```bash
claude mcp add flowlane -- flowlane mcp
```

Claude Desktop, Cursor, Zed and similar clients take a JSON entry:

```json
{
  "mcpServers": {
    "flowlane": {
      "command": "flowlane",
      "args": ["mcp"],
      "cwd": "/absolute/path/to/your/repo"
    }
  }
}
```

`cwd` matters: the server inherits it, and `start_work`/`pr_create` create branches and open PRs in *that* git
repository. When a tool omits a ticket or PR ID, flowlane derives it from that repository's current branch, exactly
like the CLI does.

Supported protocol revisions: `2024-11-05`, `2025-03-26`, `2025-06-18` (the server echoes the client's version and
falls back to the newest one it knows).

---

## Tools

| Tool | Arguments | Does |
|------|-----------|------|
| `ticket_list` | `user?`, `filter?`, `status?` | Open tickets assigned to you |
| `ticket_describe` | `ticketId?` | Title, type, status, column, assignee, URL, description |
| `ticket_create` | `title`, `description?`, `kind?`, `assignee?`, `labels?`, `parentId?` | Create a ticket/issue |
| `ticket_comment` | `ticketId?`, `text` | Comment on a ticket |
| `ticket_comments` | `ticketId?` | List ticket comments, oldest first |
| `ticket_update_status` | `ticketId?`, `status`, `boardColumn?` | Move the workflow state / board column |
| `start_work` | `ticketId` | Full `flowlane start`: set active state, create and push the branch |
| `pr_create` | `ticketId?`, `sourceBranch?`, `title?`, `description?`, `draft?` | Open the PR that closes the ticket |
| `pr_list` | `mine?`, `draft?` | Active PRs, grouped into yours / to review / other |
| `pr_threads` | `prId?`, `all?` | Review comment threads |
| `pr_files` | `prId?` | Files changed in the PR |
| `pr_comment` | `text`, `prId?`, `file?`, `line?`, `endLine?` | Comment, optionally inline on a file |
| `pr_thread_reply` | `threadId`, `text`, `prId?` | Reply to a thread |
| `pr_thread_resolve` | `threadId`, `prId?` | Resolve a thread |
| `config_show` | — | Active profile, providers, user, base branch, working directory (never tokens) |

`ticketId?` and `prId?` fall back to the current branch. Mutating tools return a small JSON result that says what
changed; failures come back as a tool result with `isError: true` and the same message the CLI would print, so the
agent can react instead of crashing.

Example session:

```
ticket_list → ticket_describe → start_work → (agent edits, commits, pushes) → pr_create
→ pr_list → pr_threads → pr_comment / pr_thread_reply / pr_thread_resolve
```

---

## Behaviour notes

- **stdout is protocol.** Only JSON-RPC frames are written there; progress, hooks, and warnings go to stderr. Any
  library that prints to stdout is redirected to stderr while the server runs, so a stray `console.log` cannot
  corrupt the stream.
- **Post-action hooks still run** but their output is attached to stderr for the same reason. `hookAfterBranch`,
  `hookAfterStart`, `hookAfterPR`, and `hookAfterComment` fire the same way they do from the CLI.
- **No config, no tools.** If `flowlane init` has never run, the server starts and reports the problem through every
  tool instead of launching the interactive wizard.
- **No TUI.** The server never prompts; it fails with a message when it needs a value. Pass `prId`/`ticketId`
  explicitly when the branch has no ID.
- **Interactive-only commands stay in the terminal.** `flowlane tickets`, `pr review`, `pr vote`, `pr complete`,
  `pr abandon`, `pr publish`, `init`, and the profile commands are not exposed as tools.

---

## Adding a tool

1. Add an entry to `createFlowlaneTools()` in `src/mcp/tools.ts` — `name`, `description`, `inputSchema`, and a
   `handler` that resolves a service from the container (never a command, which prints to stdout).
2. Reuse the argument helpers in `src/mcp/args.ts` so bad arguments fail with a readable message.
3. Cover the shape in `tests/mcp/`. The registry test in that folder enforces unique snake_case names,
   `additionalProperties: false`, and that every `required` key is declared.
