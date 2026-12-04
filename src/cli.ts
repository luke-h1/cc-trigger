import { createInterface } from "node:readline/promises";
import { parseArgs, styleText } from "node:util";
import { runs, tasks, wait } from "@trigger.dev/sdk";
import type { AgentEvent, PermissionReply } from "./agent/events.js";
import type { claudeCodeSession } from "./trigger/session.js";
import { agentEvents, EXIT_COMMAND, userInput } from "./trigger/streams.js";

const PREVIEW_LINES = 6;
const MAX_STREAM_TIMEOUT_SECONDS = 600;

try {
  process.loadEnvFile();
} catch {}

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    repo: { type: "string" },
    branch: { type: "string" },
    attach: { type: "string" },
  },
});

function summarizeInput(name: string, input: unknown): string {
  const fields = (input ?? {}) as Record<string, unknown>;
  if (name === "bash") return String(fields.command);
  if (name === "spawn_agents" && Array.isArray(fields.agents)) {
    return fields.agents.map((agent: { description?: string }) => agent.description).join(", ");
  }
  return String(fields.path ?? JSON.stringify(input));
}

function preview(output: string): string {
  const lines = output.split("\n");
  const shown = lines.slice(0, PREVIEW_LINES).map((line) => `  ⎿ ${line}`);
  if (lines.length > PREVIEW_LINES) shown.push(`  ⎿ ... ${lines.length - PREVIEW_LINES} more lines`);
  return shown.join("\n");
}

function render(event: AgentEvent): void {
  switch (event.type) {
    case "text":
      process.stdout.write(event.text);
      break;
    case "progress":
      process.stdout.write(styleText("dim", event.text));
      break;
    case "tool_call":
      process.stdout.write(`\n${styleText("cyan", "⏺")} ${styleText("bold", event.name)}(${summarizeInput(event.name, event.input)})\n`);
      break;
    case "tool_result":
      console.log(styleText(event.isError ? "red" : "dim", preview(event.output)));
      break;
    case "permission_request":
      console.log(`\n${styleText("yellow", "⚠")} ${styleText("bold", event.command)}\n  ${styleText("dim", event.reason)}`);
      break;
    case "turn_end":
      console.log(styleText("dim", `\n\n[${event.inputTokens} in / ${event.outputTokens} out tokens]`));
      break;
    case "session_end":
      console.log(styleText("dim", `\nSession ended: ${event.reason}`));
      console.log(event.diffStat);
      break;
  }
}

async function startRun(): Promise<string> {
  const prompt = positionals.join(" ").trim();
  if (!prompt) {
    console.error('Usage: pnpm cc [--repo <git url>] [--branch <name>] "<prompt>"\n       pnpm cc --attach <run id>');
    process.exit(1);
  }
  const handle = await tasks.trigger<typeof claudeCodeSession>("claude-code-session", {
    prompt,
    repoUrl: values.repo,
    branch: values.branch,
  });
  console.log(styleText("dim", `Run ${handle.id}. Type ${EXIT_COMMAND} to end the session.\n`));
  return handle.id;
}

async function main(): Promise<void> {
  const runId = values.attach ?? (await startRun());
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  rl.on("SIGINT", async () => {
    await runs.cancel(runId);
    console.log(styleText("dim", "\nRun cancelled"));
    process.exit(130);
  });
  let stdinClosed = false;
  rl.on("close", () => {
    stdinClosed = true;
  });

  const ask = async (prompt: string, onClose: string): Promise<string> => {
    while (!stdinClosed) {
      try {
        const text = (await rl.question(prompt)).trim();
        if (text) return text;
      } catch {
        break;
      }
    }
    return onClose;
  };

  let seen = 0;
  while (true) {
    const events = await agentEvents.read(runId, { timeoutInSeconds: MAX_STREAM_TIMEOUT_SECONDS, startIndex: seen });
    for await (const event of events) {
      seen++;
      render(event);
      if (event.type === "session_end") return rl.close();
      if (event.type === "turn_end") {
        await userInput.send(runId, { text: await ask(styleText("green", "> "), EXIT_COMMAND) });
      }
      if (event.type === "permission_request") {
        const answer = await ask(styleText("yellow", "  Allow? [y/n] "), "n");
        await wait.completeToken<PermissionReply>(event.tokenId, { approved: /^y(es)?$/i.test(answer) });
      }
    }
    const run = await runs.retrieve(runId);
    if (run.isCompleted) {
      console.error(styleText("red", `\nRun ended with status ${run.status}${run.error ? `: ${run.error.message}` : ""}`));
      rl.close();
      process.exitCode = run.isSuccess ? 0 : 1;
      return;
    }
  }
}

await main();
