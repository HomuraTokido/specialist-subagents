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
  if (!result.error && result.status === 1 &&
      (args[0] === 'config' || (args[0] === 'rev-parse' && args[1] === '--verify'))) return '';
  // Errors can contain a remote URL. Never include Git stderr or file contents.
  if (result.error || result.status !== 0) throw new Error('PUBLIC_BASE check failed during git ' + args[0]);
  return result.stdout;
}

function commitId(value) {
  if (!/^[0-9a-f]{40}(?:\r?\n)?$/i.test(value)) throw new Error('PUBLIC_BASE must contain one full commit ID');
  return value.trim().toLowerCase();
}

function importedHeads(root) {
  const head = git(root, ['rev-parse', '--verify', '--quiet', 'HEAD']).trim();
  const heads = head ? [head] : [];
  // During merge --no-commit the other parents are still in this worktree's MERGE_HEAD.
  const file = path.resolve(root, git(root, ['rev-parse', '--git-path', 'MERGE_HEAD']).trimEnd());
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (stat?.isFile()) {
    for (const line of fs.readFileSync(file, 'utf8').trimEnd().split(/\r?\n/)) {
      heads.push(commitId(line));
    }
  }
  return heads;
}

function hasMarkerHistory(root, heads) {
  // A merge can match an unmarked parent while another parent added and removed the pin.
  return heads.length > 0 && git(root, ['rev-list', '--full-history', '-1', ...heads, '--', 'PUBLIC_BASE']) !== '';
}

function publicBase(root) {
  const file = path.join(root, 'PUBLIC_BASE');
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!stat && !fs.existsSync(path.join(root, '.git'))) return null;

  const entry = git(root, ['ls-files', '--stage', '-z', '--', 'PUBLIC_BASE']);
  // A first pin may still be untracked. Once committed, removing just the
  // index entry must fail even when the file survives in the working tree.
  if (!entry && hasMarkerHistory(root, importedHeads(root))) {
    throw new Error('Missing PUBLIC_BASE in the index: restore the tracked upstream commit ID');
  }
  if (!stat) {
    if (entry) throw new Error('Missing PUBLIC_BASE: restore the tracked upstream commit ID');
    return null;
  }
  if (!stat.isFile()) throw new Error('PUBLIC_BASE must be a regular file');
  const base = commitId(fs.readFileSync(file, 'utf8'));
  if (entry) {
    const match = /^100(?:644|755) ([0-9a-f]{40}) 0\tPUBLIC_BASE\0$/.exec(entry);
    if (!match) throw new Error('PUBLIC_BASE must be a regular, unconflicted file in the index');
    if (commitId(git(root, ['cat-file', 'blob', match[1]])) !== base) {
      throw new Error('PUBLIC_BASE must identify the same commit in the index and working tree');
    }
  }
  return base;
}

function checkImportedBase(root, base) {
  if (git(root, ['ls-tree', '-z', base, '--', 'PUBLIC_BASE'])) {
    throw new Error('PUBLIC_BASE cannot point to a commit that already contains PUBLIC_BASE');
  }
  if (hasMarkerHistory(root, [base])) {
    throw new Error('PUBLIC_BASE cannot point to a commit with PUBLIC_BASE in its history');
  }
  // Any remaining commit means the pin is outside the imported history.
  const heads = importedHeads(root);
  if (!heads.length || git(root, ['rev-list', '-1', base, '--not', ...heads, '--'])) {
    throw new Error('PUBLIC_BASE must be part of the downstream history or the merge in progress');
  }
}

function checkGit(root, label, base, issues, allowAdditions) {
  if (git(root, ['cat-file', '-t', base]).trim() !== 'commit') {
    throw new Error(label + ': PUBLIC_BASE must identify an available commit');
  }
  if (allowAdditions) checkImportedBase(root, base);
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
  try {
    if (fs.statSync(url).isDirectory()) return url;
  } catch {
    // Keep the configured URL out of filesystem diagnostics.
  }
  throw new Error('PUBLIC_BASE cannot inspect the configured local upstream');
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
      let a, b;
      try {
        a = diskEntry(root, name);
        b = diskEntry(upstream, name);
      } catch {
        throw new Error('PUBLIC_BASE cannot read checkout entry ' + JSON.stringify(name));
      }
      if (!a || !b || a.type !== b.type || !a.bytes.equals(b.bytes)) {
        issues.push('checkout mismatch ' + JSON.stringify(name));
      }
    }
  }
  return { base, issues };
}
