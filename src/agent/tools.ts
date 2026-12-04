import { exec } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import nodePath from "node:path";
import { promisify } from "node:util";
import type Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";

const execAsync = promisify(exec);

const MAX_OUTPUT_CHARS = 30_000;
const BASH_TIMEOUT_MS = 120_000;

const BashInput = z.object({ command: z.string().min(1) });
const ReadFileInput = z.object({
  path: z.string().min(1),
  offset: z.number().int().min(1).optional(),
  limit: z.number().int().min(1).optional(),
});
const WriteFileInput = z.object({ path: z.string().min(1), content: z.string() });
const EditFileInput = z.object({
  path: z.string().min(1),
  old_string: z.string().min(1),
  new_string: z.string(),
  replace_all: z.boolean().optional(),
});

export const toolDefinitions: Anthropic.Beta.BetaTool[] = [
  {
    name: "bash",
    description:
      "Run a shell command in the workspace root. Use it for git, tests, builds, ls, and search (rg is installed). The command times out after 2 minutes.",
    eager_input_streaming: true,
    input_schema: {
      type: "object",
      properties: { command: { type: "string", description: "The shell command to run" } },
      required: ["command"],
    },
  },
  {
    name: "read_file",
    description: "Read a text file. The output has 1-based line numbers. Use offset and limit for large files.",
    eager_input_streaming: true,
    input_schema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Path relative to the workspace root" },
        offset: { type: "integer", description: "First line to read (1-based)" },
        limit: { type: "integer", description: "Number of lines to read" },
      },
      required: ["path"],
    },
  },
  {
    name: "write_file",
    description: "Create or overwrite a file with the full content. Prefer edit_file for changes to an existing file.",
    eager_input_streaming: true,
    input_schema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Path relative to the workspace root" },
        content: { type: "string", description: "The full file content" },
      },
      required: ["path", "content"],
    },
  },
  {
    name: "edit_file",
    description:
      "Replace an exact string in a file. old_string must match exactly once, unless replace_all is true. Read the file first.",
    eager_input_streaming: true,
    input_schema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Path relative to the workspace root" },
        old_string: { type: "string", description: "The exact text to replace" },
        new_string: { type: "string", description: "The replacement text" },
        replace_all: { type: "boolean", description: "Replace every match" },
      },
      required: ["path", "old_string", "new_string"],
    },
  },
];

export interface ToolResult {
  content: string;
  isError: boolean;
}

export class ToolError extends Error {}

export function resolveInWorkspace(root: string, path: string): string {
  const target = nodePath.resolve(root, path);
  const relative = nodePath.relative(root, target);
  if (relative === ".." || relative.startsWith(`..${nodePath.sep}`) || nodePath.isAbsolute(relative)) {
    throw new ToolError(`Path ${path} is outside the workspace`);
  }
  return target;
}

function truncate(text: string): string {
  if (text.length <= MAX_OUTPUT_CHARS) return text;
  return `${text.slice(0, MAX_OUTPUT_CHARS)}\n... [${text.length - MAX_OUTPUT_CHARS} chars truncated]`;
}

function countMatches(haystack: string, needle: string): number {
  return haystack.split(needle).length - 1;
}

async function runBash(root: string, input: z.infer<typeof BashInput>): Promise<ToolResult> {
  try {
    const { stdout, stderr } = await execAsync(input.command, {
      cwd: root,
      timeout: BASH_TIMEOUT_MS,
      maxBuffer: 10 * 1024 * 1024,
      shell: "/bin/bash",
    });
    return { content: truncate([stdout, stderr].filter(Boolean).join("\n") || "(no output)"), isError: false };
  } catch (err) {
    const failure = err as { code?: number; killed?: boolean; stdout?: string; stderr?: string };
    const status = failure.killed ? "timed out" : `exit code ${failure.code}`;
    const output = [failure.stdout, failure.stderr].filter(Boolean).join("\n");
    return { content: truncate(`Command failed (${status})\n${output}`), isError: true };
  }
}

async function readFileTool(root: string, input: z.infer<typeof ReadFileInput>): Promise<ToolResult> {
  const lines = (await readFile(resolveInWorkspace(root, input.path), "utf8")).split("\n");
  const start = (input.offset ?? 1) - 1;
  const end = input.limit ? start + input.limit : lines.length;
  const numbered = lines.slice(start, end).map((line, i) => `${String(start + i + 1).padStart(6)}\t${line}`);
  return { content: truncate(numbered.join("\n") || "(empty file)"), isError: false };
}

async function writeFileTool(root: string, input: z.infer<typeof WriteFileInput>): Promise<ToolResult> {
  const target = resolveInWorkspace(root, input.path);
  await mkdir(nodePath.dirname(target), { recursive: true });
  await writeFile(target, input.content);
  return { content: `Wrote ${input.path}`, isError: false };
}

async function editFileTool(root: string, input: z.infer<typeof EditFileInput>): Promise<ToolResult> {
  const target = resolveInWorkspace(root, input.path);
  const original = await readFile(target, "utf8");
  const matches = countMatches(original, input.old_string);
  if (matches === 0) throw new ToolError(`old_string not found in ${input.path}`);
  if (matches > 1 && !input.replace_all) {
    throw new ToolError(`old_string matches ${matches} times in ${input.path}. Add context or set replace_all`);
  }
  const updated = input.replace_all
    ? original.split(input.old_string).join(input.new_string)
    : original.replace(input.old_string, () => input.new_string);
  await writeFile(target, updated);
  return { content: `Edited ${input.path} (${input.replace_all ? matches : 1} replacement)`, isError: false };
}

const handlers = {
  bash: { schema: BashInput, run: runBash },
  read_file: { schema: ReadFileInput, run: readFileTool },
  write_file: { schema: WriteFileInput, run: writeFileTool },
  edit_file: { schema: EditFileInput, run: editFileTool },
} as const;

type ToolName = keyof typeof handlers;

function isToolName(name: string): name is ToolName {
  return name in handlers;
}

export async function executeTool(root: string, name: string, rawInput: unknown): Promise<ToolResult> {
  if (!isToolName(name)) return { content: `Unknown tool ${name}`, isError: true };
  const handler = handlers[name];
  const parsed = handler.schema.safeParse(rawInput);
  if (!parsed.success) {
    return { content: JSON.stringify({ INVALID_JSON: JSON.stringify(rawInput) }), isError: true };
  }
  try {
    return await (handler.run as (root: string, input: unknown) => Promise<ToolResult>)(root, parsed.data);
  } catch (err) {
    return { content: err instanceof Error ? err.message : String(err), isError: true };
  }
}
