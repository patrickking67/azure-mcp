// Lock scope and id checks: what reaches ARM is a lock path under a subscription, nothing else.
import { test } from "node:test";
import assert from "node:assert/strict";
import { lockIdOk, safeLink } from "../dist/tools/locks.js";
import { armScope as lockScope } from "../dist/tools/shared.js";

const SUB = "00000000-0000-0000-0000-000000000000";
const VM = `/subscriptions/${SUB}/resourceGroups/rg/providers/Microsoft.Compute/virtualMachines/vm1`;

test("lockScope picks subscription, group or resource", () => {
  assert.deepEqual(lockScope(SUB), { scope: `/subscriptions/${SUB}`, kind: "subscription" });
  assert.deepEqual(lockScope(SUB, "rg 1"), { scope: `/subscriptions/${SUB}/resourceGroups/rg%201`, kind: "resource_group" });
  assert.deepEqual(lockScope(SUB, undefined, `${VM}/`), { scope: VM, kind: "resource" });
});

test("lockScope refuses group names and resource ids that would move the request", () => {
  for (const rg of ["a/b", "a?b", "a#b", "..", "a\\b"]) assert.throws(() => lockScope(SUB, rg), /not a valid Azure name/, rg);
  for (const id of [
    `/subscriptions/${SUB}`,
    `/subscriptions/${SUB}/resourceGroups/rg`,
    `${VM}?x=1`,
    `${VM}#x`,
    `/subscriptions/${SUB}/resourceGroups/rg/providers/../../../x`,
    `https://management.azure.com${VM}`,
    `${VM.replace("/vm1", "\\vm1")}`,
  ]) assert.throws(() => lockScope(SUB, undefined, id), /full ARM resource id/, id);
  assert.throws(() => lockScope(SUB, "rg", VM), /not both/);
});

test("lockIdOk accepts lock ids at every scope and nothing else", () => {
  const ok = [
    `/subscriptions/${SUB}/providers/Microsoft.Authorization/locks/keep`,
    `/subscriptions/${SUB}/resourceGroups/rg/providers/Microsoft.Authorization/locks/keep`,
    `${VM}/providers/microsoft.authorization/LOCKS/keep me`,
  ];
  for (const id of ok) assert.equal(lockIdOk(id), true, id);
  const bad = [
    `${VM}`,
    `/subscriptions/${SUB}/resourceGroups/rg/providers/Microsoft.Authorization/locks/`,
    `/subscriptions/${SUB}/resourceGroups/rg/providers/Microsoft.Authorization/roleAssignments/x`,
    `/subscriptions/${SUB}/resourceGroups/../providers/Microsoft.Authorization/locks/keep`,
    `/subscriptions/${SUB}/providers/Microsoft.Authorization/locks/keep?api-version=1`,
    `/tenants/x/providers/Microsoft.Authorization/locks/keep`,
    `subscriptions/${SUB}/providers/Microsoft.Authorization/locks/keep`,
  ];
  for (const id of bad) assert.equal(lockIdOk(id), false, id);
});

test("percent-encoded dot segments and slashes cannot move a lock request", () => {
  const encoded = [`${VM}/%2e%2e/%2e%2e/%2e%2e/%2e%2e/%2e%2e/%2e%2e`, `${VM}/%2E%2e`, `${VM}/.%2e`, `${VM}%2fextra`, `${VM}%5cextra`];
  for (const id of encoded) assert.throws(() => lockScope(SUB, undefined, id), /full ARM resource id/, id);
  const lock = `/subscriptions/${SUB}/resourceGroups/rg/providers/x/y/z/%2e%2e/%2e%2e/%2e%2e/providers/Microsoft.Authorization/locks/keep`;
  assert.equal(lockIdOk(lock), false);
});

test("an empty resource_group or resource_id is refused, never widened to the subscription", () => {
  assert.throws(() => lockScope(SUB, ""), /not a valid Azure name/);
  assert.throws(() => lockScope(SUB, undefined, ""), /full ARM resource id/);
  assert.throws(() => lockScope(SUB, "", ""), /not both/);
});

test("safeLink drops the SAS signature, fragment and user info from a template link", () => {
  assert.equal(safeLink("https://user:pw@contoso.blob.core.windows.net/t/main.json?sv=2024&sig=SECRET#x"), "https://contoso.blob.core.windows.net/t/main.json");
  assert.equal(safeLink("not a url"), null);
  assert.equal(safeLink("javascript:alert(1)"), null);
  assert.equal(safeLink(null), null);
});
