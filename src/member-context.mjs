// Per-process settings only. Never change the operator's home, project or global config.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { compactContextEnabled } from './options.mjs';

function ordinarySeat(ctx) {
  return !ctx.dispatch && !ctx.refiner;
}

// Include only the actual repository boundary. A seat outside a repository may be a
// one-off scratch directory. Don't import arbitrary parents like the user's home.
function projectDirs(cwd) {
  const dirs = [];
  for (let dir = path.resolve(cwd); ; dir = path.dirname(dir)) {
    dirs.push(dir);
    if (fs.existsSync(path.join(dir, '.git'))) return dirs.reverse();
    if (dir === path.dirname(dir)) return [cwd];
  }
}

export function codexMemberArgs(ctx, env = process.env, home = os.homedir()) {
  if (!compactContextEnabled() || !ordinarySeat(ctx)) return [];
  // --ignore-user-config still advertises home skills. Exclude by absolute path,
  // never by name: a repo may define a skill with exactly the same name.
  const args = ['-c', 'skills.bundled.enabled=false', '-c', 'features.plugins=false'];
  const roots = [env.CODEX_HOME || path.join(home, '.codex'), path.join(home, '.agents')];
  const entries = [];
  for (const root of roots) {
    const skills = path.join(root, 'skills');
    let names;
    try { names = fs.readdirSync(skills); } catch { continue; }
    for (const name of names.sort()) {
      const file = path.resolve(skills, name, 'SKILL.md');
      if (!fs.existsSync(file)) continue;
      entries.push('{path=' + JSON.stringify(file.split(path.sep).join('/')) + ',enabled=false}');
    }
  }
  const config = 'skills.config=[' + entries.join(',') + ']';
  // Leave ample room for Codex itself on the Windows command line.
  if (entries.length && config.length <= 12000) args.push('-c', config);
  return args;
}

export function grokMemberEnv(ctx, env) {
  if (!compactContextEnabled() || !ordinarySeat(ctx)) return env;
  const dirs = projectDirs(ctx.cwd);
  const has = (name) => dirs.some((d) => fs.existsSync(path.join(d, name)));
  const copy = { ...env };
  // Each compat switch covers BOTH personal and project sources. Keep a whole
  // source if the workspace has an override. Don't turn off any security hooks.
  if (!has('.claude')) {
    copy.GROK_CLAUDE_AGENTS_ENABLED ??= 'false';
    if (!has('.mcp.json')) copy.GROK_CLAUDE_MCPS_ENABLED ??= 'false';
  }
  if (!has('.cursor') && !has('.mcp.json')) copy.GROK_CURSOR_MCPS_ENABLED ??= 'false';
  return copy;
}

// The optional native profile lives under this run's private scratch directory.
// No personal agent registration and no files in the user's project.
const READ_AGENT = 'specialist-seat-read';
const READ_PROFILE = `---
name: ${READ_AGENT}
description: Read-only Specialist seat, scoped to this task.
mainAgent: true
subagent: false
inheritCustomizations: false
inheritMcp: false
tools:
  - read_file
---
Follow the supplied role contract and the project's instructions within its permissions.
Use read_file only in the original workspace. The extra directory contains the profile only.
Do not delegate, run commands, or modify files.
`;

// A plain local file can travel with a brief. Do not follow links, expand
// includes, parse frontmatter, or truncate project rules in the service.
function plainFile(file) {
  if (!fs.existsSync(file)) return '';
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.size > 24000) return null;
  const text = fs.readFileSync(file, 'utf8');
  if (/^\uFEFF?---\s*$/.test(text.split('\n', 1)[0]) || /@\[[^\]]*\]\(|^\s*@\S/m.test(text)) return null;
  return `项目约定（${file}，仅在岗位权限内适用）\n${text}`;
}

export function piProjectContext(ctx) {
  if (!compactContextEnabled() || !ordinarySeat(ctx) || ctx.scratch || ctx.previous?.kind === 'pi') return '';
  const rules = [];
  for (const dir of projectDirs(ctx.cwd)) {
    const file = path.join(dir, 'AGENTS.md');
    let text;
    try { text = plainFile(file); } catch { text = null; }
    // pi has no native discovery in the seat. Point to complex rules instead
    // of guessing how their includes work or silently dropping the file.
    if (text === null) rules.push('另有项目规则需按岗位权限查阅：' + file);
    else if (text) rules.push(text);
  }
  return rules.join('\n\n');
}

// inheritCustomizations also drops local rules and hooks. Carry plain project text,
// but leave discovery, includes and richer project customizations to the native CLI.
export function agyReadProfile(ctx, home = os.homedir()) {
  if (!ordinarySeat(ctx) || ctx.network || ctx.writes || !ctx.tools.includes('read')
      || ctx.tools.some((t) => !['read', 'grep', 'find', 'ls'].includes(t))) return null;
  try {
    const config = path.join(home, '.gemini', 'config');
    if (['agents.json', 'agents'].some((f) => fs.existsSync(path.join(config, f)))) return null;
    const rules = [];
    for (const dir of ctx.scratch ? [] : projectDirs(ctx.cwd)) {
      if (['.agents', '.agent', '.gemini'].some((f) => fs.existsSync(path.join(dir, f)))) return null;
      for (const file of ['AGENTS.md', 'GEMINI.md']) {
        const rule = plainFile(path.join(dir, file));
        if (rule === null) return null;
        if (rule) rules.push(rule);
      }
    }
    const project = rules.join('\n\n');
    if (Buffer.byteLength(project) > 24000) return null;
    const dir = path.join(ctx.promptDir, 'read-profile');
    const agents = path.join(dir, '.agents', 'agents');
    fs.mkdirSync(agents, { recursive: true });
    fs.writeFileSync(path.join(agents, READ_AGENT + '.md'), READ_PROFILE, { flag: 'wx' });
    return { args: ['--add-dir', dir, '--agent', READ_AGENT], project };
  } catch {
    return null;
  }
}
