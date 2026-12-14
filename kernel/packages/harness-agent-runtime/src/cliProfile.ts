import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';

/**
 * Spec 2042 §5.10 — the isolated profile of every Claude CLI spawn.
 *
 * Every start of the CLI (`run_loop` for an agent turn, `complete` for
 * summaries, extraction, classification, the fact check) runs with `HOME` and
 * `CLAUDE_CONFIG_DIR` pointing to ONE kernel-managed directory that holds
 * only the subscription login. So no `~/.claude/CLAUDE.md`, `AGENTS.md` or
 * other instruction file of the administrator's home is read; the project-memory
 * half was already closed by spawning in an empty working directory.
 *
 * The directory:
 *   - the deployment's own `CLAUDE_CONFIG_DIR` when one is set (the image
 *     sets `/data/claude-cli`, where `claude auth login` writes): it already
 *     is a directory only for the login;
 *   - otherwise `<data dir>/claude-cli-profile`, seeded once with the login
 *     file of the default config directory (`~/.claude/.credentials.json`)
 *     where the CLI keeps its login in a file.
 *
 * The profile is always isolated (#2835): there is no mode that inherits
 * the administrator's environment. On macOS the CLI keeps its login in the
 * keychain, under an entry that belongs to the config directory, so a fresh
 * profile is not logged in there: sign in once more in Settings (the CLI's
 * login then uses the profile too).
 *
 * The profile is checked before every spawn: an instruction file in it
 * refuses the spawn instead of feeding the file to the model.
 */

/** Files the CLI reads as instructions when they sit in its config or home. */
export const CLI_PROFILE_INSTRUCTION_FILES: readonly string[] = [
  'CLAUDE.md',
  'CLAUDE.local.md',
  'AGENTS.md',
  path.join('.claude', 'CLAUDE.md'),
  path.join('.claude', 'AGENTS.md'),
];

/** The CLI's login file, where it keeps one (Linux, containers). */
export const CLI_CREDENTIALS_FILE = '.credentials.json';

export interface CliProfileDecision {
  /** The profile directory. */
  readonly dir: string;
  /** Why, for the boot log. */
  readonly reason: string;
}

// #2696 / ADR 0442 — module-private: no key in the global symbol registry
// reaches the profile, and only the boot handle (`installCliProfile`) sets it.
// The kernel loads this package once; a second copy keeps a profile of its own
// that no kernel spawn reads.
let profileDir: string | undefined;
let profileInstalled = false;
/** #2835 — why the boot could not prepare the profile; set, every spawn is refused. */
let profileFailure: string | undefined;

/**
 * Sets the profile every spawn uses. Held by the kernel's boot code only.
 * With `failure`, the profile could not be prepared: every spawn is refused
 * instead of inheriting the administrator's environment.
 */
export type CliProfileSetter = (dir: string | undefined, failure?: string) => void;

/**
 * The one setter of the CLI profile. The kernel takes it when its module
 * loads, before any plugin is loaded; every later call throws, so no other
 * code gets a setter. Not in the package index.
 */
export function installCliProfile(): CliProfileSetter {
  if (profileInstalled) throw new Error('the CLI profile setter is already installed');
  profileInstalled = true;
  return (dir, failure) => {
    profileDir = dir;
    profileFailure = failure;
  };
}

export function cliProfileDir(): string | undefined {
  return profileDir;
}

/** `HOME` and `CLAUDE_CONFIG_DIR` of the profile over `env`. */
export function applyCliProfile(env: NodeJS.ProcessEnv, dir: string | undefined = cliProfileDir()): NodeJS.ProcessEnv {
  if (dir === undefined) return env;
  return { ...env, HOME: dir, CLAUDE_CONFIG_DIR: dir };
}

/**
 * Decide the profile at boot and prepare its directory. Pure apart from the
 * file system work on the profile directory itself.
 */
export function decideCliProfile(input: {
  /** The deployment's `CLAUDE_CONFIG_DIR`, if set. */
  readonly configuredDir: string | undefined;
  /** The administrator's home (`HOME`). */
  readonly home: string | undefined;
  /** The kernel's data directory. */
  readonly dataDir: string;
}): CliProfileDecision {
  const configured = input.configuredDir?.trim();
  if (configured) {
    return { dir: path.resolve(configured), reason: `CLI profile is the deployment's login directory ${configured}` };
  }
  const dir = path.join(input.dataDir, 'claude-cli-profile');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const target = path.join(dir, CLI_CREDENTIALS_FILE);
  const source = input.home ? path.join(input.home, '.claude', CLI_CREDENTIALS_FILE) : undefined;
  if (!existsSync(target) && source && existsSync(source)) {
    copyFileSync(source, target);
    return { dir, reason: `CLI profile ${dir}, login taken over from ${source}` };
  }
  if (existsSync(target) || existsSync(path.join(dir, '.claude.json'))) {
    return { dir, reason: `CLI profile ${dir}` };
  }
  return {
    dir,
    reason: `CLI profile ${dir}, not signed in yet: sign in to the Claude subscription once more in Settings`,
  };
}

/** Instruction files present in the profile; empty when it is clean. */
export function cliProfileInstructionFiles(dir: string | undefined = cliProfileDir()): string[] {
  if (dir === undefined) return [];
  return CLI_PROFILE_INSTRUCTION_FILES.map((f) => path.join(dir, f)).filter((f) => existsSync(f));
}

/** Thrown before a spawn whose profile holds an instruction file. */
export class CliProfileNotCleanError extends Error {
  readonly files: readonly string[];
  constructor(files: readonly string[]) {
    super(
      `the Claude CLI profile holds instruction files (${files.join(', ')}); a spawn would feed them to the model. ` +
        'Remove them: the profile holds only the subscription login (spec 2042 §5.10)',
    );
    this.name = 'CliProfileNotCleanError';
    this.files = files;
  }
}

/** Thrown before a spawn when the boot could not prepare the isolated profile (#2835). */
export class CliProfileUnavailableError extends Error {
  constructor(reason: string) {
    super(
      `the isolated Claude CLI profile could not be prepared (${reason}); no CLI is started rather than one in ` +
        "the administrator's own environment (spec 2042 §5.10)",
    );
    this.name = 'CliProfileUnavailableError';
  }
}

/**
 * Throws {@link CliProfileUnavailableError} when the boot could not prepare
 * the profile. Login and logout of the subscription CLI check this, so they
 * never change the administrator's own login while spawns are refused.
 */
export function assertCliProfileAvailable(failure: string | undefined = profileFailure): void {
  if (failure !== undefined) throw new CliProfileUnavailableError(failure);
}

/**
 * Throws {@link CliProfileUnavailableError} when the boot could not prepare
 * the profile, and {@link CliProfileNotCleanError} when it is not clean.
 */
export function assertCliProfileClean(
  dir: string | undefined = cliProfileDir(),
  failure: string | undefined = profileFailure,
): void {
  assertCliProfileAvailable(failure);
  const files = cliProfileInstructionFiles(dir);
  if (files.length > 0) throw new CliProfileNotCleanError(files);
}
