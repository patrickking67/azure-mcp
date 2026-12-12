// Agent skills served over MCP, for hosts that do not load plugin skills themselves (Claude Desktop,
// claude.ai connectors, other MCP clients). The same folders are the plugin's native skills in Claude
// Code and Codex.
//
// Skills follow progressive disclosure: List_Azure_Skills gives every skill's name and description (the
// part a host keeps in context), Get_Azure_Skill returns one SKILL.md body when it applies, and the same
// tool returns a reference file only when the body points at it. Each skill is also a prompt, and its
// SKILL.md a resource.
//
// Files are read from plugin/skills next to the server: ../skills from the plugin bundle, ../plugin/skills
// from dist/ and the .mcpb. A path is answered only when it is one of the files found at start-up, so a
// request cannot leave the skill's folder.

import type { McpServer } from "@modelcontextprotocol/server";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { formatResult } from "./client.js";
import { defineTool } from "./tools/define.js";

/** Largest file Get_Azure_Skill returns, in bytes. Skill files are text and small; this bounds a bad one. */
const MAX_FILE_BYTES = 200_000;
const TEXT_FILE = /\.(md|txt|json|ya?ml|bicep|bicepparam|tf|tfvars|sh|ps1|psm1|py|js|mjs|ts|cs|kql|sql|toml|xml|http|env\.example|gitignore)$/i;

export type Skill = {
  name: string;
  description: string;
  /** "azure-mcp" for this project's own skills, otherwise the vendor and version. */
  source: string;
  dir: string;
  /** Every file under the skill folder, as forward-slash paths relative to it. */
  files: string[];
};

const moduleDir = dirname(fileURLToPath(import.meta.url));

function skillsRoot(): string | undefined {
  return [join(moduleDir, "..", "skills"), join(moduleDir, "..", "plugin", "skills")].find((p) => existsSync(join(p, "azure", "SKILL.md")));
}

function listFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    if (e.name === ".DS_Store") return [];
    const full = join(dir, e.name);
    return e.isDirectory() ? listFiles(full) : [full];
  });
}

/** name and description from YAML front matter (plain or quoted single-line scalars). */
export function parseFrontMatter(text: string): { name?: string; description?: string; body: string } {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n*/.exec(text);
  if (!m?.[1]) return { body: text };
  const out: { name?: string; description?: string; body: string } = { body: text.slice(m[0].length) };
  for (const key of ["name", "description"] as const) {
    const line = new RegExp(`^${key}:\\s*(.*)$`, "m").exec(m[1]);
    if (!line?.[1]) continue;
    let v = line[1].trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1).replace(/\\"/g, '"');
    out[key] = v;
  }
  return out;
}

let cache: Skill[] | undefined;

/** Every skill found next to the server, own skill first, then alphabetical. */
export function loadSkills(): Skill[] {
  if (cache) return cache;
  const root = skillsRoot();
  if (!root) return (cache = []);
  let vendor: { version?: string; skills?: string[] } = {};
  for (const lock of [join(root, "..", "vendor", "azure-skills.json")]) {
    if (existsSync(lock)) vendor = JSON.parse(readFileSync(lock, "utf8")) as typeof vendor;
  }
  const vendored = new Set(vendor.skills ?? []);
  const skills: Skill[] = [];
  for (const name of readdirSync(root)) {
    const dir = join(root, name);
    const file = join(dir, "SKILL.md");
    if (!statSync(dir).isDirectory() || !existsSync(file)) continue;
    const fm = parseFrontMatter(readFileSync(file, "utf8"));
    if (fm.name !== name || !fm.description) continue;
    skills.push({
      name,
      description: fm.description,
      source: vendored.has(name) ? `Microsoft azure-skills ${vendor.version ?? ""}`.trim() : "azure-mcp",
      dir,
      files: listFiles(dir)
        .map((f) => relative(dir, f).split(sep).join("/"))
        .sort(),
    });
  }
  skills.sort((a, b) => (a.source === "azure-mcp" ? -1 : 0) - (b.source === "azure-mcp" ? -1 : 0) || a.name.localeCompare(b.name));
  return (cache = skills);
}

function findSkill(name: string): Skill {
  const skill = loadSkills().find((s) => s.name === name);
  if (!skill) throw new Error(`No skill named "${name}". List_Azure_Skills lists them.`);
  return skill;
}

/** One file of a skill, by a path from its file list. Anything else is refused. */
export function readSkillFile(name: string, path = "SKILL.md"): { text: string; bytes: number } {
  const skill = findSkill(name);
  const wanted = path.replace(/^\.\//, "");
  if (!skill.files.includes(wanted)) throw new Error(`"${path}" is not a file of skill ${name}. Its files: ${skill.files.slice(0, 60).join(", ")}${skill.files.length > 60 ? ", …" : ""}`);
  if (!TEXT_FILE.test(wanted) && !wanted.endsWith("/SKILL.md")) throw new Error(`"${path}" is not a text file this tool returns.`);
  const buf = readFileSync(join(skill.dir, ...wanted.split("/")));
  if (buf.length > MAX_FILE_BYTES) throw new Error(`"${path}" is ${buf.length} bytes, over the ${MAX_FILE_BYTES}-byte limit.`);
  return { text: buf.toString("utf8").replace(/\r\n/g, "\n"), bytes: buf.length };
}

/** The text a skill's prompt carries: its body, then how to open the files it mentions. */
function promptText(skill: Skill): string {
  const body = parseFrontMatter(readSkillFile(skill.name).text).body.trim();
  const refs = skill.files.filter((f) => f !== "SKILL.md");
  return refs.length
    ? `${body}\n\n---\nThis skill's other files (${refs.length}) are read with Get_Azure_Skill { "name": "${skill.name}", "path": "<file>" } when the steps above point at them.`
    : body;
}

export function registerSkills(server: McpServer): void {
  const skills = loadSkills();
  if (skills.length === 0) return;

  defineTool(server, {
    name: "List_Azure_Skills",
    title: "List Azure Skills",
    description:
      "List the Azure skills this server carries: step-by-step workflows for preparing, validating and deploying apps, diagnostics, cost, compliance, RBAC, quotas, AKS, storage, Foundry and more, each with when to use it. " +
      "Call this at the start of a multi-step Azure task, pick the skill whose description matches, then read it with Get_Azure_Skill. Hosts that load plugin skills natively already have them.",
    tier: "read",
    inputSchema: {
      query: z.string().max(100).optional().describe("Only skills whose name or description contains these words (case-insensitive)."),
    },
    handler: ({ query }) => {
      const words = (query ?? "").toLowerCase().split(/\s+/).filter(Boolean);
      const shown = skills.filter((s) => words.every((w) => `${s.name} ${s.description}`.toLowerCase().includes(w)));
      return Promise.resolve(
        formatResult({ count: shown.length, of: skills.length, skills: shown.map((s) => ({ name: s.name, description: s.description, source: s.source, files: s.files.length })) }),
      );
    },
  });

  defineTool(server, {
    name: "Get_Azure_Skill",
    title: "Get Azure Skill",
    description:
      "Read one Azure skill: its SKILL.md (default) with the list of its other files, or one of those files by path when the skill points at it. Follow the skill's steps with this server's tools. " +
      "Microsoft's skills name tools as mcp_azure_mcp_<x> or azure__<x>; on this server that is the tool <x> (aks, monitor, quota, ...).",
    tier: "read",
    inputSchema: {
      name: z.string().max(64).describe("Skill name from List_Azure_Skills, e.g. azure-diagnostics."),
      path: z.string().max(300).optional().describe("A file of the skill, e.g. references/azure-resource-graph.md. Omit for SKILL.md."),
    },
    handler: ({ name, path }) => {
      const skill = findSkill(name);
      const { text } = readSkillFile(name, path);
      const main = !path || path.replace(/^\.\//, "") === "SKILL.md";
      return Promise.resolve(
        formatResult({ name, source: skill.source, path: path ?? "SKILL.md", text, ...(main ? { other_files: skill.files.filter((f) => f !== "SKILL.md") } : {}) }),
      );
    },
  });

  for (const skill of skills) {
    const uri = `azure://skills/${skill.name}/SKILL.md`;
    server.registerResource(skill.name, uri, { title: skill.name, description: skill.description, mimeType: "text/markdown" }, (u) => ({
      contents: [{ uri: u.href, mimeType: "text/markdown", text: readSkillFile(skill.name).text }],
    }));
    server.registerPrompt(skill.name, { title: skill.name, description: skill.description }, () => ({
      messages: [{ role: "user", content: { type: "text", text: promptText(skill) } }],
    }));
  }
}
