// HTTP clients for the four planes the tools reach: ARM, Microsoft Graph, Key Vault and Log Analytics.

import { azJson } from "./az.js";
import { authMode, getToken, USE_MANAGED_IDENTITY } from "./auth.js";
import { envValue } from "./env.js";
import { currentProfile } from "./profiles.js";

export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };
export type JsonObject = { [key: string]: JsonValue };

export const ARM_BASE = "https://management.azure.com";
export const ARM_RESOURCE = "https://management.azure.com";
export const GRAPH_BASE = "https://graph.microsoft.com/v1.0";
export const GRAPH_BETA_BASE = "https://graph.microsoft.com/beta";
export const GRAPH_RESOURCE = "https://graph.microsoft.com";
export const LOG_ANALYTICS_BASE = "https://api.loganalytics.io/v1";
export const LOG_ANALYTICS_RESOURCE = "https://api.loganalytics.io";
export const KEY_VAULT_RESOURCE = "https://vault.azure.net";
export const KEY_VAULT_API_VERSION = "7.4";
export const MAX_PAGES = 20;

export class ArmApiError extends Error {
  constructor(readonly status: number, readonly statusText: string, readonly method: string, readonly path: string, readonly details: JsonValue) {
    super(`Azure ARM ${method} ${path} failed: ${status} ${statusText}: ${JSON.stringify(details)}`);
  }
}

// A scalar as text; objects, arrays and null become "" rather than "[object Object]" or a joined list.
export function textOf(value: JsonValue | undefined): string {
  return typeof value === "string" ? value : typeof value === "number" || typeof value === "boolean" ? String(value) : "";
}

export function isJsonObject(value: JsonValue | undefined): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function dig(value: JsonValue, ...keys: string[]): JsonValue {
  let current: JsonValue = value;
  for (const key of keys) {
    if (!isJsonObject(current)) return null;
    current = current[key] ?? null;
  }
  return current ?? null;
}

export const propsOf = (r: JsonObject): JsonObject => (isJsonObject(r.properties) ? r.properties : {});
export const skuNameOf = (r: JsonObject): JsonValue => dig(r, "sku", "name");
export const baseOf = (r: JsonObject): JsonObject => ({ id: r.id ?? null, name: r.name ?? null, location: r.location ?? null });

export function formatResult(value: JsonValue): { content: { type: "text"; text: string }[] } {
  return { content: [{ type: "text", text: JSON.stringify(value, null, 2) }] };
}

type HttpResult = { status: number; statusText: string; ok: boolean; body: JsonValue; attempts: number };

// Azure's front door (management.azure.com, graph.microsoft.com) sometimes answers with an HTML
// "The request is blocked." page and HTTP 403 before the request reaches the service. It comes and goes
// per request: the same call with the same token succeeds a moment later. Throttling (429) and
// transient gateway errors behave the same way. These are retried here so one bad edge answer
// does not fail a tool call.
export const EDGE_BLOCK_PATTERN = /The request is blocked\./i;
const IDEMPOTENT = new Set(["GET", "HEAD", "PUT", "DELETE", "OPTIONS"]);

export function isEdgeBlock(status: number, text: string): boolean {
  return status === 403 && EDGE_BLOCK_PATTERN.test(text) && /<html/i.test(text);
}

/**
 * Whether a response or network failure should be retried. A failure that may have reached the service
 * (network error, 502/503/504) is retried only for an idempotent call: by default the HTTP method says,
 * but a caller whose PUT is not idempotent (a Key Vault secret PUT adds a version each time) passes false.
 */
export function shouldRetry(method: string, status: number | undefined, text: string, idempotent = IDEMPOTENT.has(method)): boolean {
  if (status === undefined) return idempotent; // network error: the service may have seen it
  if (status === 429) return true; // the service refused it; nothing ran
  if (isEdgeBlock(status, text)) return true; // blocked at the edge; this attempt did not reach the service
  if (status === 502 || status === 503 || status === 504) return idempotent;
  return false;
}

/** Delay before the next attempt: Retry-After when given (capped), otherwise exponential backoff with jitter. */
export function retryDelayMs(attempt: number, retryAfter: string | null, random: () => number = Math.random): number {
  const cap = 20_000;
  if (retryAfter) {
    const seconds = Number(retryAfter);
    if (Number.isFinite(seconds) && seconds >= 0) return Math.min(seconds * 1000, cap);
    const at = Date.parse(retryAfter);
    if (Number.isFinite(at)) return Math.min(Math.max(at - Date.now(), 0), cap);
  }
  const base = Math.min(1000 * 2 ** (attempt - 1), 16_000);
  return Math.round(base / 2 + random() * (base / 2));
}

function maxAttempts(): number {
  const configured = Number(envValue("AZURE_HTTP_MAX_ATTEMPTS"));
  return Number.isInteger(configured) && configured >= 1 && configured <= 12 ? configured : 7;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export type HttpOptions = {
  /** False when repeating the call would change more than once (a Key Vault secret PUT adds a version). Default: by method. */
  idempotent?: boolean;
};

export async function httpJson(url: URL, resource: string, method: string, body?: JsonValue, extraHeaders?: Record<string, string>, options: HttpOptions = {}): Promise<HttpResult> {
  const limit = maxAttempts();
  const idempotent = options.idempotent ?? IDEMPOTENT.has(method);
  let lastError: unknown;
  for (let attempt = 1; attempt <= limit; attempt++) {
    const token = await getToken(resource);
    const headers: Record<string, string> = { Accept: "application/json", Authorization: `Bearer ${token}`, ...(extraHeaders ?? {}) };
    const init: RequestInit = { method, headers };
    if (body !== undefined) {
      headers["Content-Type"] = "application/json";
      init.body = JSON.stringify(body);
    }
    let response: Response;
    let text: string;
    try {
      response = await fetch(url, init);
      // A connection reset while the body streams rejects here, not in fetch(): same handling.
      text = await response.text();
    } catch (error) {
      lastError = error;
      if (attempt < limit && shouldRetry(method, undefined, "", idempotent)) {
        await sleep(retryDelayMs(attempt, null));
        continue;
      }
      throw error;
    }
    if (!response.ok && attempt < limit && shouldRetry(method, response.status, text, idempotent)) {
      await sleep(retryDelayMs(attempt, response.headers.get("retry-after")));
      continue;
    }
    let parsed: JsonValue = null;
    if (text) {
      try {
        parsed = JSON.parse(text) as JsonValue;
      } catch {
        parsed = isEdgeBlock(response.status, text)
          ? {
              error: "EdgeBlocked",
              message:
                `Azure's front door answered with "The request is blocked." (attempt ${attempt} of ${limit}). That attempt did not reach the service. ` +
                (attempt > 1 && method !== "GET" ? "An earlier attempt may have, so check the current state before repeating this change. " : "") +
                "The block is intermittent and tied to the network path (VPN or WARP egress); retry shortly, or raise AZURE_HTTP_MAX_ATTEMPTS.",
              ref: (text.match(/Ref A:\s*([A-F0-9]+)/i) ?? [])[1] ?? null,
            }
          : { raw: text };
      }
    }
    return { status: response.status, statusText: response.statusText, ok: response.ok, body: parsed, attempts: attempt };
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

// When ARM rejects an api-version it lists the supported ones in the error; pick the newest stable and retry once.
function extractSupportedApiVersion(details: JsonValue, requested: string): string | undefined {
  const text = JSON.stringify(details ?? "");
  if (!/api[- ]?version|NoRegisteredProviderFound|InvalidResourceType/i.test(text)) return undefined;
  const versions = [...text.matchAll(/\d{4}-\d{2}-\d{2}(?:-preview)?/g)].map((m) => m[0]).filter((v) => v !== requested);
  if (versions.length === 0) return undefined;
  const stable = versions.filter((v) => !v.endsWith("-preview")).sort();
  const any = versions.sort();
  return stable.at(-1) ?? any.at(-1);
}

export type ArmOptions = { apiVersion: string; query?: Record<string, string | undefined>; method?: "GET" | "POST" | "PATCH" | "PUT" | "DELETE"; body?: JsonValue };

export async function armRequest(path: string, options: ArmOptions): Promise<{ status: number; body: JsonValue }> {
  const method = options.method ?? "GET";
  const attempt = async (apiVersion: string): Promise<HttpResult> => {
    const url = new URL(path.startsWith("http") ? path : `${ARM_BASE}${path.startsWith("/") ? path : `/${path}`}`);
    if (url.origin !== ARM_BASE) throw new Error(`Refusing to send an ARM token to ${url.origin}.`);
    url.searchParams.set("api-version", apiVersion);
    for (const [key, value] of Object.entries(options.query ?? {})) {
      if (value !== undefined && value !== "") url.searchParams.set(key, value);
    }
    return httpJson(url, ARM_RESOURCE, method, options.body);
  };
  let result = await attempt(options.apiVersion);
  if (!result.ok && (result.status === 400 || result.status === 404)) {
    const alternative = extractSupportedApiVersion(result.body, options.apiVersion);
    if (alternative) result = await attempt(alternative);
  }
  if (!result.ok) throw new ArmApiError(result.status, result.statusText, method, path, result.body);
  return { status: result.status, body: result.body };
}

// Follows ARM `nextLink` pagination for {value:[], nextLink}.
export async function armCollect(path: string, options: ArmOptions): Promise<{ items: JsonObject[]; pages: number; truncated: boolean }> {
  const items: JsonObject[] = [];
  let next: string | undefined = path;
  let pages = 0;
  let truncated = false;
  while (next) {
    const { body }: { body: JsonValue } = await armRequest(next, pages === 0 ? options : { apiVersion: options.apiVersion });
    pages += 1;
    if (isJsonObject(body) && Array.isArray(body.value)) items.push(...body.value.filter(isJsonObject));
    const nl = isJsonObject(body) ? body.nextLink : undefined;
    next = typeof nl === "string" ? nl : undefined;
    if (pages >= MAX_PAGES && next) {
      truncated = true;
      break;
    }
  }
  return { items, pages, truncated };
}

// Follows `nextLink` / `@odata.nextLink` pagination on non-ARM endpoints (Graph, Key Vault).
export async function collectPaged(startUrl: string, resource: string, extraHeaders?: Record<string, string>): Promise<{ items: JsonObject[]; truncated: boolean }> {
  const items: JsonObject[] = [];
  let next: string | undefined = startUrl;
  let pages = 0;
  let truncated = false;
  const origin = new URL(startUrl).origin;
  while (next) {
    const url = new URL(next);
    if (url.origin !== origin) throw new Error(`Refusing to follow a nextLink to ${url.origin}.`);
    const result = await httpJson(url, resource, "GET", undefined, extraHeaders);
    if (!result.ok) throw new Error(`GET ${next} failed: ${result.status} ${result.statusText}: ${JSON.stringify(result.body)}`);
    pages += 1;
    const body = result.body;
    if (isJsonObject(body) && Array.isArray(body.value)) items.push(...body.value.filter(isJsonObject));
    const nl = isJsonObject(body) ? (body["@odata.nextLink"] ?? body.nextLink) : undefined;
    next = typeof nl === "string" ? nl : undefined;
    if (pages >= MAX_PAGES && next) {
      truncated = true;
      break;
    }
  }
  return { items, truncated };
}

let cachedAccount: JsonObject | null = null;
export async function azAccountShow(): Promise<JsonObject | null> {
  if (cachedAccount) return cachedAccount;
  const account = (await azJson(["account", "show", "--output", "json"])) as JsonObject | null;
  cachedAccount = account;
  return account;
}

const soleSubscription = new Map<string, string>();
export async function resolveSubscription(subscriptionId?: string): Promise<string> {
  if (subscriptionId && subscriptionId.trim()) {
    const id = subscriptionId.trim();
    if (!/^[0-9a-fA-F-]{36}$/.test(id)) throw new Error(`subscription_id must be a subscription GUID, got '${id}'.`);
    return id;
  }
  const profile = currentProfile();
  const configured = USE_MANAGED_IDENTITY ? envValue("AZURE_SUBSCRIPTION_ID") : profile.subscriptionId;
  if (configured) return configured;
  const mode = authMode();
  if (mode !== "azure_cli") {
    const cacheKey = mode === "service_principal" ? `sp|${profile.name}` : mode;
    const hit = soleSubscription.get(cacheKey);
    if (hit) return hit;
    const { items } = await armCollect("/subscriptions", { apiVersion: "2022-12-01" });
    if (items.length === 1 && typeof items[0].subscriptionId === "string") {
      // On-behalf-of callers differ, so only the server's own identity is cached.
      if (mode !== "on_behalf_of") soleSubscription.set(cacheKey, items[0].subscriptionId);
      return items[0].subscriptionId;
    }
    throw new Error(`This identity can reach ${items.length} subscriptions. Pass subscription_id (List_Subscriptions shows them) or set a default subscription id in the connector settings.`);
  }
  const account = await azAccountShow();
  const id = account?.id;
  if (typeof id === "string" && id) return id;
  throw new Error("No subscription. Pass subscription_id, set a default in the connector settings, or set one with `az account set`.");
}

/** Resource Graph query with $skipToken paging, bounded by maxRows. */
export async function resourceGraph(subscriptions: string[], query: string, maxRows = 5000): Promise<{ rows: JsonObject[]; truncated: boolean }> {
  const rows: JsonObject[] = [];
  let skipToken: string | undefined;
  do {
    const options: JsonObject = { resultFormat: "objectArray", $top: Math.min(1000, maxRows - rows.length) };
    if (skipToken) options.$skipToken = skipToken;
    const { body } = await armRequest("/providers/Microsoft.ResourceGraph/resources", {
      apiVersion: "2024-04-01",
      method: "POST",
      body: { subscriptions, query, options },
    });
    const data = isJsonObject(body) && Array.isArray(body.data) ? body.data.filter(isJsonObject) : [];
    rows.push(...data);
    skipToken = isJsonObject(body) && typeof body.$skipToken === "string" ? body.$skipToken : undefined;
  } while (skipToken && rows.length < maxRows);
  return { rows, truncated: Boolean(skipToken) };
}
