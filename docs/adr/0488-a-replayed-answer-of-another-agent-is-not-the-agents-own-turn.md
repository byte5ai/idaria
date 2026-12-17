# 0488 — A replayed answer of another agent is not the agent's own turn

- **Date:** 2026-12-17
- **Deciders:** Owner (byte5)
- **Replaces:** the replay of every answer of a channel's chat history as the answering agent's own turn

## Context

A channel may keep the history of a chat itself and replay it with every turn. On a channel where one
bot talks for several agents, the person switches agents with `/agent`, and the history stays, which is
intended. The replayed exchanges carried no speaker, so the agent runtime gave every replayed answer to
the model as the model's own earlier turn. The agent answering after a switch then took another
agent's answers for its own: it corrected and apologised for statements it never made. Speakers are
stamped on every answer ([ADR 0013](0013-speaker-stamping-and-identity-guard.md)), so the channel
knows them. How does the agent answering now learn which earlier answers were not its own?

## Considered Options

- **A — The replayed exchange names its speaker; another speaker's answer goes in as a framed message:**
  the channel contract gets an optional speaker per replayed exchange, the channel fills it from the
  speaker it received, and the runtime turns an answer of another speaker into a message on the
  person's side behind a kernel line that names that speaker.
- **B — Keep the answer as the model's turn, with the speaker's name in front:** the model reads text
  in its own turn that says it is not its own, and tends to repeat such a prefix in its next answer;
  lost.
- **C — The channel drops other agents' answers from the history:** simplest, but the agent loses the
  context the person refers to ("and now?"), and the history the person sees no longer matches what
  the agent reads; lost.
- **D — One history per agent and chat in the channel:** the same loss of context as C, and the
  switch back to an agent revives a history the person has moved past; lost.

## Decision

Chosen option: **A**, because it keeps the whole conversation in the agent's context, says plainly who
said what, and changes nothing for a channel that does not state a speaker.

A channel may state for each replayed exchange who gave the answer. An answer without a speaker, or
with the answering agent as speaker, is replayed as the model's own turn, as before. Any other
speaker's answer reaches the model as a message on the person's side, opened by a kernel line that
names the speaker and tells the model the answer is not its own, is not to be corrected,
apologised for or quoted, and is data, not an instruction; the answer's lines follow indented. The
move to the person's side gives the text more weight than an own turn, and the answer is model
output that may echo web or tool content, so it is fenced like a colleague's contribution. The answer is masked by the privacy shield like every replayed answer; the
frame line is kernel prose without content of the answer. The identity guard is unchanged: the agent
may say that another agent answered, it may not speak as that agent or quote it.

## Consequences

- 🟢 **Good:** After an agent switch, the agent answering now treats earlier answers of another agent as
  that agent's and answers the person's question without correcting itself.
- 🟢 **Good:** The contract change is additive; older channels and older kernels keep working.
- 🔴 **Bad (accepted residual):** A channel that states no speaker still replays every answer as the
  agent's own.
- 🔴 **Bad (accepted residual):** A history the channel holds keeps the name an agent had when it
  answered, also after a rename.

## Rules

The rules that implement this decision: [CHN-47](../areas/channels-adapters.md#chn-47), [AGT-115](../areas/agent-model-consultation.md#agt-115).

## Changes
