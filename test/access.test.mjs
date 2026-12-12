// RBAC grant policy: privileged roles are destructive whatever way they are named, and only role
// assignment ids reach a DELETE.
import { test } from "node:test";
import assert from "node:assert/strict";
import { assignmentIdOk, definitionIsPrivileged, grantTier } from "../dist/tools/access.js";

const SUB = "00000000-0000-0000-0000-000000000000";

test("grantTier raises privileged roles by name or built-in id, any case", () => {
  for (const r of ["Owner", "owner", " OWNER ", "Contributor", "User Access Administrator", "Role Based Access Control Administrator", "Reservations Administrator", "8e3af657-a8ff-443c-a75c-2fe8c4bcb635", `/subscriptions/${SUB}/providers/Microsoft.Authorization/roleDefinitions/18D7D88D-D35E-4FB5-A5C3-7773C20A72D9`]) {
    assert.equal(grantTier(r), "destructive", r);
  }
  for (const r of ["Reader", "Storage Blob Data Reader", "acdd72a7-3385-48ef-bd42-f606fba81ae7"]) assert.equal(grantTier(r), "write", r);
});

test("definitionIsPrivileged catches custom roles that can grant access or do everything", () => {
  const role = (name, roleName, actions) => ({ name, properties: { roleName, permissions: [{ actions, notActions: [] }] } });
  assert.equal(definitionIsPrivileged(role("x", "Custom Everything", ["*"])), true);
  assert.equal(definitionIsPrivileged(role("x", "Custom Writer", ["*/write"])), true);
  assert.equal(definitionIsPrivileged(role("x", "Custom Granter", ["Microsoft.Authorization/roleAssignments/write"])), true);
  assert.equal(definitionIsPrivileged(role("x", "Custom Auth", ["Microsoft.Authorization/*"])), true);
  assert.equal(definitionIsPrivileged(role("8e3af657-a8ff-443c-a75c-2fe8c4bcb635", "Renamed", ["*/read"])), true);
  assert.equal(definitionIsPrivileged(role("x", "Custom Reader", ["*/read", "Microsoft.Storage/storageAccounts/listKeys/action"])), false);
});

test("assignmentIdOk accepts role assignment ids at every scope and nothing else", () => {
  const g = "11111111-1111-1111-1111-111111111111";
  for (const id of [`/subscriptions/${SUB}/providers/Microsoft.Authorization/roleAssignments/${g}`, `/subscriptions/${SUB}/resourceGroups/rg/providers/Microsoft.Compute/virtualMachines/vm/providers/microsoft.authorization/ROLEASSIGNMENTS/${g}`]) {
    assert.equal(assignmentIdOk(id), true, id);
  }
  for (const id of [
    `/subscriptions/${SUB}/providers/Microsoft.Authorization/roleAssignments/not-a-guid`,
    `/subscriptions/${SUB}/providers/Microsoft.Authorization/roleDefinitions/${g}`,
    `/subscriptions/${SUB}/resourceGroups/../providers/Microsoft.Authorization/roleAssignments/${g}`,
    `/subscriptions/${SUB}/providers/Microsoft.Authorization/roleAssignments/${g}?x=1`,
    `/providers/Microsoft.Authorization/roleAssignments/${g}`,
    `/subscriptions/${SUB}/resourceGroups/rg/providers/a/b/c/%2e%2e/%2E%2E/providers/Microsoft.Authorization/roleAssignments/${g}`,
  ]) assert.equal(assignmentIdOk(id), false, id);
});
