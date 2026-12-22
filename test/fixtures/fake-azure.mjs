// Preloaded with `node --import`: answers the server's HTTPS calls from canned data, so the view loaders and
// ARM tools run end to end without Azure. Every request is appended to FAKE_AZURE_LOG as one JSON line.
import { appendFileSync } from "node:fs";

const SUB = "00000000-0000-0000-0000-000000000000";
const res = (type, name, properties, extra = {}) => ({ id: `/subscriptions/${SUB}/resourceGroups/rg/providers/${type}/${name}`, name, type: type.toLowerCase(), subscriptionId: SUB, resourceGroup: "rg", location: "westus2", properties, ...extra });
const rule = (name, priority, access, ports, source = "*") => ({ name, properties: { priority, access, direction: "Inbound", protocol: "Tcp", sourceAddressPrefix: source, sourcePortRange: "*", destinationAddressPrefix: "*", destinationPortRanges: ports } });
const alert = (n, state, severity) => ({ id: `/subscriptions/${SUB}/providers/Microsoft.AlertsManagement/alerts/11111111-1111-1111-1111-11111111111${n}`, name: `alert-${n}`, subscriptionId: SUB, severity, condition: "Fired", state, target: "vm1", targetGroup: "rg", service: "Platform", rule: "/x/cpu", firedAt: "2026-01-01T00:00:00Z" });

const graphRows = (query) => {
  if (query.includes("microsoft.network/")) return [
    res("Microsoft.Network/networkSecurityGroups", "nsg1", { securityRules: [rule("web", 200, "Allow", ["443"]), rule("rdp", 300, "Allow", ["3380-3390"], "Internet"), rule("office", 400, "Allow", ["22"], "203.0.113.0/24")], subnets: [{ id: "s" }] }),
    res("Microsoft.Network/publicIPAddresses", "ip1", { ipAddress: "203.0.113.5", ipConfiguration: { id: `/subscriptions/${SUB}/resourceGroups/rg/providers/Microsoft.Network/networkInterfaces/nic1/ipConfigurations/c` } }, { sku: { name: "Standard" } }),
    res("Microsoft.Network/publicIPAddresses", "ip2", {}),
    res("Microsoft.Network/virtualNetworks", "vnet1", { addressSpace: { addressPrefixes: ["10.0.0.0/16"] }, subnets: [{}, {}], virtualNetworkPeerings: [{}] }),
  ];
  if (query.includes("microsoft.storage/")) return [
    res("Microsoft.Storage/storageAccounts", "locked", { allowBlobPublicAccess: false, supportsHttpsTrafficOnly: true, minimumTlsVersion: "TLS1_2", publicNetworkAccess: "Disabled", allowSharedKeyAccess: false }, { sku: { name: "Standard_LRS" }, kind: "StorageV2" }),
    res("Microsoft.Storage/storageAccounts", "open", { supportsHttpsTrafficOnly: false, minimumTlsVersion: "TLS1_0" }, { sku: { name: "Standard_GRS" }, kind: "StorageV2" }),
  ];
  if (query.includes("microsoft.sql/servers")) return [
    res("Microsoft.Sql/servers", "sql1", { publicNetworkAccess: "Enabled", minimalTlsVersion: "1.0", version: "12.0", state: "Ready" }),
    res("Microsoft.DBforPostgreSQL/flexibleServers", "pg1", { network: { publicNetworkAccess: "Disabled" }, version: "16", state: "Ready" }),
  ];
  if (query.includes("microsoft.containerservice/")) return [
    res("Microsoft.ContainerService/managedClusters", "aks1", {}, { powerState: "Running", kubernetesVersion: "1.33", agentPools: [{ count: 3 }, { count: 2 }] }),
    res("Microsoft.App/containerApps", "app1", {}, { runningStatus: "Running", ingressExternal: "true", fqdn: "app1.contoso.example" }),
    res("Microsoft.ContainerRegistry/registries", "acr1", {}, { sku: { name: "Basic" }, adminUser: "true", publicAccess: "Enabled", loginServer: "acr1.contoso.example" }),
  ];
  if (query.includes("alertsmanagementresources")) return [alert(1, "Closed", "Sev0"), alert(2, "New", "Sev3"), alert(3, "New", "Sev1")];
  return [];
};

const answer = (url, body) => {
  if (url.hostname === "login.microsoftonline.com") return { access_token: "fake", expires_in: 3600, token_type: "Bearer" };
  if (url.pathname === "/providers/Microsoft.ResourceGraph/resources") return { data: graphRows(body?.query ?? "") };
  if (url.pathname.endsWith("/changestate")) return { properties: { essentials: { alertState: url.searchParams.get("newState") } } };
  if (url.pathname === "/v1.0/applications") return { value: [
    { id: "o1", appId: "a1", displayName: "Old app", passwordCredentials: [{ keyId: "k1", displayName: "ci", hint: "abc", endDateTime: "2020-01-01T00:00:00Z" }], keyCredentials: [] },
    { id: "o2", appId: "a2", displayName: "New app", passwordCredentials: [], keyCredentials: [{ keyId: "k2", displayName: "cert", endDateTime: "2099-01-01T00:00:00Z" }] },
  ] };
  return undefined;
};

globalThis.fetch = async (input, init = {}) => {
  const url = new URL(String(input?.url ?? input));
  let body;
  try { body = JSON.parse(String(init.body)); } catch { body = undefined; }
  if (process.env.FAKE_AZURE_LOG) appendFileSync(process.env.FAKE_AZURE_LOG, `${JSON.stringify({ method: init.method ?? "GET", url: url.href })}\n`);
  const found = answer(url, body);
  return new Response(JSON.stringify(found ?? { error: { code: "NotFaked", message: url.href } }), { status: found ? 200 : 404, headers: { "content-type": "application/json" } });
};
