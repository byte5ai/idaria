// The groups ("Gruppen", ADR 0424, ADR 0463) the seed agents name in their availability
// (`group:<key>`). A `group:<key>` principal with no `conductor_groups` row reaches
// nobody, so the seed creates the rows and their members through the Conductor
// group routes (never SQL). Idempotent: an existing group keeps its label; a member
// already in the group is not added twice (the route skips it).
import { KernelError } from './kernel-client.mjs';

const GROUPS_PATH = '/api/v1/operator/conductors/groups';
const enc = encodeURIComponent;

// Members are fictional dev addresses; the local admin is added on top so the
// person testing in Teams or the web chat reaches the agents.
export const SEED_GROUPS = [
  { key: 'vertrieb', label: 'Vertrieb', description: 'Dev-Seed: erreicht Mira.', members: ['mira.vertrieb@example.com', 'jan.vertrieb@example.com'] },
  { key: 'buchhaltung', label: 'Buchhaltung', description: 'Dev-Seed: erreicht Jonas.', members: ['jonas.buchhaltung@example.com', 'anke.buchhaltung@example.com'] },
  { key: 'it', label: 'IT', description: 'Dev-Seed: erreicht Otto.', members: ['otto.it@example.com'] },
];

/** `group:<key>` names a seed agent's availability needs; every one must be a group above. */
export function memberRef(email) {
  return `user:${email.trim().toLowerCase()}`;
}

export async function ensureGroups(k, log, adminEmail = '') {
  for (const group of SEED_GROUPS) {
    try {
      await k.post(GROUPS_PATH, { key: group.key, label: group.label, description: group.description });
      log(`group:${group.key} created`);
    } catch (err) {
      if (!(err instanceof KernelError) || err.status !== 409) throw err;
      log(`group:${group.key} exists`);
    }
    const members = [...new Set([...group.members, adminEmail].map((m) => m.trim()).filter(Boolean).map(memberRef))];
    for (const memberId of members) {
      await k.post(`${GROUPS_PATH}/${enc(group.key)}/members`, { memberId, action: 'add' });
    }
    log(`group:${group.key}: ${members.length} members`);
  }
}
