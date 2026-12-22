// Fired Azure Monitor alerts from Resource Graph, open ones first, with Acknowledge and Close buttons that
// call Set_Alert_State (write gate).

import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { resolveSubscription, resourceGraph } from "../../client.js";
import { subscriptionSchema } from "../../tools/shared.js";
import { str } from "../data.js";
import { registerView } from "../shell.js";
import { ACTION_CSS, ACTION_JS } from "./actions.js";

export function registerAlertsView(server: McpServer): void {
  registerView(server, {
    name: "View_Alerts",
    title: "Fired Alerts",
    description:
      "Interactive board of fired Azure Monitor alerts: severity, whether the condition is still firing, the user response, the resource and the rule, unhandled and most severe first. " +
      "Read-only to open. Acknowledge and Close call Set_Alert_State with confirm: true after a second click, so the write gate applies. The same data is returned as JSON for hosts without MCP Apps.",
    inputSchema: { ...subscriptionSchema, days: z.number().int().min(1).max(30).optional().describe("How many days back, 1-30. Default 7.") },
    invoking: "Reading fired alerts…",
    invoked: "Fired alerts ready",
    page: {
      title: "Azure Fired Alerts",
      css: ACTION_CSS,
      script: `
${ACTION_JS}
boot((root, view) => {
  const d = view.data;
  view.rows = d.alerts ?? [];
  const sev = (v) => '<span class="badge ' + (v === 'Sev0' || v === 'Sev1' ? 'bad' : v === 'Sev2' ? 'warn' : '') + '">' + esc(v ?? '—') + '</span>';
  root.innerHTML = '<h1>Fired alerts <span class="badge">last ' + esc(d.days) + ' days</span><span class="badge ' + (d.unhandled ? 'warn' : 'ok') + '">' + d.unhandled + ' new</span><span class="badge">' + d.firing + ' still firing</span>'
    + (d.truncated ? '<span class="badge warn">truncated</span>' : '') + '</h1><div class="status" id="status" role="status" aria-live="polite"></div><div id="list"></div>';
  const status = $('#status');
  table($('#list'), view.rows, [
    { key: 'severity', label: 'Severity', render: sev },
    { key: 'name', label: 'Alert' },
    { key: 'condition', label: 'Condition', render: (v) => '<span class="badge ' + (v === 'Fired' ? 'warn' : 'ok') + '">' + esc(v ?? '—') + '</span>' },
    { key: 'state', label: 'Response', render: (v) => '<span class="badge ' + (v === 'New' ? 'warn' : '') + '">' + esc(v ?? '—') + '</span>' },
    { key: 'target', label: 'Resource' },
    { key: 'resource_group', label: 'Resource group' },
    { key: 'service', label: 'Source' },
    { key: 'fired_at', label: 'Fired', render: (v) => esc(fmtAgo(v)) },
    { key: 'id', label: '', cls: 'col-actions', render: (_v, r) => '<span class="actions">' + (r.state === 'New' ? actionButton(r, 'Acknowledged', 'Acknowledge') : '') + (r.state !== 'Closed' ? actionButton(r, 'Closed', 'Close') : '') + '</span>' },
  ], {
    sortKey: null,
    placeholder: 'Filter alerts…',
    toolbar: '<button type="button" id="refresh">Refresh</button>',
    empty: 'No alerts fired in the last ' + d.days + ' days.',
    onDraw: (el) => {
      wireActions(el, view, () => 'Set_Alert_State', (r, state) => ({ subscription_id: r.subscription_id, alert_id: r.id, state }), status);
      $('#refresh', el).onclick = () => refresh(view, 'View_Alerts', status);
    },
  });
});
`,
    },
    load: async ({ subscription_id, days }) => {
      const sub = await resolveSubscription(subscription_id);
      const window = days ?? 7;
      const { rows, truncated } = await resourceGraph(
        [sub],
        "alertsmanagementresources | where type =~ 'microsoft.alertsmanagement/alerts' " +
          "| extend e = properties.essentials " +
          `| where todatetime(e.startDateTime) >= ago(${window}d) ` +
          "| project id, name, subscriptionId, severity = tostring(e.severity), condition = tostring(e.monitorCondition), state = tostring(e.alertState), " +
          "target = tostring(e.targetResourceName), targetId = tostring(e.targetResource), targetGroup = tostring(e.targetResourceGroup), service = tostring(e.monitorService), rule = tostring(e.alertRule), firedAt = tostring(e.startDateTime) " +
          "| order by firedAt desc",
        2000,
      );
      const alerts = rows.map((r) => ({
        id: str(r.id),
        name: str(r.name),
        subscription_id: str(r.subscriptionId),
        severity: str(r.severity),
        condition: str(r.condition),
        state: str(r.state),
        target: str(r.target) ?? str(r.targetId)?.split("/").pop() ?? null,
        resource_group: str(r.targetGroup),
        service: str(r.service),
        rule: str(r.rule)?.split("/").pop() ?? null,
        fired_at: str(r.firedAt),
      }));
      const rank = (a: (typeof alerts)[number]) => (a.state === "New" ? 0 : a.state === "Acknowledged" ? 1 : 2);
      alerts.sort((a, b) => rank(a) - rank(b) || (a.severity ?? "Sev9").localeCompare(b.severity ?? "Sev9"));
      return { subscription_id: sub, days: window, count: alerts.length, unhandled: alerts.filter((a) => a.state === "New").length, firing: alerts.filter((a) => a.condition === "Fired").length, truncated, alerts };
    },
  });
}
