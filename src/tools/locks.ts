// Management locks and ARM deployments: the two things to check before changing or deleting
// anything in a resource group. A lock is the guard rail (CanNotDelete, ReadOnly); a deployment
// history says what last changed the group and whether it failed.
//
// Deployment parameters and outputs are never returned: templates often pass connection strings
// and keys through plain (non-secure) parameters and outputs, and these are read-tier tools.

import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { armCollect, armRequest, dig, formatResult, isJsonObject, propsOf, resolveSubscription, textOf, type JsonObject } from "../client.js";
import { defineTool } from "./define.js";
import { segment, subscriptionSchema } from "./shared.js";

const LOCKS_API = "2020-05-01";
const DEPLOYMENTS_API = "2021-04-01";

// ARM refuses <>*%&:\?.+/ in lock names; '#' would end the URL path.
const LOCK_NAME = /^[^<>*%&:\\?.+/#]{1,90}$/;
// A lock id is a scope (subscription, group or resource) followed by the lock provider segment.
const LOCK_ID = /^\/subscriptions\/[^/?#]+(\/[^?#]+)?\/providers\/microsoft\.authorization\/locks\/[^/?#]+$/i;
// A full ARM resource id under a subscription, without query, fragment or dot segments.
const RESOURCE_ID = /^\/subscriptions\/[^/?#]+\/resourcegroups\/[^/?#]+\/providers\/[^?#]+$/i;

const hasDotSegment = (path: string) => path.split("/").some((s) => s === "." || s === "..");

export function lockIdOk(id: string): boolean {
  return LOCK_ID.test(id) && !hasDotSegment(id) && !id.includes("\\");
}

export function lockScope(sub: string, resourceGroup?: string, resourceId?: string): { scope: string; kind: "subscription" | "resource_group" | "resource" } {
  if (resourceGroup && resourceId) throw new Error("Pass resource_group or resource_id, not both.");
  if (resourceId) {
    if (!RESOURCE_ID.test(resourceId) || hasDotSegment(resourceId) || resourceId.includes("\\")) {
      throw new Error("resource_id must be a full ARM resource id: /subscriptions/<id>/resourceGroups/<rg>/providers/<namespace>/<type>/<name>.");
    }
    return { scope: resourceId.replace(/\/+$/, ""), kind: "resource" };
  }
  if (resourceGroup) return { scope: `/subscriptions/${sub}/resourceGroups/${segment(resourceGroup, "resource_group")}`, kind: "resource_group" };
  return { scope: `/subscriptions/${sub}`, kind: "subscription" };
}

/** Where a lock sits, from its id: subscription, resource group or resource. */
function lockShape(lock: JsonObject): JsonObject {
  const id = typeof lock.id === "string" ? lock.id : "";
  const scope = id.replace(/\/providers\/Microsoft\.Authorization\/locks\/[^/]+$/i, "");
  const rg = /\/resourceGroups\/([^/]+)/i.exec(scope)?.[1] ?? null;
  const isResource = /\/providers\//i.test(scope);
  const props = propsOf(lock);
  return {
    id: id || null,
    name: lock.name ?? null,
    level: props.level ?? null,
    notes: props.notes ?? null,
    scope: scope || null,
    scope_kind: isResource ? "resource" : rg ? "resource_group" : "subscription",
    resource_group: rg ? decodeURIComponent(rg) : null,
    resource_name: isResource ? (scope.split("/").pop() ?? null) : null,
  };
}

/** Every lock in a subscription (all scopes) or in one resource group (the group and its resources). */
export async function listLocks(sub: string, resourceGroup?: string): Promise<{ locks: JsonObject[]; truncated: boolean }> {
  const base = resourceGroup ? `/subscriptions/${sub}/resourceGroups/${segment(resourceGroup, "resource_group")}` : `/subscriptions/${sub}`;
  const { items, truncated } = await armCollect(`${base}/providers/Microsoft.Authorization/locks`, { apiVersion: LOCKS_API });
  return { locks: items.map(lockShape), truncated };
}

function deploymentShape(d: JsonObject, resourceGroup: string | null): JsonObject {
  const props = propsOf(d);
  const error = isJsonObject(props.error) ? props.error : null;
  const inner = error && Array.isArray(error.details) && isJsonObject(error.details[0]) ? error.details[0] : null;
  return {
    id: d.id ?? null,
    name: d.name ?? null,
    resource_group: resourceGroup,
    state: props.provisioningState ?? null,
    timestamp: props.timestamp ?? null,
    duration: props.duration ?? null,
    mode: props.mode ?? null,
    template_hash: props.templateHash ?? null,
    resources: Array.isArray(props.outputResources) ? props.outputResources.length : null,
    error_code: inner?.code ?? error?.code ?? null,
    error_message: inner?.message ?? error?.message ?? null,
    correlation_id: props.correlationId ?? null,
    template_link: dig(props, "templateLink", "uri"),
  };
}

/** Deployments in one resource group, or at subscription scope when resource_group is omitted. Newest first. */
export async function listDeployments(sub: string, options: { resourceGroup?: string; top?: number; failedOnly?: boolean }): Promise<{ deployments: JsonObject[]; truncated: boolean }> {
  const base = options.resourceGroup ? `/subscriptions/${sub}/resourcegroups/${segment(options.resourceGroup, "resource_group")}` : `/subscriptions/${sub}`;
  const query: Record<string, string | undefined> = { $top: String(options.top ?? 25) };
  if (options.failedOnly) query.$filter = "provisioningState eq 'Failed'";
  const { body } = await armRequest(`${base}/providers/Microsoft.Resources/deployments`, { apiVersion: DEPLOYMENTS_API, query });
  const value = isJsonObject(body) && Array.isArray(body.value) ? body.value.filter(isJsonObject) : [];
  const deployments = value
    .map((d) => deploymentShape(d, options.resourceGroup ?? null))
    .sort((a, b) => textOf(b.timestamp).localeCompare(textOf(a.timestamp)));
  return { deployments, truncated: isJsonObject(body) && typeof body.nextLink === "string" };
}

export function registerLockTools(server: McpServer): void {
  defineTool(server, {
    name: "List_Resource_Locks",
    title: "List Resource Locks",
    description:
      "List management locks (CanNotDelete, ReadOnly) in a subscription or one resource group, including locks on the group's resources. Check before deleting, resizing or stopping anything: a lock makes the change fail.",
    tier: "read",
    cli: "az lock list [-g <rg>]",
    ref: { method: "GET", path: "/subscriptions/{sub}[/resourceGroups/{rg}]/providers/Microsoft.Authorization/locks", apiVersion: LOCKS_API },
    inputSchema: {
      ...subscriptionSchema,
      resource_group: z.string().optional().describe("Only locks on this resource group and the resources in it."),
    },
    handler: async ({ subscription_id, resource_group }) => {
      const sub = await resolveSubscription(subscription_id);
      const { locks, truncated } = await listLocks(sub, resource_group);
      return formatResult({ subscription_id: sub, resource_group: resource_group ?? null, count: locks.length, truncated, locks });
    },
  });

  defineTool(server, {
    name: "Create_Resource_Lock",
    title: "Create Resource Lock",
    description:
      "Create or update a management lock on a subscription, a resource group (resource_group) or one resource (resource_id). CanNotDelete blocks deletes; ReadOnly also blocks every change, including some reads that are POSTs (listing storage keys, for example).",
    tier: "write",
    cli: "az lock create -n <name> --lock-type CanNotDelete|ReadOnly [-g <rg> | --resource <id>]",
    ref: { method: "PUT", path: "{scope}/providers/Microsoft.Authorization/locks/{name}", apiVersion: LOCKS_API },
    inputSchema: {
      ...subscriptionSchema,
      name: z.string().describe("Lock name, e.g. do-not-delete. Letters, digits, spaces, '-' and '_'; up to 90 characters."),
      level: z.enum(["CanNotDelete", "ReadOnly"]).describe("CanNotDelete blocks deletes; ReadOnly blocks deletes and changes."),
      resource_group: z.string().optional().describe("Lock this resource group (and everything in it)."),
      resource_id: z.string().optional().describe("Lock this one resource, by full ARM resource id."),
      notes: z.string().max(512).optional().describe("Why the lock is there; shown to whoever hits it."),
    },
    handler: async ({ subscription_id, name, level, resource_group, resource_id, notes }) => {
      if (!LOCK_NAME.test(name) || name.trim() !== name) throw new Error("name must be 1 to 90 characters without <>*%&:\\?.+/# or leading/trailing spaces.");
      const sub = await resolveSubscription(subscription_id);
      const { scope, kind } = lockScope(sub, resource_group, resource_id);
      const props: JsonObject = { level };
      if (notes) props.notes = notes;
      const { status, body } = await armRequest(`${scope}/providers/Microsoft.Authorization/locks/${encodeURIComponent(name)}`, { apiVersion: LOCKS_API, method: "PUT", body: { properties: props } });
      return formatResult({ ok: true, action: "lock", scope, scope_kind: kind, http_status: status, lock: isJsonObject(body) ? lockShape(body) : body });
    },
  });

  defineTool(server, {
    name: "Delete_Resource_Lock",
    title: "Delete Resource Lock",
    description: "Remove a management lock by its full id (from List_Resource_Locks). This takes away the protection against deletes and changes; the resources themselves are not touched.",
    tier: "destructive",
    impact: "removes the lock, so the resources it protected can be deleted or changed",
    cli: "az lock delete --ids <lock id>",
    ref: { method: "DELETE", path: "{scope}/providers/Microsoft.Authorization/locks/{name}", apiVersion: LOCKS_API },
    inputSchema: {
      lock_id: z.string().describe("Full lock id: <scope>/providers/Microsoft.Authorization/locks/<name>."),
    },
    handler: async ({ lock_id }) => {
      if (!lockIdOk(lock_id)) throw new Error("lock_id must be a full lock id: /subscriptions/<id>[/...]/providers/Microsoft.Authorization/locks/<name>.");
      const { status } = await armRequest(lock_id, { apiVersion: LOCKS_API, method: "DELETE" });
      return formatResult({ ok: true, action: "unlock", lock_id, http_status: status, note: status === 204 ? "No lock by that id existed." : "Lock removed." });
    },
  });

  defineTool(server, {
    name: "List_Deployments",
    title: "List Deployments",
    description:
      "List ARM deployments (Bicep, ARM templates, portal and azd deployments) in a resource group, or at subscription scope when resource_group is omitted, newest first, with state, duration and the error of a failed one. Parameters and outputs are not returned, because templates often pass secrets through them.",
    tier: "read",
    cli: "az deployment group list -g <rg> | az deployment sub list",
    ref: { method: "GET", path: "/subscriptions/{sub}[/resourcegroups/{rg}]/providers/Microsoft.Resources/deployments", apiVersion: DEPLOYMENTS_API },
    inputSchema: {
      ...subscriptionSchema,
      resource_group: z.string().optional().describe("Resource group to list. Omit for subscription-scope deployments."),
      failed_only: z.boolean().optional().describe("Only failed deployments."),
      top: z.number().int().min(1).max(200).optional().describe("Most deployments to return. Default 25."),
    },
    handler: async ({ subscription_id, resource_group, failed_only, top }) => {
      const sub = await resolveSubscription(subscription_id);
      const { deployments, truncated } = await listDeployments(sub, { resourceGroup: resource_group, top, failedOnly: failed_only });
      return formatResult({ subscription_id: sub, resource_group: resource_group ?? null, count: deployments.length, truncated, deployments });
    },
  });
}
