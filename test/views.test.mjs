// The Resource Graph and Microsoft Graph views, and Set_Alert_State, against canned Azure answers.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { databaseFindings, storageFindings } from "../dist/apps/views/data-services.js";
import { appCredentials } from "../dist/apps/views/credentials.js";
import { internetOpenings } from "../dist/apps/views/network.js";
import { parseAlertId } from "../dist/tools/alerts.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const SUB = "00000000-0000-0000-0000-000000000000";
const ALERT = "11111111-1111-1111-1111-111111111112";

async function withServer(env, run) {
  const dir = mkdtempSync(join(tmpdir(), "azure-views-"));
  const log = join(dir, "requests.log");
  const base = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^AZURE_|^AZ_PATH$|^IDENTITY_|^MSI_/.test(k)));
  const fake = pathToFileURL(join(root, "test", "fixtures", "fake-azure.mjs")).href;
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["--import", fake, join(root, "dist", "index.js")],
    env: { ...base, FAKE_AZURE_LOG: log, AZURE_TENANT_ID: SUB, AZURE_CLIENT_ID: SUB, AZURE_CLIENT_SECRET: "placeholder", AZURE_SUBSCRIPTION_ID: SUB, ...env },
    stderr: "pipe",
  });
  const client = new Client({ name: "test", version: "0" });
  await client.connect(transport);
  try {
    await run((name, args = {}) => client.callTool({ name, arguments: args }), () => readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l)));
  } finally {
    await client.close();
    rmSync(dir, { recursive: true, force: true });
  }
}
const data = (r) => { assert.notEqual(r.isError, true, r.content?.[0]?.text); return r.structuredContent; };

test("each new view assembles its data", () => withServer({}, async (call) => {
  const network = data(await call("View_Network"));
  assert.deepEqual(network.openings.map((o) => [o.rule, o.sensitive]), [["rdp", "RDP 3389"], ["web", ""]]);
  assert.deepEqual(network.public_ips.map((i) => i.attached_to), ["networkInterfaces/nic1", null]);
  assert.equal(network.totals.unattached_ips, 1);
  assert.equal(network.vnets[0].subnets, 2);

  const storage = data(await call("View_Storage"));
  assert.deepEqual(storage.storage_accounts.map((a) => [a.name, a.findings.length]), [["open", 5], ["locked", 0]]);

  const databases = data(await call("View_Databases"));
  assert.deepEqual(databases.by_engine, { "Azure SQL": 1, PostgreSQL: 1 });
  assert.deepEqual(databases.databases[1].findings, []);

  const containers = data(await call("View_Containers"));
  assert.equal(containers.clusters[0].nodes, 5);
  assert.equal(containers.apps[0].ingress, "external");
  assert.equal(containers.registries[0].admin_user, true);

  const alerts = data(await call("View_Alerts"));
  assert.deepEqual(alerts.alerts.map((a) => [a.state, a.severity]), [["New", "Sev1"], ["New", "Sev3"], ["Closed", "Sev0"]]);

  const result = await call("View_App_Credentials");
  assert.deepEqual(data(result).credentials.map((c) => [c.app, c.kind, c.status]), [["Old app", "secret", "expired"], ["New app", "certificate", "ok"]]);
  assert.doesNotMatch(JSON.stringify(result), /hint|"abc"/, "a secret's hint is never returned");
}));

test("a resource group cannot break out of the network query", () => withServer({}, async (call) => {
  const r = await call("View_Network", { resource_group: "rg' or 1==1 //" });
  assert.equal(r.isError, true);
}));

test("Set_Alert_State is refused in read mode and sends nothing", () => withServer({}, async (call, requests) => {
  await call("View_Alerts");
  const r = await call("Set_Alert_State", { alert_id: ALERT, state: "Closed", confirm: true });
  assert.equal(r.isError, true);
  assert.match(r.content[0].text, /AZURE_MODE=write/);
  assert.ok(!requests().some((q) => q.url.includes("changestate")));
}));

test("Set_Alert_State in write mode reaches only the alert's own path", () => withServer({ AZURE_MODE: "write" }, async (call, requests) => {
  const full = `/subscriptions/${SUB}/resourceGroups/rg/providers/Microsoft.Compute/virtualMachines/vm/providers/Microsoft.AlertsManagement/alerts/${ALERT}`;
  const r = await call("Set_Alert_State", { alert_id: full, state: "Acknowledged", confirm: true });
  assert.notEqual(r.isError, true, r.content?.[0]?.text);
  const sent = requests().filter((q) => q.url.includes("changestate"));
  assert.equal(sent.length, 1);
  assert.equal(sent[0].method, "POST");
  const url = new URL(sent[0].url);
  assert.equal(url.pathname, `/subscriptions/${SUB}/providers/Microsoft.AlertsManagement/alerts/${ALERT}/changestate`);
  assert.equal(url.searchParams.get("newState"), "Acknowledged");
  const other = await call("Set_Alert_State", { alert_id: full, subscription_id: "22222222-2222-2222-2222-222222222222", state: "Closed", confirm: true });
  assert.equal(other.isError, true, "an alert of another subscription is refused");
}));

test("parseAlertId refuses anything that is not an alert", () => {
  assert.deepEqual(parseAlertId(ALERT), { alert: ALERT });
  for (const id of ["", "x", `${ALERT}/../..`, `/subscriptions/${SUB}/providers/Microsoft.Compute/virtualMachines/${ALERT}`, `/subscriptions/${SUB}/providers/Microsoft.AlertsManagement/alerts/${ALERT}?x=1`, `/subscriptions/${SUB}/%2e%2e/providers/Microsoft.AlertsManagement/alerts/${ALERT}`]) {
    assert.throws(() => parseAlertId(id), /Nothing was changed/, id);
  }
});

test("internetOpenings: sources, ranges, and deny rules that really cover an allow", () => {
  const rule = (name, priority, access, ports, more = {}) => ({ name, properties: { priority, access, direction: "Inbound", protocol: "Tcp", sourceAddressPrefix: "*", sourcePortRange: "*", destinationAddressPrefix: "*", destinationPortRanges: ports, ...more } });
  const names = (rules) => internetOpenings(rules).map((o) => o.rule);
  assert.deepEqual(names([rule("a", 100, "Allow", ["22"], { sourceAddressPrefix: undefined, sourceAddressPrefixes: ["10.0.0.0/8", "0.0.0.0/0"] })]), ["a"]);
  assert.deepEqual(names([rule("a", 100, "Allow", ["22"], { sourceAddressPrefix: "VirtualNetwork" })]), []);
  assert.deepEqual(names([rule("a", 100, "Allow", ["22"], { direction: "Outbound" })]), []);
  assert.deepEqual(names([rule("deny", 100, "Deny", ["*"]), rule("a", 200, "Allow", ["22"])]), []);
  assert.deepEqual(names([rule("deny", 300, "Deny", ["*"]), rule("a", 200, "Allow", ["22"])]), ["a"], "a later deny does not help");
  assert.deepEqual(names([rule("deny", 100, "Deny", ["22"]), rule("a", 200, "Allow", ["22", "3389"])]), ["a"], "a partial deny does not hide the rule");
  assert.deepEqual(names([rule("deny", 100, "Deny", ["*"], { protocol: "Udp" }), rule("a", 200, "Allow", ["22"])]), ["a"]);
  assert.deepEqual(internetOpenings([rule("a", 100, "Allow", ["*"])])[0].sensitive.length, 11);
});

test("findings judge only what weakens a resource", () => {
  assert.ok(storageFindings({}).includes("Anonymous blob access can be turned on"), "unset is Azure's permissive default");
  assert.deepEqual(databaseFindings("microsoft.cache/redis", { enableNonSslPort: true, publicNetworkAccess: "Disabled" }), ["Unencrypted port on"]);
  assert.deepEqual(databaseFindings("microsoft.sql/servers", { publicNetworkAccess: "Disabled", minimalTlsVersion: "1.2", administrators: { azureADOnlyAuthentication: true } }), []);
});

test("appCredentials marks expired, expiring and undated credentials", () => {
  const now = Date.parse("2026-01-01T00:00:00Z");
  const app = { displayName: "x", passwordCredentials: [{ endDateTime: "2026-01-20T00:00:00Z" }, { endDateTime: "2025-12-31T23:00:00Z" }, {}] };
  assert.deepEqual(appCredentials([app], 30, now).map((c) => c.status), ["expired", "expiring", "ok"]);
});
