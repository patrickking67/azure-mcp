# AGENTS.md

Guide for coding agents working on this repository. Humans: start with [README.md](README.md) and [CONTRIBUTING.md](CONTRIBUTING.md).

## What this is

A TypeScript MCP server for Microsoft Azure and Entra ID (server name "Azure"). 122 own tools plus every tool of Microsoft's Azure MCP Server (`@azure/mcp`, pinned, proxied one-to-one on stdio: 74 in its default namespace layout, 578 commands; the `both` layout, the `.mcpb` default, lists the commands and the service routers together). Read tools, write tools behind `AZURE_MODE=write`, destructive tools also behind `AZURE_ALLOW_DESTRUCTIVE=true`, 16 MCP Apps views, 29 agent skills (this project's `azure` skill plus Microsoft's vendored Azure skills, served as prompts, resources and `List_Azure_Skills`/`Get_Azure_Skill`, and bundled in every package), the Azure CLI one-to-one through a per-command policy classifier, and named tenant profiles (service principals per tenant plus the az login) selected per call with `profile`. Two transports: stdio (`dist/index.js`) and Streamable HTTP behind Entra ID (`dist/remote.js`).

Security is the point of the project. The gates and the CLI classifier must never get weaker.

## Stack

- Node.js 20+ (CI runs 22, 24 and 26; the Docker image is on 26), ESM, TypeScript strict, `tsc` to build. npm with `package-lock.json`. ESLint 10 needs Node 20.19+.
- Runtime deps: `@modelcontextprotocol/server` (MCP TypeScript SDK 2), `@modelcontextprotocol/node` (the Streamable HTTP transport for `node:http`), `@modelcontextprotocol/ext-apps`, `zod`, `jose`. No others without asking. `@modelcontextprotocol/client` is a dev dependency for the tests and `scripts/sync-manifest.mjs`.
- Tests: `node:test` against the built `dist/`.
- Lint: ESLint flat config (`eslint.config.mjs`) with typescript-eslint `recommendedTypeChecked` for `src/` and `@eslint/js` recommended for the `.mjs` scripts and tests. Fix findings; do not add disable comments without a reason next to them.
- esbuild bundles the plugin server; `@anthropic-ai/mcpb` packs the Claude Desktop bundle.

## Layout

| Path | What |
| --- | --- |
| `src/index.ts`, `src/remote.ts` | stdio and HTTP entry points |
| `src/server.ts` | builds the one tool surface both transports share |
| `src/gate.ts` | the write and destructive gates, `confirm`, annotations |
| `src/cli-policy.ts` | classifies every `az` argv: read, write, destructive, sensitive, blocked |
| `src/az.ts` | finds and runs `az` (argv only, empty sandbox cwd) |
| `src/tools/define.ts` | `defineTool`: every tool registers here, so tier, gate and confirm cannot be skipped |
| `src/schema.ts` | wraps a tool's zod shape for the SDK and keeps the advertised JSON Schema on draft-07, so the tool listing does not move with the SDK |
| `src/tools/*.ts` | the tools, by area; `cli.ts` is `Az_CLI`, `Az_CLI_Run`, `Az_CLI_Help`; `locks.ts` is locks and deployments; `access.ts` is role assignments; `alerts.ts` is the state of fired alerts |
| `src/skills.ts` | finds `plugin/skills` next to the server and serves every skill as tools, prompts and resources; reads only files listed at start-up |
| `src/apps/` | MCP Apps views: `shell.ts` (shared HTML, CSS, table, boot, tenant bar), `views/*.ts` |
| `src/profiles.ts` | tenant profiles from settings slots or `AZURE_TENANT_PROFILES`; `withProfile`/`currentProfile`; `describeProfiles` is the only user-facing form (no secrets) |
| `src/upstream/` | Microsoft's Azure MCP Server: `register.ts` (proxy tools, per-command gate, sensitive reads), `overlap.ts` (own tool to Microsoft command map), `runner.ts` (one azmcp per profile), `rpc.ts` (raw JSON-RPC client), `generated/catalog.json` (snapshot from `npm run upstream:sync`) |
| `src/apps/generated/runtime.ts` | inlined ext-apps browser runtime (generated) |
| `src/auth.ts`, `src/entra.ts`, `src/client.ts` | tokens, Entra validation, ARM/Graph/Key Vault/Log Analytics clients |
| `test/` | `cli-policy.test.mjs` (classifier), `upstream.test.mjs` (overlap map, service ownership, sensitive reads), `smoke.test.mjs` (stdio + fake az), `tool-listing.test.mjs` (full `tools/list` snapshot), `remote.test.mjs`, `az.test.mjs`, `client.test.mjs`, `locks.test.mjs`, `access.test.mjs`, `views.test.mjs` (view loaders and `Set_Alert_State` against `fixtures/fake-azure.mjs`) |
| `test/fixtures/tool-listing.json` | the pinned tool listing; rewrite on purpose with `UPDATE_TOOL_LISTING=1 node --test test/tool-listing.test.mjs` |
| `test/fixtures/fake-azure.mjs` | preloaded with `node --import`; answers ARM, Resource Graph and Graph calls from canned data and logs each request |
| `test/fixtures/fake-az.mjs` | stands in for `az`; echoes argv as JSON |
| `plugin/` | Claude Code / Codex plugin; `plugin/server/azure-mcp.mjs` is a committed esbuild bundle; `plugin/plugin.json` carries the Codex listing and icon under `extensions.com.openai` |
| `plugin/skills/azure/SKILL.md` | this project's skill: one source for the plugins, the server's `azure` prompt and resource, and `manifest.json` `prompts` |
| `plugin/skills/<other>/`, `plugin/vendor/` | Microsoft's Azure skills, vendored verbatim by `npm run skills:vendor`; the lock file holds the version and per-file hashes |
| `manifest.json` | `.mcpb` manifest; its tool list and prompts are synced from the server |
| `infra/`, `Dockerfile`, `scripts/deploy-azure.sh`, `scripts/entra-setup.sh` | remote deployment |

## Commands

Run from the repo root. All of these work offline except `mcpb:pack` (needs the npm registry) and the deploy scripts (need Azure).

```bash
npm ci                 # install from the lockfile
npm run check          # the one gate: typecheck + lint + test + manifest:check. Run before every commit.
npm run typecheck      # tsc --noEmit
npm run lint           # eslint .
npm test               # build, plugin bundle check, all tests
npm run build          # tsc to dist/
npm run plugin:build   # rebuild plugin/server/azure-mcp.mjs; required after any src/ change
npm run manifest       # rewrite manifest.json tools and prompts after adding or renaming a tool or editing the skill
npm run skills:vendor -- <azure-skills checkout>  # refresh Microsoft's skills (then npm run manifest)
npm run skills:check   # skills valid, vendored copy unmodified
npm run upstream:sync  # re-snapshot Microsoft's tool catalog after changing the pinned @azure/mcp version
npm run mcpb:pack      # build, sync manifest, validate, write azure.mcpb (gitignored)
npm run plugin:zips    # azure-codex.zip and azure-skill.zip (gitignored)
npm run release:pack   # all three release downloads
npm run apps:runtime   # re-inline the ext-apps runtime after upgrading @modelcontextprotocol/ext-apps
npm start              # stdio server from dist/
```

`npm test` fails if `plugin/server/azure-mcp.mjs` is stale; `npm run check` also fails if `manifest.json` is. Commit the rebuilt bundle with the source change that caused it.

Local HTTP: `.claude/launch.json` starts `dist/remote.js` on port 4107 with placeholder Entra ids. `/` and `/healthz` answer 200; `/mcp` answers 401 without a real tenant.

## Rules

- Never run anything against a real Azure subscription or tenant. Tests use `AZ_PATH=test/fixtures/fake-az.mjs` and never sign in. If you need to see how `az` parses something, use a throwaway `AZURE_CONFIG_DIR` with no sign-in.
- Any change to `src/cli-policy.ts`, `src/gate.ts`, `src/tools/define.ts`, `src/tools/cli.ts`, `src/tools/access.ts` (privileged-role policy) or `src/skills.ts` (file access) needs a test that fails without it. Cover case, abbreviations, repeated flags, quoting, global options between command words, `@file` and path values, and commands that print tokens or keys.
- The classifier fails closed: when unsure, classify higher or block. Never move a command to a lower tier to make it convenient.
- Classify exactly the argv that will run, including anything the server appends.
- New tools go through `defineTool` (or `registerView` for views) and carry their `az` equivalent.
- Views are vanilla HTML/CSS/JS template strings in `src/apps/`. No framework, CDN or build step. Buttons call the same gated tools; keep WCAG AA contrast, visible focus and keyboard access.
- No secrets, tenant ids, subscription ids or real resource names anywhere. Use `00000000-0000-0000-0000-000000000000` and `contoso.example`.
- No new runtime dependencies, no major upgrades, no new tooling without asking.
- Conventional Commits, one logical change per commit, `npm run check` green at every commit. No AI attribution in commits, PRs or files.

## Do not touch

- Vendored skills in `plugin/skills/` (everything but `azure/`) and `plugin/vendor/`: change them upstream and run `npm run skills:vendor`.

- `src/apps/generated/` and `plugin/server/azure-mcp.mjs` by hand: regenerate them.
- `package-lock.json` except through npm.
- `infra/main.bicepparam` and `.env*` (gitignored, may hold real ids).
- Repository settings, secrets, branch protection.

## Shipping

1. Branch from `main` (`feat/`, `fix/`, `docs/`, `chore/`).
2. Change, add tests, `npm run plugin:build`, `npm run manifest` if the tool list or the skill changed.
3. `npm run check`. Update `CHANGELOG.md` under `[Unreleased]`.
4. Push and open a PR against `main`. CI runs `npm run check` on Node 22, 24 and 26.
5. Releases: bump the version in `package.json`, `manifest.json`, `src/version.ts`, `plugin/plugin.json`, `plugin/.claude-plugin/plugin.json` and `.claude-plugin/marketplace.json`, rebuild the plugin, move `[Unreleased]` to the new version in `CHANGELOG.md`, tag `vX.Y.Z`, attach `azure.mcpb`, `azure-codex.zip` and `azure-skill.zip` from `npm run release:pack`. Only when the owner asks.

## Definition of done

- `npm run check` passes locally.
- New behaviour has tests; security changes have tests proving the bypass is closed.
- Plugin bundle and manifest are current.
- README, AGENTS.md and CHANGELOG.md match the code.
