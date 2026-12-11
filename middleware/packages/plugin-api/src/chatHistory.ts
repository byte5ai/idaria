/**
 * A single user/assistant exchange. Channels emit these as chat
 * history; the agent-runtime-extras topic-detector reads them; the kernel-
 * side ChatHistoryStore stores them. The shape is the cross-package
 * contract — keep it stable.
 */
export interface ChatHistoryTurn {
  userMessage: string;
  assistantAnswer: string;
  /** Unix millis of the user message. Used for TTL + debug logs. */
  at: number;
}
