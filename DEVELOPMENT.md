# Development

This guide covers local setup, project architecture, and how to contribute to flowlane.

---

## Local setup

```bash
# 1. Clone the repository
git clone <repo-url>
cd flowlane

# 2. Install dependencies
npm install

# 3. Build
npm run build

# 4. Link globally so the `flowlane` command is available everywhere
npm link
```

To verify:

```bash
flowlane --version
```

---

## Scripts

```bash
npm run dev -- tickets     # run via ts-node without building
npm run build              # compile TypeScript to dist/
npm run build:watch        # watch mode
npm test                   # discover and run all tests under tests/
npm run clean              # remove dist/
```

---

## Publishing boundary

Production TypeScript lives under `src/` and is compiled to `dist/`. Tests live under `tests/` and are intentionally outside the production compiler input. `npm test` discovers every `*.test.ts` file under `tests/` through `tests/run.ts`, so new tests do not require changing the npm script. The `package.json` `files` allowlist publishes only `dist/`, `README.md`, and `LICENSE.md`; `npm run build` clears `dist/` first so stale test output cannot be published.

Verify the package contents without creating an archive:

```bash
npm pack --dry-run
```

---

## Architecture

```
src/
├── index.ts              Entry point & CLI command definitions
├── container.ts          tsyringe DI — lazy ticket + VCS provider factories
├── tokens.ts             DI injection tokens
├── types/index.ts        Shared types (Ticket, PullRequest, FlowlaneConfig, …)
├── config/
│   ├── ConfigService.ts       Multi-profile config — reads/writes config.json
│   ├── providerRegistry.ts    Declarative provider specs (fields, legacy mapping)
│   └── providers.ts           Pure provider resolution + `platform` fallback
├── services/
│   ├── interfaces/       ITicketService, IPRService, IGitService, IConfigService
│   ├── azuredevops/      Azure DevOps ticket + PR service implementations
│   ├── github/           GitHub REST/GraphQL client, issue, and PR services
│   ├── jira/             Jira REST v3 client and ticket service (ticket-only)
│   └── git/              GitService — wraps git CLI via child_process
├── mcp/                  Local MCP server — protocol, stdio transport, tool registry
├── commands/             One file per CLI command
└── utils/
    ├── branch.ts         Branch name generation and ticket ID parsing
    ├── azureBoard.ts     Fetch board columns via Azure DevOps Work API
    └── boardStatusFix.ts Interactive recovery when a status update fails
```

`flowlane mcp` (`src/commands/mcp.ts`) starts a Model Context Protocol server over stdio. `src/mcp/server.ts` is the transport-agnostic JSON-RPC dispatcher (`initialize`, `ping`, `tools/list`, `tools/call`), `src/mcp/stdio.ts` owns the newline-delimited framing and keeps stdout reserved for protocol frames, and `src/mcp/tools.ts` is the tool registry. MCP tool handlers call provider *services* directly — never a `commands/` function, because those print to stdout. See [docs/mcp.md](./docs/mcp.md) for the tool list and the trade-offs behind shipping MCP inside the CLI.

Ticketing and VCS/PR providers are resolved independently via `ticketProvider`/`vcsProvider` (with `platform` as a backward-compatible alias). Each provider has a typed, nested config block (`github`, `azuredevops`, `jira`); legacy flat keys are auto-mapped into those blocks on read. The provider registry (`src/config/providerRegistry.ts`) is the single source of truth for wizard prompts, `config set`, and validation. To add a provider, implement the relevant interface under `src/services/<provider>/`, add a registry entry and a `case` in the matching factory in `src/container.ts` — no command changes are needed. See [docs/adding-a-provider.md](./docs/adding-a-provider.md) for the full checklist. Provider tests belong under `tests/`, are automatically included by `npm test`, mock `fetch`, and must never contact a live repository.

---

## Continuous integration

Two workflows make up CI:

- `.github/workflows/test.yml` — runs `npm ci`, `npm run build`, and `npm test` on **pull requests only** (all branches).
- `.github/workflows/publish.yml` — runs on push to `main` and is its own gate: it runs `npm ci`, `npm test`, and `npm run build` before `npm publish`, so nothing is published unless tests and the build pass. The version bump is committed only after a successful publish.

Because `test.yml` is PR-only, direct pushes to `main` are covered by `publish.yml`'s inline test+build rather than a separate run. Configure the `Test / test` check as required branch protection so PRs cannot merge untested.

---

## Publishing

Publishing to npm is handled automatically by the GitHub Actions workflow on every push to `main`. The workflow uses npm **trusted publishing** (OIDC): the job has `id-token: write`, so GitHub mints a short-lived token for `npm publish` and no long-lived npm credential is stored in GitHub secrets. It runs all tests and the build, publishes only when those steps pass, and only then persists the version bump. If a previous publish failed after its version bump was pushed, the workflow reuses that unpublished version instead of incrementing again.

One-time setup on npmjs.com: on the `flowlane` package page, add a **trusted publisher** for GitHub Actions pointing at this repository's `.github/workflows/publish.yml` on branch `main`. After that no `NPM_TOKEN` secret is needed, so expiring granular access tokens (like the old `flowlanepublish` token) can no longer break releases. If classic token publishing is ever needed again, create a granular token with read/write access to `flowlane`, store it as the `NPM_TOKEN` Actions secret, pass it via `NODE_AUTH_TOKEN` only to npm commands, and rotate it before it expires — never commit the token or print it in logs.

If tests fail, the publish step is never reached. The version commit and push also happen only after npm publish succeeds.

If you need to bump a minor or major version, update `package.json` manually before merging to `main`.
