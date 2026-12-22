// Rewrite manifest.json's `tools` and `prompts` arrays from what the server actually registers.
//
// The MCPB manifest lists every tool so the client can show the surface before
// the server is ever launched. A hand-maintained list drifts; this one is
// derived. The server is started over stdio exactly as the manifest's
// mcp_config says, with no credentials — listing tools must not depend on
// configuration — and each entry is written as { name: <tool name>, description:
// <first sentence> }, matching the MCPB spec example. Hosts show the title from the live server,
// so every tool must carry a Title Case `title`; a missing or lowercase one
// fails the run rather than shipping. `prompts` carries the full text of this project's own skill prompts;
// the vendored Microsoft skills are prompts too, but are left to the server (`prompts_generated: true`)
// rather than copied into the manifest a second time.
//
//   node scripts/sync-manifest.mjs           rewrite manifest.tools
//   node scripts/sync-manifest.mjs --check   exit 1 if it would change
import { createRequire } from 'node:module';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const check = process.argv.includes('--check');
const require = createRequire(resolve(ROOT, 'package.json'));
const { Client } = require('@modelcontextprotocol/client');
const { StdioClientTransport } = require('@modelcontextprotocol/client/stdio');

const manifestPath = resolve(ROOT, 'manifest.json');
const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
const cfg = manifest.server.mcp_config;
// ${__dirname} is the bundle root; ${user_config.*} is left unset so the
// listing reflects the surface, not one configuration of it. The exception is
// the tool layout: its default decides which of Microsoft's tools are listed.
const layout = manifest.user_config?.azure_mcp_tool_mode?.default ?? '';
const expand = (s) => s.replaceAll('${__dirname}', ROOT).replaceAll('${user_config.azure_mcp_tool_mode}', layout).replace(/\$\{user_config\.[^}]+\}/g, '');
const env = { ...process.env };
for (const [name, value] of Object.entries(cfg.env ?? {})) {
  const v = expand(value);
  if (v !== '') env[name] = v;
}

const transport = new StdioClientTransport({ command: cfg.command, args: (cfg.args ?? []).map(expand), env, cwd: ROOT, stderr: 'pipe' });
const client = new Client({ name: 'sync-manifest', version: '0' });
await client.connect(transport);
const tools = [];
let cursor;
do {
  const page = await client.listTools(cursor ? { cursor } : {});
  tools.push(...page.tools);
  cursor = page.nextCursor;
} while (cursor);
const vendorLock = resolve(ROOT, 'plugin', 'vendor', 'azure-skills.json');
const vendored = new Set(existsSync(vendorLock) ? JSON.parse(readFileSync(vendorLock, 'utf8')).skills : []);
const prompts = [];
let generated = false;
for (const prompt of (await client.listPrompts()).prompts) {
  if (vendored.has(prompt.name)) {
    generated = true;
    continue;
  }
  const { messages } = await client.getPrompt({ name: prompt.name });
  const text = messages.map((m) => (m.content.type === 'text' ? m.content.text : '')).join('\n\n');
  prompts.push({ name: prompt.name, ...(prompt.description ? { description: prompt.description } : {}), text });
}
await client.close();
if (prompts.length === 0) {
  console.error('sync-manifest: the server registered no prompts; the Azure skill (plugin/skills/azure/SKILL.md) was not found');
  process.exit(1);
}

/** First sentence of a description, for the manifest's one-line summary. */
function summarize(description = '') {
  const match = /^(.*?[.!?])(\s|$)/s.exec(description.trim());
  const text = (match?.[1] ?? description.trim()).replace(/\s+/g, ' ');
  return text.length > 180 ? `${text.slice(0, 177)}…` : text;
}

const problems = [];
const seen = new Map();
for (const tool of tools) {
  const title = tool.title ?? tool.annotations?.title;
  if (!title) problems.push(`${tool.name} has no title`);
  else if (/_/.test(title) || !/^[A-Z0-9]/.test(title)) problems.push(`${tool.name} title "${title}" is not Title Case`);
  else if (seen.has(title)) problems.push(`title "${title}" is used by both ${seen.get(title)} and ${tool.name}`);
  seen.set(title, tool.name);
}
if (problems.length) {
  console.error(`sync-manifest: ${problems.length} tool(s) would show badly in the client:\n  ${problems.join('\n  ')}`);
  process.exit(1);
}

// Registration order is meaningful, so it is kept rather than sorted.
const next = tools.map((tool) => ({ name: tool.name, description: summarize(tool.description) }));
const changed =
  JSON.stringify(next) !== JSON.stringify(manifest.tools ?? []) || JSON.stringify(prompts) !== JSON.stringify(manifest.prompts ?? []) || Boolean(manifest.prompts_generated) !== generated;
if (check) {
  if (changed) {
    console.error(`sync-manifest: manifest.json tools or prompts are out of date (${manifest.tools?.length ?? 0} tools listed, ${next.length} registered). Run: npm run manifest`);
    process.exit(1);
  }
  console.error(`sync-manifest: manifest.json lists all ${next.length} tools and ${prompts.length} prompt(s)`);
} else {
  manifest.tools = next;
  manifest.prompts = prompts;
  if (generated) manifest.prompts_generated = true;
  else delete manifest.prompts_generated;
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  console.error(`sync-manifest: wrote ${next.length} tools and ${prompts.length} prompt(s) to manifest.json${changed ? '' : ' (no change)'}`);
}
