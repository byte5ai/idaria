# Turn pipeline — rules (steering a running turn)

<!-- Part 5 of the turn-pipeline spec; see turn-pipeline.md for the list of parts. -->

**Code:** `…/harness-agent-runtime/src` (`steeringBus.ts`, `agentRuntime.ts`), `kernel/src/routes/chat.ts`
**Decisions:** [ADR-0072](../adr/0072-chat-stream-events-done-is-authoritative.md) chat stream events

## Steering

<a id="trn-75"></a>**TRN-75** — `POST /chat/steer` buffers up to 8 messages of at most 4,000 characters (longer
ones cut, the ninth pushes the oldest out) for the session's newest streaming turn, drained at the top of each
iteration. Steering belongs to that turn: `POST /chat/stream` registers the turn as soon as the chat's owner check
passes, so a steer sent while the new turn starts waits for it (a request that ends before its turn runs, such as a
command or a refused upload, hands steering back to the turn that had it); an older turn of the same session that still runs
(a turn stopped in the browser keeps running) keeps only what it already buffered and neither drains nor ends the
newer turn. The steer route answers once the message is settled: 202 when the turn folded it into its
conversation, 409 when it was not applied: no turn takes steers, the turn ended before it applied the message (a
choice or MCP input card, an error or abort), the cap pushed it out, or the turn already answers for good. A fact
check correction retry takes no new steers (409) and starts with the steers the first pass applied, so the delivered
answer follows every acknowledged steer whichever pass it comes from. Before the turn answers for good (a round without tool use, or the forced last round
before its model call) it stops taking steers; a steer buffered while the model wrote that answer is applied
instead, in one more round whose answer replaces the draft (`text_retract`). A sender that leaves before the
answer withdraws a message not yet drained. A steer into a turn whose agent does not steer is answered 409 when
that turn ends. The bus is per process, as are the turns `POST /api/chat/stop` reaches (multi-instance needs sticky
sessions).
*Source: ADR 0079.*
Tested by: `test/agentRuntime/steering.test.ts` › a steer sent while the model writes its final answer is applied in another round · an older turn that ends does not drop or close the newer turn of the same session · a steer still buffered when the turn ends with an error is settled as not applied · a steer sent before the turn starts waits for it, not for the older turn of the chat · a fact check re-entry starts with the steers the first pass applied and takes no new ones · `SteeringBus` › a reservation no turn attached to hands the session back when it closes; `test/chatSessionsOwner.test.ts` › a steer under a debug scope reaches only the same account’s turn (#2291)
