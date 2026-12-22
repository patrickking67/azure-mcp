// Storage accounts and databases with the settings that decide who can reach them. Each setting that
// weakens an account is listed as a finding, worst first. Read-only, from Resource Graph; no keys and no data.

import type { McpServer } from "@modelcontextprotocol/server";
import { dig, propsOf, resolveSubscription, resourceGraph, type JsonObject } from "../../client.js";
import { subscriptionSchema } from "../../tools/shared.js";
import { str } from "../data.js";
import { registerView } from "../shell.js";

const disabled = (v: unknown) => typeof v === "string" && v.toLowerCase() === "disabled";
const oldTls = (v: unknown) => typeof v === "string" && /^(tls)?1[._][01]$/i.test(v);

/** Settings that weaken a storage account. An unset value counts as Azure's permissive default. */
export function storageFindings(p: JsonObject): string[] {
  const out: string[] = [];
  const closed = disabled(p.publicNetworkAccess);
  if (p.allowBlobPublicAccess !== false && !closed) out.push("Anonymous blob access can be turned on");
  if (p.supportsHttpsTrafficOnly === false) out.push("HTTP allowed");
  if (!p.minimumTlsVersion || oldTls(p.minimumTlsVersion)) out.push("TLS below 1.2 allowed");
  if (!closed && str(dig(p, "networkAcls", "defaultAction")) !== "Deny") out.push("Open to all networks");
  if (p.allowSharedKeyAccess !== false) out.push("Account keys work");
  return out;
}

const ENGINES: Record<string, string> = {
  "microsoft.sql/servers": "Azure SQL",
  "microsoft.sql/managedinstances": "SQL Managed Instance",
  "microsoft.dbforpostgresql/flexibleservers": "PostgreSQL",
  "microsoft.dbformysql/flexibleservers": "MySQL",
  "microsoft.documentdb/databaseaccounts": "Cosmos DB",
  "microsoft.cache/redis": "Azure Cache for Redis",
};

/** Settings that weaken a database server. Only what the type reports is judged; an absent setting is not a finding. */
export function databaseFindings(type: string, p: JsonObject): string[] {
  const out: string[] = [];
  const network = p.publicNetworkAccess ?? dig(p, "network", "publicNetworkAccess");
  if (p.publicDataEndpointEnabled === true || (typeof network === "string" && !disabled(network))) out.push("Public network access on");
  if (oldTls(p.minimalTlsVersion) || oldTls(p.minimumTlsVersion)) out.push("TLS below 1.2 allowed");
  if (p.enableNonSslPort === true) out.push("Unencrypted port on");
  if (type === "microsoft.sql/servers" && dig(p, "administrators", "azureADOnlyAuthentication") !== true) out.push("SQL logins allowed");
  if (type === "microsoft.documentdb/databaseaccounts" && p.disableLocalAuth !== true) out.push("Account keys work");
  return out;
}

const FINDINGS_JS = `
const findings = (v) => v && v.length ? v.map((f) => '<span class="badge ' + (/Account keys|SQL logins/.test(f) ? '' : 'warn') + '">' + esc(f) + '</span>').join(' ') : '<span class="badge ok">none</span>';
`;

export function registerStorageView(server: McpServer): void {
  registerView(server, {
    name: "View_Storage",
    title: "Storage Accounts",
    description:
      "Interactive storage account board: SKU, kind, region and access tier, with the settings that weaken each account (anonymous blob access, HTTP, old TLS, open to all networks, account keys), most findings first. " +
      "Read-only; no keys or blobs are read. The same data is returned as JSON for hosts without MCP Apps.",
    inputSchema: { ...subscriptionSchema },
    invoking: "Reading storage accounts…",
    invoked: "Storage accounts ready",
    page: {
      title: "Azure Storage Accounts",
      script: `${FINDINGS_JS}
boot((root, view) => {
  const d = view.data;
  root.innerHTML = '<h1>Storage accounts <span class="badge">' + d.count + '</span><span class="badge ' + (d.with_findings ? 'warn' : 'ok') + '">' + d.with_findings + ' with findings</span>' + (d.truncated ? '<span class="badge warn">truncated</span>' : '') + '</h1><div id="list"></div>';
  table($('#list'), d.storage_accounts ?? [], [
    { key: 'name', label: 'Name' },
    { key: 'findings', label: 'Findings', render: findings },
    { key: 'sku', label: 'SKU' }, { key: 'kind', label: 'Kind' }, { key: 'access_tier', label: 'Tier' }, { key: 'location', label: 'Region' }, { key: 'resource_group', label: 'Resource group' },
  ], { sortKey: null, placeholder: 'Filter accounts or findings…', empty: 'No storage accounts in this subscription.' });
});
`,
    },
    load: async ({ subscription_id }) => {
      const sub = await resolveSubscription(subscription_id);
      const { rows, truncated } = await resourceGraph([sub], "resources | where type =~ 'microsoft.storage/storageaccounts' | project id, name, resourceGroup, location, kind, sku, properties | order by name asc");
      const accounts = rows.map((r) => ({
        id: str(r.id),
        name: str(r.name),
        findings: storageFindings(propsOf(r)),
        sku: str(dig(r, "sku", "name")),
        kind: str(r.kind),
        access_tier: str(propsOf(r).accessTier),
        location: str(r.location),
        resource_group: str(r.resourceGroup),
      }));
      accounts.sort((a, b) => b.findings.length - a.findings.length);
      return { subscription_id: sub, count: accounts.length, with_findings: accounts.filter((a) => a.findings.length).length, truncated, storage_accounts: accounts };
    },
  });
}

export function registerDatabaseView(server: McpServer): void {
  registerView(server, {
    name: "View_Databases",
    title: "Databases",
    description:
      "Interactive database board across engines: Azure SQL, SQL Managed Instance, PostgreSQL, MySQL, Cosmos DB and Azure Cache for Redis, with version, state and the settings that weaken each server (public network access, old TLS, unencrypted port, password or key sign-in), most findings first. " +
      "Read-only; no data or credentials are read. The same data is returned as JSON for hosts without MCP Apps.",
    inputSchema: { ...subscriptionSchema },
    invoking: "Reading databases…",
    invoked: "Databases ready",
    page: {
      title: "Azure Databases",
      script: `${FINDINGS_JS}
boot((root, view) => {
  const d = view.data;
  root.innerHTML = '<h1>Databases <span class="badge">' + d.count + '</span>' + Object.entries(d.by_engine ?? {}).map(([k, n]) => '<span class="badge">' + esc(k) + ' ' + n + '</span>').join('')
    + '<span class="badge ' + (d.with_findings ? 'warn' : 'ok') + '">' + d.with_findings + ' with findings</span>' + (d.truncated ? '<span class="badge warn">truncated</span>' : '') + '</h1><div id="list"></div>';
  table($('#list'), d.databases ?? [], [
    { key: 'name', label: 'Server' }, { key: 'engine', label: 'Engine' },
    { key: 'findings', label: 'Findings', render: findings },
    { key: 'state', label: 'State', render: (v) => v ? '<span class="badge ' + (v === 'Ready' ? 'ok' : stateClass(v)) + '">' + esc(v) + '</span>' : '<span class="muted">—</span>' },
    { key: 'version', label: 'Version' }, { key: 'sku', label: 'SKU' }, { key: 'location', label: 'Region' }, { key: 'resource_group', label: 'Resource group' },
  ], { sortKey: null, placeholder: 'Filter servers or findings…', empty: 'No database servers in this subscription.' });
});
`,
    },
    load: async ({ subscription_id }) => {
      const sub = await resolveSubscription(subscription_id);
      const types = Object.keys(ENGINES).map((t) => `'${t}'`).join(", ");
      const { rows, truncated } = await resourceGraph([sub], `resources | where type in~ (${types}) | project id, name, type = tolower(type), resourceGroup, location, sku, properties | order by name asc`);
      const databases = rows.map((r) => {
        const p = propsOf(r);
        const type = str(r.type) ?? "";
        return {
          id: str(r.id),
          name: str(r.name),
          engine: ENGINES[type] ?? type,
          findings: databaseFindings(type, p),
          state: str(p.state) ?? str(p.provisioningState),
          version: str(p.version) ?? str(p.redisVersion),
          sku: str(dig(r, "sku", "name")) ?? str(dig(p, "sku", "name")),
          location: str(r.location),
          resource_group: str(r.resourceGroup),
        };
      });
      databases.sort((a, b) => b.findings.length - a.findings.length);
      const byEngine: Record<string, number> = {};
      for (const db of databases) byEngine[db.engine] = (byEngine[db.engine] ?? 0) + 1;
      return { subscription_id: sub, count: databases.length, with_findings: databases.filter((x) => x.findings.length).length, by_engine: byEngine, truncated, databases };
    },
  });
}
