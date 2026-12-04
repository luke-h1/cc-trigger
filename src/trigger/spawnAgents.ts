import { z } from "zod";
import type { ExtraTool } from "../agent/loop.js";
import { claudeCodeSubagent } from "./subagent.js";
import { applyPatch, type WorkspaceSource } from "./workspace.js";

const MAX_AGENTS = 5;

const SpawnAgentsInput = z.object({
  agents: z
    .array(z.object({ description: z.string().min(1), prompt: z.string().min(1) }))
    .min(1)
    .max(MAX_AGENTS),
});

export function spawnAgentsTool(workspace: string, source: WorkspaceSource): ExtraTool {
  return {
    definition: {
      name: "spawn_agents",
      description: [
        `Run up to ${MAX_AGENTS} subagents in parallel. Each one runs on its own machine as a separate Trigger.dev run, and this call waits until all of them finish.`,
        "Use it for independent work: research in different parts of the code, or changes to different files.",
        "Each subagent starts from the original commit of the repo. It does not see your uncommitted edits.",
        "Give each subagent a complete prompt with all the context it needs. Do not give two subagents the same files to change.",
        "Their changes are applied to your workspace as patches. The result has each report and the patch status.",
      ].join(" "),
      eager_input_streaming: true,
      input_schema: {
        type: "object",
        properties: {
          agents: {
            type: "array",
            maxItems: MAX_AGENTS,
            items: {
              type: "object",
              properties: {
                description: { type: "string", description: "A 3 to 6 word label for the task" },
                prompt: { type: "string", description: "The full task for the subagent" },
              },
              required: ["description", "prompt"],
            },
          },
        },
        required: ["agents"],
      },
    },
    async run(rawInput) {
      const parsed = SpawnAgentsInput.safeParse(rawInput);
      if (!parsed.success) return { content: `Invalid input: ${parsed.error.message}`, isError: true };

      const { agents } = parsed.data;
      const batch = await claudeCodeSubagent.batchTriggerAndWait(
        agents.map((agent) => ({ payload: { ...agent, ...source } })),
      );

      const reports: string[] = [];
      for (const [i, run] of batch.runs.entries()) {
        const header = `## ${agents[i].description} (${run.id})`;
        if (!run.ok) {
          reports.push(`${header}\nFailed: ${String(run.error)}`);
          continue;
        }
        let patchStatus = "No file changes";
        if (run.output.patch) {
          try {
            await applyPatch(workspace, run.output.patch);
            patchStatus = "Patch applied";
          } catch (err) {
            patchStatus = `Patch did not apply: ${err instanceof Error ? err.message : String(err)}`;
          }
        }
        reports.push(`${header}\n${patchStatus}\n\n${run.output.summary}`);
      }

      return { content: reports.join("\n\n"), isError: batch.runs.every((run) => !run.ok) };
    },
  };
}
