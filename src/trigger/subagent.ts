import Anthropic from "@anthropic-ai/sdk";
import { logger, schemaTask } from "@trigger.dev/sdk";
import { z } from "zod";
import { runTurn } from "../agent/loop.js";
import { streamingIO } from "./streams.js";
import { diffPatch, prepareWorkspace, workspacePath } from "./workspace.js";

const SubagentPayload = z.object({
  description: z.string(),
  prompt: z.string().min(1),
  repoUrl: z.string().url().optional(),
  branch: z.string().optional(),
  commit: z.string().optional(),
});

export interface SubagentOutput {
  summary: string;
  patch: string;
}

export const claudeCodeSubagent = schemaTask({
  id: "claude-code-subagent",
  schema: SubagentPayload,
  retry: { maxAttempts: 1 },
  machine: "small-2x",
  run: async ({ description, prompt, ...source }, { ctx }): Promise<SubagentOutput> => {
    const workspace = workspacePath(ctx.run.id);
    await prepareWorkspace(workspace, source);
    logger.info("Subagent started", { description, workspace });

    const io = streamingIO(async (command, reason) => {
      logger.warn("Denied risky command in subagent", { command, reason });
      return false;
    });
    const summary = await runTurn({
      client: new Anthropic(),
      workspace,
      messages: [{ role: "user", content: prompt }],
      io,
      extraInstructions: [
        "You are a subagent. Nobody can answer questions, so finish the task on your own.",
        "Your file changes go back to the parent agent as a patch. Your final message is your report to the parent.",
      ],
    });

    return { summary, patch: await diffPatch(workspace) };
  },
});
