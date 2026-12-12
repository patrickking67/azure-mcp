// Azure RBAC role assignments: grant and revoke, and the helpers View_Access uses.
//
// Granting access is a write, like `az role assignment create`. Granting a role that can itself hand out
// access or change everything (Owner, Contributor, User Access Administrator, Role Based Access Control
// Administrator, Reservations Administrator, or any role whose actions include Microsoft.Authorization
// writes or "*") is raised to the destructive tier: one call would let the principal take over the scope.
// The name check runs before any request; a role given by id is checked again once its definition is read.

import type { McpServer } from "@modelcontextprotocol/server";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { GRAPH_BASE, GRAPH_RESOURCE, armCollect, armRequest, formatResult, httpJson, isJsonObject, propsOf, resolveSubscription, textOf, type JsonObject } from "../client.js";
import { requireTier, type Tier } from "../gate.js";
import { defineTool } from "./define.js";
import { armScope, hasDotSegment, subscriptionSchema } from "./shared.js";

const RBAC_API = "2022-04-01";
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Built-in roles Microsoft documents as privileged administrator roles, by name and id. */
export const PRIVILEGED_ROLES = new Map<string, string>([
  ["owner", "8e3af657-a8ff-443c-a75c-2fe8c4bcb635"],
  ["contributor", "b24988ac-6180-42a0-ab88-20f7382dd24c"],
  ["user access administrator", "18d7d88d-d35e-4fb5-a5c3-7773c20a72d9"],
  ["role based access control administrator", "f58310d9-a9f6-439a-9e8d-f62e7b41a168"],
  ["reservations administrator", "a8889054-8d42-49c9-bc1c-52486c10e7cd"],
]);
const PRIVILEGED_IDS = new Set(PRIVILEGED_ROLES.values());

const ASSIGNMENT_ID = /^\/subscriptions\/[^/?#]+(\/[^?#]+)?\/providers\/microsoft\.authorization\/roleassignments\/[0-9a-f-]{36}$/i;

export function assignmentIdOk(id: string): boolean {
  return ASSIGNMENT_ID.test(id) && !hasDotSegment(id) && !id.includes("\\");
}

/** Tier for a grant, from the role as given: a privileged name or built-in id is destructive. */
export function grantTier(role: string): Tier {
  const r = role.trim().toLowerCase();
  const id = r.split("/").pop() ?? r;
  return PRIVILEGED_ROLES.has(r) || PRIVILEGED_IDS.has(id) ? "destructive" : "write";
}

/** True when a role definition can grant access or do everything: Owner-like in effect, whatever its name. */
export function definitionIsPrivileged(definition: JsonObject): boolean {
  const props = propsOf(definition);
  const name = definition.name;
  if (typeof name === "string" && PRIVILEGED_IDS.has(name.toLowerCase())) return true;
  if (typeof props.roleName === "string" && PRIVILEGED_ROLES.has(props.roleName.toLowerCase())) return true;
  const perms = Array.isArray(props.permissions) ? props.permissions.filter(isJsonObject) : [];
  const grants = new Set(["*", "*/write", "microsoft.authorization/*", "microsoft.authorization/*/write", "microsoft.authorization/roleassignments/*", "microsoft.authorization/roleassignments/write"]);
  // Contributor's "*" with Microsoft.Authorization writes excluded still changes everything in the scope, so "*" counts.
  return perms.some((p) => Array.isArray(p.actions) && p.actions.some((a) => grants.has(textOf(a).toLowerCase())));
}

/** A role definition by display name or id, as visible at `scope`. */
async function findRole(scope: string, role: string): Promise<JsonObject> {
  const trimmed = role.trim();
  const id = trimmed.split("/").pop() ?? trimmed;
  if (GUID.test(id)) {
    const { body } = await armRequest(`${scope}/providers/Microsoft.Authorization/roleDefinitions/${id}`, { apiVersion: RBAC_API });
    if (!isJsonObject(body)) throw new Error(`Role definition ${id} was not found at ${scope}.`);
    return body;
  }
  if (/['"\\]/.test(trimmed) || trimmed.length > 128) throw new Error("role must be a role name or role definition id.");
  const { items } = await armCollect(`${scope}/providers/Microsoft.Authorization/roleDefinitions`, { apiVersion: RBAC_API, query: { $filter: `roleName eq '${trimmed}'` } });
  const match = items[0];
  if (!match) throw new Error(`No role named "${trimmed}" at ${scope}. List_Role_Definitions lists them.`);
  return match;
}

export type Principal = { id: string; display_name: string | null; type: string | null; upn: string | null };

/** Display names for principal ids from Microsoft Graph, 1000 per request. Ids Graph does not know stay unnamed. */
export async function resolvePrincipals(ids: string[]): Promise<Map<string, Principal>> {
  const out = new Map<string, Principal>();
  const unique = [...new Set(ids.filter((i) => GUID.test(i)))];
  for (let i = 0; i < unique.length; i += 1000) {
    const res = await httpJson(new URL(`${GRAPH_BASE}/directoryObjects/getByIds`), GRAPH_RESOURCE, "POST", {
      ids: unique.slice(i, i + 1000),
      types: ["user", "group", "servicePrincipal"],
    });
    if (!res.ok) throw new Error(`Graph directoryObjects/getByIds answered ${res.status}. The identity needs Directory.Read.All (or User.Read.All, Group.Read.All, Application.Read.All) to show names.`);
    const values = isJsonObject(res.body) && Array.isArray(res.body.value) ? res.body.value.filter(isJsonObject) : [];
    for (const v of values) {
      const id = textOf(v.id);
      out.set(id, {
        id,
        display_name: textOf(v.displayName) || null,
        type: textOf(v["@odata.type"]).replace("#microsoft.graph.", "") || null,
        upn: textOf(v.userPrincipalName) || textOf(v.appId) || null,
      });
    }
  }
  return out;
}

export function registerAccessTools(server: McpServer): void {
  defineTool(server, {
    name: "Create_Role_Assignment",
    title: "Create Role Assignment",
    description:
      "Grant an Azure RBAC role to a user, group or service principal (by Entra object id) on a subscription, a resource group or one resource. " +
      "Roles that can grant access or change everything (Owner, Contributor, User Access Administrator, Role Based Access Control Administrator, Reservations Administrator, or a custom role with Microsoft.Authorization writes or '*') need the destructive gate too.",
    tier: "write",
    runtimeTier: (args) => grantTier(args.role),
    impact: "grants a role that can take over the scope or grant access to others",
    cli: "az role assignment create --assignee-object-id <id> --role <role> --scope <scope>",
    ref: { method: "PUT", path: "{scope}/providers/Microsoft.Authorization/roleAssignments/{guid}", apiVersion: RBAC_API },
    inputSchema: {
      ...subscriptionSchema,
      principal_id: z.string().regex(GUID, "principal_id must be an Entra object id (GUID)").describe("Entra object id of the user, group or service principal (not the app id)."),
      principal_type: z.enum(["User", "Group", "ServicePrincipal", "ForeignGroup"]).optional().describe("Principal type. Set it for a principal created in the last few minutes, so ARM does not wait on replication."),
      role: z.string().min(1).max(200).describe("Role name (e.g. Reader, Storage Blob Data Reader) or role definition id."),
      resource_group: z.string().optional().describe("Grant on this resource group."),
      resource_id: z.string().optional().describe("Grant on this one resource, by full ARM resource id. Omit both for the whole subscription."),
      description: z.string().max(512).optional().describe("Why the access is granted; stored on the assignment."),
    },
    handler: async ({ subscription_id, principal_id, principal_type, role, resource_group, resource_id, description }) => {
      const sub = await resolveSubscription(subscription_id);
      const { scope, kind } = armScope(sub, resource_group, resource_id);
      const definition = await findRole(scope, role);
      const roleName = textOf(propsOf(definition).roleName) || role;
      // A role given by id, or a custom role, is only known to be privileged once read: check the gate again.
      if (definitionIsPrivileged(definition)) requireTier("Create_Role_Assignment", "destructive", `grants ${roleName}, which can take over the scope or grant access to others`);
      const props: JsonObject = { roleDefinitionId: textOf(definition.id), principalId: principal_id };
      if (principal_type) props.principalType = principal_type;
      if (description) props.description = description;
      const { status, body } = await armRequest(`${scope}/providers/Microsoft.Authorization/roleAssignments/${randomUUID()}`, { apiVersion: RBAC_API, method: "PUT", body: { properties: props } });
      return formatResult({ ok: true, action: "grant", scope, scope_kind: kind, role: roleName, principal_id, http_status: status, assignment_id: isJsonObject(body) ? (body.id ?? null) : null });
    },
  });

  defineTool(server, {
    name: "Delete_Role_Assignment",
    title: "Delete Role Assignment",
    description: "Revoke an Azure RBAC role assignment by its full id (from List_Role_Assignments or View_Access). The principal loses that access at that scope; inherited and other assignments stay.",
    tier: "destructive",
    impact: "revokes the access; anything running as that principal may start failing",
    cli: "az role assignment delete --ids <assignment id>",
    ref: { method: "DELETE", path: "{scope}/providers/Microsoft.Authorization/roleAssignments/{guid}", apiVersion: RBAC_API },
    inputSchema: {
      assignment_id: z.string().describe("Full role assignment id: <scope>/providers/Microsoft.Authorization/roleAssignments/<guid>."),
    },
    handler: async ({ assignment_id }) => {
      if (!assignmentIdOk(assignment_id)) throw new Error("assignment_id must be a full role assignment id: /subscriptions/<id>[/...]/providers/Microsoft.Authorization/roleAssignments/<guid>.");
      const { status } = await armRequest(assignment_id, { apiVersion: RBAC_API, method: "DELETE" });
      return formatResult({ ok: true, action: "revoke", assignment_id, http_status: status, note: status === 204 ? "No assignment by that id existed." : "Access revoked." });
    },
  });
}
