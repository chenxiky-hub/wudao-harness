import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, rm, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createGlobTool } from "../src/tools/glob.js";

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "ws-"));
  await mkdir(join(root, "src"));
  await writeFile(join(root, "src", "a.ts"), "x");
  await writeFile(join(root, "src", "b.js"), "x");
  await writeFile(join(root, "README.md"), "x");
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

describe("glob", () => {
  it("matches **/*.ts", async () => {
    const res = await createGlobTool({ workspaceRoot: root }).execute({ pattern: "**/*.ts" });
    expect(res.content).toContain("src/a.ts");
    expect(res.content).not.toContain("b.js");
  });
  it("reports no matches cleanly", async () => {
    const res = await createGlobTool({ workspaceRoot: root }).execute({ pattern: "**/*.zig" });
    expect(res.content).toBe("(no matches)");
  });
  it("path anchors the pattern and still returns workspace-relative paths", async () => {
    await mkdir(join(root, "src", "nested"), { recursive: true });
    await writeFile(join(root, "src", "nested", "c.ts"), "x", "utf8");
    const res = await createGlobTool({ workspaceRoot: root }).execute({ pattern: "**/*.ts", path: "src" });
    // 共享 beforeEach 已建 src/a.ts（同样匹配锚点下的 **/*.ts）——brief 的
    // 断言只写了 c.ts 是算术遗漏；锚点相对匹配的产物是 a.ts + nested/c.ts，
    // 输出仍是工作区相对路径（src/ 前缀仍在）。
    expect(res.content).toBe("src/a.ts\nsrc/nested/c.ts");
  });
  it("rejects a file path as the anchor and non-existent paths", async () => {
    const tool = createGlobTool({ workspaceRoot: root });
    const fileRes = await tool.execute({ pattern: "**/*", path: "README.md" });
    expect(fileRes.isError).toBe(true);
    expect(fileRes.content).toContain("not a directory");
    const missing = await tool.execute({ pattern: "**/*", path: "nope" });
    expect(missing.isError).toBe(true);
  });
  it("enters a dot directory named by path", async () => {
    await mkdir(join(root, ".github"), { recursive: true });
    await writeFile(join(root, ".github", "ci.yml"), "x", "utf8");
    const res = await createGlobTool({ workspaceRoot: root }).execute({ pattern: "**/*.yml", path: ".github" });
    expect(res.content).toBe(".github/ci.yml");
  });
  it("announces truncation past 200 matches", async () => {
    await mkdir(join(root, "bulk"), { recursive: true });
    for (let i = 0; i < 205; i++) await writeFile(join(root, "bulk", `f${String(i).padStart(3, "0")}.txt`), "x", "utf8");
    const res = await createGlobTool({ workspaceRoot: root }).execute({ pattern: "**/*.txt" });
    expect(res.content).toContain("truncated at 200 matches");
    expect(res.content.split("\n").filter((l) => l.startsWith("bulk/")).length).toBe(200);
  });
  it("path '.' / './' / './src' do not widen the hidden face (dot segments name entries; '.' is navigation)", async () => {
    await mkdir(join(root, ".github"), { recursive: true });
    await writeFile(join(root, ".github", "ci.yml"), "x", "utf8");
    await writeFile(join(root, ".dotfile"), "x", "utf8");
    const tool = createGlobTool({ workspaceRoot: root });
    for (const path of [".", "./", "./src"]) {
      const res = await tool.execute({ pattern: "**/*", path });
      expect(res.isError, `path=${JSON.stringify(path)}`).not.toBe(true);
      expect(res.content, `path=${JSON.stringify(path)}`).not.toContain(".github");
      expect(res.content, `path=${JSON.stringify(path)}`).not.toContain(".dotfile");
    }
    expect((await tool.execute({ pattern: "**/*", path: "." })).content).toBe("README.md\nsrc/a.ts\nsrc/b.js");
    expect((await tool.execute({ pattern: "**/*", path: "./src" })).content).toBe("src/a.ts\nsrc/b.js");
  });
  it("a nested dot dir is entered only when named (path: '.github' skips .github/.nested; naming it reaches it)", async () => {
    await mkdir(join(root, ".github", ".nested"), { recursive: true });
    await writeFile(join(root, ".github", "ci.yml"), "x", "utf8");
    await writeFile(join(root, ".github", ".nested", "deep.yml"), "x", "utf8");
    const tool = createGlobTool({ workspaceRoot: root });
    expect((await tool.execute({ pattern: "**/*.yml", path: ".github" })).content).toBe(".github/ci.yml");
    expect((await tool.execute({ pattern: "**/*.yml", path: ".github/.nested" })).content).toBe(".github/.nested/deep.yml");
  });
  it("a .git anchor answers (no matches) — including a file path inside it and a missing path inside it", async () => {
    await mkdir(join(root, ".git"), { recursive: true });
    await writeFile(join(root, ".git", "HEAD"), "ref: refs/heads/main", "utf8");
    const tool = createGlobTool({ workspaceRoot: root });
    expect((await tool.execute({ pattern: "**/*", path: ".git" })).content).toBe("(no matches)");
    const file = await tool.execute({ pattern: "*", path: ".git/HEAD" });
    expect(file.isError).not.toBe(true);
    expect(file.content).toBe("(no matches)");
    const missing = await tool.execute({ pattern: "**/*", path: ".git/nope" });
    expect(missing.isError).not.toBe(true);
    expect(missing.content).toBe("(no matches)");
  });
  it("rejects an escaping path", async () => {
    const res = await createGlobTool({ workspaceRoot: root }).execute({ pattern: "**/*", path: "../outside" });
    expect(res.isError).toBe(true);
    expect(res.content).toContain("escapes workspace");
  });
  it("an absolute path does not widen the hidden face (the root's own dot segments are not a named entry)", async () => {
    // The workspace root's ABSOLUTE path contains ".dotws"; an absolute
    // `path` (resolve(root, "src")) carries that segment. It must not be
    // read as the caller naming src/.dotws inside the workspace.
    const ws = join(root, ".dotws");
    await mkdir(join(ws, "src", ".dotws"), { recursive: true });
    await writeFile(join(ws, "src", ".dotws", "leak.txt"), "x", "utf8");
    await writeFile(join(ws, "src", "ok.ts"), "x", "utf8");
    const tool = createGlobTool({ workspaceRoot: ws });
    const abs = await tool.execute({ pattern: "**/*", path: resolve(ws, "src") });
    expect(abs.isError).not.toBe(true);
    expect(abs.content).toBe("src/ok.ts");
    const rel = await tool.execute({ pattern: "**/*", path: "src" });
    expect(rel.content).toBe("src/ok.ts");
  });
});
