// Containers in one place: AKS clusters with Start and Stop buttons (Start_AKS_Cluster, Stop_AKS_Cluster),
// Container Apps with their public address, and container registries.

import type { McpServer } from "@modelcontextprotocol/server";
import { dig, isJsonObject, resolveSubscription, resourceGraph, type JsonValue } from "../../client.js";
import { subscriptionSchema } from "../../tools/shared.js";
import { num, str } from "../data.js";
import { registerView } from "../shell.js";
import { ACTION_CSS, ACTION_JS } from "./actions.js";

/** tostring() of a boolean is "true" or "True" depending on the engine. */
const isTrue = (v: JsonValue | undefined) => typeof v === "string" && v.toLowerCase() === "true";

export function registerContainersView(server: McpServer): void {
  registerView(server, {
    name: "View_Containers",
    title: "Containers",
    description:
      "Interactive container board: AKS clusters with power state, Kubernetes version and node count and Start and Stop buttons, Container Apps with running state and public address, and container registries with admin user and network access. " +
      "Read-only to open. The buttons call Start_AKS_Cluster (write gate) and Stop_AKS_Cluster (destructive gate) with confirm: true after a second click. The same data is returned as JSON for hosts without MCP Apps.",
    inputSchema: { ...subscriptionSchema },
    invoking: "Reading containers…",
    invoked: "Containers ready",
    page: {
      title: "Azure Containers",
      css: ACTION_CSS,
      script: `
${ACTION_JS}
boot((root, view) => {
  const d = view.data;
  view.rows = d.clusters ?? [];
  root.innerHTML = '<h1>Containers <span class="badge">' + view.rows.length + ' clusters</span><span class="badge">' + (d.apps ?? []).length + ' apps</span><span class="badge">' + (d.registries ?? []).length + ' registries</span>'
    + (d.truncated ? '<span class="badge warn">truncated</span>' : '') + '</h1><div class="status" id="status" role="status" aria-live="polite"></div>'
    + '<h2>AKS clusters</h2><div id="clusters"></div><h2>Container Apps</h2><div id="apps"></div><h2>Registries</h2><div id="registries"></div>';
  const status = $('#status');
  table($('#clusters'), view.rows, [
    { key: 'name', label: 'Cluster' },
    { key: 'power', label: 'Power', render: (v) => badge(v) },
    { key: 'version', label: 'Kubernetes' }, { key: 'nodes', label: 'Nodes' }, { key: 'location', label: 'Region' }, { key: 'resource_group', label: 'Resource group' },
    { key: 'id', label: '', cls: 'col-actions', render: (_v, r) => '<span class="actions">' + (r.power === 'Running' ? actionButton(r, 'stop', 'Stop') : r.power === 'Stopped' ? actionButton(r, 'start', 'Start') : '') + '</span>' },
  ], {
    placeholder: 'Filter clusters…',
    toolbar: '<button type="button" id="refresh">Refresh</button>',
    empty: 'No AKS clusters.',
    onDraw: (el) => {
      wireActions(el, view, (a) => (a === 'stop' ? 'Stop_AKS_Cluster' : 'Start_AKS_Cluster'), (r) => ({ subscription_id: r.subscription_id, resource_group: r.resource_group, cluster_name: r.name }), status);
      $('#refresh', el).onclick = () => refresh(view, 'View_Containers', status);
    },
  });
  table($('#apps'), d.apps ?? [], [
    { key: 'name', label: 'App' }, { key: 'state', label: 'State', render: (v) => badge(v) },
    { key: 'ingress', label: 'Ingress', render: (v) => '<span class="badge ' + (v === 'external' ? 'warn' : '') + '">' + esc(v) + '</span>' },
    { key: 'address', label: 'Address', render: (v) => '<span class="mono">' + esc(v ?? '—') + '</span>' },
    { key: 'location', label: 'Region' }, { key: 'resource_group', label: 'Resource group' },
  ], { placeholder: 'Filter apps…', empty: 'No Container Apps.' });
  table($('#registries'), d.registries ?? [], [
    { key: 'name', label: 'Registry' }, { key: 'sku', label: 'SKU' },
    { key: 'admin_user', label: 'Admin user', render: (v) => '<span class="badge ' + (v ? 'warn' : 'ok') + '">' + (v ? 'on' : 'off') + '</span>' },
    { key: 'public_access', label: 'Public access' }, { key: 'login_server', label: 'Login server', render: (v) => '<span class="mono">' + esc(v ?? '—') + '</span>' },
    { key: 'location', label: 'Region' }, { key: 'resource_group', label: 'Resource group' },
  ], { placeholder: 'Filter registries…', empty: 'No container registries.' });
});
`,
    },
    load: async ({ subscription_id }) => {
      const sub = await resolveSubscription(subscription_id);
      const { rows, truncated } = await resourceGraph(
        [sub],
        // Only the fields shown: a container app's template can carry plain-text environment values.
        "resources | where type in~ ('microsoft.containerservice/managedclusters', 'microsoft.app/containerapps', 'microsoft.containerregistry/registries') " +
          "| project id, name, type = tolower(type), subscriptionId, resourceGroup, location, sku, powerState = tostring(properties.powerState.code), kubernetesVersion = tostring(properties.kubernetesVersion), agentPools = properties.agentPoolProfiles, " +
          "runningStatus = tostring(properties.runningStatus), provisioningState = tostring(properties.provisioningState), ingressExternal = tostring(properties.configuration.ingress.external), fqdn = tostring(properties.configuration.ingress.fqdn), " +
          "adminUser = tostring(properties.adminUserEnabled), publicAccess = tostring(properties.publicNetworkAccess), loginServer = tostring(properties.loginServer) | order by name asc",
        5000,
      );
      const shared = (r: (typeof rows)[number]) => ({ id: str(r.id), name: str(r.name), location: str(r.location), resource_group: str(r.resourceGroup) });
      return {
        subscription_id: sub,
        truncated,
        clusters: rows.filter((r) => r.type === "microsoft.containerservice/managedclusters").map((r) => ({
          ...shared(r),
          subscription_id: str(r.subscriptionId),
          power: str(r.powerState) ?? "unknown",
          version: str(r.kubernetesVersion),
          nodes: Array.isArray(r.agentPools) ? r.agentPools.filter(isJsonObject).reduce((n, pool) => n + num(pool.count), 0) : 0,
        })),
        apps: rows.filter((r) => r.type === "microsoft.app/containerapps").map((r) => ({
          ...shared(r),
          state: str(r.runningStatus) ?? str(r.provisioningState),
          ingress: isTrue(r.ingressExternal) ? "external" : str(r.fqdn) ? "internal" : "none",
          address: str(r.fqdn),
        })),
        registries: rows.filter((r) => r.type === "microsoft.containerregistry/registries").map((r) => ({
          ...shared(r),
          sku: str(dig(r, "sku", "name")),
          admin_user: isTrue(r.adminUser),
          public_access: str(r.publicAccess),
          login_server: str(r.loginServer),
        })),
      };
    },
  });
}
