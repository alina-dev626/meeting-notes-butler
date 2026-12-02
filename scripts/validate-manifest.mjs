// Offline validation of the Meeting Notes Butler Forge app.
// Uses the official @forge/manifest schema + scope lists shipped with @forge/api.
// Run: node /tmp/validate-manifest.mjs
import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import Ajv from 'ajv';
import addFormats from 'ajv-formats';

const REPO = '/home/hatch/workspace/codegeist-meeting-butler/repo';
const MANIFEST_PKG = path.join(REPO, 'node_modules/@forge/manifest');
let failures = 0;
let passes = 0;
const ok = (label) => { passes++; console.log(`  PASS ${label}`); };
const bad = (label, detail) => { failures++; console.log(`  FAIL ${label}${detail ? ' — ' + detail : ''}`); };

const manifest = YAML.parse(fs.readFileSync(path.join(REPO, 'manifest.yml'), 'utf8'));

// 1. Official JSON-schema validation
// Note: the bundled @forge/manifest schema (13.9.1) predates the app.rovo field
// (announced 27 Nov 2026, enforced 5 Jan 2027), so `rovo` is validated
// separately in section 5 and stripped out before schema validation.
const schema = JSON.parse(fs.readFileSync(path.join(MANIFEST_PKG, 'out/schema/manifest-schema.json'), 'utf8'));
const ajv = new Ajv({ strict: false, allErrors: true });
addFormats(ajv);
const validate = ajv.compile(schema);
const { rovo: _rovoForLater, ...manifestForSchema } = manifest;
manifestForSchema.app = { ...manifest.app };
delete manifestForSchema.app.rovo;
if (validate(manifestForSchema)) {
  ok('manifest.yml validates against the official @forge/manifest schema');
} else {
  for (const e of validate.errors || []) bad(`schema ${e.instancePath || '(root)'}`, e.message);
}

// 2. Scopes exist in the official scope list
const scopeFiles = ['shipyard-scopes.json', 'shipyard-scopes-with-interactive-consent.json', 'teamwork-graph-scopes.json'];
const knownScopes = new Set();
for (const f of scopeFiles) {
  const list = JSON.parse(fs.readFileSync(path.join(MANIFEST_PKG, 'out/scopes', f), 'utf8'));
  const walk = (v) => {
    if (typeof v === 'string') knownScopes.add(v);
    else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === 'object') Object.values(v).forEach(walk);
  };
  walk(list);
}
for (const scope of manifest.permissions.scopes) {
  if (knownScopes.has(scope)) ok(`scope ${scope} exists`);
  else bad(`scope ${scope}`, 'not found in the official scope lists');
}

// 3. Cross-references
const actions = new Map((manifest.modules.action || []).map((a) => [a.key, a]));
const functions = new Map((manifest.modules.function || []).map((f) => [f.key, f]));
const skills = new Map((manifest.modules['rovo:skill'] || []).map((s) => [s.key, s]));
const agents = manifest.modules['rovo:agent'] || [];

const indexSrc = fs.readFileSync(path.join(REPO, 'src/index.js'), 'utf8');
const exported = new Set([...indexSrc.matchAll(/export\s+(?:async\s+)?function\s+(\w+)/g)].map((m) => m[1]));

for (const [key, fn] of functions) {
  const m = fn.handler.match(/^index\.(\w+)$/);
  if (!m) { bad(`function ${key} handler format`, fn.handler); continue; }
  if (exported.has(m[1])) ok(`function ${key} handler index.${m[1]} is exported in src/index.js`);
  else bad(`function ${key} handler`, `index.${m[1]} is not exported in src/index.js`);
}
for (const [key, a] of actions) {
  if (functions.has(a.function)) ok(`action ${key} -> function ${a.function} exists`);
  else bad(`action ${key}`, `function ${a.function} is not declared`);
  if (['GET', 'CREATE', 'UPDATE', 'DELETE', 'TRIGGER'].includes(a.actionVerb)) ok(`action ${key} actionVerb ${a.actionVerb} is valid`);
  else bad(`action ${key} actionVerb`, String(a.actionVerb));
  for (const [inName, input] of Object.entries(a.inputs || {})) {
    if (!['string', 'integer', 'number', 'boolean'].includes(input.type)) bad(`action ${key} input ${inName} type`, String(input.type));
    if (typeof input.required !== 'boolean') bad(`action ${key} input ${inName} required`, 'must be boolean');
    if (!input.title || !input.description) bad(`action ${key} input ${inName}`, 'title/description missing');
  }
}
for (const agent of agents) {
  if (agent.name.length <= 30) ok(`agent name "${agent.name}" is ${agent.name.length} chars (<=30)`);
  else bad('agent name too long', `${agent.name.length} chars`);
  for (const ak of agent.actions || []) {
    if (actions.has(ak)) ok(`agent lists action ${ak}`);
    else bad(`agent action ${ak}`, 'not declared in modules.action');
  }
  for (const sk of agent.skills || []) {
    if (skills.has(sk)) ok(`agent lists skill ${sk}`);
    else bad(`agent skill ${sk}`, 'not declared in modules.rovo:skill');
  }
  const promptRef = String(agent.prompt || '');
  const pm = promptRef.match(/^resource:([^;]+);(.+)$/);
  if (pm) {
    const res = (manifest.resources || []).find((r) => r.key === pm[1]);
    if (!res) bad('agent prompt resource', `resource key ${pm[1]} not declared`);
    else {
      const full = path.join(REPO, res.path, pm[2]);
      if (fs.existsSync(full)) ok(`agent prompt resource file exists (${res.path}/${pm[2]})`);
      else bad('agent prompt resource file', full);
    }
  } else bad('agent prompt', 'expected resource:key;path form');
}

// 4. Skills: directory, frontmatter, tool coverage
for (const [key, skill] of skills) {
  const dir = path.join(REPO, skill.source.dir);
  const skillMd = path.join(dir, 'SKILL.md');
  if (!fs.existsSync(skillMd)) { bad(`skill ${key}`, 'SKILL.md missing'); continue; }
  ok(`skill ${key} directory ${skill.source.dir} has SKILL.md`);
  const text = fs.readFileSync(skillMd, 'utf8');
  const fm = text.match(/^---\n([\s\S]*?)\n---\n/);
  if (!fm) { bad(`skill ${key} frontmatter`, 'no YAML frontmatter block'); continue; }
  const front = YAML.parse(fm[1]);
  const dirName = path.basename(dir);
  if (front.name === dirName) ok(`skill frontmatter name "${front.name}" matches directory`);
  else bad(`skill ${key} frontmatter name`, `"${front.name}" != directory "${dirName}"`);
  if (/^[a-z0-9]+(-[a-z0-9]+)*$/.test(front.name) && front.name.length >= 1 && front.name.length <= 55) {
    ok(`skill name "${front.name}" is ${front.name.length} chars, valid format (<=55)`);
  } else bad(`skill ${key} name format`, front.name);
  if (typeof front.description === 'string' && front.description.length >= 50 && front.description.length <= 1024) {
    ok(`skill description is ${front.description.length} chars (50..1024)`);
  } else bad(`skill ${key} description length`, String(front.description && front.description.length));
  const allowed = new Set(String(front['allowed-tools'] || '').split(/\s+/).filter(Boolean));
  for (const tool of skill.dependencies?.tools || []) {
    if (actions.has(tool)) ok(`skill dependency tool ${tool} exists`);
    else bad(`skill dependency tool ${tool}`, 'not declared in modules.action');
    if (allowed.has(tool)) ok(`skill allowed-tools includes ${tool}`);
    else bad(`skill ${key} allowed-tools`, `missing ${tool}`);
  }
  const body = text.slice(fm[0].length);
  const bodyLines = body.split('\n').length;
  if (bodyLines <= 500) ok(`SKILL.md body is ${bodyLines} lines (<=500)`);
  else bad(`skill ${key} body too long`, `${bodyLines} lines`);
}

// 5. app.rovo metadata limits
const rovo = manifest.app.rovo || {};
if (typeof rovo.tag === 'string' && rovo.tag.length <= 8) ok(`app.rovo.tag "${rovo.tag}" is ${rovo.tag.length} chars (<=8)`);
else bad('app.rovo.tag', String(rovo.tag));
if (typeof rovo.description === 'string' && rovo.description.length <= 100) ok(`app.rovo.description is ${rovo.description.length} chars (<=100)`);
else bad('app.rovo.description', String(rovo.description && rovo.description.length));
const kwLen = (rovo.keywords || []).reduce((n, k) => n + k.length, 0);
if (kwLen <= 50) ok(`app.rovo.keywords combined length is ${kwLen} (<=50)`);
else bad('app.rovo.keywords', `combined ${kwLen} chars`);

// 6. Runtime + app id format
if (manifest.app.runtime && manifest.app.runtime.name === 'nodejs24.x') ok('runtime is nodejs24.x');
else bad('runtime', JSON.stringify(manifest.app.runtime));
if (/^ari:cloud:ecosystem::app\/[0-9a-f-]{36}$/.test(manifest.app.id)) ok('app.id is a well-formed ARI (placeholder until forge register)');
else bad('app.id format', manifest.app.id);

console.log(`\n${passes} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
