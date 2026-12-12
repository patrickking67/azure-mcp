// Who has access to a subscription: every role assignment at and below it, with the principal's name
// from Microsoft Graph, the role's name, and privileged roles flagged. Remove calls
// Delete_Role_Assignment (destructive gate); the Add access form calls Create_Role_Assignment (write
// gate, destructive for privileged roles). Both arm on the first click and fire on the second.

import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { armCollect, propsOf, resolveSubscription, textOf, type JsonObject } from "../../client.js";
import { definitionIsPrivileged, resolvePrincipals, type Principal } from "../../tools/access.js";
import { segment, subscriptionSchema } from "../../tools/shared.js";
import { attempt, str } from "../data.js";
import { registerView } from "../shell.js";
import { ACTION_CSS, ACTION_JS } from "./actions.js";

export function registerAccessView(server: McpServer): void {
  registerView(server, {
    name: "View_Access",
    title: "Access",
    description:
      "Interactive access board for one subscription: every Azure RBAC role assignment at and below it with the principal's name, the role, where it applies and whether the role is privileged (Owner, Contributor, User Access Administrator and the like). " +
      "Read-only to open. Remove calls Delete_Role_Assignment (destructive gate) and the Add access form calls Create_Role_Assignment (write gate; destructive for privileged roles), both with confirm: true after a second click. " +
      "The same data is returned as JSON for hosts without MCP Apps.",
    inputSchema: {
      ...subscriptionSchema,
      resource_group: z.string().optional().describe("Only assignments that apply to this resource group (its own, its resources', and inherited ones)."),
    },
    invoking: "Reading role assignments…",
    invoked: "Access ready",
    page: {
      title: "Azure Access",
      css:
        ACTION_CSS +
        `
.addform { display:flex; gap:8px; flex-wrap:wrap; align-items:flex-end; margin:0 0 10px; }
.addform label { display:flex; flex-direction:column; gap:2px; font-size:12px; color:var(--subtle); }
.addform input { min-width:12ch; }
.addform button.arm { background:var(--bad-bg); color:var(--bad); }
.toggle { display:inline-flex; gap:6px; align-items:center; font-size:12px; color:var(--muted); }
`,
      script: `
${ACTION_JS}
boot((root, view) => {
  const d = view.data;
  const rows = (d.assignments ?? []).map((a) => ({ ...a, name: a.principal_name ?? a.principal_id }));
  view.rows = rows;
  const priv = rows.filter((r) => r.privileged).length;
  root.innerHTML = '<h1>Access <span class="badge">' + rows.length + ' assignments</span> '
    + (priv ? '<span class="badge warn">' + priv + ' privileged</span>' : badge('no privileged grants'))
    + (d.truncated ? ' <span class="badge warn">partial</span>' : '') + '</h1>'
    + '<div class="status" id="status" role="status" aria-live="polite"></div>'
    + '<h2 id="h-add">Add access</h2>'
    + '<form class="addform" id="add" aria-labelledby="h-add">'
    + '<label>Principal object id<input id="a-principal" required pattern="[0-9a-fA-F-]{36}" placeholder="00000000-0000-0000-0000-000000000000"></label>'
    + '<label>Type<select id="a-type"><option value="">Auto</option><option>User</option><option>Group</option><option>ServicePrincipal</option></select></label>'
    + '<label>Role<input id="a-role" list="a-roles" required value="Reader"></label><datalist id="a-roles">' + (d.role_names ?? []).map((n) => '<option value="' + esc(n) + '">').join('') + '</datalist>'
    + '<label>Scope<select id="a-scope"><option value="">Whole subscription</option>' + (d.resource_groups ?? []).map((g) => '<option' + (g === view.input.resource_group ? ' selected' : '') + '>' + esc(g) + '</option>').join('') + '</select></label>'
    + '<button type="submit" id="a-go">Add access</button></form>'
    + '<h2>Assignments</h2><div id="list"></div>'
    + (d.notes?.length ? '<h2>Notes</h2>' + d.notes.map((n) => '<p class="muted">' + esc(n) + '</p>').join('') : '');
  const status = $('#status');
  if (d.assignments_error) { $('#list').innerHTML = errorBox(d.assignments_error, 'Role assignments could not be read, so this is not a list of zero assignments. Check that the identity can read role assignments (Microsoft.Authorization/roleAssignments/read), then Refresh.'); }
  const t = d.assignments_error ? null : table($('#list'), rows, [
    { key: 'name', label: 'Principal', render: (v, r) => esc(v) + (r.principal_upn ? '<div class="muted mono">' + esc(r.principal_upn) + '</div>' : '') },
    { key: 'principal_type', label: 'Type' },
    { key: 'role', label: 'Role', render: (v, r) => '<span class="badge ' + (r.privileged ? 'warn' : '') + '">' + esc(v) + '</span>' },
    { key: 'scope_kind', label: 'On' },
    { key: 'scope_name', label: 'Where' },
    { key: 'created_on', label: 'Granted', render: (v) => '<span title="' + esc(v) + '">' + esc(fmtAgo(v)) + '</span>' },
    { key: 'id', label: '', cls: 'col-actions', render: (_v, r) => '<span class="actions">' + actionButton(r, 'revoke', 'Remove') + '</span>' },
  ], {
    placeholder: 'Filter by principal, role or scope…',
    sortKey: null,
    toolbar: '<label class="toggle"><input type="checkbox" id="only-priv"> Privileged only</label>',
    empty: 'No role assignments are visible to this identity here.',
    onDraw: (el) => {
      wireActions(el, view, () => 'Delete_Role_Assignment', (r) => ({ assignment_id: r.id }), status);
      const box = $('#only-priv', el);
      if (box) { box.checked = !!view.onlyPriv; box.onchange = () => { view.onlyPriv = box.checked; t.setPredicate(view.onlyPriv ? (r) => r.privileged : null); }; }
    },
  });
  const form = $('#add'), go = $('#a-go');
  const disarm = () => { go.classList.remove('arm'); go.textContent = 'Add access'; };
  form.querySelectorAll('select, input').forEach((el) => { el.oninput = disarm; });
  form.onsubmit = async (e) => {
    e.preventDefault();
    const principal = $('#a-principal').value.trim(), type = $('#a-type').value, role = $('#a-role').value.trim(), scope = $('#a-scope').value;
    if (!go.classList.contains('arm')) {
      go.classList.add('arm'); go.textContent = 'Confirm add';
      status.textContent = 'Click again to grant ' + role + ' to ' + principal + ' on ' + (scope ? 'resource group ' + scope : 'the whole subscription') + '.';
      return;
    }
    go.disabled = true; go.textContent = 'Adding…';
    try {
      await view.call('Create_Role_Assignment', { subscription_id: d.subscription_id, principal_id: principal, role, ...(type ? { principal_type: type } : {}), ...(scope ? { resource_group: scope } : {}), confirm: true });
      status.innerHTML = '<span class="badge ok">Access granted</span> ' + esc(role) + ' · refreshing…';
      await refresh(view, 'View_Access', status);
    } catch (err) {
      status.innerHTML = errorBox(err.message, failureHint(err.message, 'Add access'));
    }
    go.disabled = false; disarm();
  };
});
`,
    },
    load: async ({ subscription_id, resource_group }) => {
      const sub = await resolveSubscription(subscription_id);
      const notes: string[] = [];
      const scope = resource_group ? `/subscriptions/${sub}/resourceGroups/${segment(resource_group, "resource_group")}` : `/subscriptions/${sub}`;
      const [assignments, definitions, groups] = await Promise.all([
        attempt("Role assignments", () => armCollect(`${scope}/providers/Microsoft.Authorization/roleAssignments`, { apiVersion: "2022-04-01" }), notes),
        attempt("Role definitions", () => armCollect(`/subscriptions/${sub}/providers/Microsoft.Authorization/roleDefinitions`, { apiVersion: "2022-04-01" }), notes),
        attempt("Resource groups", () => armCollect(`/subscriptions/${sub}/resourcegroups`, { apiVersion: "2021-04-01" }), notes),
      ]);
      const defs = new Map<string, JsonObject>();
      for (const def of definitions?.items ?? []) defs.set(textOf(def.name).toLowerCase(), def);
      const items = assignments?.items ?? [];
      const principals = (await attempt("Principal names (Microsoft Graph)", () => resolvePrincipals(items.map((a) => textOf(propsOf(a).principalId))), notes)) ?? new Map<string, Principal>();
      const rows = items.map((a) => {
        const props = propsOf(a);
        const defId = (textOf(props.roleDefinitionId).split("/").pop() ?? "").toLowerCase();
        const def = defs.get(defId);
        const at = textOf(props.scope);
        const kind = /\/providers\//i.test(at.replace(/^\/subscriptions\/[^/]+/i, "")) ? "resource" : /\/resourceGroups\//i.test(at) ? "resource_group" : at.startsWith("/providers/Microsoft.Management") ? "management_group" : at === "/" ? "root" : "subscription";
        const principal = principals.get(textOf(props.principalId));
        return {
          id: str(a.id),
          principal_id: str(props.principalId),
          principal_name: principal?.display_name ?? null,
          principal_upn: principal?.upn ?? null,
          principal_type: str(props.principalType) ?? principal?.type ?? null,
          role: def ? textOf(propsOf(def).roleName) : defId,
          privileged: def ? definitionIsPrivileged(def) : false,
          scope: at,
          scope_kind: kind,
          scope_name: kind === "subscription" ? "(subscription)" : at.split("/").pop() ?? at,
          created_on: str(props.createdOn),
          description: str(props.description),
        };
      });
      rows.sort((x, y) => Number(y.privileged) - Number(x.privileged) || textOf(x.role).localeCompare(textOf(y.role)));
      return {
        subscription_id: sub,
        resource_group: resource_group ?? null,
        count: rows.length,
        privileged: rows.filter((r) => r.privileged).length,
        assignments: rows,
        role_names: [...defs.values()].map((d) => textOf(propsOf(d).roleName)).filter(Boolean).sort((a, b) => a.localeCompare(b)),
        resource_groups: (groups?.items ?? []).map((g) => textOf(g.name)).filter(Boolean).sort((a, b) => a.localeCompare(b)),
        assignments_error: assignments ? null : (notes.find((n) => n.startsWith("Role assignments:")) ?? "Role assignments could not be read."),
        truncated: !!assignments?.truncated,
        notes,
      };
    },
  });
}
