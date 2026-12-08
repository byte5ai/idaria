### Fixed — conductor human steps enforce `responseSchema` (#2639) (2026-12-08)

A human step accepted `human.responseSchema`, but nothing checked a response against it.
`resolveAwait` now validates every response (JSON Schema 2020-12, `checkHumanResponse` in
`@idaria/conductor-core`) after the holder check and before it is recorded. A response that
does not match is refused with `AwaitResponseInvalidError`: nothing is stored, the await stays
open, the run does not move. The operator route `POST /awaits/:awaitId/respond` answers
`422 conductor.response_invalid` with `problems` (JSON pointer and rule, never the submitted
values); the card resolver (`conductorAwaitResolver@1`, which sends `{ approved }`) passes the
error on, so a step whose schema asks for more than `approved` can only be answered through
the route. Publish validation refuses a schema that does not compile
(`human_response_schema_invalid`); one that reaches a run anyway refuses every response.
No migration, no new environment variable, no plugin-api change.
