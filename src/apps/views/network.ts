// Network exposure from Resource Graph: network security group rules that let the whole internet in,
// public IP addresses and what they are attached to, and virtual networks. Read-only.

import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { dig, isJsonObject, propsOf, resolveSubscription, resourceGraph, textOf, type JsonObject, type JsonValue } from "../../client.js";
import { subscriptionSchema } from "../../tools/shared.js";
import { kqlLiteral, num, str } from "../data.js";
import { registerView } from "../shell.js";

const strings = (one: JsonValue | undefined, many: JsonValue | undefined): string[] =>
  [...(typeof one === "string" && one ? [one] : []), ...(Array.isArray(many) ? many.filter((v): v is string => typeof v === "string") : [])];

const ANYWHERE = new Set(["*", "any", "internet", "0.0.0.0/0", "::/0"]);
const anywhere = (prefixes: string[]) => prefixes.some((p) => ANYWHERE.has(p.toLowerCase()));

/** Ports that should almost never face the internet: remote administration and databases. */
const SENSITIVE_PORTS: [number, string][] = [
  [22, "SSH"], [23, "Telnet"], [445, "SMB"], [1433, "SQL Server"], [3306, "MySQL"], [3389, "RDP"],
  [5432, "PostgreSQL"], [5985, "WinRM"], [5986, "WinRM"], [6379, "Redis"], [27017, "MongoDB"],
];

function range(spec: string): [number, number] {
  if (spec === "*") return [0, 65535];
  const [from, to] = spec.split("-").map(Number);
  return [from, to ?? from];
}

export type Opening = { rule: string; priority: number; protocol: string; ports: string; destination: string; sensitive: string[] };

/**
 * Inbound allow rules whose source is the whole internet. A rule is left out only when one earlier deny
 * rule clearly covers all of it (any source, any destination, same or any protocol, every port).
 */
export function internetOpenings(rules: JsonObject[]): Opening[] {
  const inbound = rules
    .map((rule) => {
      const p = propsOf(rule);
      return {
        name: textOf(rule.name),
        allow: textOf(p.access).toLowerCase() === "allow",
        inbound: textOf(p.direction).toLowerCase() === "inbound",
        priority: num(p.priority),
        protocol: textOf(p.protocol) || "*",
        open: anywhere(strings(p.sourceAddressPrefix, p.sourceAddressPrefixes)),
        anySourcePort: strings(p.sourcePortRange, p.sourcePortRanges).includes("*"),
        ports: strings(p.destinationPortRange, p.destinationPortRanges),
        destinations: strings(p.destinationAddressPrefix, p.destinationAddressPrefixes),
      };
    })
    .filter((r) => r.inbound && r.open);
  const denies = inbound.filter((r) => !r.allow && r.anySourcePort && r.destinations.includes("*"));
  return inbound
    .filter((r) => r.allow)
    .filter((r) => !denies.some((d) =>
      d.priority < r.priority &&
      (d.protocol === "*" || d.protocol.toLowerCase() === r.protocol.toLowerCase()) &&
      r.ports.every((port) => d.ports.some((covered) => range(covered)[0] <= range(port)[0] && range(covered)[1] >= range(port)[1]))))
    .sort((a, b) => a.priority - b.priority)
    .map((r) => ({
      rule: r.name,
      priority: r.priority,
      protocol: r.protocol,
      ports: r.ports.join(", "),
      destination: r.destinations.join(", ") || "(application security group)",
      sensitive: [...new Set(SENSITIVE_PORTS.filter(([port]) => r.ports.some((spec) => range(spec)[0] <= port && port <= range(spec)[1])).map(([port, name]) => `${name} ${port}`))],
    }));
}

/** The resource a public IP's ipConfiguration id belongs to: ".../networkInterfaces/nic1/ipConfigurations/x" is "networkInterfaces/nic1". */
function attachedTo(id: string | null): string | null {
  const parts = id?.split("/providers/").pop()?.split("/") ?? [];
  return parts.length >= 3 ? `${parts[1]}/${parts[2]}` : null;
}

export function registerNetworkView(server: McpServer): void {
  registerView(server, {
    name: "View_Network",
    title: "Network Exposure",
    description:
      "Interactive network exposure board: network security group rules that allow inbound traffic from the whole internet (remote administration and database ports flagged first), public IP addresses with what they are attached to, and virtual networks with their address space and peerings. " +
      "Read-only. It reads the rules as configured; it does not test reachability. The same data is returned as JSON for hosts without MCP Apps.",
    inputSchema: { ...subscriptionSchema, resource_group: z.string().optional().describe("Only this resource group.") },
    invoking: "Reading network configuration…",
    invoked: "Network exposure ready",
    page: {
      title: "Azure Network Exposure",
      script: `
boot((root, view) => {
  const d = view.data;
  const t = d.totals ?? {};
  const kpi = (label, value, cls, meta) => '<div class="card"><div class="title">' + esc(label) + '</div><div class="big"' + (cls ? ' style="color:var(--' + cls + ')"' : '') + '>' + esc(value ?? '—') + '</div><div class="meta">' + esc(meta) + '</div></div>';
  root.innerHTML = '<h1>Network exposure' + (d.truncated ? ' <span class="badge warn">truncated</span>' : '') + '</h1><div class="grid">'
    + kpi('Sensitive ports open', t.sensitive, t.sensitive ? 'bad' : 'ok', 'rules open to the internet')
    + kpi('Internet rules', t.openings, t.openings ? 'warn' : 'ok', 'inbound allow from anywhere')
    + kpi('Public IPs', t.public_ips, '', (t.unattached_ips ?? 0) + ' not attached')
    + kpi('Virtual networks', t.vnets, '', (t.nsgs ?? 0) + ' security groups')
    + '</div><h2>Rules open to the internet</h2><div id="rules"></div><h2>Public IP addresses</h2><div id="ips"></div><h2>Virtual networks</h2><div id="vnets"></div>';
  table($('#rules'), d.openings ?? [], [
    { key: 'sensitive', label: 'Exposes', render: (v) => v ? '<span class="badge bad">' + esc(v) + '</span>' : '<span class="muted">—</span>' },
    { key: 'nsg', label: 'Security group' },
    { key: 'rule', label: 'Rule' },
    { key: 'ports', label: 'Ports', render: (v) => '<span class="mono">' + esc(v) + '</span>' },
    { key: 'protocol', label: 'Protocol' },
    { key: 'priority', label: 'Priority' },
    { key: 'attached', label: 'In use', render: (v) => v ? 'yes' : '<span class="muted">not attached</span>' },
    { key: 'resource_group', label: 'Resource group' },
  ], { sortKey: null, placeholder: 'Filter rules…', empty: 'No inbound rule allows the whole internet.' });
  table($('#ips'), d.public_ips ?? [], [
    { key: 'name', label: 'Name' },
    { key: 'address', label: 'Address', render: (v) => '<span class="mono">' + esc(v ?? '—') + '</span>' },
    { key: 'attached_to', label: 'Attached to', render: (v) => v ? esc(v) : '<span class="badge warn">not attached</span>' },
    { key: 'sku', label: 'SKU' }, { key: 'allocation', label: 'Allocation' }, { key: 'location', label: 'Region' }, { key: 'resource_group', label: 'Resource group' },
  ], { placeholder: 'Filter addresses…', empty: 'No public IP addresses.' });
  table($('#vnets'), d.vnets ?? [], [
    { key: 'name', label: 'Name' },
    { key: 'address_space', label: 'Address space', render: (v) => '<span class="mono">' + esc(v) + '</span>' },
    { key: 'subnets', label: 'Subnets' }, { key: 'peerings', label: 'Peerings' }, { key: 'location', label: 'Region' }, { key: 'resource_group', label: 'Resource group' },
  ], { placeholder: 'Filter networks…', empty: 'No virtual networks.' });
});
`,
    },
    load: async ({ subscription_id, resource_group }) => {
      const sub = await resolveSubscription(subscription_id);
      const rg = resource_group ? `| where resourceGroup =~ '${kqlLiteral(resource_group, "resource_group")}' ` : "";
      const { rows, truncated } = await resourceGraph(
        [sub],
        "resources | where type in~ ('microsoft.network/networksecuritygroups', 'microsoft.network/publicipaddresses', 'microsoft.network/virtualnetworks') " + rg +
          "| project id, name, type = tolower(type), resourceGroup, location, sku, properties | order by name asc",
        5000,
      );
      const of = (type: string) => rows.filter((r) => r.type === `microsoft.network/${type}`);
      const count = (v: JsonValue | undefined) => (Array.isArray(v) ? v.length : 0);
      const openings = of("networksecuritygroups").flatMap((nsg) => {
        const p = propsOf(nsg);
        const rules = Array.isArray(p.securityRules) ? p.securityRules.filter(isJsonObject) : [];
        return internetOpenings(rules).map((o) => ({
          ...o,
          sensitive: o.sensitive.join(", "),
          nsg: str(nsg.name),
          attached: count(p.subnets) + count(p.networkInterfaces) > 0,
          resource_group: str(nsg.resourceGroup),
          nsg_id: str(nsg.id),
        }));
      });
      openings.sort((a, b) => Number(!!b.sensitive) - Number(!!a.sensitive) || Number(b.attached) - Number(a.attached));
      const publicIps = of("publicipaddresses").map((ip) => {
        const p = propsOf(ip);
        return {
          id: str(ip.id),
          name: str(ip.name),
          address: str(p.ipAddress),
          attached_to: attachedTo(str(dig(p, "ipConfiguration", "id"))) ?? attachedTo(str(dig(p, "natGateway", "id"))),
          sku: str(dig(ip, "sku", "name")),
          allocation: str(p.publicIPAllocationMethod),
          location: str(ip.location),
          resource_group: str(ip.resourceGroup),
        };
      });
      const vnets = of("virtualnetworks").map((v) => {
        const p = propsOf(v);
        return {
          id: str(v.id),
          name: str(v.name),
          address_space: strings(undefined, dig(p, "addressSpace", "addressPrefixes")).join(", "),
          subnets: count(p.subnets),
          peerings: count(p.virtualNetworkPeerings),
          location: str(v.location),
          resource_group: str(v.resourceGroup),
        };
      });
      return {
        subscription_id: sub,
        truncated,
        totals: {
          sensitive: openings.filter((o) => o.sensitive).length,
          openings: openings.length,
          nsgs: of("networksecuritygroups").length,
          public_ips: publicIps.length,
          unattached_ips: publicIps.filter((ip) => !ip.attached_to).length,
          vnets: vnets.length,
        },
        openings,
        public_ips: publicIps,
        vnets,
      };
    },
  });
}
