# Changelog

All notable changes to this project are listed here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- Tool layout `both` (`AZURE_MCP_TOOL_MODE=both`): all 578 Microsoft commands as tools of their own, plus the service tools that Microsoft's skills name. It is the new default of the `.mcpb`; the server and the plugins keep `namespace`. A service tool resolves its command against the pinned catalog and runs exactly the command it was gated as. An unknown command is refused.
- `View_Alerts`, `View_Network`, `View_Storage`, `View_Databases`, `View_Containers` and `View_App_Credentials`: fired alerts with Acknowledge and Close, rules open to the internet and public IPs, weak storage and database settings, AKS with Start and Stop, and Entra app secrets and certificates by expiry.
- `Set_Alert_State` (write): Acknowledged, Closed or New on a fired alert.

### Security

- In the `all` and `both` layouts, a Microsoft command that changes something or reads a credential carries `anthropic/requiresUserInteraction`, like this server's own write tools.

## [1.2.0] - 2026-12-11

Version 1.1.0 was set in the package but never tagged; its changes ship here.

### Fixed

- A connection reset while a response body streams is retried like any other network error.
- The final edge-block message no longer says nothing changed when an earlier attempt of a change may have reached Azure.
- `View_Governance` and `View_Access` show a failed read as an error, not as zero locks, deployments or assignments; keep failures and privileged grants first until a column is sorted; and say the outcome is unknown (refresh and check) when a change fails after reaching Azure, instead of "Nothing was changed". `Delete_Resource_Lock` no longer reads a 204 as "no lock existed".
- ARM, Graph, Key Vault and Log Analytics calls retry when Azure's front door answers with its HTML "The request is blocked." page (HTTP 403). That block is intermittent and per request, and the request never reaches the service, so any method is retried. Throttling (429) is retried for any method and honours `Retry-After`; 502/503/504 and network errors are retried only for idempotent methods (GET, PUT, DELETE). Up to 7 attempts with exponential backoff and jitter; set `AZURE_HTTP_MAX_ATTEMPTS` (1 to 12) to change it.
- A final edge block is reported as `EdgeBlocked` with a plain explanation and the Ref A id, instead of the raw HTML page.
- `Az_CLI` (read tier) re-runs a command up to 4 times when the CLI reports the edge block as "JSON is invalid". `Az_CLI_Run` writes are not re-run; they get a hint to check whether the change took effect first.

### Security

- Lock, role assignment and resource ids with percent-encoded dot segments (`%2e%2e`) or encoded slashes are refused: `new URL()` resolves them, which could move a lock request from a resource to the subscription. An empty `resource_group` or `resource_id` is refused instead of meaning the whole subscription.
- `List_Deployments` and `View_Governance` return a linked template's address without its query, so a storage SAS signature is never returned.
- `Set_Key_Vault_Secret` is not retried after a network error or 502/503/504: each PUT adds a secret version, so a lost answer must not become a second version.
- `Az_CLI` and `Az_CLI_Run` now classify the argv that actually runs, including the `--subscription` value added from `subscription_id`. Before, `subscription_id: "@/path"` made the ungated read tool read a local file and echo it in the CLI's warning. `subscription_id` values starting with `@`, `~`, `-` or whitespace are refused.
- The CLI classifier reads past global options (`--only-show-errors`, `--verbose`, `--help`, `-o`, `--query`) and `--` between command words, so a token or delete cannot hide behind them. Azure CLI 2.92 rejects these forms today; the classifier no longer relies on that.
- App Service auth settings, backup configuration, mounted storage accounts and `--resolve-keyvault` are credential reads (write tier).
- Refused: `--generate-ssh-keys` (writes into `~/.ssh`), `browse`, `connectedk8s proxy`, `survey`, `devops login`, `devops logout`, `devops configure`.
- Microsoft's Azure MCP Server commands that read secrets without saying so are gated as writes: App Service app settings (`appservice_webapp_settings_get-appsettings`), App Configuration key-values (`appconfig_kv_get`), drill report download URLs and Foundry session file downloads. The sensitive check now splits command names into words, ignores case and surrounding spaces, and applies to unknown commands too.
- A Microsoft router call with `learn: true` and a `command` is classified by the command instead of passing as a read.

### Added

- `List_Resource_Locks` (read), `Create_Resource_Lock` (write) and `Delete_Resource_Lock` (destructive): management locks at subscription, resource group and resource scope. Lock ids, names, group names and resource ids are checked before any request, so a value cannot move the request to another path.
- `List_Deployments` (read): ARM deployments in a resource group or at subscription scope, newest first, with state, duration and the error of a failed one. Parameters and outputs are never returned, because templates pass secrets through them.
- `View_Governance`: an interactive locks and deployments board. Remove calls `Delete_Resource_Lock`, the Add lock form calls `Create_Resource_Lock`, both after a second click and through the same gates; deployments from up to 60 resource groups, failures first.
- The Azure skill (`plugin/skills/azure/SKILL.md`) is rewritten around tenant profiles, Microsoft's tools, the views and a safe-change routine, and ships in every package: the server serves it as the `azure` prompt and the `azure://skills/azure/SKILL.md` resource, `manifest.json` lists it under `prompts` (synced and checked by `npm run manifest`), and the `.mcpb` bundles it.
- `Create_Role_Assignment` (write) and `Delete_Role_Assignment` (destructive) grant and revoke Azure RBAC roles on a subscription, resource group or resource. Granting Owner, Contributor, User Access Administrator, Role Based Access Control Administrator, Reservations Administrator, or a custom role with `*`, `*/write` or `Microsoft.Authorization` writes is gated as destructive, by name before any request and again once a role given by id is read.
- `View_Access`: every role assignment at and below a subscription with the principal's name from Microsoft Graph, privileged grants first, a privileged-only filter, Remove and an Add access form, both through the gated tools after a second click.
- Microsoft's Azure skills ([microsoft/azure-skills](https://github.com/microsoft/azure-skills) 1.1.71, MIT, 28 skills) are vendored unmodified into `plugin/skills/` next to this project's `azure` skill, which now routes multi-step work to them. They call Microsoft's Azure MCP tools, which this server serves under the same names. `npm run skills:vendor` refreshes them; `npm run skills:check` (in `npm run check`) verifies per-file hashes and the Agent Skills name and description rules.
- `List_Azure_Skills` and `Get_Azure_Skill` (read) give hosts without native skills the same progressive disclosure: names and descriptions, then a skill's body, then a reference file only when asked. A path is answered only if it is one of the skill's own files. Every skill is also a prompt and an `azure://skills/<name>/SKILL.md` resource, and the remote image carries the skills too.
- `npm run plugin:zips` writes `azure-codex.zip` (the plugin folder for Codex and the ChatGPT desktop app) and `azure-skill.zip` (the skill for Claude's Skills upload); `npm run release:pack` builds those and `azure.mcpb`.
- `plugin/plugin.json` carries the Codex and ChatGPT listing under `extensions.com.openai.interface`: display name, descriptions, starter prompts, brand colour, and the Azure icon as `composerIcon` and `logo`. The `.mcpb` declares the Azure icon at 512 and 256 pixels for light and dark themes.

- GitHub Pages site (`site/`, deployed by `.github/workflows/pages.yml`) with the safety model, install steps and features.
- Microsoft's Azure MCP Server is pinned at `@azure/mcp` 4.0.0-beta.9: 74 service tools and 575 commands, adding `adme`, `dashboards` (Azure Monitor dashboards with Grafana), `deviceprovisioning`, `netappfiles` and `resiliencyagent`, plus new Advisor, Monitor, IoT Hub, Azure Backup and storage commands. Advisor's list inputs are now arrays (`subscriptions`, `resource-types`).
- `src/upstream/overlap.ts` maps each dedicated tool to the Microsoft command that does the same job. The `azure://reference/api` resource and the server instructions use it, and a test fails if a catalog sync removes a mapped command.
- `View_Azure_Services`: searches every command across all services, filters by tier, shows the dedicated tool that does the same job, reads parameter forms from the pinned catalog (no azmcp start for a form, and it now works in the `all` layout), takes object and array parameters, keeps entered values, shows the exact tool call, and renders list results as a sortable table. Its tool takes `command` to return one command's schema.
- `npm run upstream:sync` refuses to write a catalog that lost a whole command group the current one has (a remote Microsoft server that had not connected yet); `--allow-removed` accepts a real removal.

### Changed

- Microsoft's Azure MCP Server is pinned at `@azure/mcp` 4.0.0-beta.10: 578 commands, adding `amgmcp_log_analytics_list_tables`, `amgmcp_log_analytics_search` and `monitor_healthmodels_inspect` (all read).
- Dependency updates: `jose` 6.3.1, `eslint` 10.17, `typescript-eslint` 8.75, `@types/node`, and the transitive `cross-spawn` 7.1.2, `minimatch` 11.0.12 and `node-forge` 1.4.4.
- Plugin and marketplace versions now match the server version.
- `manifest.json` inlines only this project's own skill prompt and sets `prompts_generated`; the server provides Microsoft's skill prompts at runtime instead of a second 200 KB copy.
- Moved from `@modelcontextprotocol/sdk` 1 to the MCP TypeScript SDK 2 split packages (`@modelcontextprotocol/server` 2.4, `@modelcontextprotocol/node` 2.1) and `@modelcontextprotocol/ext-apps` 2.0. Tool names, descriptions and input schemas are byte-identical to the previous release; the input schemas keep the draft-07 dialect they have always declared. The only change in the tool listing is that entries no longer carry `execution.taskSupport`, which SDK 2 dropped along with experimental tasks.
- An argument that fails validation is still refused with `isError`, but the SDK words the message differently (`confirm: Invalid input: expected true` instead of `MCP error -32602: ... expected true at confirm`).
- The server still speaks protocol revisions up to 2025-11-25. Serving the 2026-07-28 revision is a separate change.
- CI also tests Node 26, the version the Docker image runs.
- MCP Apps views: WCAG AA status colours in light and dark, visible focus rings, keyboard-sortable headers with `aria-sort`, labelled filters, an action column that stays in view on narrow screens, and empty and error states that say what to do next.
- `npm run check` runs everything CI runs (typecheck, lint, tests, manifest check); the type-check-only script is now `npm run typecheck`.

### Fixed

- README tool counts were stale: 105 dedicated tools (79 read, 8 views, 7 write, 11 destructive), and the views list now includes `View_Tenants` and `View_Azure_Services`.
- Tool output no longer shows `[object Object]` when Azure returns an object where a string was expected (power state, subscription ids, cost columns, token errors).
- `azRun` always rejects with an `Error`, and the remote HTTP server catches a rejection that escapes its request handler instead of leaving it unhandled.

### Added

- ESLint (`npm run lint`) with typescript-eslint type-checked rules, run by `npm run check` and CI.
- A test that a write without `confirm: true` is refused even with both gates open.
- A snapshot test of the full tool listing (names, descriptions, input schemas, annotations), so an upgrade cannot change what clients see without the diff showing up in review.
- `AGENTS.md`, `CLAUDE.md`, `llms.txt`, this changelog, `.editorconfig`, `.gitattributes`, CODEOWNERS, Dependabot, issue and PR templates, and a `.claude/launch.json` for the local HTTP transport.

## [1.0.0] - 2026-10-26

### Added

- The Azure CLI one-to-one: `Az_CLI` (reads), `Az_CLI_Run` (classified per command), `Az_CLI_Help`.
- Six MCP Apps views: estate, virtual machines, web apps, costs, resources, security.
- Remote lane on Azure Container Apps behind Entra ID with on-behalf-of tokens and app roles.
- Claude Code, Codex and ChatGPT desktop plugins.

### Security

- CLI policy hardening from review: vault reads through `az rest` gated, local paths refused, the CLI run in an empty sandbox directory, `..` segments refused anywhere.
- After 1.0.0 on `main`: command words matched case-insensitively, non-ASCII command words refused, long-option abbreviations and repeated options checked.
- MIT license, SECURITY.md, CONTRIBUTING.md and CI added after the tag.

## [0.3.0] - 2026-07-24

### Added

- First public commit (untagged): 91 tools across ARM and Microsoft Graph with read and write gates, the `.mcpb` bundle, Windows Azure CLI resolution.

[Unreleased]: https://github.com/patrickking67/azure-mcp/compare/v1.2.0...HEAD
[1.2.0]: https://github.com/patrickking67/azure-mcp/compare/v1.0.0...v1.2.0
[1.0.0]: https://github.com/patrickking67/azure-mcp/releases/tag/v1.0.0
[0.3.0]: https://github.com/patrickking67/azure-mcp/commits/13c412d
