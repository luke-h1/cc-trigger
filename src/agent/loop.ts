import Anthropic from "@anthropic-ai/sdk";
import type { AgentEvent } from "./events.js";
import { riskReason } from "./permissions.js";
import { executeTool, type ToolResult, toolDefinitions } from "./tools.js";

export const MODEL = "claude-opus-5-5";
const MAX_JSON_RETRIES = 2;

export function systemPrompt(workspace: string, extraInstructions: string[] = []): string {
  return [
    "You are a coding agent, like Claude Code, that runs as a Trigger.dev task.",
    `Your workspace is ${workspace}. Every tool runs in that directory.`,
    "Explore the code before you change it. Make the smallest change that fully solves the task.",
    "Run the tests or the build after a change when the project has them.",
    "Risky bash commands (rm -rf, git push, sudo and similar) need approval. If one is denied, find another way or ask the user.",
    ...extraInstructions,
    "When you finish, give a short summary of what you changed.",
  ].join("\n");
}

export type Emit = (event: AgentEvent) => void | Promise<void>;

export interface AgentIO {
  stream<T>(fn: (emit: Emit) => Promise<T>): Promise<T>;
  emit(event: AgentEvent): Promise<void>;
  approve(command: string, reason: string): Promise<boolean>;
}

export interface ExtraTool {
  definition: Anthropic.Beta.BetaTool;
  run(input: unknown): Promise<ToolResult>;
}

export interface TurnOptions {
  client: Anthropic;
  workspace: string;
  messages: Anthropic.Beta.BetaMessageParam[];
  io: AgentIO;
  extraTools?: ExtraTool[];
  extraInstructions?: string[];
}

async function callModel(
  client: Anthropic,
  params: Anthropic.Beta.MessageCreateParamsNonStreaming,
  emit: Emit,
): Promise<Anthropic.Beta.BetaMessage> {
  for (let jsonRetries = 0; ; jsonRetries++) {
    const stream = client.beta.messages.stream(params);
    stream.on("text", (delta) => emit({ type: "text", text: delta }));
    stream.on("thinking", (delta) => emit({ type: "progress", text: delta }));
    try {
      return await stream.finalMessage();
    } catch (err) {
      if (err instanceof Anthropic.APIError || jsonRetries >= MAX_JSON_RETRIES) throw err;
    }
  }
}

async function runTool(
  workspace: string,
  toolUse: Anthropic.Beta.BetaToolUseBlock,
  io: AgentIO,
  extraTools: ExtraTool[],
): Promise<ToolResult> {
  const extra = extraTools.find((tool) => tool.definition.name === toolUse.name);
  if (extra) return extra.run(toolUse.input);

  const command = toolUse.name === "bash" ? (toolUse.input as { command?: unknown }).command : undefined;
  const reason = typeof command === "string" ? riskReason(command) : undefined;
  if (typeof command === "string" && reason && !(await io.approve(command, reason))) {
    return { content: `The user denied this command (${reason}).`, isError: true };
  }
  return executeTool(workspace, toolUse.name, toolUse.input);
}

export async function runTurn({
  client,
  workspace,
  messages,
  io,
  extraTools = [],
  extraInstructions = [],
}: TurnOptions): Promise<string> {
  let inputTokens = 0;
  let outputTokens = 0;
  const tools = [...toolDefinitions, ...extraTools.map((tool) => tool.definition)];

  while (true) {
    const message = await io.stream((emit) =>
      callModel(
        client,
        {
          model: MODEL,
          max_tokens: 64000,
          betas: ["server-side-fallback-2026-07-01", "thinking-display-updates-2026-08-18"],
          fallbacks: "default",
          thinking: { type: "adaptive", display: "updates" },
          output_config: { effort: "high" },
          cache_control: { type: "ephemeral" },
          system: systemPrompt(workspace, extraInstructions),
          tools,
          messages,
        },
        emit,
      ),
    );

    const { usage } = message;
    inputTokens += usage.input_tokens + (usage.cache_read_input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0);
    outputTokens += usage.output_tokens;

    const toolUses = message.content.filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === "tool_use");

    if (message.stop_reason === "pause_turn") {
      messages.push({ role: "assistant", content: message.content });
      continue;
    }

    if (message.stop_reason === "max_tokens" && toolUses.length > 0) {
      throw new Error("Tool input was truncated at max_tokens");
    }

    messages.push({ role: "assistant", content: message.content });

    if (message.stop_reason !== "tool_use" || toolUses.length === 0) {
      await io.emit({ type: "turn_end", stopReason: message.stop_reason, inputTokens, outputTokens });
      return message.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("\n");
    }

    const results: Anthropic.Beta.BetaToolResultBlockParam[] = [];
    for (const toolUse of toolUses) {
      await io.emit({ type: "tool_call", id: toolUse.id, name: toolUse.name, input: toolUse.input });
      const result = await runTool(workspace, toolUse, io, extraTools);
      await io.emit({
        type: "tool_result",
        id: toolUse.id,
        name: toolUse.name,
        output: result.content,
        isError: result.isError,
      });
      results.push({ type: "tool_result", tool_use_id: toolUse.id, content: result.content, is_error: result.isError });
    }

    messages.push({ role: "user", content: results });
  }
}
