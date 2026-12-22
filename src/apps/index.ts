// Interactive views (MCP Apps). Each is a read-only tool whose result the host can render as an HTML
// view. The only buttons that change anything (Start, Stop, Restart on the VM, web app and container boards; Add and Remove lock; Add and Remove access; Acknowledge and Close alert) call
// the same gated tools the model uses, so their gates and confirm parameter apply to a click too.

import type { McpServer } from "@modelcontextprotocol/server";
import { registerAccessView } from "./views/access.js";
import { registerAlertsView } from "./views/alerts.js";
import { registerContainersView } from "./views/containers.js";
import { registerCostView } from "./views/costs.js";
import { registerCredentialsView } from "./views/credentials.js";
import { registerDatabaseView, registerStorageView } from "./views/data-services.js";
import { registerEstateView } from "./views/estate.js";
import { registerGovernanceView } from "./views/governance.js";
import { registerNetworkView } from "./views/network.js";
import { registerResourceView } from "./views/resources.js";
import { registerSecurityView } from "./views/security.js";
import { registerServicesView } from "./views/services.js";
import { registerTenantView } from "./views/tenants.js";
import { registerVmView } from "./views/vms.js";
import { registerWebAppView } from "./views/webapps.js";

export function registerAppViews(server: McpServer): void {
  registerEstateView(server);
  registerVmView(server);
  registerWebAppView(server);
  registerCostView(server);
  registerResourceView(server);
  registerSecurityView(server);
  registerTenantView(server);
  registerServicesView(server);
  registerGovernanceView(server);
  registerAccessView(server);
  registerAlertsView(server);
  registerNetworkView(server);
  registerStorageView(server);
  registerDatabaseView(server);
  registerContainersView(server);
  registerCredentialsView(server);
}
