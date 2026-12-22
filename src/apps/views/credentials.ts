// App registration secrets and certificates by expiry, from Microsoft Graph. Names, key ids and dates only:
// Graph never returns a secret's value after it is created, and the hint (its first characters) is dropped here.

import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { collectPaged, GRAPH_BASE, GRAPH_RESOURCE, isJsonObject, type JsonObject, type JsonValue } from "../../client.js";
import { str } from "../data.js";
import { registerView } from "../shell.js";

export type AppCredential = { app: string | null; app_id: string | null; object_id: string | null; kind: "secret" | "certificate"; name: string | null; key_id: string | null; expires: string | null; days_left: number | null; status: "expired" | "expiring" | "ok" };

/** Every credential of the given applications, soonest expiry first. */
export function appCredentials(apps: JsonObject[], days: number, now = Date.now()): AppCredential[] {
  const rows = apps.flatMap((app) => {
    const read = (list: JsonValue | undefined, kind: AppCredential["kind"]): AppCredential[] =>
      (Array.isArray(list) ? list.filter(isJsonObject) : []).map((c) => {
        const expires = str(c.endDateTime);
        const at = expires ? Date.parse(expires) : NaN;
        const left = Number.isNaN(at) ? null : Math.floor((at - now) / 86_400_000);
        return { app: str(app.displayName), app_id: str(app.appId), object_id: str(app.id), kind, name: str(c.displayName), key_id: str(c.keyId), expires, days_left: left, status: left === null ? "ok" : at <= now ? "expired" : left <= days ? "expiring" : "ok" };
      });
    return [...read(app.passwordCredentials, "secret"), ...read(app.keyCredentials, "certificate")];
  });
  return rows.sort((a, b) => (a.days_left ?? Infinity) - (b.days_left ?? Infinity) || 0);
}

export function registerCredentialsView(server: McpServer): void {
  registerView(server, {
    name: "View_App_Credentials",
    title: "App Credentials",
    description:
      "Interactive expiry board for Entra ID app registrations: every client secret and certificate with its expiry, soonest first, and which have expired or expire soon. " +
      "Read-only; shows names, key ids and dates, never a secret or its hint. Needs Microsoft Graph Application.Read.All or an equivalent directory role. The same data is returned as JSON for hosts without MCP Apps.",
    inputSchema: { days: z.number().int().min(1).max(365).optional().describe("Count a credential as expiring within this many days, 1-365. Default 30.") },
    invoking: "Reading app credentials…",
    invoked: "App credentials ready",
    page: {
      title: "Entra App Credentials",
      script: `
boot((root, view) => {
  const d = view.data;
  const cls = { expired: 'bad', expiring: 'warn', ok: 'ok' };
  root.innerHTML = '<h1>App credentials <span class="badge">' + d.applications + ' apps</span><span class="badge ' + (d.expired ? 'bad' : 'ok') + '">' + d.expired + ' expired</span><span class="badge ' + (d.expiring ? 'warn' : 'ok') + '">' + d.expiring + ' expire within ' + esc(d.days) + ' days</span>'
    + (d.truncated ? '<span class="badge warn">truncated</span>' : '') + '</h1><div id="list"></div>';
  table($('#list'), d.credentials ?? [], [
    { key: 'status', label: 'Status', render: (v) => '<span class="badge ' + cls[v] + '">' + esc(v) + '</span>' },
    { key: 'app', label: 'Application' }, { key: 'kind', label: 'Kind' }, { key: 'name', label: 'Name' },
    { key: 'expires', label: 'Expires', render: (v) => esc(v ? v.slice(0, 10) : 'no date') },
    { key: 'days_left', label: 'Days left' },
    { key: 'app_id', label: 'Client id', render: (v) => '<span class="mono">' + esc(v) + '</span>' },
  ], { sortKey: null, placeholder: 'Filter applications…', empty: 'No app registration has a secret or certificate.' });
});
`,
    },
    load: async ({ days }) => {
      const within = days ?? 30;
      const url = new URL(`${GRAPH_BASE}/applications`);
      url.searchParams.set("$top", "999");
      url.searchParams.set("$select", "id,appId,displayName,passwordCredentials,keyCredentials");
      const { items, truncated } = await collectPaged(url.toString(), GRAPH_RESOURCE);
      const credentials = appCredentials(items, within);
      return { days: within, applications: items.length, count: credentials.length, expired: credentials.filter((c) => c.status === "expired").length, expiring: credentials.filter((c) => c.status === "expiring").length, truncated, credentials };
    },
  });
}
