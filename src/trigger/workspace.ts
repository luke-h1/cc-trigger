import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import nodePath from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export interface WorkspaceSource {
  repoUrl?: string;
  branch?: string;
  commit?: string;
}

export function workspacePath(runId: string): string {
  return nodePath.join(tmpdir(), `cc-${runId}`);
}

function git(dir: string, args: string[]) {
  return execFileAsync("git", args, { cwd: dir, maxBuffer: 50 * 1024 * 1024 });
}

function withToken(repoUrl: string): string {
  const token = process.env.GITHUB_TOKEN;
  const url = new URL(repoUrl);
  if (!token || url.hostname !== "github.com") return repoUrl;
  url.username = "x-access-token";
  url.password = token;
  return url.toString();
}

export async function prepareWorkspace(dir: string, { repoUrl, branch, commit }: WorkspaceSource): Promise<void> {
  if (existsSync(dir)) return;
  if (!repoUrl) {
    await mkdir(dir, { recursive: true });
    await git(dir, ["init", "--quiet"]);
    return;
  }
  const branchArgs = branch ? ["--branch", branch] : [];
  await execFileAsync("git", ["clone", "--quiet", "--depth", "50", ...branchArgs, withToken(repoUrl), dir]);
  if (commit) await git(dir, ["checkout", "--quiet", commit]);
}

export async function headCommit(dir: string): Promise<string | undefined> {
  try {
    return (await git(dir, ["rev-parse", "HEAD"])).stdout.trim();
  } catch {
    return undefined;
  }
}

async function stageIntent(dir: string): Promise<void> {
  await git(dir, ["add", "--intent-to-add", "--all"]);
}

export async function diffStat(dir: string): Promise<string> {
  await stageIntent(dir);
  return (await git(dir, ["diff", "--stat"])).stdout.trim() || "No changes";
}

export async function diffPatch(dir: string): Promise<string> {
  await stageIntent(dir);
  return (await git(dir, ["diff", "--binary"])).stdout;
}

export async function applyPatch(dir: string, patch: string): Promise<void> {
  const file = nodePath.join(tmpdir(), `cc-patch-${process.pid}-${Date.now()}.diff`);
  await writeFile(file, patch);
  try {
    await git(dir, ["apply", "--whitespace=nowarn", file]);
  } finally {
    await rm(file, { force: true });
  }
}
