---
name: azure
description: Operates Microsoft Azure and Entra ID through the Azure MCP server and routes to the right Azure workflow skill. Use for any Azure or Entra question or change (subscriptions, tenants, resource groups, VMs, App Service, AKS, storage, networking, Key Vault, RBAC and access, locks, deployments, costs, Advisor, Defender, users and groups, az CLI commands), and first in any multi-step Azure task.
---

# Azure

The `azure` MCP server reads and operates Azure and Entra ID as one of several identities: the user's own `az login` (profile `cli`) or a service principal per tenant. It also proxies every tool of Microsoft's Azure MCP Server under its own name.

## Pick the identity first

- Every tool takes an optional `profile`: a configured profile name or its tenant id. Omit it for the default.
- When the user names a client, tenant or directory, call `List_Tenant_Profiles` and pass the matching `profile`. Never guess between similar names; ask.
- Pass `subscription_id` when the user names a subscription. `List_Subscriptions` shows what the identity can reach.
- `Status_Server` explains the configuration without calling Azure. `Test_Connection` proves the identity works. Start there when anything fails with an auth error.

## Use a workflow skill for multi-step work

Microsoft's Azure skills ship with this server. For a task with several steps, run the matching one rather than improvising:

| Task | Skill |
| --- | --- |
| Build or deploy an app to Azure | `azure-prepare`, then `azure-validate`, then `azure-deploy` |
| Something is failing or slow | `azure-diagnostics` (`appinsights-instrumentation` to add telemetry) |
| Cost, spend forecast, waste | `azure-cost` |
| Compliance, security posture, best-practice review | `azure-compliance`, `azure-reliability` |
| Access and roles | `azure-rbac`, `entra-app-registration` |
| Quotas, regions, VM sizes | `azure-quotas`, `azure-compute` |
| Find or diagram resources | `azure-resource-lookup`, `azure-resource-visualizer` |
| AKS, storage, messaging, Kusto, AI, Foundry | `azure-kubernetes`, `azure-storage`, `azure-messaging`, `azure-kusto`, `azure-ai`, `microsoft-foundry` |
| Migrate or upgrade | `azure-cloud-migrate`, `azure-upgrade` |

Hosts with native skills load these directly. Elsewhere, `List_Azure_Skills` lists them and `Get_Azure_Skill` reads one, then its reference files only when the skill points at them. Microsoft's skills name tools as `mcp_azure_mcp_<x>` or `azure__<x>`; on this server that is the tool `<x>` (`aks`, `monitor`, `quota`, ...). Everything under "Gates" and "Before changing anything" below still applies while following them.

## Pick the tool

1. A dedicated tool when one fits: `List_*`, `Get_*`, `Query_Costs`, `Resource_Graph_Query`, `Query_Log_Analytics`, `List_Entra_*`, `List_Resource_Locks`, `List_Deployments`, `List_Role_Assignments`; `Create_Role_Assignment` and `Delete_Role_Assignment` for access. They are fast, paged and work across tenants.
2. `Resource_Graph_Query` (KQL) for questions across many resources: "every VM without a backup tag", "public IPs by region".
3. `Az_CLI` for any other read. Pass the words after `az` as an array, for example `["network", "vnet", "peering", "list", "-g", "rg", "--vnet-name", "hub"]`. Run `Az_CLI_Help` first when unsure of arguments.
4. Microsoft's tools (lower-case names: `storage`, `keyvault`, `aks`, `monitor`, `cosmos`, `sql`, ...) for depth inside one service: data-plane queries, diagnostics, Foundry, Grafana, deployments help. Call with `learn: true` first to see the commands and their parameters. If the command is also listed as its own tool (`storage_account_get`), call that directly.
5. `Az_CLI_Run` or `ARM_Request` for creates, updates and deletes nothing else covers. Pass `--yes` where the CLI would prompt and `--no-wait` for long operations.

## Show, don't dump

Open a view when the user wants to look at or act on a set of things:

| Ask | View |
| --- | --- |
| Which tenants and identities work | `View_Tenants` |
| What is in this subscription, what does it cost | `View_Estate`, `View_Costs` |
| VMs or web apps, with start, stop and restart | `View_Virtual_Machines`, `View_Web_Apps` |
| Browse or filter resources | `View_Resources` |
| Defender score and alerts | `View_Security` |
| Locks, and what deployed or failed recently | `View_Governance` |
| Who has which role where, privileged grants first | `View_Access` |
| What is firing, and acknowledge or close it | `View_Alerts` |
| What is open to the internet, public IPs, networks | `View_Network` |
| Storage accounts or databases with weak settings | `View_Storage`, `View_Databases` |
| AKS, Container Apps, registries | `View_Containers` |
| App registration secrets and certificates about to expire | `View_App_Credentials` |
| Find one of Microsoft's commands and run it from a form | `View_Azure_Services` |

Buttons in a view call the same gated tools, so a click is refused exactly as a tool call would be.

## Gates

- The server starts read-only. Writes refuse until `AZURE_MODE=write`. Deletes, stops, deallocations, restarts, resizes, lock removal, revoking access and granting privileged roles (Owner, Contributor, User Access Administrator and any role that can grant access) also need `AZURE_ALLOW_DESTRUCTIVE=true`. Every write takes `confirm: true`.
- When a write is refused, tell the user which setting the refusal names. Do not retry through another tool: the CLI and Microsoft's tools apply the same gates per command.
- Reads that return credentials (storage keys, connection strings, kubeconfig, secret values, app settings, App Configuration values) count as writes. Fetch them only when the user needs the value itself, and never repeat a secret back in full.

## Before changing anything

1. Read the target first (`Get_Resource`, `Get_Virtual_Machine`, `Get_Web_App`) and say what will change.
2. Check `List_Resource_Locks` for the resource group. A `CanNotDelete` or `ReadOnly` lock makes the change fail; removing a lock is its own destructive step and needs the user's explicit yes.
3. For a resource group that is managed by templates, check `List_Deployments`: a change made by hand may be undone by the next deployment.
4. Get the user's yes for that exact change, then call the tool with `confirm: true`.
5. For access changes, prefer the narrowest role and scope that does the job (a data-plane role such as Storage Blob Data Reader on one resource over Contributor on the subscription), and say so if the user asked for more.
6. Afterwards, read the target again or check `List_Activity_Log` from a few minutes before the change, and report the result. Long operations (202 Accepted) finish later; say so.

## Troubleshooting

- `EdgeBlocked` or "JSON is invalid" from the CLI: Azure's front door refused the request. The server already retried; wait a minute and try once more.
- 403 `AuthorizationFailed`: the identity lacks the RBAC role. Name the scope and the action from the error; do not switch identities without asking.
- Empty results: check the subscription and profile in the result before concluding nothing exists.
