import Anthropic from "@anthropic-ai/sdk";
import { logger, schemaTask, wait } from "@trigger.dev/sdk";
import { z } from "zod";
import type { PermissionReply } from "../agent/events.js";
import { runTurn } from "../agent/loop.js";
import { spawnAgentsTool } from "./spawnAgents.js";
import { agentEvents, EXIT_COMMAND, streamingIO, userInput } from "./streams.js";
import { diffStat, headCommit, prepareWorkspace, workspacePath } from "./workspace.js";

const SessionPayload = z.object({
  prompt: z.string().min(1),
  repoUrl: z.string().url().optional(),
  branch: z.string().optional(),
  idleTimeout: z.string().default("1h"),
  permissionTimeout: z.string().default("30m"),
});

export type SessionPayload = z.input<typeof SessionPayload>;

export const claudeCodeSession = schemaTask({
  id: "claude-code-session",
  schema: SessionPayload,
  retry: { maxAttempts: 1 },
  machine: "small-2x",
  run: async ({ prompt, repoUrl, branch, idleTimeout, permissionTimeout }, { ctx }) => {
    const client = new Anthropic();
    const workspace = workspacePath(ctx.run.id);
    await prepareWorkspace(workspace, { repoUrl, branch });
    const commit = await headCommit(workspace);
    logger.info("Workspace ready", { workspace, repoUrl, commit });

    const io = streamingIO(async (command, reason) => {
      const token = await wait.createToken({ timeout: permissionTimeout, tags: [`run:${ctx.run.id}`] });
      await agentEvents.append({ type: "permission_request", tokenId: token.id, command, reason });
      const reply = await wait.forToken<PermissionReply>(token);
      return reply.ok && reply.output.approved;
    });
    const extraTools = [spawnAgentsTool(workspace, { repoUrl, branch, commit })];

    const messages: Anthropic.Beta.BetaMessageParam[] = [{ role: "user", content: prompt }];
    let endReason = "user exit";

    while (true) {
      await runTurn({ client, workspace, messages, io, extraTools });

      const next = await userInput.wait({ timeout: idleTimeout });
      if (!next.ok) {
        endReason = `no input for ${idleTimeout}`;
        break;
      }
      if (next.output.text.trim() === EXIT_COMMAND) break;
      messages.push({ role: "user", content: next.output.text });
    }

    const stat = await diffStat(workspace);
    await agentEvents.append({ type: "session_end", reason: endReason, diffStat: stat });
    return { reason: endReason, diffStat: stat };
  },
});
