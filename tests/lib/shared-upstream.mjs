// A downstream edition opts in with the commit it imported. The public tree
// defines the protected paths, including files added in future upstream updates.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

function git(root, args) {
  const env = {
    ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_NO_LAZY_FETCH: '1',
    GIT_ALLOW_PROTOCOL: '', GIT_NO_REPLACE_OBJECTS: '1',
  };
  for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR']) delete env[key];
  const result = spawnSync('git', args, {
    cwd: root, env, shell: false, windowsHide: true, encoding: 'utf8', timeout: 15000, maxBuffer: 16 * 1024 * 1024,
  });
  if (args[0] === 'config' && result.status === 1) return '';
  // Errors can contain a remote URL. Never include Git stderr or file contents.
  if (result.error || result.status !== 0) throw new Error('PUBLIC_BASE check failed during git ' + args[0]);
  return result.stdout;
}

function publicBase(root) {
  const file = path.join(root, 'PUBLIC_BASE');
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!stat) {
    // Distinguish a standalone checkout from removing an existing marker,
    // including a deletion staged for the next commit.
    if (fs.existsSync(path.join(root, '.git')) &&
        (git(root, ['ls-files', '--', 'PUBLIC_BASE']) ||
         git(root, ['log', '-1', '--format=%H', '--', 'PUBLIC_BASE']))) {
      throw new Error('Missing PUBLIC_BASE: restore the tracked upstream commit ID');
    }
    return null;
  }
  if (!stat.isFile()) throw new Error('PUBLIC_BASE must be a regular file');
  const value = fs.readFileSync(file, 'utf8');
  if (!/^[0-9a-f]{40}(?:\r?\n)?$/i.test(value)) throw new Error('PUBLIC_BASE must contain one full commit ID');
  return value.trim().toLowerCase();
}

function checkGit(root, label, base, issues, allowAdditions) {
  if (git(root, ['cat-file', '-t', base]).trim() !== 'commit') {
    throw new Error(label + ': PUBLIC_BASE must identify an available commit');
  }
  // Without rename detection a move always reports deletion of a protected
  // path. Check the index separately even if the worktree has been restored.
  for (const area of ['index', 'worktree']) {
    const args = ['diff', '--no-ext-diff', '--no-textconv', '--no-renames',
      '--ignore-submodules=none', '--name-status', '-z'];
    if (area === 'index') args.push('--cached');
    if (allowAdditions) args.push('--diff-filter=a');
    const fields = git(root, [...args, base, '--']).split('\0');
    for (let n = 0; n + 1 < fields.length; n += 2) {
      issues.push(label + ' ' + area + ' ' + fields[n] + ' ' + JSON.stringify(fields[n + 1]));
    }
  }
}

function localUpstream(root) {
  const url = git(root, ['config', '--local', '-z', '--get', 'remote.upstream.url']).replace(/\0$/, '');
  if (!path.isAbsolute(url) || /^[\\/]{2}/.test(url)) return;
  if (fs.statSync(url, { throwIfNoEntry: false })?.isDirectory()) return url;
}

// Avoid walking ignored files, extra downstream paths and the .git directory.
// Refuse symlinked parents, and compare a tracked link itself rather than its target.
function diskEntry(root, name) {
  let file = root;
  const parts = name.split('/');
  for (const [index, part] of parts.entries()) {
    file = path.join(file, part);
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    if (!stat) return null;
    if (index !== parts.length - 1) {
      if (!stat.isDirectory()) return null;
    } else if (stat.isSymbolicLink()) {
      return { type: 'link', bytes: fs.readlinkSync(file, 'buffer') };
    } else if (stat.isFile()) {
      return { type: 'file', bytes: fs.readFileSync(file) };
    }
  }
  return null;
}

export function inspectSharedFiles(root) {
  const base = publicBase(root);
  const issues = [];
  if (!base) return { base, issues };

  checkGit(root, 'downstream', base, issues, true);
  const upstream = localUpstream(root);
  if (upstream) {
    checkGit(upstream, 'upstream', base, issues, false);
    for (const entry of git(root, ['ls-tree', '-r', '-z', base]).split('\0')) {
      if (!entry || entry.startsWith('160000 ')) continue; // Git compares submodule IDs.
      const name = entry.slice(entry.indexOf('\t') + 1);
      const a = diskEntry(root, name);
      const b = diskEntry(upstream, name);
      if (!a || !b || a.type !== b.type || !a.bytes.equals(b.bytes)) {
        issues.push('checkout mismatch ' + JSON.stringify(name));
      }
    }
  }
  return { base, issues };
}
