// Microsoft's Azure MCP Server catalog against this server: the overlap map, service ownership of every
// command, and the sensitive-read rule. Runs against dist/ and the pinned catalog, no azmcp process.
import { test } from "node:test";
import assert from "node:assert/strict";
import catalog from "../src/upstream/generated/catalog.json" with { type: "json" };
import listing from "./fixtures/tool-listing.json" with { type: "json" };
import { OWN_TO_UPSTREAM } from "../dist/upstream/overlap.js";
import { classifyUpstreamCall, isSensitiveCommand, routeUpstreamCall, serviceOf, upstreamServices, upstreamTools } from "../dist/upstream/register.js";

const commands = new Set(catalog.all.map((t) => t.name));
const ownTools = new Set(listing.map((t) => t.name));

test("every overlap entry names a real own tool and a real Microsoft command", () => {
  for (const [own, upstream] of Object.entries(OWN_TO_UPSTREAM)) {
    assert.ok(ownTools.has(own), `${own} is not one of this server's tools`);
    for (const name of upstream) assert.ok(commands.has(name), `${name} (for ${own}) is not in @azure/mcp ${catalog.version}; fix src/upstream/overlap.ts`);
  }
});

test("every Microsoft command belongs to a service in the explorer", () => {
  const orphans = catalog.all.map((t) => t.name).filter((name) => !serviceOf(name));
  assert.deepEqual(orphans, [], "add these to REMOTE_PREFIXES in src/upstream/register.ts");
  const listed = upstreamServices().reduce((n, s) => n + s.commands.length, 0);
  assert.equal(listed, catalog.all.length);
});

test("reads that return secrets, settings or bearer URLs are sensitive", () => {
  for (const name of [
    "keyvault_secret_get",
    "keyvault_key_get",
    "appservice_webapp_settings_get-appsettings",
    "appconfig_kv_get",
    "resiliency_drill_run_get-report-download-url",
    "foundry_session_file_download",
    "foundry_evaluation_dataset_sas_url_get",
    "storage_account_connectionstring_get",
    "Some_Future_Secret_Show",
    "aks_cluster_kubeconfig_get",
  ]) assert.equal(isSensitiveCommand(name), true, name);
  for (const name of ["storage_account_get", "group_list", "compute_vm_get", "keyvault_certificate_get", "monitor_metrics_query", "appconfig_account_list"]) {
    assert.equal(isSensitiveCommand(name), false, name);
  }
});

test("no read command in the catalog that names a secret is advertised read-only", () => {
  const services = upstreamServices();
  const tiers = new Map(services.flatMap((s) => s.commands.map((c) => [c.name, c.tier])));
  for (const t of catalog.all) {
    if (isSensitiveCommand(t.name)) assert.notEqual(tiers.get(t.name), "read", t.name);
  }
});

test("both layout lists every command and every router once", () => {
  const names = upstreamTools("both").map((t) => t.name);
  assert.equal(new Set(names).size, names.length, "no duplicate names");
  for (const t of [...catalog.all, ...catalog.namespace]) assert.ok(names.includes(t.name), t.name);
});

test("both layout: a router runs exactly the command it was gated as", () => {
  const router = catalog.namespace.find((t) => t.name === "keyvault");
  for (const command of ["keyvault_secret_get", " KEYVAULT_SECRET_GET ", "secret_get"]) {
    const args = { command, parameters: { vault: "v" } };
    assert.equal(classifyUpstreamCall(router, args, "both"), "write", command);
    assert.deepEqual(routeUpstreamCall("keyvault", args), { name: "keyvault_secret_get", args: { vault: "v" } }, command);
  }
  for (const t of catalog.all) {
    const service = serviceOf(t.name);
    const owner = catalog.namespace.find((n) => n.name === service);
    if (owner.name === t.name) continue;
    const routed = routeUpstreamCall(service, { command: t.name });
    assert.equal(routed.name, t.name);
    const direct = classifyUpstreamCall(t, {}, "both");
    assert.equal(classifyUpstreamCall(owner, { command: t.name }, "both"), direct, `${t.name} has one tier either way`);
  }
});

test("both layout: a command tool is not lowered by a command argument", () => {
  const tool = catalog.all.find((t) => t.name === "keyvault_secret_get");
  assert.equal(classifyUpstreamCall(tool, { command: "storage_account_get" }, "both"), "write");
  assert.equal(classifyUpstreamCall(tool, {}, "both"), "write");
});

test("both layout: unknown commands and bad shapes are refused, learn never runs anything", () => {
  assert.throws(() => routeUpstreamCall("storage", { command: "storage_not_real" }), /learn: true/);
  assert.throws(() => routeUpstreamCall("storage", { command: ["storage_account_get"] }), /must be a string/);
  assert.throws(() => routeUpstreamCall("storage", { command: "storage_account_get", parameters: [] }), /must be an object/);
  const learned = routeUpstreamCall("storage", { learn: true });
  assert.ok(learned.learn.commands.some((c) => c.command === "storage_account_get" && c.tier === "read"));
  assert.ok(routeUpstreamCall("storage", { learn: true, command: "storage_account_get" }).learn.inputSchema);
});
