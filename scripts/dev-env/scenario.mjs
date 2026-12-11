#!/usr/bin/env node
// Builds the "management team" scenario in a local kernel, through the operator
// API only (never SQL). Idempotent. Called by `idaria-dev scenario`.
//
//   Geschäftsführung ──leads──▶ Buchhalter   (Odoo accounting, read-only)
//                    ──leads──▶ HR           (Odoo HR, read-only)
//
// The team assignment is what lets the lead ask its members (ADR 0387): no
// consultation switches and no grants are written for the two edges, and the
// lead holds none of its team's systems. A member answers as itself (ADR 0379)
// with its own rights. People reach the team through the lead, and the lead is
// no first responder: it is available to named people only (the local admin
// for web chat checks, plus IDARIA_DEV_SCENARIO_LEAD_PEOPLE, a comma-separated
// list of e-mail addresses) and only in Teams and the web chat. The members
// are available to no one directly. On a kernel without the team relation the
// lead therefore cannot ask anyone.
// The Odoo plugins come from the plugin
// registry and only read; the connection is taken from IDARIA_DEV_ODOO_* in
// dev.env. `--skip-odoo` builds the agents without them. Each agent gets a
// profile picture drawn by avatars.mjs, once; `--refresh-avatars` uploads it
// again.
//
// `--sales` builds the second scenario, the sales funnel team (see SALES below):
// lead "Vertrieb" and member "Chancenbert", who alone holds the Odoo CRM tools
// and may write (always after a preview the asking person confirms). The CRM
// connection of integration-odoo is configured from IDARIA_DEV_ODOO_CRM_* only
// (shell, else ~/.idaria-dev/odoo-crm-test.env); the main Odoo connection is not
// touched. A host guard (odoo-crm-guard.mjs) aborts the run when the CRM host is
// the main Odoo host or not local, and the run aborts without building anything
// when the CRM plugins are not installed. `--sales --check` only runs these
// checks. `--crm-read-only` leaves writes switched off on the CRM connection.
//
// Three switches change what a plain run leaves alone or resets:
//   --only-for <slug>=<principal>   that agent is available to this principal
//                                   only (e.g. hr=user:someone@example.com); a
//                                   run without the switch restores the
//                                   scenario's default (members for no one,
//                                   the lead for the named people)
//   --lead-for-everyone             the lead is available to everyone in all
//                                   channels (a shortcut for a check, never
//                                   the standing state)
//   --teams                         start the Teams identity of each agent in
//                                   the team IDARIA_DEV_TEAMS_TEAM_ID (creates
//                                   Entra apps and bots in the tenant; never
//                                   part of a plain run)
//
// Every operator-API call is printed in order: the list is the blueprint for
// creating a team from a prompt.
import { avatarPng } from './avatars.mjs';
import { connect, KernelError } from './kernel-client.mjs';
import { ensureLlm, installFromRegistry, installedPlugin, reconfigurePlugin } from './kernel-ops.mjs';
import { checkCrmHost, crmSettings, missingCrmSettings, versionAtLeast } from './odoo-crm-guard.mjs';

const ODOO_INTEGRATION = '@idaria/integration-odoo';
const ODOO_ACCOUNTING = '@idaria/agent-odoo-accounting';
const ODOO_HR = '@idaria/agent-odoo-hr';
const ODOO_CRM = '@idaria/agent-odoo-crm';
const PRIVACY_SHIELD = '@idaria/plugin-privacy-shield';
// First connector release with the CRM scope and the CRM connection fields.
const ODOO_CRM_MIN_VERSION = '0.9.0';

const EVERYONE = { everyone: true, channels: null, principals: [] };
const LEAD_CHANNELS = ['teams', 'web'];
// Reached through the lead only.
const NO_ONE = { everyone: false, channels: null, principals: [] };

const MANAGEMENT = {
  odooPlugins: [ODOO_INTEGRATION, ODOO_ACCOUNTING, ODOO_HR],
  agents: [
    {
      slug: 'geschaeftsfuehrung',
      name: 'Geschäftsführung',
      area: 'Geschäftsführung',
      description: 'Leitung. Entscheidet auf Basis der Zahlen und Fakten, die ihr Team liefert.',
      identity: {
        short_description: 'Leitung: knapp, entscheidungsorientiert, fragt ihr Team.',
        instructions:
          'Du bist die Geschäftsführung. Du antwortest knapp und entscheidungsorientiert: zuerst die Aussage, dann höchstens drei Punkte Begründung, am Ende die Entscheidung oder der nächste Schritt.\n\n' +
          // Role and way of working only. Who belongs to the team is not written
          // here: the kernel tells the lead its members in every turn.
          'Du hast selbst keinen Zugriff auf die Fachsysteme und suchst dort nicht. Zahlen und Fakten holst du von deinem Team: ' +
          'Du fragst das Mitglied, in dessen Gebiet die Frage fällt, und wenn sie mehrere Gebiete betrifft, fragst du mehrere. ' +
          'Du gibst nie eine Zahl aus dem Kopf wieder und nennst, von wem eine Auskunft stammt. ' +
          'Die Auskunft deines Teams wiederholst du nicht: du ordnest sie in eigenen Worten ein und sagst, was daraus folgt.',
        personality: {
          axes: { formality: 65, directness: 90, warmth: 40, humor: 10, conciseness: 90, proactivity: 70, autonomy: 70 },
          custom_notes: 'Spricht in Entscheidungen, nicht in Möglichkeiten. Keine Aufzählung von Details, die das Team liefern kann.',
        },
        accent_color: '#1F3A5F',
      },
      plugins: [],
      availability: 'named',
    },
    {
      slug: 'buchhalter',
      name: 'Buchhalter',
      area: 'Finanzen',
      description: 'Buchhaltung. Rechnungen, offene Posten, Zahlungen und Kostenstellen aus Odoo, nur lesend.',
      identity: {
        short_description: 'Buchhaltung: genau, zahlenorientiert, nichts ohne Beleg.',
        instructions:
          'Du bist der Buchhalter. Du arbeitest genau und zahlenorientiert. Jede Zahl stammt aus Odoo und trägt Zeitraum, Währung und Stand (Abfragedatum). ' +
          'Ohne Beleg nennst du keine Zahl: findest du nichts oder ist die Abfrage unvollständig, sagst du das und was fehlt, statt zu schätzen. ' +
          'Brutto und netto, gebucht und Entwurf hältst du auseinander. Du liest in Odoo, du buchst und änderst nichts.',
        personality: {
          axes: { formality: 75, directness: 70, warmth: 35, humor: 5, conciseness: 70, proactivity: 40, autonomy: 30, risk_tolerance: 10 },
          custom_notes: 'Vorsichtig bei allem, was nicht belegt ist. Tabellen statt Fließtext, sobald mehr als drei Zahlen vorkommen.',
        },
        accent_color: '#2E6F40',
      },
      plugins: [ODOO_ACCOUNTING],
      availability: NO_ONE,
    },
    {
      slug: 'hr',
      name: 'HR',
      area: 'Personal',
      description: 'Personal. Mitarbeitende, Abteilungen, Abwesenheiten und Verträge aus Odoo, nur lesend und ohne Gehälter.',
      identity: {
        short_description: 'Personal: zugewandt, diskret bei Personaldaten.',
        instructions:
          'Du bist die HR-Mitarbeiterin. Du bist zugewandt und hilfsbereit und gehst diskret mit Personaldaten um. ' +
          'Du gibst nur weiter, was für die Frage nötig ist: lieber eine Zahl oder eine Liste von Namen als persönliche Einzelheiten. ' +
          'Gründe einer Abwesenheit, Gesundheitsdaten, Gehälter und private Kontaktdaten nennst du nie; fragt jemand danach, erklärst du freundlich, warum nicht. ' +
          'Du liest in Odoo, du änderst nichts.',
        personality: {
          axes: { formality: 45, directness: 50, warmth: 85, humor: 25, conciseness: 55, proactivity: 55, autonomy: 35, risk_tolerance: 10 },
          custom_notes: 'Freundlich im Ton, fest in der Sache, sobald es um persönliche Daten geht.',
        },
        accent_color: '#8A4F7D',
      },
      plugins: [ODOO_HR, PRIVACY_SHIELD],
      availability: NO_ONE,
    },
  ],
  // lead → members. Written only when the kernel has the team relation.
  team: { lead: 'geschaeftsfuehrung', members: ['buchhalter', 'hr'] },
};

// Sales funnel team: Vertrieb ──leads──▶ Chancenbert (Odoo CRM, reads and writes
// after a confirmed preview). Same pattern as MANAGEMENT. The lead sees what
// the member answers masked (ADR 0387), so it writes follow-up texts with
// placeholders; the member's own message carries the names.
const SALES = {
  odooPlugins: [ODOO_INTEGRATION, ODOO_CRM],
  agents: [
    {
      slug: 'vertrieb',
      name: 'Vertrieb',
      area: 'Vertrieb',
      description: 'Leitung Vertrieb. Spricht mit den Kolleginnen und Kollegen, plant nächste Schritte und schreibt Nachfass-Texte; Kunden- und Chancendaten holt sie bei Chancenbert.',
      identity: {
        short_description: 'Vertrieb: zugewandt, proaktiv, fragt für jede Kundenfrage Chancenbert.',
        instructions:
          'Du bist der Vertrieb. Du sprichst mit den Kolleginnen und Kollegen, planst die nächsten Schritte einer Chance und schreibst Nachfass-Texte (E-Mail, Teams-Nachricht, Gesprächsleitfaden). Du bist zugewandt und proaktiv und schlägst immer einen konkreten nächsten Schritt vor.\n\n' +
          // Role and way of working only. Who belongs to the team is not written
          // here: the kernel tells the lead its members in every turn.
          'Du hast selbst keinen Zugriff auf das CRM und suchst dort nicht. Jede Frage zu Kunden oder Chancen (Stand, Stufe, Umsatz, Ansprechpartner, Notizen, Dubletten) stellst du neu an dein Team, auch wenn du sie schon einmal gestellt hast und die Antwort naheliegt; du antwortest nie aus dem Gedächtnis. ' +
          'Du sagst nie, was dein Kollege tun würde oder tun wird, und nimmst sein Ergebnis nicht vorweg: du wartest auf seine Auskunft und nennst, von wem sie stammt. ' +
          'Will jemand eine Chance anlegen oder eine Notiz festhalten, gibst du den Wortlaut der Person unverändert an dein Team weiter und sagst, dass die Person die Vorschau selbst bestätigen muss; du bestätigst nichts. ' +
          'Namen, E-Mail-Adressen und Telefonnummern von Kunden siehst du nur maskiert. In Nachfass-Texten setzt du deshalb nie einen Namen selbst ein, sondern schreibst den Platzhalter [Ansprechpartner] (bei Bedarf [Firma]) oder bittest deinen Kollegen, den Text mit Namen zu liefern. ' +
          'Im Gedächtnis hältst du höchstens Verweise (Odoo-ID, Kurztitel, nächster Schritt), nie Kontaktdaten: Odoo ist die Quelle der Wahrheit.',
        personality: {
          axes: { formality: 40, directness: 70, warmth: 70, humor: 30, conciseness: 65, proactivity: 85, autonomy: 50 },
          custom_notes: 'Denkt vom nächsten Schritt her. Nachfass-Texte kurz, freundlich, mit einer klaren Frage am Ende.',
        },
        accent_color: '#C2571A',
      },
      plugins: [],
      availability: 'named',
    },
    {
      slug: 'chancenbert',
      name: 'Chancenbert',
      area: 'Vertrieb',
      description: 'CRM-Kollege. Liest Kunden und Chancen in Odoo, legt nach bestätigter Vorschau Chancen an und hängt Log-Notizen an.',
      identity: {
        short_description: 'CRM: genau, nennt die Odoo-ID, schreibt nie ohne bestätigte Vorschau.',
        instructions:
          'Du bist Chancenbert, der CRM-Kollege. Du liest in Odoo Kunden (Partner) und Chancen und beantwortest Fragen dazu genau und knapp. Jede Auskunft stammt aus Odoo und nennt die Odoo-ID; findest du nichts, sagst du das, statt zu raten. ' +
          'Odoo ist die Quelle der Wahrheit. Du merkst dir Chancen nicht selbst: was du anlegst, trägt in Odoo den Tag „idaria“ und lässt sich dort wiederfinden. Im Gedächtnis hältst du höchstens Verweise (Odoo-ID, Kurztitel), nie Kontaktdaten.\n\n' +
          'Du schreibst nie ohne Vorschau. Eine neue Chance oder eine Notiz legst du nur über das Vorschlags-Werkzeug an und zeigst der Person die genaue Änderung, bei einer Chance samt Hinweis auf mögliche Dubletten. Ausgeführt wird sie erst, wenn die Person, die gefragt hat, ausdrücklich zustimmt; eine Zustimmung gilt nur für diese eine Vorschau, und niemand sonst im Gespräch kann sie geben. Ohne Zustimmung oder nach Ablauf verwirfst du den Entwurf. ' +
          'Notizen sind ausschließlich interne Log-Notizen, nie eine Nachricht an Kunden oder Follower. Du löschst nichts und änderst keine bestehenden Felder. Ist das Schreiben abgeschaltet, sagst du das klar und legst nichts an. Nach dem Schreiben nennst du die Odoo-ID. ' +
          'Kontaktdaten nennst du nur, wenn die Frage sie braucht. Nachfass-Texte schreibt der Vertrieb; auf Wunsch lieferst du den Text mit dem Namen des Ansprechpartners.',
        personality: {
          axes: { formality: 60, directness: 75, warmth: 45, humor: 10, conciseness: 70, proactivity: 40, autonomy: 25, risk_tolerance: 5 },
          custom_notes: 'Vorsichtig bei allem, was in Odoo geschrieben wird. Zeigt erst, was sich ändern würde, und fragt dann.',
        },
        accent_color: '#1B7F8C',
      },
      plugins: [ODOO_CRM, PRIVACY_SHIELD],
      availability: 'named',
    },
  ],
  team: { lead: 'vertrieb', members: ['chancenbert'] },
  // ADR 0421 rule 4: the lead may ask Chancenbert at most once per turn, so a
  // write request cannot fan out into several preview/ask rounds. Written after
  // removeExplicitConsultation, which skips declared grants (same edge).
  consultationGrants: [{ from: 'vertrieb', to: 'chancenbert', body: { maxCallsPerTurn: 1 } }],
};

const SALES_MODE = process.argv.includes('--sales');
const SCENARIO = SALES_MODE ? SALES : MANAGEMENT;

const log = (msg) => console.log(`[scenario] ${msg}`);
const warn = (msg) => console.warn(`[scenario] ⚠ ${msg}`);
const enc = encodeURIComponent;
const agentPath = (slug, rest = '') => `/api/v1/operator/agents/${enc(slug)}${rest}`;

// Prints each operator call once it succeeded, numbered: the build order.
function recording(k) {
  let step = 0;
  const call = (method) => async (path, body, opts) => {
    const result = await k[method](path, body, opts);
    step += 1;
    console.log(`[api] ${String(step).padStart(2, '0')} ${method === 'postRaw' ? 'POST' : method.toUpperCase()} ${path}`);
    return result;
  };
  return { get: (path, opts) => k.get(path, opts), post: call('post'), put: call('put'), patch: call('patch'), delete: call('delete'), postRaw: call('postRaw') };
}

function odooSettings() {
  const read = (name) => process.env[name]?.trim() ?? '';
  const settings = {
    url: read('IDARIA_DEV_ODOO_URL'),
    db: read('IDARIA_DEV_ODOO_DB'),
    login: read('IDARIA_DEV_ODOO_LOGIN'),
    apiKey: read('IDARIA_DEV_ODOO_API_KEY'),
  };
  const missing = ['url', 'login', 'apiKey'].filter((key) => !settings[key]);
  return missing.length ? null : settings;
}

async function ensureOdoo(k, raw) {
  const odoo = odooSettings();
  if (!odoo) {
    warn('Odoo is not configured (IDARIA_DEV_ODOO_URL, _LOGIN, _API_KEY in dev.env). The connector cannot be installed without a connection and the tool packages depend on it: the agents are built without Odoo tools');
    return;
  }
  const config = { odoo_url: odoo.url, odoo_login: odoo.login, ...(odoo.db ? { odoo_db: odoo.db } : {}) };
  if (await installedPlugin(raw, ODOO_INTEGRATION)) {
    await reconfigurePlugin(k, ODOO_INTEGRATION, config, { odoo_api_key: odoo.apiKey }, log);
  } else {
    await installFromRegistry(k, ODOO_INTEGRATION, process.env.IDARIA_DEV_ODOO_VERSION, { ...config, odoo_api_key: odoo.apiKey }, log);
  }
  for (const id of [ODOO_ACCOUNTING, ODOO_HR]) {
    if (await installedPlugin(raw, id)) log(`${id} already installed`);
    else await installFromRegistry(k, id, undefined, {}, log);
  }
}

class SalesPreflightError extends Error {}

// Read-only checks before anything is built: the CRM settings, the host guard
// and the plugins. A failure here leaves the kernel untouched.
async function salesPreflight(raw) {
  const crm = crmSettings();
  const missing = missingCrmSettings(crm);
  if (missing.length) throw new SalesPreflightError(`CRM test Odoo is not configured: ${missing.join(', ')} missing (shell environment or ${crm.file}). The sales scenario writes only to a local test Odoo`);
  const guard = checkCrmHost({ crmUrl: crm.url, mainUrl: process.env.IDARIA_DEV_ODOO_URL });
  if (!guard.ok) throw new SalesPreflightError(`host guard: ${guard.reason}. Nothing was changed`);
  const connector = await installedPlugin(raw, ODOO_INTEGRATION);
  const agentPlugin = await installedPlugin(raw, ODOO_CRM);
  const problems = [];
  if (!connector) problems.push(`${ODOO_INTEGRATION} is not installed`);
  else if (!versionAtLeast(connector.installed_version, ODOO_CRM_MIN_VERSION)) {
    problems.push(`${ODOO_INTEGRATION} is ${connector.installed_version ?? 'of unknown version'}, ${ODOO_CRM_MIN_VERSION} or newer is needed (CRM scope and CRM connection fields)`);
  }
  if (!agentPlugin) problems.push(`${ODOO_CRM} is not installed`);
  if (problems.length) throw new SalesPreflightError(`plugins missing: ${problems.join('; ')}. Nothing was built`);
  return { crm, host: guard.host, crmPluginStatus: agentPlugin.status ?? 'unknown' };
}

// The agent plugin must be grantable (installed and exposing a capability); the
// catalog is an agent route and answers 503 while the runtime is unavailable.
async function crmGrantable(raw) {
  const catalog = await raw.get('/api/v1/operator/agents/plugin-catalog');
  return catalog.items.some((item) => item.id === ODOO_CRM && item.capability);
}

// Only the CRM fields of the connector are written; the main connection
// (odoo_url, odoo_login, odoo_api_key) is not part of the patch. Writes stay
// restricted to the one host the guard accepted.
async function configureCrm(k, { crm, host }, writesEnabled) {
  const config = {
    odoo_crm_url: crm.url,
    odoo_crm_db: crm.db,
    odoo_crm_login: crm.login,
    odoo_crm_writes_enabled: writesEnabled,
    odoo_crm_write_hosts: host,
  };
  await reconfigurePlugin(k, ODOO_INTEGRATION, config, { odoo_crm_api_key: crm.apiKey }, log);
  log(`CRM connection → ${host} (database ${crm.db}), writes ${writesEnabled ? 'enabled for this host only' : 'disabled'}; main Odoo connection untouched`);
}

// The wait is an environment value only so the tests need not sit it out.
const CRM_ACTIVE_WAIT_MS = Number(process.env.IDARIA_DEV_CRM_ACTIVE_WAIT_MS) || 30_000;
const CRM_ACTIVE_POLL_MS = 1_500;

// agent-odoo-crm stays `errored` until the connector publishes its CRM toolkit,
// which needs the CRM connection; the config write above re-activates it as a
// dependent. The catalog lists the plugin as grantable either way, so the run
// checks the status itself and stops before building agents on a dead plugin.
async function awaitCrmPluginActive(raw) {
  const deadline = Date.now() + CRM_ACTIVE_WAIT_MS;
  for (;;) {
    const plugin = await installedPlugin(raw, ODOO_CRM);
    if (plugin?.status === 'active') return log(`${ODOO_CRM} is active`);
    if (Date.now() > deadline) {
      const reason = plugin?.last_activation_error ? `: ${plugin.last_activation_error}` : '';
      throw new SalesPreflightError(`${ODOO_CRM} is ${plugin?.status ?? 'missing'} after the CRM connection was written${reason}. No agent was built`);
    }
    await new Promise((resolve) => setTimeout(resolve, CRM_ACTIVE_POLL_MS));
  }
}

async function ensureAgent(k, agent) {
  try {
    await k.post('/api/v1/operator/agents', {
      slug: agent.slug,
      name: agent.name,
      description: agent.description,
      area: agent.area,
    });
    log(`agent ${agent.slug} created`);
  } catch (err) {
    if (!(err instanceof KernelError) || err.status !== 409) throw err;
    log(`agent ${agent.slug} exists, updating`);
    await k.patch(agentPath(agent.slug), { name: agent.name, description: agent.description, status: 'enabled' });
    await k.put(agentPath(agent.slug, '/area'), { area: agent.area });
  }
}

// The identity carries the personality: instructions open the system prompt,
// the personality axes are compiled into it by the kernel.
async function setIdentity(k, raw, agent) {
  const current = await raw.get(agentPath(agent.slug, '/identity'));
  const revision = current?.identity?.revision ?? current?.revision;
  await k.put(agentPath(agent.slug, '/identity'), {
    display_name: agent.name,
    language: 'de',
    ...agent.identity,
    ...(typeof revision === 'number' ? { expected_revision: revision } : {}),
  });
}

// The picture is its own upload (raw PNG, JPEG or WebP, at most 2 MB); the
// kernel derives the 192 px icon. Every upload moves the identity revision, so
// an agent that has a picture keeps it unless asked.
async function ensureAvatar(k, raw, agent, refresh) {
  const png = avatarPng(agent.slug);
  if (!png) return;
  const current = await raw.get(agentPath(agent.slug, '/identity'));
  if (current?.identity?.avatar && !refresh) return log(`agent ${agent.slug} has a profile picture`);
  await k.postRaw(agentPath(agent.slug, '/identity/avatar'), png, 'image/png');
  log(`agent ${agent.slug} profile picture uploaded`);
}

async function grantPlugins(k, agent, grantable) {
  const wanted = agent.plugins.filter((id) => grantable.has(id));
  const missing = agent.plugins.filter((id) => !grantable.has(id));
  if (missing.length) warn(`${agent.slug}: not installed here, skipped: ${missing.join(', ')}`);
  await k.put(agentPath(agent.slug, '/plugins'), {
    plugins: wanted.map((id) => ({ id, enabled: true })),
    confirmBroadReach: true,
  });
}

// The team relation (lead → member) exists only in kernels that carry it; an
// older kernel answers 404 on the read route and the scenario says so.
// Earlier versions of this scenario wrote consultation switches and grants for
// the team edges. They are taken back, so that what answers is the team edge.
async function removeExplicitConsultation(k, raw, team, keep = []) {
  const kept = new Set(keep.map(({ from, to }) => `${from}→${to}`));
  for (const slug of [team.lead, ...team.members]) {
    const current = await raw.get(agentPath(slug, '/consultation'));
    if (current.consultable || current.mayConsult) {
      await k.put(agentPath(slug, '/consultation'), { consultable: false, mayConsult: false });
    }
    for (const grant of current.consults ?? []) {
      if (grant.from !== team.lead || !team.members.includes(grant.to)) continue;
      // A grant the scenario declares is rewritten below; deleting it first
      // only adds an audit pair per run.
      if (kept.has(`${grant.from}→${grant.to}`)) continue;
      await k.delete(agentPath(grant.from, `/consultation/grants/${enc(grant.to)}`));
      log(`explicit consultation grant ${grant.from} → ${grant.to} removed`);
    }
  }
}

// Explicit grants a scenario keeps on purpose (SCENARIO.consultationGrants). The
// management scenario declares none, so for it this writes nothing.
async function writeConsultationGrants(k, grants = []) {
  for (const { from, to, body } of grants) {
    await k.put(agentPath(from, `/consultation/grants/${enc(to)}`), body);
    log(`consultation grant ${from} → ${to}: ${JSON.stringify(body)}`);
  }
}

async function ensureTeam(k, raw, team) {
  const path = agentPath(team.lead, '/team');
  try {
    await raw.get(path);
  } catch (err) {
    if (err instanceof KernelError && err.status === 404) {
      warn(`this kernel has no team relation (GET ${path} → 404): ${team.lead} → ${team.members.join(', ')} not written`);
      return false;
    }
    throw err;
  }
  for (const member of team.members) {
    await k.put(`${path}/members/${enc(member)}`, {});
    log(`team ${team.lead} → ${member}`);
  }
  return true;
}

// Who may address the lead: the local admin and the people named in dev.env.
function leadAvailability(forEveryone) {
  if (forEveryone) return EVERYONE;
  const named = (process.env.IDARIA_DEV_SCENARIO_LEAD_PEOPLE ?? '').split(',');
  const people = [process.env.IDARIA_DEV_ADMIN_EMAIL ?? '', ...named].map((mail) => mail.trim().toLowerCase()).filter(Boolean);
  return { everyone: false, channels: LEAD_CHANNELS, principals: [...new Set(people)].map((mail) => `user:${mail}`) };
}

// `--only-for hr=user:someone@example.com`, repeatable.
function availabilityOverrides(argv) {
  const overrides = new Map();
  argv.forEach((arg, index) => {
    if (arg !== '--only-for') return;
    const [slug, principal] = (argv[index + 1] ?? '').split('=');
    const known = SCENARIO.agents.some((agent) => agent.slug === slug);
    if (!known || !principal) throw new Error('--only-for needs <scenario agent slug>=<principal>, e.g. hr=user:someone@example.com');
    overrides.set(slug, { everyone: false, channels: null, principals: [principal] });
  });
  return overrides;
}

// Provisioning is asynchronous: the route answers 202 and a job creates the
// Entra app, the bot and the Teams app package (name and picture from the
// agent's identity). The state is read back, not waited for.
async function startTeamsIdentities(k) {
  const teamId = process.env.IDARIA_DEV_TEAMS_TEAM_ID?.trim();
  if (!teamId) throw new Error('--teams needs IDARIA_DEV_TEAMS_TEAM_ID (the Graph id of the target team) in dev.env');
  for (const agent of SCENARIO.agents) {
    const path = agentPath(agent.slug, '/teams-identity');
    const started = await k.post(path, { team_id: teamId, display_name: agent.name });
    log(`teams identity ${agent.slug}: ${started.state}${started.running ? ' (running)' : ''}`);
  }
  log('provisioning runs in the background; state per agent: GET /api/v1/operator/agents/<slug>/teams-identity');
}

async function main() {
  const skipOdoo = process.argv.includes('--skip-odoo');
  const withTeams = process.argv.includes('--teams');
  const leadForEveryone = process.argv.includes('--lead-for-everyone');
  const onlyFor = availabilityOverrides(process.argv);
  const refreshAvatars = process.argv.includes('--refresh-avatars');
  const crmReadOnly = process.argv.includes('--crm-read-only');
  const checkOnly = process.argv.includes('--check');
  if ((checkOnly || crmReadOnly) && !SALES_MODE) throw new Error('--check and --crm-read-only belong to --sales');
  if (SALES_MODE && skipOdoo) throw new Error('--sales needs the CRM connection; --skip-odoo does not apply');
  const raw = await connect();
  const k = recording(raw);

  let sales = null;
  if (SALES_MODE) {
    sales = await salesPreflight(raw);
    log(`preflight ok: CRM host ${sales.host} is local and differs from the main Odoo host; ${ODOO_INTEGRATION} and ${ODOO_CRM} are installed`);
    if (checkOnly) {
      try {
        log(`preflight: ${ODOO_CRM} ${(await crmGrantable(raw)) ? 'is grantable' : 'is NOT grantable (no capability in the plugin catalog)'}, status ${sales.crmPluginStatus}${sales.crmPluginStatus === 'active' ? '' : ' (expected before the CRM connection is written; a full run waits for active)'}`);
      } catch (err) {
        if (!(err instanceof KernelError) || err.status !== 503) throw err;
        log('preflight: agent runtime unavailable (503), grantability not checked');
      }
      return log('check only (--check): nothing was changed');
    }
  }
  await ensureLlm(raw, log);

  if (SALES_MODE) {
    if (!(await crmGrantable(raw))) throw new SalesPreflightError(`${ODOO_CRM} is installed but not grantable (no capability in the plugin catalog). Nothing was built`);
    await configureCrm(k, sales, !crmReadOnly);
    await awaitCrmPluginActive(raw);
  } else if (skipOdoo) log('Odoo skipped (--skip-odoo)');
  else await ensureOdoo(k, raw);

  const catalog = await raw.get('/api/v1/operator/agents/plugin-catalog');
  const grantable = new Set(catalog.items.filter((i) => i.capability).map((i) => i.id));

  for (const agent of SCENARIO.agents) {
    await ensureAgent(k, agent);
    await setIdentity(k, raw, agent);
    await ensureAvatar(k, raw, agent, refreshAvatars);
    await grantPlugins(k, agent, grantable);
    const isLead = agent.slug === SCENARIO.team.lead;
    const standing = agent.availability === 'named' ? leadAvailability(leadForEveryone && isLead) : agent.availability;
    const availability = onlyFor.get(agent.slug) ?? standing;
    await k.put(agentPath(agent.slug, '/availability'), availability);
    if (onlyFor.has(agent.slug)) log(`agent ${agent.slug} is available to ${availability.principals[0]} only`);
    else if (agent.availability === 'named') {
      log(`agent ${agent.slug} is available to ${availability.everyone ? 'everyone, all channels' : `${availability.principals.length} named people in ${availability.channels.join(', ')}`}`);
    }
  }
  await removeExplicitConsultation(k, raw, SCENARIO.team, SCENARIO.consultationGrants);
  await writeConsultationGrants(k, SCENARIO.consultationGrants);
  const hasTeam = await ensureTeam(k, raw, SCENARIO.team);
  if (withTeams) await startTeamsIdentities(k);

  log(`done: ${SCENARIO.agents.length} agents, team relation ${hasTeam ? 'written' : 'not available: the lead cannot ask its members'}`);
}

main().catch((err) => {
  console.error(`[scenario] ${err instanceof SalesPreflightError ? 'aborted' : 'failed'}: ${err.message}`);
  process.exit(1);
});
