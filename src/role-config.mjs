// Apply a closed list of preferences before validation, registration or dispatch.
// Callers get a fresh registry. The contract and the command stay authoritative.
import fs from 'node:fs';
import path from 'node:path';
import { rolePreferences } from './options.mjs';

function setSkillInput(id, spec, enabled) {
  const args = spec.spawn?.args;
  const fail = () => new Error('preferences.json: roles.' + id + '.useSkill needs a standard runner prompt list');
  if (!Array.isArray(args) || args[0] !== 'src/cli-runner.mjs') throw fail();
  const skill = args.indexOf('{skill}');
  if (args.some(arg => typeof arg === 'string' && arg.includes('{skill}') && arg !== '{skill}')) throw fail();
  if (skill !== -1) {
    if (args[skill - 1] !== '--append-system-prompt' || args.lastIndexOf('{skill}') !== skill) throw fail();
    if (!enabled) args.splice(skill - 1, 2);
  } else if (enabled) {
    const memory = args.indexOf('{memory}');
    if (memory < 1 || args[memory - 1] !== '--append-system-prompt') throw fail();
    args.splice(memory - 1, 0, '--append-system-prompt', '{skill}');
  }
}

export function loadRoles(root) {
  const roles = JSON.parse(fs.readFileSync(path.join(root, 'roles.json'), 'utf8'));
  for (const [id, pref] of Object.entries(rolePreferences(root))) {
    const at = 'preferences.json: roles.' + id;
    if (!roles || !Object.hasOwn(roles, id)) throw new Error(at + ' is not a registered role');
    const spec = roles[id];
    if (!spec || typeof spec !== 'object' || Array.isArray(spec)) throw new Error('roles.json: invalid role ' + id);
    if (pref.backends) {
      if (spec.backends != null && (!Array.isArray(spec.backends)
          || pref.backends.some(kind => !spec.backends.includes(kind)))) {
        throw new Error(at + '.backends cannot expand the allowed backends for this role');
      }
      spec.backends = [...pref.backends];
    }
    if (pref.preferredBackend && spec.backends?.length && !spec.backends.includes(pref.preferredBackend)) {
      throw new Error(at + '.preferredBackend is not in the allowed backends');
    }
    if (pref.skillLoop !== undefined) spec.skill_loop = pref.skillLoop;
    if (pref.useSkill !== undefined) setSkillInput(id, spec, pref.useSkill);
  }
  return roles;
}
