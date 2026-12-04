import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import nodePath from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { executeTool } from "./tools.js";

let root: string;

beforeEach(async () => {
  root = await mkdtemp(nodePath.join(tmpdir(), "cc-tools-"));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("executeTool", () => {
  it("rejects paths outside the workspace", async () => {
    const result = await executeTool(root, "write_file", { path: "../escape.txt", content: "x" });
    expect(result).toEqual({ content: "Path ../escape.txt is outside the workspace", isError: true });
  });

  it("writes then reads a file with line numbers", async () => {
    await executeTool(root, "write_file", { path: "dir/a.txt", content: "one\ntwo\nthree" });
    const result = await executeTool(root, "read_file", { path: "dir/a.txt", offset: 2, limit: 1 });
    expect(result).toEqual({ content: "     2\ttwo", isError: false });
  });

  it("edits a unique match and keeps $ patterns literal", async () => {
    await writeFile(nodePath.join(root, "a.ts"), "const x = 1;\n");
    const result = await executeTool(root, "edit_file", { path: "a.ts", old_string: "1", new_string: "'$&'" });
    expect(result.isError).toBe(false);
    expect(await readFile(nodePath.join(root, "a.ts"), "utf8")).toBe("const x = '$&';\n");
  });

  it("refuses an ambiguous edit unless replace_all is set", async () => {
    await writeFile(nodePath.join(root, "a.txt"), "a a a");
    const ambiguous = await executeTool(root, "edit_file", { path: "a.txt", old_string: "a", new_string: "b" });
    expect(ambiguous.isError).toBe(true);
    const all = await executeTool(root, "edit_file", { path: "a.txt", old_string: "a", new_string: "b", replace_all: true });
    expect(all.isError).toBe(false);
    expect(await readFile(nodePath.join(root, "a.txt"), "utf8")).toBe("b b b");
  });

  it("runs bash in the workspace and reports failures", async () => {
    const ok = await executeTool(root, "bash", { command: "pwd" });
    expect(ok.content.trim()).toBe(await import("node:fs/promises").then((fs) => fs.realpath(root)));
    const failed = await executeTool(root, "bash", { command: "echo boom >&2; exit 3" });
    expect(failed).toEqual({ content: "Command failed (exit code 3)\nboom\n", isError: true });
  });

  it("returns an error result for invalid input and unknown tools", async () => {
    expect((await executeTool(root, "bash", {})).isError).toBe(true);
    expect(await executeTool(root, "nope", {})).toEqual({ content: "Unknown tool nope", isError: true });
  });
});
