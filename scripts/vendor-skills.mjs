#!/usr/bin/env node
// Vendor Microsoft's Azure skills (github.com/microsoft/azure-skills, MIT) into plugin/skills/, next to
// this project's own `azure` skill, and check every skill there.
//
// Microsoft's skills call Microsoft's Azure MCP Server tools by their namespace names (aks, monitor,
// quota, storage, ...). This server proxies those tools one-to-one under the same names, so the skills
// work against it unchanged. They are copied verbatim and never edited here: plugin/vendor/azure-skills.json
// records the source version and a SHA-256 for every file, and --check fails if a vendored file changed,
// went missing or appeared. To change one, change it upstream and vendor again.
//
//   node scripts/vendor-skills.mjs <path to an azure-skills checkout>   copy skills/*, LICENSE, record hashes
//   node scripts/vendor-skills.mjs --check                              verify hashes and every SKILL.md
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SKILLS = join(ROOT, 'plugin', 'skills');
const VENDOR = join(ROOT, 'plugin', 'vendor');
const LOCK = join(VENDOR, 'azure-skills.json');
/** Skills this repository owns; never replaced by a vendor run. */
const OWN = new Set(['azure']);

const files = (dir) =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = join(dir, e.name);
    if (e.name === '.DS_Store') return [];
    return e.isDirectory() ? files(full) : [full];
  });
// Line endings are normalized before hashing: .gitattributes stores text as LF, and some upstream files
// are CRLF, so the hash must not depend on which side of a checkout it is taken.
const sha = (file) => {
  const bytes = readFileSync(file);
  const text = bytes.includes(0) ? bytes : Buffer.from(bytes.toString('latin1').replace(/\r\n/g, '\n'), 'latin1');
  return createHash('sha256').update(text).digest('hex');
};
const posix = (p) => p.split(sep).join('/');

/** The YAML front matter's name and description (single-line or quoted scalars, as skills use). */
export function frontMatter(text) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  if (!m) return {};
  const out = {};
  for (const key of ['name', 'description']) {
    const line = new RegExp(`^${key}:\\s*(.*)$`, 'm').exec(m[1]);
    if (!line) continue;
    let v = line[1].trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1).replace(/\\"/g, '"');
    out[key] = v;
  }
  return out;
}

// Agent Skills spec: name is lowercase letters, digits and hyphens, at most 64 characters, and matches
// its folder; description is non-empty and at most 1024 characters.
function checkSkills() {
  const problems = [];
  for (const name of readdirSync(SKILLS)) {
    const dir = join(SKILLS, name);
    if (!statSync(dir).isDirectory()) {
      problems.push(`plugin/skills/${name} is not a skill folder`);
      continue;
    }
    const file = join(dir, 'SKILL.md');
    if (!existsSync(file)) {
      problems.push(`${name}: no SKILL.md`);
      continue;
    }
    const fm = frontMatter(readFileSync(file, 'utf8'));
    if (fm.name !== name) problems.push(`${name}: front matter name is ${JSON.stringify(fm.name)}`);
    if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(name) || name.length > 64) problems.push(`${name}: not a valid skill name`);
    if (!fm.description) problems.push(`${name}: no description`);
    else if (fm.description.length > 1024) problems.push(`${name}: description is ${fm.description.length} characters (max 1024)`);
  }
  return problems;
}

if (process.argv.includes('--check')) {
  const problems = checkSkills();
  if (!existsSync(LOCK)) problems.push('plugin/vendor/azure-skills.json is missing; run the vendor step');
  else {
    const lock = JSON.parse(readFileSync(LOCK, 'utf8'));
    const actual = new Map();
    for (const skill of lock.skills) {
      const dir = join(SKILLS, skill);
      if (!existsSync(dir)) {
        problems.push(`${skill}: vendored skill is missing`);
        continue;
      }
      for (const f of files(dir)) actual.set(posix(relative(SKILLS, f)), sha(f));
    }
    for (const [path, hash] of Object.entries(lock.files)) {
      if (!actual.has(path)) problems.push(`${path}: missing`);
      else if (actual.get(path) !== hash) problems.push(`${path}: changed from the vendored copy (edit upstream, then vendor again)`);
      actual.delete(path);
    }
    for (const path of actual.keys()) problems.push(`${path}: not in the vendored copy`);
  }
  if (problems.length) {
    console.error(`vendor-skills: ${problems.length} problem(s):\n  ${problems.slice(0, 40).join('\n  ')}`);
    process.exit(1);
  }
  const count = readdirSync(SKILLS).length;
  console.error(`vendor-skills: ${count} skills are valid and the vendored copy is unchanged`);
} else {
  const source = process.argv[2] ? resolve(process.argv[2]) : '';
  if (!source || !existsSync(join(source, 'skills'))) throw new Error('usage: vendor-skills.mjs <azure-skills checkout> | --check');
  const version = JSON.parse(readFileSync(join(source, 'plugin.json'), 'utf8')).version ?? 'unknown';
  const incoming = readdirSync(join(source, 'skills')).filter((n) => statSync(join(source, 'skills', n)).isDirectory());
  const clash = incoming.filter((n) => OWN.has(n));
  if (clash.length) throw new Error(`vendor-skills: upstream now has a skill named ${clash.join(', ')}, which this repository owns`);
  // Replace the previous vendored set (skills dropped upstream go too); own skills stay.
  const previous = existsSync(LOCK) ? JSON.parse(readFileSync(LOCK, 'utf8')).skills : [];
  for (const skill of previous) rmSync(join(SKILLS, skill), { recursive: true, force: true });
  const hashes = {};
  for (const skill of incoming.sort()) {
    cpSync(join(source, 'skills', skill), join(SKILLS, skill), { recursive: true, filter: (p) => !p.endsWith('.DS_Store') });
    for (const f of files(join(SKILLS, skill))) hashes[posix(relative(SKILLS, f))] = sha(f);
  }
  mkdirSync(VENDOR, { recursive: true });
  cpSync(join(source, 'LICENSE'), join(VENDOR, 'azure-skills.LICENSE'));
  const lock = { source: 'https://github.com/microsoft/azure-skills', version, license: 'MIT', skills: incoming.sort(), files: hashes };
  writeFileSync(LOCK, `${JSON.stringify(lock, null, 2)}\n`);
  console.error(`vendor-skills: vendored ${incoming.length} skills (${Object.keys(hashes).length} files) from azure-skills ${version}`);
  const problems = checkSkills();
  if (problems.length) console.error(`vendor-skills: warnings:\n  ${problems.join('\n  ')}`);
}
