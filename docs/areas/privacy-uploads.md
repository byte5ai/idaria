# Privacy — rules (uploads kept from the model, the Odoo personnel line)

<!-- Part 8 of the privacy spec; see privacy.md for the parts and the "Tested by" form. -->

**Code:** `…/harness-agent-runtime/src/{uploadIngest,attachmentReaderFactory}.ts`, `…/harness-channel-sdk/src/attachmentsInfo.ts`,
`kernel/src/routes/adminAgents.ts`; the Odoo rules in `byte5ai/idaria-integration-odoo` (`src/hrServiceAccess.ts`,
`src/accountingExclusions.ts`, `src/requestPolicy.ts`, `src/odooEntitySync.ts`), whose tests are the evidence

## Upload ingest

<a id="prv-31"></a>**PRV-31** — `agents.upload_ingest` (`on` default | `off`) is an agent runtime setting for every
blueprint, read and written at `GET`/`PUT /api/v1/admin/agents/:slug/upload-ingest` with its own revision resource;
a change is audited `agent.upload_ingest_change` with a `[security-audit]` line. The decision fails closed: `on` only
without a database; else the stored value; `off` when the read fails, finds no live row or an unknown value, or a chat
agent lost its decider (logged); GET reports anything but `on` as `off`. A turn decides once when its message arrives and
records it; everything later in the turn (`turnUploads@1` included, a routine's direct `runTurn`, a public MCP tool call)
follows the record. "The agent" is the kernel's turn agent; when a lead hands a turn to a member, `off` holds when either
has it; a consulted agent gets text, never the file. The decision is made outside everything that reads the message
(fast lane, decision model, fact check, identity guard, helpers, runtime). With `off`: no content reaches any model (no
vision block, extracted text, transcription, OCR, dataset import or not-ingested note), on every channel and model, for
the turn and later ones; `read_attachment` and `transcribe_recording` are not offered and refuse every key with the
kernel's fixed sentence; every other kernel reader by key or URL reads nothing (`render_diagram` renders without its
logo). Each upload becomes one kernel line `[file received: #<n>, <media type>,
<size>]` (an invalid type reads `unknown type`, no size `size unknown`; never name, key or link); every block of the
`[attachments-info]` builder's shape is cut at the turn's entry, before anything reads or stores the message, also in
`priorTurns`, and files are never read out of text. Gap: a subscription-CLI turn without caller `priorTurns`
replays the stored chat-session tail, which keeps the block of an earlier `on` turn, so its file name, key and link can
reach the CLI model on a later `off` turn. Known deviation: see [#2865](https://github.com/byte5ai/idaria/issues/2865). The system-prompt rules about the
block and about copying `storage_key`/`signed_url` into memory are left out; the fact check's hint names the placeholder
lines. The binding stays, marked "withheld from models", and every kernel reader for a model refuses a marked upload,
whichever agent asks; a plugin still reads it through `turnUploads@1`; an upload without a binding (inline bytes, URL
only) gives no content and a placeholder and is not available there. The kernel replaces exact occurrences of the turn's
upload names in its tool results by `[file #n]` (3 characters or more, whole word, any case, JSON-escaped, URL-encoded,
NFC/NFD; a name of an earlier message handed out this turn becomes `[file]`), thrown-error text included. Every off turn
gets the kernel's instruction that the agent cannot see file content and must not guess it. The turn record states how
many uploads were withheld. Not covered: what the person types; images in MCP results; what a plugin does with bytes;
what was ingested while `on`; a workflow carrying a name or link. It is not a shield mode: the shield's posture and the
org clamp (`IDARIA_PRIVACY_FORCE_SHIELDED`) never move it, and it does not change how the shield treats the rest of the
turn. An exported agent template carries it (`upload_ingest: off`; `on` is the default and left out). Accepted by the owner: such an
agent cannot help with a file, transcribe or import tables; content a channel derives itself is covered only by the
channel reading the setting; a file name in a plugin's result is kept out by a rule and a net.
*Source: ADR 0433.*
Tested by: `test/agentUploadIngest.pg.test.ts` › defaults on, switches off, survives an unrelated patch, refuses other values · the live read has no answer for an unknown or deleted agent · a binding is marked withheld from models, and the mark is read back
Tested by: `test/uploadIngest.test.ts` › the decider: on without a database, the stored value, off when the read fails or finds nothing · off: the turn runs on the withheld input, with the decision recorded · a member's turn inside a lead's off turn stays off, without a second placeholder · binds and marks on an off turn; reads nothing there; the mark refuses every later model read · read_attachment and transcribe_recording answer the fixed sentence on an off turn, for every key · the placeholder names type and size, never name, key or link · a media type that is not one is not quoted in the placeholder · a file in both lists is one placeholder · builds the input of a turn with ingest off · removes the block only when it names files the adapter stated · off: a block in the message is cut by its shape, also without stated files · a file name that contains `· storage_key=` does not keep the block · a storage key with spaces (web chat) still removes the block · every off turn gets the instruction as kernel prose, also without files
Tested by: `test/uploadIngestRest.test.ts` › a chat agent that lost the decider answers off, logged · runs under the agent’s decision: the instruction, recorded off · off: transcribe_recording refuses a call that is no turn, for every key · an off turn reads no upload by key, also a live binding of its own room · the diagram renders without the logo instead of asking for a new upload · every block of the builder’s shape is cut, not only the last · a line break in a file name cannot forge a line of the block · points at the placeholder lines, not at a block · replaces exact names by their placeholder number, also JSON-escaped · a name shorter than three characters is not replaced; a longer name wins over one it contains · replaces whole names only · matches case-insensitively and in URL-encoded and NFC/NFD forms · masks a file of an earlier message a kernel service handed out on this turn as [file] · applies only on a turn that keeps uploads from its model, with that turn’s names · masks a name in the text of a thrown tool error too · passes on and off, answers off for anything else and for a failing read
Tested by: `test/adminAgentsRouter.test.ts` › ADR-0433: the upload ingest setting reads as a turn does and writes the column
Tested by: `test/publicMcp/publicMcpHelperPrivacy.test.ts` › ADR-0433 — a call for an agent with upload_ingest off runs under that decision
Tested by: `test/agentRuntime/uploadIngestTurn.test.ts` › carries the placeholder and the instruction, and nothing of the files
Tested by: `test/kernelBuiltRefusal.test.ts` › wrapChatAgentWithUploadIngest: the wrapper refuses its turn before anything is decided
Tested by: `test/turnUploadStore.pg.test.ts` › ADR-0433: an upload withheld from models is still the plugin’s to read
Tested by: `test/turnUploadsService.test.ts` › reads as usual in a turn that keeps uploads from the model · the name net knows what turnUploads@1 handed out
Tested by: `test/channelResolver.test.ts` › ADR-0433: a bound route states the agent’s upload_ingest, read when called; the chat agent exposes its decider
Tested by: `test/agentTemplateExport.test.ts` › ADR-0433 — an agent without an upload_ingest value exports off, as its turns read it
Tested by: none for the consulted agent, the CLI loopback refusal, the run-trace count and "not a shield mode" (posture and clamp never move it)

## The Odoo personnel line

<a id="prv-32"></a>**PRV-32** — These rules bind `byte5ai/idaria-integration-odoo`; the kernel contract does not change and
the kernel relies on them in one place (its fact check reads HR records only through `odoo_hr_execute` with `hr.records`,
[TRN-36](turn-pipeline-origin.md#trn-36)). Personnel data (HR models, payroll) is served only by `@idaria/agent-odoo-hr`
behind the access scope `hr.records`; the generic read tools, the accounting and CRM toolkits and the entity sync serve
none; `odoo.client` is the full client for that plugin only and a read-only facade for every other plugin and the kernel,
the consumer being the one the kernel names. A request for an HR model on another way is refused before anything is
sent (`hr_model_not_available` pointing to the HR tools, also from `odoo_execute` in the accounting and CRM toolkits). A
model's schema (`fields_get`) stays readable without its protected fields. The accounting
scope leaves out payroll accounts and journals; every entry in a payroll journal or with a line on a payroll account,
with all its lines, analytic lines and payments; private employee contacts on Odoo 16 and older; timesheet lines;
totals Odoo computes over all items for a partner or cost centre; and every bank or cash entry naming an employee's
work contact (archived employees count; without the HR app nothing; on Odoo 17+ unreadable work contacts refuse the
read). Each exclusion holds for every kind of read on every way; what is left out is absent, not masked. Recognition:
setup fields for payroll account codes (exact, prefix, equal-length range) and journal codes; payroll-named accounts and
journals in German or English charts are always left out; no account numbers ship; a notice shows while no codes are set,
an entry is invalid, codes match nothing, or the technical user cannot read work contacts. Unknown means nothing is read:
structure cached at most 5 minutes, entries checked every read; a filter that cannot be built refuses
(`accounting_filter_unavailable`), never a partial result. A request is accepted only in a known, checked form (fixed
keywords; `context` only `lang`, `tz`, `active_test`); a reference is judged by the model it leads to, from Odoo's
schema; outside the scope only identifier and name; closed models (messages, attachments, bank accounts, payslips) are
never reached; the schema is read first and every failure is a refusal with a stable code. Countries, states and
currencies are readable. The entity sync leaves the rule's accounts, journals and contacts out of the graph; employee
directory data stays per ADR 0439. A new way to Odoo is checked against these rules before it ships. Accepted: contacts
that were private before an Odoo 17 upgrade are not recognised (archive them); synced nodes from before stay until
removed; unusual payroll names without codes can be missed; the line is the integration's, not Odoo's; plugin code is
trusted, and a plugin with an Odoo connection of its own is not bound; administrators hold every scope; accounting
figures exclude payroll and mixed entries whole; payments are recognised by the contact they name (an employee's
payment is left out only when the work contact is named on the entry).
*Source: ADR 0440.*
Tested by: `idaria-integration-odoo: tests/hrServiceAccess.test.ts` › is the full client · is a frozen facade with exactly five members and no way to the client · reach the HR plugin and nobody else · hands the HR plugin and another plugin what their caller id allows · refuses HR records before any request · passes the schema of any model, red lines stripped, no records · refuses a sub-domain (any / not any), and checks Odoo 16 `args`, `orderby` and aggregate fields · follows a path by the model its relation points to, and stops outside the accounting scope at who it is
Tested by: `idaria-integration-odoo: tests/odooReadTools.test.ts` › reads no HR model: HR data goes through the HR toolkit only · rejects a model outside any whitelist before hitting Odoo · answers an unavailable accounting filter as such, not as no records · answers a refused request with its reason, never with an empty result, and sends nothing
Tested by: `idaria-integration-odoo: tests/accountingExclusions.test.ts` › excludes configured accounts and journals, and every entry touching them · Odoo 16: excludes private partners and home addresses that serve as nothing else · leaves timesheet lines out when timesheets are installed · neither names nor returns totals Odoo computes over every journal item · puts the conditions in front of every domain, also of a malformed one, in every place · narrows the ids of read to the records the conditions keep · reads codes, prefixes and ranges of equal length, and journal codes · recognises payroll accounts and journals by name when none are configured · shows a setup notice while payroll is recognised by name · resolves accounts and journals once per interval, payroll entries on every read · refuses, without a request, when the filter is missing or fails · leaves excluded partners, accounts and journals out of the graph · leaves out entries in bank and cash journals that name an employee's work contact · refuses on Odoo 17 when employees' work contacts are not readable
Tested by: `idaria-integration-odoo: tests/requestPolicy.test.ts` › refuses a keyword the method does not take, and a context beyond lang, tz and active_test, before any request · reads nothing without fields and domain when the schema cannot be read · refuses a properties field and leaves it out of results
Tested by: `idaria-integration-odoo: tests/hrRedLine.test.ts` › refuses a sub-domain and loose forms in the HR scope as in the others · follows a path by its target model · drops red-line fields from results
Tested by: `idaria-integration-odoo: tests/crmScope.test.ts` › keeps accounting/HR scopes closed to CRM models
Tested by: none for the master-data reads and the process rule for new ways

<a id="prv-66"></a>**PRV-66** — The fast lane passes through every turn with stored uploads (`stored_attachments`), so the
ingest binds and marks them. On an `off` turn every block of the `[attachments-info]` builder's shape is cut, not only
the last, and an earlier block takes the text after it along (fail closed); the builder writes name, type and key on
one line, so a line break in a file name cannot forge a line. An agent with no stored value exports as `upload_ingest:
off`, as its turns read it; a template with another value than `on`/`off` is rejected. The name net misses a changed
name or one glued to a letter, digit or `_`. Without Postgres the bindings and their `withheld_from_models` mark live in
memory for the process lifetime; on a later `on` turn the model readers refuse a marked upload either
way (its name and key still reach the agent).
*Source: ADR 0433.*
Tested by: `test/uploadIngestRest.test.ts` › every block of the builder’s shape is cut, not only the last · a line break in a file name cannot forge a line of the block · off travels with the template and reads back; on is the default and left out · a template with another value is rejected
Tested by: `test/agentTemplateExport.test.ts` › ADR-0433 — an agent without an upload_ingest value exports off, as its turns read it
Tested by: none for the fast-lane pass-through
