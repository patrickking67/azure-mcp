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

/**
 * True when a path could resolve somewhere other than it reads: a "." or ".." segment, spelled plainly or
 * percent-encoded (new URL() decodes %2e before resolving dot segments), an encoded slash or backslash,
 * a backslash, or a NUL.
 */
export function unsafePath(path: string): boolean {
  if (/\\|%2f|%5c|%00/i.test(path)) return true;
  return path.split("/").some((s) => {
    const dots = s.replace(/%2e/gi, ".");
    return dots === "." || dots === "..";
  });
}

/** The ARM scope a subscription-, group- or resource-level operation targets, checked so no value can move the request. */
export function armScope(sub: string, resourceGroup?: string, resourceId?: string): { scope: string; kind: "subscription" | "resource_group" | "resource" } {
  // An empty string is a supplied value, not an omitted one: it must not widen the scope to the subscription.
  if (resourceGroup !== undefined && resourceId !== undefined) throw new Error("Pass resource_group or resource_id, not both.");
  if (resourceId !== undefined) {
    if (!RESOURCE_ID.test(resourceId) || unsafePath(resourceId)) {
      throw new Error("resource_id must be a full ARM resource id: /subscriptions/<id>/resourceGroups/<rg>/providers/<namespace>/<type>/<name>.");
    }
    return { scope: resourceId.replace(/\/+$/, ""), kind: "resource" };
  }
  if (resourceGroup !== undefined) return { scope: `/subscriptions/${sub}/resourceGroups/${segment(resourceGroup, "resource_group")}`, kind: "resource_group" };
  return { scope: `/subscriptions/${sub}`, kind: "subscription" };
}

