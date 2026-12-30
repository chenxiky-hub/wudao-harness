import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createListDirTool } from "../src/tools/list-dir.js";

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "ld-"));
  await mkdir(join(root, "src"));
  await mkdir(join(root, ".github"));
  await writeFile(join(root, "README.md"), "x", "utf8");
  await writeFile(join(root, "src", "a.ts"), "x", "utf8");
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

const ls = (args: Record<string, unknown> = {}) => createListDirTool({ workspaceRoot: root }).execute(args);

describe("list_dir", () => {
  it("lists entries sorted, directories with a trailing slash, including dot entries", async () => {
    const res = await ls();
    expect(res.isError).toBeFalsy();
    expect(res.content).toBe(".github/\nREADME.md\nsrc/");
  });
  it("lists a subdirectory", async () => {
    const res = await ls({ path: "src" });
    expect(res.content).toBe("a.ts");
  });
  it("truncates at limit with a note", async () => {
    const res = await ls({ limit: 2 });
    expect(res.content).toBe(".github/\nREADME.md\n… (truncated at limit=2 — raise limit to see more)");
  });
  it("reports an empty directory", async () => {
    await mkdir(join(root, "empty"));
    const res = await ls({ path: "empty" });
    expect(res.content).toBe("(empty directory)");
  });
  it("errors on a file path, a missing path, and an escaping path", async () => {
    const file = await ls({ path: "README.md" });
    expect(file.isError).toBe(true);
    expect(file.content).toBe("list_dir failed: not a directory: README.md");
    const missing = await ls({ path: "nope" });
    expect(missing.isError).toBe(true);
    expect(missing.content).toBe("list_dir failed: path not found: nope");
    const escape = await ls({ path: "../outside" });
    expect(escape.isError).toBe(true);
    expect(escape.content).toBe("list_dir failed: path escapes workspace: ../outside");
  });
  it("validates limit before resolving the path", async () => {
    const res = await ls({ path: "nope", limit: 0 });
    expect(res.isError).toBe(true);
    expect(res.content).toContain("limit must be a positive integer");
  });
  it("is read-only and concurrency-safe", () => {
    const tool = createListDirTool({ workspaceRoot: root });
    expect(tool.isReadOnly?.({})).toBe(true);
    expect(tool.isConcurrencySafe?.({})).toBe(true);
  });
});
