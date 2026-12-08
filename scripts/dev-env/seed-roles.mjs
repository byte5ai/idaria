// The role groups ("Gruppen", ADR 0424) the seed agents name in their availability
// (`role:<key>`). A `role:<key>` principal with no `conductor_roles` row reaches
// nobody, so the seed creates the rows and their members through the Conductor
// role routes (never SQL). Idempotent: an existing group keeps its label; a member
// already holding the group is not added twice (the route skips it).
import { KernelError } from './kernel-client.mjs';

const ROLES_PATH = '/api/v1/operator/conductors/roles';
const enc = encodeURIComponent;

// Members are fictional dev addresses; the local admin is added on top so the
// person testing in Teams or the web chat reaches the agents.
export const ROLE_GROUPS = [
  { key: 'vertrieb', label: 'Vertrieb', description: 'Dev-Seed: erreicht Mira.', members: ['mira.vertrieb@example.com', 'jan.vertrieb@example.com'] },
  { key: 'buchhaltung', label: 'Buchhaltung', description: 'Dev-Seed: erreicht Jonas.', members: ['jonas.buchhaltung@example.com', 'anke.buchhaltung@example.com'] },
  { key: 'it', label: 'IT', description: 'Dev-Seed: erreicht Otto.', members: ['otto.it@example.com'] },
];

/** `role:<key>` names a seed agent's availability needs; every one must be a group above. */
export function holderRef(email) {
  return `user:${email.trim().toLowerCase()}`;
}

export async function ensureRoleGroups(k, log, adminEmail = '') {
  for (const group of ROLE_GROUPS) {
    try {
      await k.post(ROLES_PATH, { key: group.key, label: group.label, description: group.description });
      log(`group role:${group.key} created`);
    } catch (err) {
      if (!(err instanceof KernelError) || err.status !== 409) throw err;
      log(`group role:${group.key} exists`);
    }
    const members = [...new Set([...group.members, adminEmail].map((m) => m.trim()).filter(Boolean).map(holderRef))];
    for (const holderId of members) {
      await k.post(`${ROLES_PATH}/${enc(group.key)}/holders`, { holderId, action: 'add' });
    }
    log(`group role:${group.key}: ${members.length} members`);
  }
}
