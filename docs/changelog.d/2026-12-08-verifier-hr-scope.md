### Changed — the verifier checks HR claims only for people who hold the HR scope (ADR 0424, ADR 0439)

The verifier re-reads HR records (leave, expenses, employees) only through the HR plugin's tool
`odoo_hr_execute`, which is registered with the access scope `hr.records`, and only through the
handler the tool registry hands out, so each read passes the same check as the agent's own call:
every reader of the checked turn holds the scope (administrators included), or in a run no
person's message started the run's originator does. The verifier runs after the agent turn ended;
the orchestrator keeps, per pass, whom its tool calls were for and its label state
(`takeVerificationContext`, with its turn id, agent and clock); each HR read of a pass's
verification, a correction retry included, runs under that pass's own, the rest of the
verification does not. A read marks the pass with the scope label, and a later pass of the same request (a correction retry) starts with it. The
verifier reads HR records only when the checked agent holds the HR tool itself. Without the tool,
the scope or a known pass, HR claims stay unverified; no other path reads them. A contradiction
that rests on an HR read keeps its value and detail in the verdict only: `verifier_contradictions`
stores neither the claim text nor the claimed or found value for it. Every other model is read as
before. Directory data in the knowledge graph (`hr.employee` and `hr.department` nodes: name, work
e-mail and phone, position, department; ADR 0300) is not `hr.records` and is read as before.
