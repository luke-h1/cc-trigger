# cc-trigger

A coding agent, like Claude Code, that runs as a Trigger.dev task.

- The `claude-code-session` task clones a repo (or starts an empty git repo), then runs an agent loop on `claude-opus-5-5` with four tools: `bash`, `read_file`, `write_file` and `edit_file`.
- The task sends each token, tool call and tool result to the `agent-events` realtime stream.
- After each turn, the task waits on the `user-input` input stream. While it waits, Trigger.dev checkpoints the run, so an idle session uses no compute.
- Risky bash commands (`rm -rf`, `git push`, `sudo`, `curl | sh` and others) stop on a wait token. The CLI asks `Allow? [y/n]` and completes the token. The run is checkpointed while it waits.
- The `spawn_agents` tool starts up to 5 `claude-code-subagent` runs with `batchTriggerAndWait`. Each subagent clones the repo at the same commit on its own machine. When all subagents finish, the parent applies their changes as git patches. Subagents cannot get approval, so they deny all risky commands.
- The CLI starts the run, shows the stream, and sends your next message.

## Setup

1. Run `pnpm install`.
2. Copy `.env.example` to `.env` and set the values. `GITHUB_TOKEN` is optional. It is necessary only for private GitHub repos.
3. Set `ANTHROPIC_API_KEY` (and `GITHUB_TOKEN` if you use it) as environment variables of the project in the Trigger.dev dashboard.
4. Run `pnpm dev` (local worker) or `pnpm deploy`.

## Use

```sh
pnpm cc --repo https://github.com/owner/repo "fix the failing test in src/date.ts"
pnpm cc "write a fizzbuzz CLI in Go"
pnpm cc --attach run_abc123
```

Type `/exit` to end the session. The session also ends after 1 hour with no input. At the end, the CLI shows `git diff --stat` for the workspace. Ctrl-C cancels the run.

## Limits

- The agent does not commit or push. The workspace is deleted when the run ends.
- Subagents do not see the uncommitted edits of the parent. Two subagents that change the same file can cause a patch to fail.
- If stdin closes (for example, in a script), the CLI denies all permission requests and ends the session.
- A long session can fill the context window. There is no compaction.
