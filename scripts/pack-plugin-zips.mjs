#!/usr/bin/env node
// Pack the two zip downloads that sit next to azure.mcpb in a release:
//
//   azure-codex.zip  the plugin folder for Codex and the ChatGPT desktop app: plugin.json (portable
//                    manifest with the OpenAI interface and the Azure icon), mcp.json, the bundled
//                    server, skills/ and assets/ at the zip root. Unzip into ~/.codex/plugins/azure
//                    and add it to ~/.agents/plugins/marketplace.json, or upload it to the plugin portal.
//   azure-skill.zip  this project's azure skill alone (azure/SKILL.md), for Claude's Skills upload, which
//                    takes one skill per zip. Microsoft's skills ship in the plugin and the .mcpb.
//
// The bundle must be current (npm run plugin:build); this script checks it first so a stale
// server is never zipped.
//
// Usage: node scripts/pack-plugin-zips.mjs [output directory, default: the repo root]
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PLUGIN = join(ROOT, 'plugin');
const outDir = resolve(ROOT, process.argv[2] ?? '.');

execFileSync(process.execPath, [join(ROOT, 'scripts', 'build-plugin.mjs'), '--check'], { stdio: 'inherit' });

const manifest = JSON.parse(readFileSync(join(PLUGIN, 'plugin.json'), 'utf8'));
const ui = manifest.extensions?.['com.openai']?.interface ?? {};
for (const key of ['composerIcon', 'logo']) {
  if (!ui[key] || !existsSync(join(PLUGIN, ui[key]))) throw new Error(`plugin.json interface.${key} must name a file under plugin/ (got ${ui[key] ?? 'nothing'})`);
}

// What a portable plugin package holds. .claude-plugin/ stays out: Claude Code installs from the
// marketplace in the repository, and the portal would otherwise convert it.
const CODEX_ENTRIES = ['plugin.json', 'mcp.json', 'server', 'skills', 'vendor', 'assets'];

function zipDir(from, entries, output) {
  rmSync(output, { force: true });
  // -X drops extended attributes, -r recurses; the archive root is `from`.
  execFileSync('zip', ['-X', '-q', '-r', output, ...entries, '-x', '*.DS_Store'], { cwd: from, stdio: 'inherit' });
}

mkdirSync(outDir, { recursive: true });
const stage = mkdtempSync(join(tmpdir(), 'azure-plugin-zip-'));
try {
  for (const entry of CODEX_ENTRIES) cpSync(join(PLUGIN, entry), join(stage, 'codex', entry), { recursive: true });
  const codexZip = join(outDir, 'azure-codex.zip');
  zipDir(join(stage, 'codex'), CODEX_ENTRIES, codexZip);
  console.error(`pack-plugin-zips: wrote ${codexZip} (plugin ${manifest.name} ${manifest.version})`);

  cpSync(join(PLUGIN, 'skills', 'azure'), join(stage, 'skill', 'azure'), { recursive: true });
  const skillZip = join(outDir, 'azure-skill.zip');
  zipDir(join(stage, 'skill'), ['azure'], skillZip);
  console.error(`pack-plugin-zips: wrote ${skillZip}`);
} finally {
  rmSync(stage, { recursive: true, force: true });
}
