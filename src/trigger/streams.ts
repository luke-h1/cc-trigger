import { streams } from "@trigger.dev/sdk";
import type { AgentEvent, UserMessage } from "../agent/events.js";
import type { AgentIO, Emit } from "../agent/loop.js";

export const agentEvents = streams.define<AgentEvent>({ id: "agent-events" });
export const userInput = streams.input<UserMessage>({ id: "user-input" });

export const EXIT_COMMAND = "/exit";

type Outcome<T> = { ok: true; value: T } | { ok: false; error: unknown };

export function streamingIO(approve: AgentIO["approve"]): AgentIO {
  return {
    async stream<T>(fn: (emit: Emit) => Promise<T>): Promise<T> {
      let result = { ok: false, error: undefined } as Outcome<T>;
      const { waitUntilComplete } = agentEvents.writer({
        execute: async ({ write }) => {
          try {
            result = { ok: true, value: await fn(write) };
          } catch (error) {
            result = { ok: false, error };
          }
        },
      });
      await waitUntilComplete();
      if (!result.ok) throw result.error;
      return result.value;
    },
    emit: (event) => agentEvents.append(event),
    approve,
  };
}
