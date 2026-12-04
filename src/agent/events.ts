export type AgentEvent =
  | { type: "text"; text: string }
  | { type: "progress"; text: string }
  | { type: "tool_call"; id: string; name: string; input: unknown }
  | { type: "tool_result"; id: string; name: string; output: string; isError: boolean }
  | { type: "permission_request"; tokenId: string; command: string; reason: string }
  | { type: "turn_end"; stopReason: string | null; inputTokens: number; outputTokens: number }
  | { type: "session_end"; reason: string; diffStat: string };

export interface UserMessage {
  text: string;
}

export interface PermissionReply {
  approved: boolean;
}
