// Fired Azure Monitor alerts: change the user response (New, Acknowledged, Closed). Listing them is
// List_Fired_Alerts; View_Alerts shows them with Acknowledge and Close buttons that call this tool.

import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { armRequest, formatResult, propsOf, dig, isJsonObject, resolveSubscription } from "../client.js";
import { defineTool } from "./define.js";
import { subscriptionSchema } from "./shared.js";

const GUID = "[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}";
const BARE = new RegExp(`^${GUID}$`);
const FULL = new RegExp(`^/subscriptions/(${GUID})/(?:[^?#%\\\\]*/)?providers/Microsoft\\.AlertsManagement/alerts/(${GUID})$`, "i");

/**
 * The alert's GUID, and its subscription when the full ARM id was given. Only those two GUIDs ever reach
 * the request path, so an id cannot move the request to another resource.
 */
export function parseAlertId(value: string): { subscription?: string; alert: string } {
  const id = value.trim();
  if (BARE.test(id)) return { alert: id };
  const match = FULL.exec(id);
  if (!match) throw new Error("alert_id must be an alert GUID or a full Microsoft.AlertsManagement/alerts id. Nothing was changed.");
  return { subscription: match[1], alert: match[2] };
}

export function registerAlertTools(server: McpServer): void {
  defineTool(server, {
    name: "Set_Alert_State",
    title: "Set Alert State",
    description:
      "Set the user response of a fired Azure Monitor alert to Acknowledged, Closed or New. It records who is handling the alert; it does not fix the resource or change the alert rule. Take alert_id from List_Fired_Alerts or View_Alerts.",
    tier: "write",
    cli: "az rest --method post --uri /subscriptions/<sub>/providers/Microsoft.AlertsManagement/alerts/<id>/changestate?api-version=2019-03-01&newState=<state>",
    ref: { method: "POST", path: "/subscriptions/{sub}/providers/Microsoft.AlertsManagement/alerts/{alertId}/changestate", apiVersion: "2019-03-01" },
    inputSchema: {
      ...subscriptionSchema,
      alert_id: z.string().max(2000).describe("Alert GUID, or the alert's full ARM id."),
      state: z.enum(["Acknowledged", "Closed", "New"]).describe("The new user response."),
    },
    handler: async ({ subscription_id, alert_id, state }) => {
      const { subscription, alert } = parseAlertId(alert_id);
      if (subscription && subscription_id && subscription.toLowerCase() !== subscription_id.trim().toLowerCase()) {
        throw new Error("alert_id belongs to another subscription than subscription_id. Nothing was changed.");
      }
      const sub = await resolveSubscription(subscription ?? subscription_id);
      const { status, body } = await armRequest(`/subscriptions/${sub}/providers/Microsoft.AlertsManagement/alerts/${alert}/changestate`, { apiVersion: "2019-03-01", method: "POST", query: { newState: state } });
      return formatResult({ ok: true, http_status: status, alert_id: alert, state: (isJsonObject(body) ? dig(propsOf(body), "essentials", "alertState") : null) ?? state });
    },
  });
}
