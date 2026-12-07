### Fixed — workforce plan: names, filled fields, cost bounds (#2460, ADR-0399, ADR-0400) (2026-12-07)

Follow-ups to "workforce from a prompt" (ADR-0385). The `text_names_agents` check now also
matches an existing agent by its stored display name when the plan calls it something else.
`proposals` lists every identity field a plan fills on an existing agent (`before: null`,
`fills_empty: true`, written without a tick); a role shown from the registry description
counts as an overwrite; on the instance default agent filling an empty identity field needs
the operator's confirmation like an overwrite (ADR-0400). The model step is bounded: one
running plan per operator (`409 workforce.plan_running`); the model call is aborted when the
client leaves, the operator job is cancelled or reaches its deadline, or the planner times
out; the inventory in the prompt is capped at 60 000 characters, store offers shortened
first, and a draft or inventory above the caps is `413 workforce.prompt_too_large` without a
model call. Template personas reach the model only as known sliders and a note cut to 500
characters, named as third-party data. `LlmRequest` (`@idaria/llm-provider-api`, still
`0.1.0`) gains an optional `signal` that the Anthropic, OpenAI and Responses adapters hand to
their transport and the subscription-CLI provider answers by ending its process (ADR-0399).
No migration, no new environment variable.
