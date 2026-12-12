import { z } from "zod";

export const subscriptionSchema = {
  subscription_id: z.string().optional().describe("Azure subscription id. Omit to use the configured default or the az default subscription."),
};

export const resourceGroupParam = (what: string) => z.string().min(1).describe(`Resource group of the ${what}.`);

export const KEY_VAULT_NAME = /^[A-Za-z0-9-]{3,24}$/;
export const KEY_VAULT_SECRET_NAME = /^[A-Za-z0-9-]{1,127}$/;

// Names are interpolated into ARM paths. ARM rejects most bad input itself, but a '/', '?' or '#'
// would change which resource or query the request reaches, so those are refused before sending.
export function segment(value: string, label: string): string {
  if (!value || /[/?#\\]/.test(value) || value === "." || value === "..") throw new Error(`${label} '${value}' is not a valid Azure name.`);
  return encodeURIComponent(value);
}

// A full ARM resource id under a subscription, without query, fragment or dot segments.
const RESOURCE_ID = /^\/subscriptions\/[^/?#]+\/resourcegroups\/[^/?#]+\/providers\/[^?#]+$/i;

export const hasDotSegment = (path: string) => path.split("/").some((s) => s === "." || s === "..");

/** The ARM scope a subscription-, group- or resource-level operation targets, checked so no value can move the request. */
export function armScope(sub: string, resourceGroup?: string, resourceId?: string): { scope: string; kind: "subscription" | "resource_group" | "resource" } {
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

