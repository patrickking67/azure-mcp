// Locks and deployments in one subscription: every management lock with a Remove button
// (Delete_Resource_Lock, destructive tier), a form that adds a lock to the subscription or a
// resource group (Create_Resource_Lock, write tier), and the newest deployments in every resource
// group, failures first. Both buttons arm on the first click and fire on the second, and the
// server's gates decide whether the call goes through.

import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { armCollect, resolveSubscription, textOf, type JsonObject } from "../../client.js";
import { listDeployments, listLocks } from "../../tools/locks.js";
import { subscriptionSchema } from "../../tools/shared.js";
import { attempt, str } from "../data.js";
import { registerView } from "../shell.js";
import { ACTION_CSS, ACTION_JS } from "./actions.js";

/** Resource groups whose deployments are read; past this the view says it stopped. */
const MAX_GROUPS = 60;
const PER_GROUP = 5;
const CONCURRENCY = 6;

async function mapLimit<T, R>(items: T[], limit: number, run: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await run(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

export function registerGovernanceView(server: McpServer): void {
  registerView(server, {
    name: "View_Governance",
    title: "Locks and Deployments",
    description:
      "Interactive locks and deployments board for one subscription: every management lock (subscription, resource group and resource scope) with a Remove button, a form to add a CanNotDelete or ReadOnly lock, " +
      "and the newest deployments in each resource group with failures first and their error. Read-only to open. Add calls Create_Resource_Lock (write gate) and Remove calls Delete_Resource_Lock (destructive gate), both with confirm: true after a second click. " +
      "The same data is returned as JSON for hosts without MCP Apps.",
    inputSchema: {
      ...subscriptionSchema,
      resource_group: z.string().optional().describe("Only this resource group's locks and deployments."),
    },
    invoking: "Reading locks and deployments…",
    invoked: "Locks and deployments ready",
    page: {
      title: "Azure Locks and Deployments",
      css:
        ACTION_CSS +
        `
.addlock { display:flex; gap:8px; flex-wrap:wrap; align-items:flex-end; margin:0 0 10px; }
.addlock label { display:flex; flex-direction:column; gap:2px; font-size:12px; color:var(--subtle); }
.addlock button.arm { background:var(--bad-bg); color:var(--bad); }
.errtext { white-space:normal; max-width:420px; display:inline-block; }
`,
      script: `
${ACTION_JS}
boot((root, view) => {
  const d = view.data;
  const locks = d.locks ?? [];
  const deps = d.deployments ?? [];
  const failed = deps.filter((x) => x.state === 'Failed').length;
  view.rows = locks;
  root.innerHTML = '<h1>Locks and deployments <span class="badge">' + locks.length + ' locks</span> '
    + badge(failed ? failed + ' failed' : 'no failures') + (d.truncated ? ' <span class="badge warn">partial</span>' : '') + '</h1>'
    + '<div class="status" id="status" role="status" aria-live="polite"></div>'
    + '<h2 id="h-locks">Locks</h2>'
    + '<form class="addlock" id="addlock" aria-labelledby="h-locks">'
    + '<label>Scope<select id="al-scope"><option value="">Whole subscription</option>' + (d.resource_groups ?? []).map((g) => '<option' + (g === view.input.resource_group ? ' selected' : '') + '>' + esc(g) + '</option>').join('') + '</select></label>'
    + '<label>Type<select id="al-level"><option>CanNotDelete</option><option>ReadOnly</option></select></label>'
    + '<label>Name<input id="al-name" value="do-not-delete" maxlength="90" required></label>'
    + '<label>Notes<input id="al-notes" maxlength="512" placeholder="Why it is locked"></label>'
    + '<button type="submit" id="al-add">Add lock</button></form>'
    + '<div id="locks"></div><h2>Deployments, newest first</h2><div id="deps"></div>'
    + (d.notes?.length ? '<h2>Notes</h2>' + d.notes.map((n) => '<p class="muted">' + esc(n) + '</p>').join('') : '');
  const status = $('#status');
  if (d.locks_error) $('#locks').innerHTML = errorBox(d.locks_error, 'Locks could not be read, so this is not a list of zero locks. Check that the identity can read locks (Microsoft.Authorization/locks/read), then Refresh.');
  else table($('#locks'), locks, [
    { key: 'name', label: 'Lock' },
    { key: 'level', label: 'Type', render: (v) => '<span class="badge ' + (v === 'ReadOnly' ? 'warn' : 'ok') + '">' + esc(v) + '</span>' },
    { key: 'scope_kind', label: 'On' },
    { key: 'resource_group', label: 'Resource group' },
    { key: 'resource_name', label: 'Resource' },
    { key: 'notes', label: 'Notes' },
    { key: 'id', label: '', cls: 'col-actions', render: (_v, r) => '<span class="actions">' + actionButton(r, 'remove', 'Remove') + '</span>' },
  ], {
    placeholder: 'Filter locks…',
    empty: 'No locks here. Anything in this scope can be deleted by anyone with delete rights.',
    onDraw: (el) => wireActions(el, view, () => 'Delete_Resource_Lock', (r) => ({ lock_id: r.id }), status),
  });
  if (d.deployments_error) $('#deps').innerHTML = errorBox(d.deployments_error, 'Deployments could not be read, so this is not a list of zero deployments.');
  else table($('#deps'), deps, [
    { key: 'state', label: 'State', render: (v) => badge(v) },
    { key: 'name', label: 'Deployment' },
    { key: 'resource_group', label: 'Resource group', render: (v) => esc(v ?? '(subscription)') },
    { key: 'timestamp', label: 'When', render: (v) => '<span title="' + esc(v) + '">' + esc(fmtAgo(v)) + '</span>' },
    { key: 'duration', label: 'Took', render: (v) => '<span class="mono">' + esc(String(v ?? '').replace(/^PT/, '').toLowerCase() || '—') + '</span>' },
    { key: 'resources', label: 'Resources', numeric: true },
    { key: 'error_message', label: 'Error', render: (v, r) => v ? '<span class="errtext"><span class="mono">' + esc(r.error_code) + '</span> ' + esc(v) + '</span>' : '<span class="muted">—</span>' },
  ], { placeholder: 'Filter deployments…', sortKey: null, empty: 'No deployments recorded in this scope.' });
  const form = $('#addlock'), add = $('#al-add');
  const disarm = () => { add.classList.remove('arm'); add.textContent = 'Add lock'; };
  form.querySelectorAll('select, input').forEach((el) => { el.oninput = disarm; });
  form.onsubmit = async (e) => {
    e.preventDefault();
    const scope = $('#al-scope').value, level = $('#al-level').value, name = $('#al-name').value.trim(), notes = $('#al-notes').value.trim();
    if (!name) { status.innerHTML = errorBox('Give the lock a name.', 'Nothing was changed.'); return; }
    if (!add.classList.contains('arm')) {
      add.classList.add('arm'); add.textContent = 'Confirm add';
      status.textContent = 'Click again to add a ' + level + ' lock "' + name + '" on ' + (scope ? 'resource group ' + scope : 'the whole subscription') + '.';
      return;
    }
    add.disabled = true; add.textContent = 'Adding…';
    try {
      await view.call('Create_Resource_Lock', { subscription_id: d.subscription_id, name, level, ...(scope ? { resource_group: scope } : {}), ...(notes ? { notes } : {}), confirm: true });
      status.innerHTML = '<span class="badge ok">Lock added</span> ' + esc(name) + ' · refreshing…';
      await refresh(view, 'View_Governance', status);
    } catch (err) {
      status.innerHTML = errorBox(err.message, failureHint(err.message, 'Add lock'));
    }
    add.disabled = false; disarm();
  };
});
`,
    },
    load: async ({ subscription_id, resource_group }) => {
      const sub = await resolveSubscription(subscription_id);
      const notes: string[] = [];
      const lockResult = await attempt("Locks", () => listLocks(sub, resource_group), notes);
      const rgs = resource_group ? undefined : await attempt("Resource groups", () => armCollect(`/subscriptions/${sub}/resourcegroups`, { apiVersion: "2021-04-01" }), notes);
      const groups = resource_group
        ? [resource_group]
        : (rgs?.items ?? [])
            .map((g) => str(g.name))
            .filter((n): n is string => !!n)
            .sort((a, b) => a.localeCompare(b));
      const scanned = groups.slice(0, MAX_GROUPS);
      if (groups.length > scanned.length) notes.push(`Deployments: read the first ${MAX_GROUPS} of ${groups.length} resource groups (alphabetical). Open the view with resource_group for the rest.`);
      const perGroup = await mapLimit(scanned, CONCURRENCY, (rg) => attempt(`Deployments in ${rg}`, () => listDeployments(sub, { resourceGroup: rg, top: PER_GROUP }), notes));
      const subScope = resource_group ? undefined : await attempt("Subscription deployments", () => listDeployments(sub, { top: PER_GROUP }), notes);
      const deployments: JsonObject[] = [...(subScope?.deployments ?? []), ...perGroup.flatMap((r) => r?.deployments ?? [])].sort((a, b) => {
        const fa = a.state === "Failed" ? 0 : 1;
        const fb = b.state === "Failed" ? 0 : 1;
        return fa - fb || textOf(b.timestamp).localeCompare(textOf(a.timestamp));
      });
      const locks = lockResult?.locks ?? [];
      // A failed read must not look like an empty one: the view says which read failed instead.
      const readsTried = scanned.length + (resource_group ? 0 : 1);
      const readsFailed = perGroup.filter((r) => !r).length + (!resource_group && !subScope ? 1 : 0);
      return {
        subscription_id: sub,
        resource_group: resource_group ?? null,
        lock_count: locks.length,
        locks,
        resource_groups: groups,
        deployment_count: deployments.length,
        failed_deployments: deployments.filter((d) => d.state === "Failed").length,
        deployments,
        locks_error: lockResult ? null : (notes.find((n) => n.startsWith("Locks:")) ?? "Locks could not be read."),
        deployments_error: readsTried > 0 && readsFailed === readsTried ? "Every deployment read failed; see the notes." : null,
        truncated: !!lockResult?.truncated || groups.length > scanned.length,
        notes,
      };
    },
  });
}
