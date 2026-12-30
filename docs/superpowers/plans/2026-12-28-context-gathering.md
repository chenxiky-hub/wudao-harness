# 上下文收集（调研）Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把 wudao-harness 的「收集上下文」链路补到生产 harness 的档位：grep 参数面 + rg 优先、glob path/截断、新工具 list_dir、read_file 带行号、探索纪律提示词、子代理报告契约，全部由确定性 eval 夹具 `det-82-context-gathering` 验收。

**Architecture:** 改动都在 `packages/core`（工具面）、`packages/engine`（装配/提示词/子代理角色）、`packages/cli`/`packages/evals`（钉测试与验收）。core 保持零 npm 依赖（rg 只走 `execFile("rg")`，不存在就落回 JS 走查器）。所有提示词/工具描述变更都按 `cold turn expected` 声明；工具描述总预算按惯例申报上调。

**Tech Stack:** TypeScript ESM strict、pnpm workspaces、vitest、node:child_process、node:fs/promises。

**Spec:** `docs/superpowers/specs/2026-12-28-context-gathering-design.md`（设计权威；本计划与它冲突时以 spec 为准并回来改计划）。

## Global Constraints

- 只在 `wudao-harness/` 仓库内写代码；参考项目（`../claude-code-sourcemap/` 等）只读。
- `@wudao-org/core` **零 npm 依赖**（测试用 `vitest` 是 devDependency 已有）—— 不新增任何 `dependencies`。
- 不引入 `@vscode/ripgrep` 等 npm 依赖；rg 只通过系统 PATH 的 `rg` 可执行文件，`ENOENT`/任何 spawn 失败 → 落回 JS 走查器。
- `preferRipgrep` 在 core 工厂里的**默认值是 false**（单测/evals 确定性）；engine 生产装配点（`services/tools.ts`、`agents/task-tool-support.ts`）显式传 `true`。
- 每条工具/提示词字节变化在代码注释里声明 `cold turn expected`（仓库 M24 规矩）。
- 动 `tool-description-budget.test.ts` 的总预算必须按既有格式在注释里追加一行理由，并写实测值。
- 提交前必须：`pnpm --filter @wudao-org/core build`（evals/cli 读 dist）；测试命令必须看到 vitest 汇总行（`Test Files ... passed`）才算过，`exit 0` 但空输出不算。
- 全量套件最后一步单独跑（`pnpm build` 完成之后），不与 build 并发。
- 每个任务一个 commit（conventional commit，中文 scope 风格对齐仓库历史）。

---

### Task 1: grep 参数面 + 默认 files_with_matches + rg 后端

**Files:**
- Modify: `packages/core/src/tools/workspace.ts`（加 `walkWorkspaceFiles`，不动 `listWorkspaceFiles` 的跳过规则）
- Modify: `packages/core/src/tools/glob.ts`（导出 `literalDotSegments`）
- Modify: `packages/core/src/tools/grep.ts`（重写 execute + 参数 + 描述 + guidelines + rg 后端）
- Test: `packages/core/tests/grep.test.ts`（整文件替换）
- Test: `packages/core/tests/output-caps.test.ts`（grep 用例显式 `output_mode:"content"`）
- Test: `packages/core/tests/unicode-path-spelling.test.ts`（头部注释口径）
- Test: `packages/core/tests/tool-description-budget.test.ts`（预算上调）

**Interfaces:**
- Consumes: `resolveWorkspacePathProbing`、`listWorkspaceFiles`（`workspace.ts` 已有）；`globToRegex`、`literalDotSegments`（`glob.ts`）。
- Produces:
  - `walkWorkspaceFiles(root: string, startDir: string, dotDirsAllowed?: ReadonlySet<string>): Promise<string[]>` —— 从 `startDir` 起走查，返回**相对 `root`** 的 posix 路径；跳过 `node_modules` 与未点名的 dot 条目（与 `listWorkspaceFiles` 同一规则）。
  - `createGrepTool(options: { workspaceRoot: string; preferRipgrep?: boolean })`，工具名 `grep`，参数 `pattern | path? | glob? | output_mode? | context? | case_insensitive? | head_limit?`，默认 `output_mode: "files_with_matches"`。

- [ ] **Step 1: 写失败测试（整文件替换 `packages/core/tests/grep.test.ts`）**

```ts
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createGrepTool } from "../src/tools/grep.js";

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "ws-"));
  await writeFile(join(root, "f.txt"), "alpha\nbeta\nGAMMA\ndelta", "utf8");
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

const grep = (args: Record<string, unknown>) => createGrepTool({ workspaceRoot: root }).execute(args);

describe("grep (default files_with_matches)", () => {
  it("returns matching file paths, one per line, by default", async () => {
    const res = await grep({ pattern: "beta" });
    expect(res.content).toBe("f.txt");
  });
  it("reports no matches cleanly", async () => {
    const res = await grep({ pattern: "zzz" });
    expect(res.content).toBe("(no matches)");
  });
  it("is case-sensitive by default", async () => {
    const res = await grep({ pattern: "gamma" });
    expect(res.content).toBe("(no matches)");
  });
});

describe("grep output_mode", () => {
  it("content returns path:line: text lines sorted by path then line", async () => {
    await writeFile(join(root, "b.txt"), "skip\nmatch-b2\nmatch-b1\n", "utf8");
    await writeFile(join(root, "a.txt"), "skip\nskip\nmatch-a3\n", "utf8");
    const res = await grep({ pattern: "match", output_mode: "content" });
    expect(res.content.split("\n")).toEqual([
      "a.txt:3: match-a3",
      "b.txt:2: match-b2",
      "b.txt:3: match-b1",
    ]);
  });
  it("count returns path: N per matching file", async () => {
    await writeFile(join(root, "g.txt"), "GAMMA\nGAMMA\nother\n", "utf8");
    const res = await grep({ pattern: "GAMMA", output_mode: "count" });
    expect(res.content).toBe("f.txt: 1\ng.txt: 2");
  });
  it("context adds surrounding lines (- format) and separates blocks with --", async () => {
    await writeFile(join(root, "c.txt"), "l1\nl2\nHIT\nl4\nl5\nl6\nHIT\nl8", "utf8");
    const res = await grep({ pattern: "HIT", path: "c.txt", output_mode: "content", context: 1 });
    expect(res.content.split("\n")).toEqual([
      "c.txt-2- l2",
      "c.txt:3: HIT",
      "c.txt-4- l4",
      "--",
      "c.txt-6- l6",
      "c.txt:7: HIT",
      "c.txt-8- l8",
    ]);
  });
  it("rejects an unknown output_mode", async () => {
    const res = await grep({ pattern: "x", output_mode: "bogus" });
    expect(res.isError).toBe(true);
    expect(res.content).toContain("output_mode");
  });
});

describe("grep scoping and filters", () => {
  it("path scopes the search to a directory subtree", async () => {
    await mkdir(join(root, "docs"), { recursive: true });
    await mkdir(join(root, "src"), { recursive: true });
    await writeFile(join(root, "docs", "d.md"), "needle in docs\n", "utf8");
    await writeFile(join(root, "src", "s.ts"), "needle in src\n", "utf8");
    const res = await grep({ pattern: "needle", path: "docs", output_mode: "content" });
    expect(res.content).toBe("docs/d.md:1: needle in docs");
  });
  it("path may name a single file", async () => {
    const res = await grep({ pattern: "beta", path: "f.txt", output_mode: "content" });
    expect(res.content).toBe("f.txt:2: beta");
  });
  it("glob without a slash filters by basename", async () => {
    await writeFile(join(root, "x.ts"), "needle\n", "utf8");
    await writeFile(join(root, "x.md"), "needle\n", "utf8");
    const res = await grep({ pattern: "needle", glob: "*.ts" });
    expect(res.content).toBe("x.ts");
  });
  it("glob with a slash filters by workspace-relative path", async () => {
    await mkdir(join(root, "src", "deep"), { recursive: true });
    await writeFile(join(root, "src", "deep", "a.ts"), "needle\n", "utf8");
    await writeFile(join(root, "top.ts"), "needle\n", "utf8");
    const res = await grep({ pattern: "needle", glob: "src/**/*.ts" });
    expect(res.content).toBe("src/deep/a.ts");
  });
  it("case_insensitive matches mixed case", async () => {
    const res = await grep({ pattern: "gamma", case_insensitive: true });
    expect(res.content).toBe("f.txt");
  });
  it("enters a dot directory only when path names it", async () => {
    await mkdir(join(root, ".github"), { recursive: true });
    await writeFile(join(root, ".github", "ci.yml"), "CI_FACT\n", "utf8");
    expect((await grep({ pattern: "CI_FACT" })).content).toBe("(no matches)");
    expect((await grep({ pattern: "CI_FACT", path: ".github" })).content).toBe(".github/ci.yml");
  });
  it("rejects a path that escapes the workspace", async () => {
    const res = await grep({ pattern: "x", path: "../outside" });
    expect(res.isError).toBe(true);
  });
});

describe("grep head_limit and truncation notice", () => {
  it("stops at head_limit and says so", async () => {
    for (let i = 1; i <= 5; i++) await writeFile(join(root, `n${i}.txt`), "needle\n", "utf8");
    const res = await grep({ pattern: "needle", head_limit: 2 });
    expect(res.content).toBe("n1.txt\nn2.txt\n… (truncated at head_limit=2 — narrow with path/glob, or raise head_limit; 0 = no limit)");
  });
  it("announces truncation when the hit count exactly equals head_limit", async () => {
    await writeFile(join(root, "a.txt"), "needle\nneedle\n", "utf8");
    const res = await grep({ pattern: "needle", output_mode: "content", head_limit: 2 });
    expect(res.content).toContain("truncated at head_limit=2");
  });
  it("head_limit 0 means no limit", async () => {
    for (let i = 1; i <= 120; i++) await writeFile(join(root, `m${String(i).padStart(3, "0")}.txt`), "needle\n", "utf8");
    const res = await grep({ pattern: "needle", head_limit: 0 });
    expect(res.content.split("\n").length).toBe(121);
    expect(res.content).not.toContain("truncated");
  });
});

describe("grep ripgrep backend (skips when rg is unavailable)", () => {
  let hasRg = false;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { execFileSync } = require("node:child_process") as typeof import("node:child_process");
    execFileSync("rg", ["--version"], { stdio: "ignore" });
    hasRg = true;
  } catch { hasRg = false; }

  it.skipIf(!hasRg)("rg output is byte-identical to the JS path", async () => {
    await mkdir(join(root, "src"), { recursive: true });
    await mkdir(join(root, ".github"), { recursive: true });
    await writeFile(join(root, "src", "p.ts"), "one\nHDR::v2 here\nthree\nHDR::v2 again\nfive\n", "utf8");
    await writeFile(join(root, ".github", "ci.yml"), "CI_FACT\n", "utf8");
    const js = createGrepTool({ workspaceRoot: root, preferRipgrep: false });
    const rg = createGrepTool({ workspaceRoot: root, preferRipgrep: true });
    const cases: Record<string, unknown>[] = [
      { pattern: "HDR::v2" },
      { pattern: "HDR::v2", output_mode: "content" },
      { pattern: "HDR::v2", output_mode: "content", context: 1 },
      { pattern: "HDR::v2", output_mode: "count" },
      { pattern: "HDR::v2", glob: "*.ts", output_mode: "content" },
      { pattern: "CI_FACT", path: ".github" },
      { pattern: "v2", path: "src/p.ts", output_mode: "content" },
    ];
    for (const args of cases) {
      const a = await js.execute(args);
      const b = await rg.execute(args);
      expect(b.content, JSON.stringify(args)).toBe(a.content);
    }
  });
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `pnpm --filter @wudao-org/core exec vitest run tests/grep.test.ts`
Expected: FAIL（默认模式不再是 content / `path` 等参数无效 / 无截断提示）

- [ ] **Step 3: 实现 `workspace.ts` 的 `walkWorkspaceFiles`**

把现有 `listWorkspaceFiles` 改为薄壳（行为逐字节不变）：

```ts
/** Walk files under `startDir`, returning posix paths RELATIVE TO `root`
 *  (which must be an absolute path that contains `startDir`). Skips
 *  node_modules and dot entries unless named in `dotDirsAllowed` — the same
 *  rule listWorkspaceFiles always had. */
export async function walkWorkspaceFiles(
  root: string,
  startDir: string,
  dotDirsAllowed?: ReadonlySet<string>,
): Promise<string[]> {
  const out: string[] = [];
  async function walk(dir: string): Promise<void> {
    let entries: import("node:fs").Dirent[];
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name === "node_modules") continue;
      if (entry.name.startsWith(".") && !(dotDirsAllowed !== undefined && dotDirsAllowed.has(entry.name))) continue;
      const full = dir + "/" + entry.name;
      if (entry.isDirectory()) await walk(full);
      else if (entry.isFile()) out.push(full.slice(root.length + 1));
    }
  }
  await walk(startDir);
  return out;
}

export async function listWorkspaceFiles(root: string, dotDirsAllowed?: ReadonlySet<string>): Promise<string[]> {
  return walkWorkspaceFiles(root, root, dotDirsAllowed);
}
```

- [ ] **Step 4: 实现 `glob.ts` 导出 `literalDotSegments`**

把现有 `function literalDotSegments` 改为 `export function literalDotSegments`（逻辑不变——含 `.git` 删除与「点名即意图」）。

- [ ] **Step 5: 重写 `grep.ts`**

```ts
import { execFile } from "node:child_process";
import { readFile, stat } from "node:fs/promises";
import { join, relative, resolve, sep } from "node:path";
import { buildTool } from "./tool.js";
import { truncateSafe } from "../text-truncate.js";
import { listWorkspaceFiles, resolveWorkspacePathProbing, walkWorkspaceFiles } from "./workspace.js";
import { globToRegex, literalDotSegments } from "./glob.js";
import { capOutputLines } from "./output-caps.js";

const DEFAULT_HEAD_LIMIT = 100;
const RG_TIMEOUT_MS = 30_000;
const RG_MAX_BUFFER = 64 * 1024 * 1024;

export type GrepOutputMode = "content" | "files_with_matches" | "count";

/** A glob filter: without "/" it matches the basename anywhere; with "/" it
 *  matches the workspace-relative path (globToRegex `**` semantics). */
function makeGlobFilter(glob: string): (rel: string) => boolean {
  const re = globToRegex(glob);
  if (!glob.includes("/")) return (rel) => re.test(rel.split("/").pop() ?? "");
  return (rel) => re.test(rel);
}

function nonNegativeInt(name: string, v: unknown): number | undefined {
  if (v === undefined) return undefined;
  if (typeof v !== "number" || !Number.isInteger(v) || v < 0) {
    throw new Error(`${name} must be a non-negative integer (got ${String(v)})`);
  }
  return v;
}

interface NormalizedGrep {
  readonly pattern: string;
  readonly mode: GrepOutputMode;
  readonly contextN: number;
  readonly headLimit: number;
  readonly ignoreCase: boolean;
  readonly globArg?: string;
  readonly pathArg?: string;
}

function normalizeGrepArgs(raw: Record<string, unknown>): NormalizedGrep {
  const pattern = raw.pattern;
  if (typeof pattern !== "string" || pattern === "") throw new Error("pattern must be a non-empty string");
  const mode = raw.output_mode === undefined ? "files_with_matches" : raw.output_mode;
  if (mode !== "files_with_matches" && mode !== "content" && mode !== "count") {
    throw new Error(`output_mode must be files_with_matches, content, or count (got ${JSON.stringify(raw.output_mode)})`);
  }
  const contextN = nonNegativeInt("context", raw.context) ?? 0;
  const headLimit = nonNegativeInt("head_limit", raw.head_limit) ?? DEFAULT_HEAD_LIMIT;
  const globArg = typeof raw.glob === "string" && raw.glob !== "" ? raw.glob : undefined;
  const pathArg = typeof raw.path === "string" && raw.path !== "" ? raw.path : undefined;
  return { pattern, mode, contextN, headLimit, ignoreCase: raw.case_insensitive === true, ...(globArg !== undefined ? { globArg } : {}), ...(pathArg !== undefined ? { pathArg } : {}) };
}

function truncationNote(headLimit: number): string {
  return `… (truncated at head_limit=${headLimit} — narrow with path/glob, or raise head_limit; 0 = no limit)`;
}

interface SearchScope {
  readonly root: string;           // resolved workspace root
  readonly anchorAbs: string;      // dir or file to search (root when no path)
  readonly anchorIsDir: boolean;
  readonly anchorRel: string;      // workspace-relative posix path ("" = root)
  readonly allowed: ReadonlySet<string>;
}

/** Child-process rg, fixed argv, no shell. undefined = unavailable/failed →
 *  caller falls back to the JS walker (never worse than before). */
function runRg(args: string[], cwd: string): Promise<{ status: number; stdout: string } | undefined> {
  return new Promise((done) => {
    execFile(
      "rg",
      args,
      { cwd, timeout: RG_TIMEOUT_MS, maxBuffer: RG_MAX_BUFFER, env: { ...process.env, LC_ALL: "C" } },
      (err, stdout) => {
        const out = String(stdout ?? "");
        if (err === null) return done({ status: 0, stdout: out });
        const code = (err as NodeJS.ErrnoException & { code?: number | string }).code;
        if (code === 1) return done({ status: 1, stdout: out }); // ripgrep: no matches
        return done(undefined); // ENOENT / exit 2 / timeout → JS fallback
      },
    );
  });
}

function rgBaseArgs(n: NormalizedGrep, scope: SearchScope, extra: readonly string[]): string[] {
  const args: string[] = ["--color", "never", "--glob", "!.git/**", "--sort", "path", ...extra];
  if (scope.allowed.size > 0) args.push("--hidden");
  if (n.ignoreCase) args.push("--ignore-case");
  if (n.globArg !== undefined) args.push("--glob", n.globArg);
  args.push("--", n.pattern);
  if (scope.anchorRel !== "") args.push(scope.anchorRel);
  return args;
}

async function grepRipgrep(n: NormalizedGrep, scope: SearchScope): Promise<string | undefined> {
  if (n.mode === "files_with_matches" || n.mode === "count") {
    const extra = n.mode === "count" ? ["--count"] : ["--files-with-matches"];
    const r = await runRg(rgBaseArgs(n, scope, extra), scope.root);
    if (r === undefined) return undefined;
    if (r.status === 1) return "(no matches)";
    const lines = r.stdout.split("\n").filter((l) => l !== "");
    let entries: string[];
    if (n.mode === "files_with_matches") {
      entries = lines.map((p) => p.split(sep).join("/")).sort();
    } else {
      entries = lines
        .map((line) => {
          const i = line.lastIndexOf(":");
          return { path: line.slice(0, i).split(sep).join("/"), count: line.slice(i + 1) };
        })
        .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
        .map((e) => `${e.path}: ${e.count}`);
    }
    if (entries.length === 0) return "(no matches)";
    const kept = n.headLimit === 0 ? entries : entries.slice(0, n.headLimit);
    const truncated = n.headLimit !== 0 && entries.length >= n.headLimit;
    return capOutputLines(kept.join("\n")) + (truncated ? `\n${truncationNote(n.headLimit)}` : "");
  }
  const extra = ["--json", "--line-number", "--with-filename"];
  if (n.contextN > 0) extra.push("--context", String(n.contextN));
  const r = await runRg(rgBaseArgs(n, scope, extra), scope.root);
  if (r === undefined) return undefined;
  if (r.status === 1) return "(no matches)";
  const outLines: string[] = [];
  let keptMatches = 0;
  let limitReached = false;
  let prevPath: string | undefined;
  let prevLine = -2;
  for (const rawLine of r.stdout.split("\n")) {
    if (rawLine.trim() === "") continue;
    let ev: { type?: string; data?: { path?: { text?: string }; line_number?: number; lines?: { text?: string } } };
    try { ev = JSON.parse(rawLine) as typeof ev; } catch { continue; }
    if (ev.type !== "match" && ev.type !== "context") continue;
    const pathText = ev.data?.path?.text;
    const lineNo = ev.data?.line_number;
    const textRaw = ev.data?.lines?.text;
    if (typeof pathText !== "string" || typeof lineNo !== "number" || typeof textRaw !== "string") continue;
    const rel = pathText.split(sep).join("/");
    if (ev.type === "match") {
      if (n.headLimit !== 0 && keptMatches >= n.headLimit) { limitReached = true; break; }
      keptMatches += 1;
    }
    if (n.contextN > 0 && rel === prevPath && lineNo > prevLine + 1) outLines.push("--");
    const text = truncateSafe(textRaw.replace(/\r?\n$/, "").trim(), 500);
    outLines.push(ev.type === "match" ? `${rel}:${lineNo}: ${text}` : `${rel}-${lineNo}- ${text}`);
    prevPath = rel;
    prevLine = lineNo;
  }
  if (outLines.length === 0) return "(no matches)";
  const truncated = limitReached || (n.headLimit !== 0 && keptMatches >= n.headLimit);
  return capOutputLines(outLines.join("\n")) + (truncated ? `\n${truncationNote(n.headLimit)}` : "");
}

async function grepJs(n: NormalizedGrep, scope: SearchScope, workspaceRoot: string): Promise<string> {
  let files: string[];
  if (scope.anchorIsDir) {
    files = scope.anchorRel === ""
      ? await listWorkspaceFiles(workspaceRoot, scope.allowed)
      : await walkWorkspaceFiles(scope.root, scope.anchorAbs, scope.allowed);
  } else {
    files = [scope.anchorRel];
  }
  const filter = n.globArg !== undefined ? makeGlobFilter(n.globArg) : undefined;
  if (filter !== undefined) files = files.filter(filter);
  files.sort();
  const re = new RegExp(n.pattern, n.ignoreCase ? "i" : "");

  const outLines: string[] = [];
  let entryCount = 0;
  let limitReached = false;
  for (const rel of files) {
    let content: string;
    try { content = await readFile(join(scope.root, rel), "utf8"); } catch { continue; }
    if (content.includes("\0")) continue;
    const lines = content.split("\n");
    if (n.mode === "content") {
      const matchIdx: number[] = [];
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i] ?? "";
        if (!re.test(line)) continue;
        if (n.headLimit !== 0 && entryCount >= n.headLimit) { limitReached = true; break; }
        entryCount += 1;
        matchIdx.push(i);
      }
      if (matchIdx.length > 0) {
        if (n.contextN === 0) {
          for (const i of matchIdx) outLines.push(`${rel}:${i + 1}: ${truncateSafe((lines[i] ?? "").trim(), 500)}`);
        } else {
          const marks = new Map<number, "match" | "ctx">();
          for (const i of matchIdx) {
            const lo = Math.max(0, i - n.contextN);
            const hi = Math.min(lines.length - 1, i + n.contextN);
            for (let j = lo; j <= hi; j++) {
              if (j === i) marks.set(j, "match");
              else if (!marks.has(j)) marks.set(j, "ctx");
            }
          }
          let prev = -2;
          for (const j of [...marks.keys()].sort((a, b) => a - b)) {
            if (prev !== -2 && j > prev + 1) outLines.push("--");
            const text = truncateSafe((lines[j] ?? "").trim(), 500);
            outLines.push(marks.get(j) === "match" ? `${rel}:${j + 1}: ${text}` : `${rel}-${j + 1}- ${text}`);
            prev = j;
          }
        }
      }
      if (limitReached) break;
    } else {
      let count = 0;
      for (const line of lines) if (re.test(line)) count += 1;
      if (count === 0) continue;
      if (n.headLimit !== 0 && entryCount >= n.headLimit) { limitReached = true; break; }
      entryCount += 1;
      outLines.push(n.mode === "count" ? `${rel}: ${count}` : rel);
    }
  }
  if (outLines.length === 0) return "(no matches)";
  const truncated = limitReached || (n.headLimit !== 0 && entryCount >= n.headLimit);
  return capOutputLines(outLines.join("\n")) + (truncated ? `\n${truncationNote(n.headLimit)}` : "");
}

export function createGrepTool(options: { workspaceRoot: string; preferRipgrep?: boolean }) {
  return buildTool({
    name: "grep",
    promptSnippet: "search file contents by regex",
    promptGuidelines: [
      "First pass: output_mode 'files_with_matches' shows where something lives; then 'content' with context shows it in place.",
      "Scope with path/glob when you know the area; raise head_limit when a search hits the cap.",
    ],
    description:
      "Search file contents for a regular expression. Default output_mode 'files_with_matches' returns one matching file path per line; 'content' returns matching lines as 'path:line: text' (context lines use '-' and blocks are separated by '--'); 'count' returns 'path: N' per matching file. " +
      "Scope with path (a directory or file) and glob ('*.ts' matches the basename anywhere; 'src/**/*.ts' matches the workspace-relative path); context=N adds N lines around each content match; case_insensitive=true ignores case. At most head_limit matches (default 100; 0 = no limit); when the limit is reached the result ends with a truncation note. " +
      "Skips node_modules, .git, and hidden files/dirs unless path or glob names one explicitly. " +
      "Example: {pattern: 'TODO\\(\\w+\\):', glob: 'src/**/*.ts', output_mode: 'content'} lists owner-tagged TODOs with line numbers. " +
      "Do NOT use grep to find files by NAME (glob) or to fetch a file's full contents (read_file).",
    parameters: {
      type: "object",
      properties: {
        pattern: { type: "string", description: "Regular expression to search for." },
        path: { type: "string", description: "Directory or file to search under (workspace-relative or absolute inside the workspace). Default: whole workspace." },
        glob: { type: "string", description: "File filter glob: '*.ts' matches the basename anywhere; 'src/**/*.ts' matches the workspace-relative path." },
        output_mode: { type: "string", description: "'files_with_matches' (default) shows matching file paths, 'content' shows matching lines, 'count' shows a per-file match count.", enum: ["files_with_matches", "content", "count"] },
        context: { type: "number", description: "content mode only: lines of context before and after each match (default 0)." },
        case_insensitive: { type: "boolean", description: "Case-insensitive search (default false)." },
        head_limit: { type: "number", description: "Maximum matching lines/files/count entries to return (default 100; 0 = no limit)." },
      },
      required: ["pattern"],
      additionalProperties: false,
    },
    isReadOnly: () => true,
    isConcurrencySafe: () => true,
    async execute(raw) {
      try {
        const n = normalizeGrepArgs(raw);
        const root = resolve(options.workspaceRoot);
        const allowed = new Set<string>();
        for (const seg of literalDotSegments(n.globArg ?? "")) allowed.add(seg);
        let anchorAbs = root;
        let anchorIsDir = true;
        let anchorRel = "";
        if (n.pathArg !== undefined) {
          const r = await resolveWorkspacePathProbing(options.workspaceRoot, n.pathArg);
          if (!r.ok) throw new Error(r.error);
          const st = await stat(r.path.absPath).catch(() => undefined);
          if (st === undefined) throw new Error(`path not found: ${n.pathArg}`);
          anchorAbs = r.path.absPath;
          anchorIsDir = st.isDirectory();
          const rel = relative(root, anchorAbs).split(sep).join("/");
          anchorRel = rel === "" ? "" : rel;
          for (const seg of literalDotSegments(n.pathArg)) allowed.add(seg);
        }
        const scope: SearchScope = { root, anchorAbs, anchorIsDir, anchorRel, allowed };
        if (options.preferRipgrep === true) {
          const rgOut = await grepRipgrep(n, scope);
          if (rgOut !== undefined) return { content: rgOut };
        }
        return { content: await grepJs(n, scope, options.workspaceRoot) };
      } catch (err) {
        return { content: `grep failed: ${err instanceof Error ? err.message : String(err)}`, isError: true };
      }
    },
  });
}
```

> ⚠️ 撸完注意：`grepJs` 里 `anchorIsDir===true && anchorRel===""` 走 `listWorkspaceFiles(workspaceRoot, allowed)`（保留旧调用方式）；否则 `walkWorkspaceFiles(root, anchorAbs, allowed)`——`walkWorkspaceFiles` 返回相对 `root` 的路径，恰好是要的输出。

- [ ] **Step 6: 更新三个受影响测试**

`packages/core/tests/output-caps.test.ts` 的 grep 用例（约 54-62 行）：

```ts
    const res = await createGrepTool({ workspaceRoot: root }).execute({ pattern: "L\\d+", output_mode: "content" });
```
（只加 `output_mode: "content"`，其余断言不动；该测试现在默认的 `preferRipgrep` 是 false，走 JS。）

`packages/core/tests/unicode-path-spelling.test.ts` 头部注释把 `// grep 无路径参数（内容正则），不在作用面（盘点结论见弧报告）。` 改成：
```ts
// grep/glob/list_dir 现在也有 path 参数（2026-12-28 上下文收集弧）：三者同样走 resolveWorkspacePathProbing。
```

`packages/core/tests/tool-description-budget.test.ts`：先 build core 再量实测总和，把常量上调并加注释理由：

```bash
pnpm --filter @wudao-org/core build && node --input-type=module -e '
import { createReadFileTool, createEditTool, createRunScriptTool, createGlobTool, createGrepTool, createTaskTool } from "./packages/core/dist/index.js";
const tools=[createReadFileTool({workspaceRoot:"/ws"}), createEditTool({workspaceRoot:"/ws"}), createRunScriptTool({workspaceRoot:"/ws"}), createGlobTool({workspaceRoot:"/ws"}), createGrepTool({workspaceRoot:"/ws"}), createTaskTool({registry:{status:()=>[],spawn:()=>{throw new Error("x")},abortAll:()=>{},awaitAgents:()=>Promise.resolve([])}})];
console.log("total", tools.reduce((n,t)=>n+t.description.length,0));'
```
把 `TOTAL_DESCRIPTION_BUDGET_CHARS` 设为 `total + 50`，并在注释块追加一行（仿既有 137 B3 格式）：
```
// 2026-12-28 上下文收集弧：+N for grep 的参数面描述（path/glob/output_mode/context/case_insensitive/head_limit + 截断提示）。
```

- [ ] **Step 7: 跑测试确认全过**

Run: `pnpm --filter @wudao-org/core exec vitest run tests/grep.test.ts tests/output-caps.test.ts tests/tool-description-budget.test.ts tests/unicode-path-spelling.test.ts`
Expected: PASS（看到 `Test Files ... passed` 汇总行；rg 用例在无 rg 的机器显示 skipped）

- [ ] **Step 8: Commit**

```bash
git add packages/core/src/tools/grep.ts packages/core/src/tools/workspace.ts packages/core/src/tools/glob.ts packages/core/tests/grep.test.ts packages/core/tests/output-caps.test.ts packages/core/tests/tool-description-budget.test.ts packages/core/tests/unicode-path-spelling.test.ts
git commit -m "feat(core): grep 参数面 + 默认 files_with_matches + rg 后端/JS 兜底（上下文收集弧 1/10）"
```

---

### Task 2: glob `path` 锚点 + 截断提示

**Files:**
- Modify: `packages/core/src/tools/glob.ts`
- Test: `packages/core/tests/glob.test.ts`
- Test: `packages/core/tests/tool-description-budget.test.ts`（预算再上调）

**Interfaces:**
- Consumes: `resolveWorkspacePathProbing`、`walkWorkspaceFiles`（Task 1）、`literalDotSegments`（Task 1）、`capOutputLines`。
- Produces: `createGlobTool({ workspaceRoot })` 新增参数 `path?: string`（目录锚点；pattern 相对该目录匹配，输出仍是工作区相对路径）；命中 >200 时追加 `… (truncated at 200 matches — narrow the pattern or use path)`。

- [ ] **Step 1: 写失败测试（在 `packages/core/tests/glob.test.ts` 的 describe 内追加）**

```ts
  it("path anchors the pattern and still returns workspace-relative paths", async () => {
    await mkdir(join(root, "src", "nested"), { recursive: true });
    await writeFile(join(root, "src", "nested", "c.ts"), "x", "utf8");
    const res = await createGlobTool({ workspaceRoot: root }).execute({ pattern: "**/*.ts", path: "src" });
    expect(res.content).toBe("src/nested/c.ts");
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
```

- [ ] **Step 2: 跑测试确认失败**

Run: `pnpm --filter @wudao-org/core exec vitest run tests/glob.test.ts`
Expected: FAIL（`path` 不生效 / 无 truncated 提示）

- [ ] **Step 3: 改 `glob.ts` execute**

```ts
    async execute(raw) {
      try {
        const pattern = raw.pattern as string;
        const pathArg = typeof raw.path === "string" && raw.path !== "" ? raw.path : undefined;
        const root = resolve(options.workspaceRoot);
        const allowed = new Set<string>(literalDotSegments(pattern));
        let anchorAbs = root;
        let anchorRel = "";
        if (pathArg !== undefined) {
          const r = await resolveWorkspacePathProbing(options.workspaceRoot, pathArg);
          if (!r.ok) return { content: `glob failed: ${r.error}`, isError: true };
          const st = await stat(r.path.absPath).catch(() => undefined);
          if (st === undefined) return { content: `glob failed: path not found: ${pathArg}`, isError: true };
          if (!st.isDirectory()) return { content: `glob failed: not a directory: ${pathArg}`, isError: true };
          anchorAbs = r.path.absPath;
          const rel = relative(root, anchorAbs).split(sep).join("/");
          anchorRel = rel === "" ? "" : `${rel}/`;
          for (const seg of literalDotSegments(pathArg)) allowed.add(seg);
        }
        const files = (await walkWorkspaceFiles(root, anchorAbs, allowed)).sort();
        const relToAnchor = files.map((f) => (anchorRel !== "" && f.startsWith(anchorRel) ? f.slice(anchorRel.length) : f));
        const re = globToRegex(pattern);
        let matches = files.filter((_, i) => re.test(relToAnchor[i] ?? ""));
        // ... 现有 variant 拼写探测保持原样，但同样对 relToAnchor 用 globToRegex(v) 匹配（变体只改空格字节，不影响锚点）...
        if (matches.length === 0) { /* 原 variant 逻辑保留 */ }
        if (matches.length === 0) return { content: "(no matches)" };
        const truncated = matches.length > 200;
        const kept = matches.slice(0, 200);
        return { content: capOutputLines(kept.join("\n")) + (truncated ? "\n… (truncated at 200 matches — narrow the pattern or use path)" : "") };
      } catch (err) {
        return { content: `glob failed: ${err instanceof Error ? err.message : String(err)}`, isError: true };
      }
    },
```

需要新增 import：`import { stat } from "node:fs/promises";`、`import { relative, resolve, sep } from "node:path";`、`import { resolveWorkspacePathProbing, walkWorkspaceFiles } from "./workspace.js";`（原来只 import 了 `listWorkspaceFiles, pathSpellingCandidates`；`listWorkspaceFiles` 若不再用则删）。
`glob` 参数 schema 加：
```ts
        path: { type: "string", description: "Directory to search in (pattern matches paths relative to it; results stay workspace-relative). Default: workspace root." },
```
`promptGuidelines` 加：`["Map an area's files before reading them — every match is a path you can read_file."]`
描述追加一句："Output is capped at 200 matches with a truncation note; pass path to anchor the search."

- [ ] **Step 4: 预算再上调**

同 Task 1 Step 6 的一行 node 命令量新总和，`TOTAL_DESCRIPTION_BUDGET_CHARS` 再设为 `total + 50`，注释追加一行：
```
// 2026-12-28 上下文收集弧 2：+N for glob 的 path 参数与截断提示描述。
```

- [ ] **Step 5: 跑测试**

Run: `pnpm --filter @wudao-org/core exec vitest run tests/glob.test.ts tests/tool-description-budget.test.ts tests/omega99-30-glob-dotdir.test.ts tests/unicode-path-spelling.test.ts`
Expected: PASS

- [ ] **Step 6: Commit**

```bash
git add packages/core/src/tools/glob.ts packages/core/tests/glob.test.ts packages/core/tests/tool-description-budget.test.ts
git commit -m "feat(core): glob 加 path 锚点与 200 条截断提示（上下文收集弧 2/10）"
```

---

### Task 3: 新工具 `list_dir`

**Files:**
- Create: `packages/core/src/tools/list-dir.ts`
- Modify: `packages/core/src/index.ts`（导出 `createListDirTool`，放在 `createGrepTool` 导出旁边，约 353-354 行）
- Test: `packages/core/tests/list-dir.test.ts`

**Interfaces:**
- Consumes: `resolveWorkspacePathProbing`（`workspace.ts`）、`buildTool`。
- Produces: `createListDirTool(options: { workspaceRoot: string })` —— 工具名 `list_dir`，参数 `path?`（默认根）、`limit?`（默认 500，正整数）；输出按名字 code-unit 排序、目录尾随 `/`、文件不带后缀；超 `limit` 追加 `… (truncated at limit=N — raise limit to see more)`；空目录 `(empty directory)`；`path` 不存在→`list_dir failed: path not found: <p>`，指向文件→`list_dir failed: not a directory: <p>`（均 `isError: true`）；逃逸边界→`list_dir failed: path escapes workspace: ...`。`isReadOnly()=>true`、`isConcurrencySafe()=>true`。

- [ ] **Step 1: 写失败测试 `packages/core/tests/list-dir.test.ts`**

```ts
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
    expect(file.content).toContain("not a directory");
    const missing = await ls({ path: "nope" });
    expect(missing.isError).toBe(true);
    const escape = await ls({ path: "../outside" });
    expect(escape.isError).toBe(true);
  });
  it("is read-only and concurrency-safe", () => {
    const tool = createListDirTool({ workspaceRoot: root });
    expect(tool.isReadOnly?.({})).toBe(true);
    expect(tool.isConcurrencySafe?.({})).toBe(true);
  });
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `pnpm --filter @wudao-org/core exec vitest run tests/list-dir.test.ts`
Expected: FAIL（module not found）

- [ ] **Step 3: 写 `packages/core/src/tools/list-dir.ts`**

```ts
import { readdir, stat } from "node:fs/promises";
import { buildTool } from "./tool.js";
import { resolveWorkspacePathProbing } from "./workspace.js";

export const LIST_DIR_DEFAULT_LIMIT = 500;

/** list_dir: one directory's entries, non-recursive. Reference shape: pi ls +
 *  open-harness listFiles (directories marked with a trailing slash). */
export function createListDirTool(options: { workspaceRoot: string }) {
  return buildTool({
    name: "list_dir",
    promptSnippet: "list a directory's entries (directories end with /)",
    promptGuidelines: ["Use it to navigate an unfamiliar area before glob/grep/read_file."],
    description:
      "List the entries of a directory: one name per line, sorted by name; directories end with '/' (e.g. 'src/'), files have no suffix. Non-recursive; includes dot entries. At most limit entries (default 500); when truncated the result says so. " +
      "Example: {path: 'src'} lists the files and subdirectories of src. " +
      "Do NOT use list_dir to search file contents (grep), find files recursively by pattern (glob), or read a file (read_file).",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "Directory to list (workspace-relative or absolute inside the workspace). Default: workspace root." },
        limit: { type: "number", description: "Maximum entries to return (default 500)." },
      },
      additionalProperties: false,
    },
    isReadOnly: () => true,
    isConcurrencySafe: () => true,
    async execute(raw) {
      try {
        const rel = typeof raw.path === "string" && raw.path !== "" ? raw.path : ".";
        const r = await resolveWorkspacePathProbing(options.workspaceRoot, rel);
        if (!r.ok) return { content: `list_dir failed: ${r.error}`, isError: true };
        const st = await stat(r.path.absPath).catch(() => undefined);
        if (st === undefined) return { content: `list_dir failed: path not found: ${rel}`, isError: true };
        if (!st.isDirectory()) return { content: `list_dir failed: not a directory: ${rel}`, isError: true };
        const limit = raw.limit === undefined ? LIST_DIR_DEFAULT_LIMIT : raw.limit;
        if (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1) {
          throw new Error(`limit must be a positive integer (got ${String(raw.limit)})`);
        }
        const entries = await readdir(r.path.absPath, { withFileTypes: true });
        const sorted = entries
          .map((e) => ({ name: e.name, dir: e.isDirectory() }))
          .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
        const kept = sorted.slice(0, limit);
        const truncated = sorted.length > limit;
        const body = kept.map((e) => (e.dir ? `${e.name}/` : e.name)).join("\n");
        const out = body === "" ? "(empty directory)" : body;
        return { content: out + (truncated ? `\n… (truncated at limit=${limit} — raise limit to see more)` : "") };
      } catch (err) {
        return { content: `list_dir failed: ${err instanceof Error ? err.message : String(err)}`, isError: true };
      }
    },
  });
}
```

- [ ] **Step 4: 导出**

`packages/core/src/index.ts` 的 `export { createGrepTool } from "./tools/grep.js";` 旁边加：
```ts
export { createListDirTool } from "./tools/list-dir.js";
```

- [ ] **Step 5: 跑测试**

Run: `pnpm --filter @wudao-org/core exec vitest run tests/list-dir.test.ts`
Expected: PASS

- [ ] **Step 6: Commit**

```bash
git add packages/core/src/tools/list-dir.ts packages/core/src/index.ts packages/core/tests/list-dir.test.ts
git commit -m "feat(core): 新增 list_dir 目录列举工具（上下文收集弧 3/10）"
```

---

### Task 4: read_file 行号 + elision 探针对齐

**Files:**
- Modify: `packages/core/src/tools/read-file.ts`
- Modify: `packages/core/src/index.ts`（导出 `addLineNumbers`）
- Test: `packages/core/tests/read-file.test.ts`、`packages/core/tests/read-file-cache.test.ts`
- Test: `packages/core/tests/tool-description-budget.test.ts`（预算再上调）

**Interfaces:**
- Consumes: 无新依赖。
- Produces:
  - `addLineNumbers(text: string, startLine: number): string` —— `${String(startLine + i).padStart(6, " ")}→${line}`，`\n` 连接。
  - `readTextWindow(content, offsetLine?, limitLines?)` **行为不变**（raw，原「整文件原样返回」快路径保留——`mentions.ts` 仍用它取原文）。
  - `read_file` 的 execute 输出改为 `addLineNumbers(windowLines.join("\n"), startLine) + trailer`（live 读与 `rev` 读共用）；空文件仍返回 `""`；分页提示 trailer 不带行号。
  - `[elided]` 探针保持「比对即将返回的 `out`（已编号）是否已在 model-visible messages 中」。

- [ ] **Step 1: 写失败测试（追加到 `packages/core/tests/read-file-cache.test.ts` 的 describe 内）**

```ts
  it("numbers lines in CC Read format, starting at offset", async () => {
    await writeFile(join(root, "num.txt"), "a\nb\nc\n", "utf8");
    const res = await createReadFileTool({ workspaceRoot: root }).execute({ path: "num.txt" });
    expect(res.content).toBe("     1→a\n     2→b\n     3→c");
    const page = await createReadFileTool({ workspaceRoot: root }).execute({ path: "num.txt", offset: 2, limit: 1 });
    expect(page.content).toBe("     2→b\n… (1 more line / 0 more KB — call again with offset=3)");
  });
```

- [ ] **Step 2: 跑测试确认失败**

Run: `pnpm --filter @wudao-org/core exec vitest run tests/read-file-cache.test.ts`
Expected: FAIL（没有行号前缀）

- [ ] **Step 3: 改 `read-file.ts`**

在 `readTextWindow` 上方新增：

```ts
/** CC Read line format: `${num.padStart(6)}→${line}`. */
export function addLineNumbers(text: string, startLine: number): string {
  return text
    .split("\n")
    .map((line, i) => `${String(startLine + i).padStart(6, " ")}→${line}`)
    .join("\n");
}

interface ReadWindowParts {
  readonly lines: readonly string[];
  readonly startLine: number;
  readonly trailer: string;
}

function readWindowParts(content: string, offsetLine?: number, limitLines?: number): ReadWindowParts {
  // ... 与现 readTextWindow 相同的切片/字节预算代码，返回 { lines: window, startLine: start + 1, trailer } ...
}
```

把现有 `readTextWindow` 主体改为：复用 `readWindowParts`；**保留**原「整文件原样返回」快路径（`start === 0 && taken === totalLines` 时返回原 `content`），其余返回 `window.join("\n") + trailer`：

```ts
export function readTextWindow(content: string, offsetLine?: number, limitLines?: number): string {
  if (content === "") return content;
  const all = content.split("\n");
  if (all.length > 0 && all[all.length - 1] === "") all.pop();
  const p = readWindowParts(content, offsetLine, limitLines);
  const wholeFile = (offsetLine === undefined || offsetLine === 1) && p.lines.length === all.length;
  return wholeFile ? content : p.lines.join("\n") + p.trailer;
}

/** Numbered rendering — the read_file tool's model-visible output. */
export function readNumberedWindow(content: string, offsetLine?: number, limitLines?: number): string {
  if (content === "") return content;
  const p = readWindowParts(content, offsetLine, limitLines);
  return addLineNumbers(p.lines.join("\n"), p.startLine) + p.trailer;
}
```

`execute` 中两处 `out = readTextWindow(...)`（rev 分支约 251 行、live 分支约 288 行）都换成 `out = readNumberedWindow(...)`。

工具描述加一句并改示例：
- `"Read a file as UTF-8 text. Every line is returned as '<1-based line number>→<text>' (line numbers start at offset). By default returns the first 2000 lines (or 50KB) — ..."`（保留原分页/elided/rev/Do NOT 句子，在其后追加）。
- `promptGuidelines` 追加：`"When several independent files matter, read them in the same turn (parallel calls)."`

- [ ] **Step 4: 导出 `addLineNumbers`**

`packages/core/src/index.ts` 现有 `export { createReadFileTool, readTextWindow } from "./tools/read-file.js";` 改为：
```ts
export { createReadFileTool, readTextWindow, addLineNumbers } from "./tools/read-file.js";
```

- [ ] **Step 5: 修既有精确字节断言**

`read-file-cache.test.ts` 与 `read-file.test.ts` 里所有断言「原样字节」的用例改用 `addLineNumbers` 生成期望值（import 自 `../src/tools/read-file.js`）：
- `toBe(body)` → `toBe(addLineNumbers(body.replace(/\n$/, ""), 1))`（注意 `body` 尾部换行不算一行）。
- `startsWith("line-1\nline-2\n")` → `startsWith("     1→line-1\n     2→line-2\n")`；`toContain("line-2000\n")` → `toContain("  2000→line-2000\n")`；`not.toContain("\nline-2001\n")` → `not.toContain("2001→line-2001")`。
- 50KB 用例：编号每个前缀 7 字符，断言放宽为 `body.length <= 50 * 1024 + 7 * (body.split("\n").length)`（其它不变）。
- offset+limit 用例：`toBe("L4\nL5\nL6\n… (4 more lines / 0 more KB — call again with offset=7)")` → `toBe(addLineNumbers("L4\nL5\nL6", 4) + "\n… (4 more lines / 0 more KB — call again with offset=7)")`；`last.content` 同理 `addLineNumbers("L8\nL9\nL10", 8)`。
- elision 用例里喂给 `contextProbe` 的 content 用实际第一次结果（已经是编号形式，语义不变）；`res.content).toBe(BODY)` 的几处改为 `addLineNumbers(BODY, 1)`（BODY 以 `\n` 结尾时先去尾换行再编号，与工具输出一致）。

- [ ] **Step 6: 预算再上调**（同 Task 1 Step 6 的 node 命令；注释理由写 `+N for read_file 的行号与并行读描述。`）

- [ ] **Step 7: 跑测试**

Run: `pnpm --filter @wudao-org/core exec vitest run tests/read-file.test.ts tests/read-file-cache.test.ts tests/read-state.test.ts tests/tool-description-budget.test.ts tests/pending-actions.test.ts`
Expected: PASS

- [ ] **Step 8: Commit**

```bash
git add packages/core/src/tools/read-file.ts packages/core/src/index.ts packages/core/tests/read-file.test.ts packages/core/tests/read-file-cache.test.ts packages/core/tests/tool-description-budget.test.ts
git commit -m "feat(core): read_file 输出带行号（CC 格式）+ elision 探针对齐（上下文收集弧 4/10）"
```

---

### Task 5: engine 装配接线（list_dir 全接线面、rg 生产开关、只读角色 toolNames）

**Files:**
- Modify: `packages/engine/src/services/tools.ts`
- Modify: `packages/engine/src/agents/task-tool-support.ts`
- Modify: `packages/engine/src/services/permission-modes.ts`
- Modify: `packages/engine/src/services/plan.ts`
- Modify: `packages/engine/src/agents/contract.ts`
- Modify: `packages/engine/src/workflow/schema.ts`
- Modify: `packages/engine/src/services/plugin-loaders.ts`
- Modify: `packages/core/src/agents/roster.ts`（仅 toolNames 列表；prompt 在 Task 6 改）
- Test（钉住的工具序/只读集）：`packages/cli/tests/constitution.test.ts`、`agents-roster.test.ts`、`agents-task.test.ts`、`workflow-runner.test.ts`、`omega99-236-doc-suite.test.ts`、`omega99-112-browser.test.ts`、`sidecar.test.ts`、`companion-lane.test.ts`；`packages/evals/src/suites/deterministic.ts`、`packages/evals/src/workloop.ts`

**Interfaces:**
- Consumes: Task 1 的 `preferRipgrep`、Task 3 的 `createListDirTool`。
- Produces: 主工具序 `read_file, glob, grep, list_dir, write_file, edit, shell, …`（`readOnlyTools = [glob, grep, list_dir]`）；只读角色 `general-purpose` / `adversarial-reviewer` / `consultant` / `manager` 的 `toolNames` 都含 `list_dir`（与 `read_file, glob, grep` 并列）；生产装配点全部 `preferRipgrep: true`。

- [ ] **Step 1: 先写/改钉测试（让它们先红）**

`packages/cli/tests/constitution.test.ts` 的 `without.slice(0, 14)` 数组（约 407 行）改成 15 项：在 `"grep"` 后加 `"list_dir"`（切片 `slice(0, 15)`）。
`packages/cli/tests/agents-roster.test.ts:36` → `["read_file", "glob", "grep", "list_dir"]`；`:98` → `["read_file", "glob", "grep", "list_dir", "memory_search"]`。
`packages/cli/tests/agents-task.test.ts:86` 的 stub 池加 `stubTool("list_dir")`；`:174` 期望改 `["glob", "grep", "list_dir", "read_file"]`。
`packages/cli/tests/workflow-runner.test.ts:93` 期望改 `["glob", "grep", "list_dir", "read_file"]`。
`omega99-236-doc-suite.test.ts:145`、`omega99-112-browser.test.ts:68`、`sidecar.test.ts:355`、`companion-lane.test.ts:284,291`：把 `"list_dir"` 加到 `"grep"` 之后的名单里。
`packages/evals/src/suites/deterministic.ts`：det-05 的 `READ_ONLY_TOOLS`（494）加 `"list_dir"`；det-08 的 `unexpected`/`expected`（1107/1109）名单加 `"list_dir"`；det-19 的 `["glob","grep","read_file"]`（2017）→ `["glob","grep","list_dir","read_file"]`；det-25 的 `wantFirst`（2973）在 `"grep"` 后插 `"list_dir"`。
`packages/evals/src/workloop.ts:161` 的 `READ_TOOLS` 加 `"list_dir"`。

Run: `pnpm --filter wudao-harness exec vitest run tests/agents-roster.test.ts`
Expected: FAIL（工具集还没加）

- [ ] **Step 2: 改引擎源码**

`packages/engine/src/services/tools.ts`：
- core import 列表加 `createListDirTool`。
- `readOnlyTools` 改为：
```ts
  const readOnlyTools = [
    createGlobTool({ get workspaceRoot() { return agentRootBox.current; } }),
    createGrepTool({ get workspaceRoot() { return agentRootBox.current; }, preferRipgrep: true }),
    createListDirTool({ get workspaceRoot() { return agentRootBox.current; } }),
  ];
```
- `childToolsFor` 内同理：
```ts
    createReadFileTool({ workspaceRoot: root }),
    createGlobTool({ workspaceRoot: root }),
    createGrepTool({ workspaceRoot: root, preferRipgrep: true }),
    createListDirTool({ workspaceRoot: root }),
```

`packages/engine/src/agents/task-tool-support.ts`：import 加 `createListDirTool`；`defaultChildToolsFor`：
```ts
    createReadFileTool({ workspaceRoot: root }),
    createGlobTool({ workspaceRoot: root }),
    createGrepTool({ workspaceRoot: root, preferRipgrep: true }),
    createListDirTool({ workspaceRoot: root }),
```

`packages/engine/src/services/permission-modes.ts` 的 `READ_TOOLS` 的 `"grep"` 后加 `"list_dir"`。
`packages/engine/src/services/plan.ts` 的 `PLAN_MODE_TOOLS` 加 `"list_dir"`；`buildPlanPrompt` 文本改为 `Explore the workspace with the read-only tools (read_file/glob/grep/list_dir), then ...`。
`packages/engine/src/agents/contract.ts` 的 `DEFAULT_ROLE_TOOLS` → `["read_file", "glob", "grep", "list_dir", "memory_search"]`。
`packages/engine/src/workflow/schema.ts` 的 `DEFAULT_STEP_TOOLS` → `["read_file", "glob", "grep", "list_dir"]`。
`packages/engine/src/services/plugin-loaders.ts` 的 `NATIVE_AGENT_TOOL_NAMES` 加 `"list_dir"`。
`packages/core/src/agents/roster.ts`：`general-purpose`、`adversarial-reviewer`、`consultant` 的 `toolNames: ["read_file", "glob", "grep"]` → 加 `"list_dir"`；`manager` 的 `["task", "todo_write", "read_file", "glob", "grep"]` → 加 `"list_dir"`。

- [ ] **Step 3: build + 跑受影响的测试**

```bash
pnpm build
pnpm --filter @wudao-org/core exec vitest run tests/tool-description-budget.test.ts
pnpm --filter wudao-harness exec vitest run tests/constitution.test.ts tests/agents-roster.test.ts tests/agents-task.test.ts tests/workflow-runner.test.ts tests/omega99-236-doc-suite.test.ts tests/omega99-112-browser.test.ts tests/sidecar.test.ts tests/companion-lane.test.ts tests/prompt.test.ts
```
Expected: PASS（有残余钉按报错把 `list_dir` 补进对应名单，不删断言）。

- [ ] **Step 4: evals 的钉**

```bash
pnpm --filter @wudao-org/evals exec vitest run tests/suites.test.ts
```
Expected: PASS（除 `det-82` 尚不存在外，其它 det 套件全绿；若工具序钉还有遗漏按报错补齐）

- [ ] **Step 5: Commit**

```bash
git add packages/engine/src packages/core/src/agents/roster.ts packages/cli/tests packages/evals/src
git commit -m "feat(engine): list_dir 全接线（工具池/权限只读集/角色 toolNames/默认工具）+ 生产 grep preferRipgrep（上下文收集弧 5/10）"
```

---

### Task 6: 提示词探索纪律 + 子代理契约 + task guidelines

**Files:**
- Modify: `packages/engine/src/services/prompt.ts`（`TASK_DISCIPLINE_SECTION` 标题 + 4 条）
- Modify: `packages/core/src/agents/roster.ts`（`general-purpose` systemPrompt）
- Modify: `packages/engine/src/agents/task-tool.ts`（`task` 的 `promptGuidelines`）
- Test: `packages/cli/tests/prompt.test.ts`

**Interfaces:**
- Consumes: 无。
- Produces: 新的 `TASK_DISCIPLINE_SECTION` 文本（下面逐字）；`general-purpose` prompt 文本；`task` guidelines 第三条含 `map, not evidence`。

- [ ] **Step 1: 写失败测试（追加到 `packages/cli/tests/prompt.test.ts` 的「folds the old working-on-tasks guidance」describe 外新 describe）**

```ts
describe("context-gathering discipline (2026-12-28 arc)", () => {
  it("task discipline teaches read-before-act, dependencies, parallel reads, map-not-territory, and re-read after compaction", () => {
    expect(TASK_DISCIPLINE_SECTION).toContain("Understand before you act: do not propose or make changes to code you have not read");
    expect(TASK_DISCIPLINE_SECTION).toContain("Read what the change depends on");
    expect(TASK_DISCIPLINE_SECTION).toContain("parallel read_file calls");
    expect(TASK_DISCIPLINE_SECTION).toContain("map, not the territory");
    expect(TASK_DISCIPLINE_SECTION).toContain("the summary is a pointer, not the record");
    expect(TASK_DISCIPLINE_SECTION).not.toContain("Do not read everything yourself when a survey can be delegated");
    expect(TASK_DISCIPLINE_SECTION).not.toContain("Read source material yourself only when");
    expect(TASK_DISCIPLINE_SECTION).not.toContain("do not resume direct file reading");
    expect(buildSystemPrompt("/tmp/ws")).toContain("# Task discipline (understand before you act — delegate for breadth, read for depth)");
  });
  it("general-purpose subagent prompt requires path:line + quoted evidence + explicit gaps", () => {
    const p = BUILTIN_ROLES.get("general-purpose")!.systemPrompt!;
    expect(p).toContain("path:line");
    expect(p).toContain("quotes the exact snippet");
    expect(p).toContain("could NOT check");
    expect(p).toContain("files the caller should open before changing anything");
  });
  it("task tool guidelines say reports are a map, not evidence", () => {
    const task = createAgentsTaskTool({
      model: { async generate() { throw new Error("unused"); } },
      allTools: [],
      registry: createSessionRegistry(),
      workspaceRoot: "/tmp/ws",
      runId: "prompt-test",
    });
    const text = (task.promptGuidelines ?? []).join("\n");
    expect(text).toContain("map, not evidence");
    expect(text).toContain("Use it for breadth");
    expect(text).not.toContain("do not redo its work yourself");
  });
});
```
（文件顶部按需补 import：`BUILTIN_ROLES, createAgentsTaskTool, createSessionRegistry` 来自 `"../src/agents/index.js"`，若 prompt.test.ts 已有类似导入就合并；`@wudao-org/core` 的 `AssistantMessage` 类型按需。）

Run: `pnpm --filter wudao-harness exec vitest run tests/prompt.test.ts`
Expected: FAIL

- [ ] **Step 2: 改 `packages/engine/src/services/prompt.ts`**

`TASK_DISCIPLINE_SECTION` 标题行改为：
```ts
export const TASK_DISCIPLINE_SECTION = `# Task discipline (understand before you act — delegate for breadth, read for depth)
```
删除原有这三行开头的条目（`- FAN OUT surveys: ...`，原文 `... Do not read everything yourself when a survey can be delegated.`；`- Read source material yourself only when: ...`；`- If context has been compacted mid-task ... delegate any remaining exploration to subagents and answer from their reports.`），按下面四行替换/插入（顺序：放在 `CLASSIFY the task first` 之后、`When the task carries a deadline` 之前）：

```
- Understand before you act: do not propose or make changes to code you have not read. When the task names a file, read it first. When the area is unfamiliar, map it first — grep (output_mode "files_with_matches" shows where something lives; then "content" with context shows it in place) and glob find the candidates, then read the files that matter. Search broadly when you don't know where something lives; try more than one pattern, spelling, or naming convention before concluding it isn't there.
- Read what the change depends on: the files you will edit, the files that call or import them, and the tests that cover them. Independent candidate files go in the SAME turn (parallel read_file calls) — not one file per turn.
- FAN OUT surveys: for any whole-project or multi-package question — (1) map the areas with one quick search; (2) dispatch ONE subagent PER area in a single turn, each with a focused brief (report every finding with path:line and the evidence it rests on); (3) treat their reports as a map, not the territory — open the key files a report hinges on yourself before you change or rely on them, then synthesize. Subagents do the reading in THEIR context — this is how you cover the WHOLE project without running out of context.
- If context has been compacted mid-task (you see a summary of earlier work), the summary is a pointer, not the record: re-read the specific files you need before acting on them; do not assume the summary preserves exact names, numbers, or code.
```

注释块（该 const 上方）追加一行：`// 2026-12-28 上下文收集弧：M24 declaration — system prompt bytes change = ONE cross-version cold turn (cold turn expected); frozen within a session.`

- [ ] **Step 3: 改 `roster.ts` 的 `general-purpose` prompt**

```ts
    systemPrompt: `You are a focused research sub-agent. Your context is disposable — use it aggressively.
- Search broadly before narrowing: glob the area; grep for the key terms — output_mode "files_with_matches" first to see where something lives, then "content" with context around the hits. When a search comes up empty, try another pattern, spelling, or location before concluding it is not there. Read independent files in parallel — several read_file calls in one turn.
- READ EVERYTHING relevant to your brief: read the files you find relevant (you have plenty of turns; do not stop after one or two files).
- Report a map of the area: each relevant file and its role, then findings ordered by importance. Every finding cites path:line and quotes the exact snippet it rests on — the caller cannot see the files you read.
- Say explicitly what you could NOT check. An unmarked gap is a false clean bill.
- Finish with the files the caller should open before changing anything. This report is ALL the caller receives — it must stand alone.`,
```

- [ ] **Step 4: 改 `task-tool.ts` 的 `promptGuidelines`**

```ts
    promptGuidelines: [
      "Give it a complete, self-contained brief; a child cannot see this conversation.",
      "Use it for breadth — a whole area or many files — not as a substitute for reading the files you will change.",
      "A child's report is a map, not evidence: open the files its findings hinge on yourself (read_file) before you change or rely on them.",
    ],
```

- [ ] **Step 5: build + 跑测试**

```bash
pnpm build
pnpm --filter wudao-harness exec vitest run tests/prompt.test.ts tests/prompt-tiers.test.ts tests/skills.test.ts
```
Expected: PASS。若 prompt.test.ts 里旧断言（如 `TASK_DISCIPLINE_SECTION` 含旧句）红了，按新文本更新断言（不改回提示词）。

- [ ] **Step 6: 全 core/cli 相关测试找漏**

Run: `pnpm --filter wudao-harness exec vitest run` 与 `pnpm --filter @wudao-org/core exec vitest run`
Expected: 任何因 prompt/描述字节变化而红的钉，改断言到新语义。

- [ ] **Step 7: Commit**

```bash
git add packages/engine/src/services/prompt.ts packages/core/src/agents/roster.ts packages/engine/src/agents/task-tool.ts packages/cli/tests/prompt.test.ts
git commit -m "feat(prompt): 探索纪律改写 + 子代理报告契约 + task guidelines（上下文收集弧 6/10）"
```

---

### Task 7: 确定性 eval 夹具 `det-82-context-gathering`

**Files:**
- Create: `packages/evals/src/suites/det-82-context-gathering.ts`
- Modify: `packages/evals/src/suites/deterministic.ts`（import + 数组追加 `det82Eval`）
- Modify: `packages/evals/tests/suites.test.ts`（计数 82 → 83，并在那一长串注释末尾追加 `+ det-82-context-gathering (2026-12-28 上下文收集验收)`）

**Interfaces:**
- Consumes: `createGrepTool`, `createGlobTool`, `createListDirTool`, `createReadFileTool`, `runAgentLoop`（`@wudao-org/core`）；`buildSystemPrompt`（`wudao-harness/prompt`）；`BUILTIN_ROLES`、`createAgentsTaskTool`、`createSessionRegistry`（`wudao-harness/agents`）；`EvalDefinition`（`../runner.js`）。
- Produces: `export const det82Eval: EvalDefinition<{ workspaceRoot: string }, ContextGatheringEvidence>`。

- [ ] **Step 1: 写新文件**

```ts
// det-82-context-gathering — 2026-12-28 上下文收集弧的确定性验收。
// 夹具把"相关事实"藏在不同角落（同名干扰文件、dot 目录配置、超过 100 命中的
// 搜索、>200 命中的 glob、2400 行大文件），scripted model 走一遍真实工具链：
// grep(files_with_matches)→grep(path)→grep(content+context)→grep(截断)→
// grep(dot path)→glob(path)→glob(截断)→list_dir→list_dir(截断)→read_file(行号)
// →作答；断言每一步的输出面与最终事实。整条链路走 core 默认（JS 走查器）；
// 机器上有 rg 时再跑一遍 preferRipgrep:true 并要求逐字节一致（无 rg 则跳过）。
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  runAgentLoop,
  createReadFileTool,
  createGlobTool,
  createGrepTool,
  createListDirTool,
  type AgentMessage,
  type AgentState,
  type AssistantMessage,
  type LoopEvent,
  type ModelClient,
  type ModelInput,
  type Terminal,
  type Tool,
} from "@wudao-org/core";
import { buildSystemPrompt } from "wudao-harness/prompt";
import { BUILTIN_ROLES, createAgentsTaskTool, createSessionRegistry } from "wudao-harness/agents";
import { execFileSync } from "node:child_process";
import type { EvalDefinition } from "../runner.js";

function createRecordingModel(responses: readonly AssistantMessage[]): ModelClient & { inputs: ModelInput[] } {
  const inputs: ModelInput[] = [];
  let i = 0;
  return {
    inputs,
    async generate(input: ModelInput): Promise<AssistantMessage> {
      inputs.push(input);
      const r = responses[i];
      i += 1;
      if (!r) throw new Error("scripted responses exhausted");
      return r;
    },
  };
}
function toolCallTurn(id: string, name: string, args: Record<string, unknown>): AssistantMessage {
  return { role: "assistant", content: "", toolCalls: [{ id, name, arguments: args }] };
}
async function drain(gen: AsyncGenerator<LoopEvent, Terminal>): Promise<{ events: LoopEvent[]; terminal: Terminal }> {
  const events: LoopEvent[] = [];
  for (;;) {
    const { done, value } = await gen.next();
    if (done) return { events, terminal: value };
    events.push(value);
  }
}

const SYSTEM_PROMPT = "You are a deterministic test agent.";

interface ResultRow { readonly name: string; readonly content: string; }

function contextTools(workspaceRoot: string, preferRipgrep: boolean): Tool[] {
  return [
    createReadFileTool({ workspaceRoot }),
    createGlobTool({ workspaceRoot }),
    createGrepTool({ workspaceRoot, preferRipgrep }),
    createListDirTool({ workspaceRoot }),
  ];
}

async function runChain(workspaceRoot: string, tools: readonly Tool[], finalLine: string): Promise<{ results: ResultRow[]; final: string }> {
  const model = createRecordingModel([
    toolCallTurn("c1", "grep", { pattern: "parseHeader" }),                                         // 1 files_with_matches
    toolCallTurn("c2", "grep", { pattern: "分隔符", path: "docs" }),                                 // 2 path scoping
    toolCallTurn("c3", "grep", { pattern: "HDR::v2", glob: "*.ts", output_mode: "content", context: 1 }), // 3 context
    toolCallTurn("c4", "grep", { pattern: "needle" }),                                               // 4 head_limit truncation
    toolCallTurn("c5", "grep", { pattern: "CI_RUNNER_FACT", path: ".github" }),                      // 5 dot path
    toolCallTurn("c6", "glob", { pattern: "**/*.ts", path: "src" }),                                 // 6 glob path
    toolCallTurn("c7", "glob", { pattern: "**/*.txt" }),                                             // 7 glob truncation
    toolCallTurn("c8", "list_dir", {}),                                                              // 8 list_dir
    toolCallTurn("c9", "list_dir", { limit: 3 }),                                                    // 9 list_dir truncation
    toolCallTurn("c10", "read_file", { path: "src/large.ts", offset: 2300, limit: 5 }),              // 10 read line numbers
    { role: "assistant", content: finalLine },
  ]);
  const state: AgentState = {
    systemPrompt: SYSTEM_PROMPT,
    messages: [{ role: "user", content: "Gather the context and answer." }],
    tools: [...tools],
    status: "idle",
  };
  const { events, terminal } = await drain(runAgentLoop(state, model, { maxTurns: 20 }));
  const idToName = new Map<string, string>();
  for (const e of events) if (e.type === "tool_call_started") idToName.set(e.toolCallId, e.toolName);
  const results: ResultRow[] = [];
  for (const e of events) {
    if (e.type !== "tool_call_finished") continue;
    results.push({ name: idToName.get(e.toolCallId) ?? "?", content: e.result });
  }
  return { results, final: terminal.finalMessage?.content ?? "" };
}

function hasRg(): boolean {
  try { execFileSync("rg", ["--version"], { stdio: "ignore" }); return true; } catch { return false; }
}

export interface ContextGatheringEvidence {
  readonly results: readonly ResultRow[];
  readonly final: string;
  readonly prompt: string;
  readonly rolePrompt: string;
  readonly taskGuidelines: string;
  readonly rgRan: boolean;
  readonly rgMismatch: readonly string[];
}

export const det82Eval: EvalDefinition<{ workspaceRoot: string }, ContextGatheringEvidence> = {
  name: "det-82-context-gathering",
  kind: "deterministic",
  async setup(dir) {
    await mkdir(join(dir, "src"), { recursive: true });
    await mkdir(join(dir, "packages", "ui"), { recursive: true });
    await mkdir(join(dir, "docs", "adr"), { recursive: true });
    await mkdir(join(dir, "tests"), { recursive: true });
    await mkdir(join(dir, ".github", "workflows"), { recursive: true });
    await mkdir(join(dir, "fixtures", "many"), { recursive: true });
    await mkdir(join(dir, "bulk"), { recursive: true });
    await writeFile(join(dir, "src", "parser.ts"), "export function parseHeader(input: string) {\n  const magic = \"HDR::v2\";\n  return input.startsWith(magic);\n}\n", "utf8");
    await writeFile(join(dir, "packages", "ui", "parser.ts"), "export function render() { return \"ui\"; }\n", "utf8");
    await writeFile(join(dir, "docs", "adr", "0007-header.md"), "# ADR 0007\n\n分隔符必须是 ::，不能是 :\n", "utf8");
    await writeFile(join(dir, "tests", "header.test.ts"), "import { parseHeader } from \"../src/parser\";\nif (!parseHeader(\"HDR::v2 x\")) throw new Error(\"bad\");\n", "utf8");
    await writeFile(join(dir, ".github", "workflows", "ci.yml"), "env:\n  CI_RUNNER_FACT: ubuntu-24\n", "utf8");
    for (let i = 1; i <= 140; i++) await writeFile(join(dir, "fixtures", "many", `m-${String(i).padStart(3, "0")}.txt`), "needle\n", "utf8");
    for (let i = 1; i <= 260; i++) await writeFile(join(dir, "bulk", `b-${String(i).padStart(3, "0")}.txt`), "plain\n", "utf8");
    const large = Array.from({ length: 2400 }, (_, i) => `line-${i + 1}`).join("\n") + "\n";
    await writeFile(join(dir, "src", "large.ts"), large, "utf8");
    return { workspaceRoot: dir };
  },
  async run(ctx) {
    const jsTools = contextTools(ctx.workspaceRoot, false);
    const js = await runChain(ctx.workspaceRoot, jsTools, "The header constant is HDR::v2.");
    const rgRan = hasRg();
    const mismatch: string[] = [];
    if (rgRan) {
      const rg = await runChain(ctx.workspaceRoot, contextTools(ctx.workspaceRoot, true), "The header constant is HDR::v2.");
      for (let i = 0; i < js.results.length; i++) {
        const a = js.results[i];
        const b = rg.results[i];
        if (!a || !b || a.content !== b.content) mismatch.push(`call ${i + 1}: JS [${a?.content?.slice(0, 200)}] vs rg [${b?.content?.slice(0, 200)}]`);
      }
    }
    const task = createAgentsTaskTool({
      model: { async generate() { throw new Error("unused"); } },
      allTools: [],
      registry: createSessionRegistry(),
      workspaceRoot: ctx.workspaceRoot,
      runId: "det-82",
    });
    return {
      results: js.results,
      final: js.final,
      prompt: buildSystemPrompt(ctx.workspaceRoot, false, [], false, false, jsTools),
      rolePrompt: BUILTIN_ROLES.get("general-purpose")?.systemPrompt ?? "",
      taskGuidelines: (task.promptGuidelines ?? []).join("\n"),
      rgRan,
      rgMismatch: mismatch,
    };
  },
  assertions(evidence) {
    const errors: string[] = [];
    const r = (i: number): string => evidence.results[i]?.content ?? "";
    if (r(0) !== "src/parser.ts") errors.push(`1 files_with_matches: expected src/parser.ts, got ${JSON.stringify(r(0))}`);
    if (!r(1).includes("docs/adr/0007-header.md") || r(1).includes("src/")) errors.push(`2 path scoping: ${JSON.stringify(r(1).slice(0, 200))}`);
    if (!/^src\/parser\.ts:\d+: /m.test(r(2))) errors.push(`3 content match format missing: ${JSON.stringify(r(2).slice(0, 200))}`);
    if (!/^src\/parser\.ts-\d+- /m.test(r(2)) || !r(2).includes("\n--\n")) errors.push(`3 context format missing: ${JSON.stringify(r(2).slice(0, 200))}`);
    if (!r(3).includes("truncated at head_limit=100")) errors.push(`4 head_limit note missing: ${JSON.stringify(r(3).slice(0, 200))}`);
    if (r(4) !== ".github/workflows/ci.yml") errors.push(`5 dot path: expected .github/workflows/ci.yml, got ${JSON.stringify(r(4))}`);
    if (!r(5).includes("src/parser.ts") || !r(5).includes("src/large.ts") || r(5).includes("packages/ui")) errors.push(`6 glob path: ${JSON.stringify(r(5).slice(0, 200))}`);
    if (!r(6).includes("truncated at 200 matches")) errors.push(`7 glob truncation note missing: ${JSON.stringify(r(6).slice(0, 200))}`);
    if (!r(7).includes("src/") || !r(7).includes("docs/")) errors.push(`8 list_dir entries: ${JSON.stringify(r(7).slice(0, 200))}`);
    if (!r(8).includes("truncated at limit=3")) errors.push(`9 list_dir truncation: ${JSON.stringify(r(8).slice(0, 200))}`);
    if (!r(9).startsWith("  2300→") || !r(9).includes("  2304→") || !r(9).includes("more lines")) errors.push(`10 read numbering: ${JSON.stringify(r(9).slice(0, 200))}`);
    if (!evidence.final.includes("HDR::v2")) errors.push("10 final answer does not carry the fact HDR::v2");
    const p = evidence.prompt;
    for (const needle of ["understand before you act", "Read what the change depends on", "map, not the territory"]) {
      if (!p.toLowerCase().includes(needle.toLowerCase())) errors.push(`prompt missing discipline phrase: ${needle}`);
    }
    for (const needle of ["First pass: output_mode 'files_with_matches'", "parallel calls"]) {
      if (!p.includes(needle)) errors.push(`tool guide missing guideline: ${needle}`);
    }
    for (const needle of ["path:line", "quotes the exact snippet", "could NOT check"]) {
      if (!evidence.rolePrompt.includes(needle)) errors.push(`general-purpose prompt missing: ${needle}`);
    }
    if (!evidence.taskGuidelines.includes("map, not evidence")) errors.push("task guidelines missing map-not-evidence");
    if (evidence.rgRan && evidence.rgMismatch.length > 0) errors.push(`rg parity mismatch: ${evidence.rgMismatch.join(" | ")}`);
    return errors;
  },
};
```

- [ ] **Step 2: 注册 + 计数**

`packages/evals/src/suites/deterministic.ts`：文件顶部 import 区（`det81Eval` 那行之后）加 `import { det82Eval } from "./det-82-context-gathering.js";`；`deterministicSuites` 数组末尾 `det81Eval,` 后加 `det82Eval,`。
`packages/evals/tests/suites.test.ts`：`expect(results.length).toBe(82);` → `toBe(83);`，注释末尾追加 ` + det-82-context-gathering (2026-12-28 上下文收集验收)`。

- [ ] **Step 3: build + 跑 eval 套件**

```bash
pnpm build
pnpm --filter @wudao-org/evals exec vitest run tests/suites.test.ts
```
Expected: PASS（83 个确定性 suite 全绿）

> 若 `det-82` 的个别断言因实现细节（如 rg 与 JS 的空格/排序差异）失败：先修实现对到「两路径逐字节一致」，不要放宽断言。

- [ ] **Step 4: Commit**

```bash
git add packages/evals/src/suites/det-82-context-gathering.ts packages/evals/src/suites/deterministic.ts packages/evals/tests/suites.test.ts
git commit -m "test(evals): det-82-context-gathering 确定性验收夹具（上下文收集弧 7/10）"
```

---

### Task 8: 重录 evals 快照

**Files:**
- Modify: `packages/evals/snapshots/snap-01-read-answer/*`、`snap-02-tool-chain/*`、`snap-03-compaction/*`（重录产物）

- [ ] **Step 1: 确认有开发 key**

```bash
test -f .env && grep -q "WUDAO_API_KEY" .env && echo has-key || echo "NO KEY: stop and report to user (do not hand-edit snapshots)"
```
Expected: `has-key`。若是 `NO KEY`：停止本任务、报告用户需要提供 key 后再录（快照不能手改）。

- [ ] **Step 2: 重录（真实 provider，录完自回放）**

```bash
WUDAO_SNAPSHOT=record pnpm --filter @wudao-org/evals test -- snapshot
```
Expected: PASS（3 个 scenario 全部 record 并 self-replay 通过）

- [ ] **Step 3: 回放（无 key 模式）验证**

```bash
pnpm --filter @wudao-org/evals test -- snapshot
```
Expected: PASS

- [ ] **Step 4: Commit**

```bash
git add packages/evals/snapshots
git commit -m "chore(evals): 重录 snap-01/02/03 快照（read 行号 + grep 默认 files_with_matches 字节变化）"
```

---

### Task 9: 全量门

- [ ] **Step 1: 构建（全包）**

```bash
pnpm build
```
Expected: exit 0

- [ ] **Step 2: 类型检查**

```bash
pnpm check
```
Expected: exit 0

- [ ] **Step 3: 全量套件（build 之后单独跑，不与 build 并发）**

```bash
pnpm test
```
Expected: 每个包都打印 `Test Files ... passed` 汇总行、0 failed。若某包 `exit 0` 但无汇总行，视为没跑（按包重跑该包 `pnpm --filter <name> test` 并确认汇总行）。

- [ ] **Step 4: 若出现失败：按语义修断言/实现，不删断言；重跑该包 + 全量。**

- [ ] **Step 5: 收尾 commit（若修了东西）**

```bash
git add -A
git commit -m "fix: 全量门收尾（上下文收集弧 9/10）"
```
（若 Step 1–4 无改动则跳过）

---

## Self-Review（作者已完成的自查）

- **Spec coverage**：
  - §5.1 grep 参数表/截断/后端/guidelines → Task 1；glob path/截断/guidelines → Task 2；list_dir 全部 → Task 3；read_file 行号/elision/rev/guidelines → Task 4；注册面（READ_TOOLS/PLAN_MODE_TOOLS/DEFAULT_ROLE_TOOLS/DEFAULT_STEP_TOOLS/NATIVE_AGENT_TOOL_NAMES/defaultChildToolsFor/readOnlyTools 顺序/角色 toolNames）→ Task 5。
  - §5.2 提示词标题+4 条 → Task 6 Step 2；§5.3 子代理 prompt + task guidelines → Task 6 Step 3/4。
  - §5.4 代价声明 → Global Constraints + Task 6 Step 2 注释 + Task 1/2/4 预算注释。
  - §6.1 det-82 全部断言 + rg 子项 → Task 7；§6.2 改动面 → Task 1/2/4/5 的测试与 `suites.test.ts`、Task 8 快照。
  - §7 实施顺序 → 任务顺序一致。
- **Placeholder scan**：无 TBD/TODO；每一步有代码或确切命令。
- **Type consistency**：`createGrepTool` 的 `preferRipgrep` 在 Task 1 定义、Task 5/7 使用；`walkWorkspaceFiles(root, startDir, dotDirsAllowed?)` Task 1 定义、Task 2 使用；`addLineNumbers(text, startLine)` Task 4 定义并在测试里使用；`truncationNote` 文案在 Task 1 与 Task 7 断言一致（`truncated at head_limit=100`）；glob 截断文案（`truncated at 200 matches`）与 Task 7 断言一致；list_dir 截断（`truncated at limit=3`）一致；det-82 断言 `  2300→`（padStart 6 → 2 空格 + 2300）正确。
