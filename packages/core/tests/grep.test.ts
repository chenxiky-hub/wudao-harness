import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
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
    // f.txt carries no "needle" — exactly the 120 m-files match (brief's 121
    // was an arithmetic slip; fix-round-1 ruling: the test follows the files).
    expect(res.content.split("\n").length).toBe(120);
    expect(res.content).not.toContain("truncated");
  });
});

/** Whether a real ripgrep is on PATH (the shim dispatch a `rg` symlink may
 *  provide counts too). All rg-parity cases are skipped without it. */
const hasRg = (() => {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { execFileSync } = require("node:child_process") as typeof import("node:child_process");
    execFileSync("rg", ["--version"], { stdio: "ignore" });
    return true;
  } catch { return false; }
})();

describe("grep edge cases (JS path; fix round 1)", () => {
  it("M3: a non-string or empty path/glob is a hard error, never a silently widened search", async () => {
    for (const bad of [123, null, "", ["src"]]) {
      const p = await grep({ pattern: "beta", path: bad });
      expect(p.isError, `path=${JSON.stringify(bad)}`).toBe(true);
      expect(p.content, `path=${JSON.stringify(bad)}`).toContain("path must be a non-empty string");
      const g = await grep({ pattern: "beta", glob: bad });
      expect(g.isError, `glob=${JSON.stringify(bad)}`).toBe(true);
      expect(g.content, `glob=${JSON.stringify(bad)}`).toContain("glob must be a non-empty string");
    }
  });
  it('path "." / "./" / "./src" do not widen the hidden face (dot segments name entries, "." is navigation)', async () => {
    await mkdir(join(root, ".github"), { recursive: true });
    await mkdir(join(root, "src"), { recursive: true });
    await writeFile(join(root, ".github", "ci.yml"), "CI_FACT\n", "utf8");
    await writeFile(join(root, "src", "s.ts"), "needle in src\n", "utf8");
    await writeFile(join(root, ".dotfile"), "needle dot\n", "utf8");
    for (const path of [".", "./", "./src", ""]) {
      const args: Record<string, unknown> = { pattern: "needle" };
      if (path !== "") args.path = path;
      const res = await grep(args);
      expect(res.content, `path=${JSON.stringify(path)}`).not.toContain(".dotfile");
      expect(res.content, `path=${JSON.stringify(path)}`).not.toContain(".github");
      expect(res.content, `path=${JSON.stringify(path)}`).toContain("src/s.ts");
    }
  });
  it("a nested dot dir is entered only when named (path: '.github' skips .github/.nested; naming it reaches it)", async () => {
    await mkdir(join(root, ".github", ".nested"), { recursive: true });
    await writeFile(join(root, ".github", "ci.yml"), "CI_FACT\n", "utf8");
    await writeFile(join(root, ".github", ".nested", "deep.yml"), "CI_FACT\n", "utf8");
    // The named dot dir's OWN contents are reachable (.github/ci.yml);

    // a dot dir nested below it is a separate entry and needs its own name
    // (the walker's rule — rg must match it, not widen the face).
    expect((await grep({ pattern: "CI_FACT", path: ".github" })).content).toBe(".github/ci.yml");
    expect((await grep({ pattern: "CI_FACT", path: ".github/.nested" })).content).toBe(".github/.nested/deep.yml");
    expect((await grep({ pattern: "CI_FACT" })).content).toBe("(no matches)");
  });
  it("node_modules is skipped by default and reachable when path names it", async () => {
    await mkdir(join(root, "node_modules", "pkg"), { recursive: true });
    await writeFile(join(root, "node_modules", "pkg", "index.ts"), "needle nm\n", "utf8");
    await writeFile(join(root, "top.ts"), "needle top\n", "utf8");
    expect((await grep({ pattern: "needle" })).content).toBe("top.ts");
    expect((await grep({ pattern: "needle", path: "node_modules/pkg" })).content).toBe("node_modules/pkg/index.ts");
  });
  it("single-file count prints the path (both engines agree)", async () => {
    await mkdir(join(root, "src"), { recursive: true });
    await writeFile(join(root, "src", "p.ts"), "v2\nv2\nother\n", "utf8");
    expect((await grep({ pattern: "v2", path: "src/p.ts", output_mode: "count" })).content).toBe("src/p.ts: 2");
  });
  it("content truncation shows no context of the dropped match", async () => {
    // The JS path emits context only around KEPT matches; two matches 8 lines
    // apart with context 1 and head_limit 2 must end at the first match's
    // trailing context line (never the dropped match or its leading context).
    const body = ["l1", "l2", "l3", "l4", "l5", "l6", "l7", "l8", "l9", "l10", "l11", "HIT m", "l13", "l14", "l15", "l16", "l17", "l18", "l19", "HIT n", "l21"];
    await writeFile(join(root, "sparse.txt"), body.join("\n"), "utf8");
    const res = await grep({ pattern: "HIT", path: "sparse.txt", output_mode: "content", context: 1, head_limit: 1 });
    expect(res.content.split("\n")).toEqual([
      "sparse.txt-11- l11",
      "sparse.txt:12: HIT m",
      "sparse.txt-13- l13",
      "… (truncated at head_limit=1 — narrow with path/glob, or raise head_limit; 0 = no limit)",
    ]);
    expect(res.content).not.toContain("l19");
    expect(res.content).not.toContain("HIT n");
  });
  it("path '.git' is refused (no matches), even naming a file inside it", async () => {
    await mkdir(join(root, ".git"), { recursive: true });
    await writeFile(join(root, ".git", "HEAD"), "needle git\n", "utf8");
    expect((await grep({ pattern: "needle", path: ".git" })).content).toBe("(no matches)");
    expect((await grep({ pattern: "git", path: ".git/HEAD" })).content).toBe("(no matches)");
    // M1: the .git guard runs BEFORE stat — a missing entry inside .git must
    // answer "(no matches)", never "path not found" (no existence leak).
    expect((await grep({ pattern: "x", path: ".git/nope" })).content).toBe("(no matches)");
  });
  it("an absolute path does not widen the hidden face (the root's own dot segments are not a named entry)", async () => {
    // The workspace root's ABSOLUTE path contains ".dotws"; an absolute
    // `path` (resolve(ws, "src")) carries that segment. It must not be
    // read as the caller naming src/.dotws inside the workspace.
    const ws = join(root, ".dotws");
    await mkdir(join(ws, "src", ".dotws"), { recursive: true });
    await writeFile(join(ws, "src", ".dotws", "leak.txt"), "needle leak\n", "utf8");
    await writeFile(join(ws, "src", "ok.ts"), "needle ok\n", "utf8");
    const tool = createGrepTool({ workspaceRoot: ws });
    const abs = await tool.execute({ pattern: "needle", path: resolve(ws, "src") });
    expect(abs.content).toBe("src/ok.ts");
    const rel = await tool.execute({ pattern: "needle", path: "src" });
    expect(rel.content).toBe("src/ok.ts");
  });
  it("glob is applied to a single-file path too (a mismatch is no matches)", async () => {
    await mkdir(join(root, "src"), { recursive: true });
    await writeFile(join(root, "src", "a.ts"), "needle a\n", "utf8");
    expect((await grep({ pattern: "needle", path: "src/a.ts", glob: "*.md" })).content).toBe("(no matches)");
    expect((await grep({ pattern: "needle", path: "src/a.ts", glob: "*.ts" })).content).toBe("src/a.ts");
  });
  it("binary (NUL-containing) files never match, named or walked", async () => {
    await writeFile(join(root, "b.bin"), "needle\0bin\n", "utf8");
    await writeFile(join(root, "top.ts"), "needle top\n", "utf8");
    expect((await grep({ pattern: "needle" })).content).toBe("top.ts");
    expect((await grep({ pattern: "needle", path: "b.bin" })).content).toBe("(no matches)");
    expect((await grep({ pattern: "needle", path: "b.bin", output_mode: "count" })).content).toBe("(no matches)");
  });
  it("a trailing newline does not invent a final empty line", async () => {
    await writeFile(join(root, "dollar.txt"), "a\n\nb\n", "utf8");
    await writeFile(join(root, "empty.txt"), "", "utf8");
    const res = await grep({ pattern: "^$", output_mode: "content" });
    expect(res.content).toBe("dollar.txt:2: ");
  });
});

describe("grep ripgrep backend (skips when rg is unavailable)", () => {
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

describe("rg parity edge cases (skips when rg is unavailable)", () => {
  it.skipIf(!hasRg)("dot-face, node_modules, single-file count/glob, truncation, .git all agree", async () => {
    // A workspace carrying every fix-round-1 divergence the reviewer probed.
    for (const d of [".github/.nested", ".git", "node_modules/pkg", "src/deep", ".wudao", "src/.hid"]) {
      await mkdir(join(root, d), { recursive: true });
    }
    await writeFile(join(root, ".github", "ci.yml"), "HIT ci\n", "utf8");
    await writeFile(join(root, ".github", ".nested", "deep.yml"), "HIT deep\n", "utf8");
    await writeFile(join(root, ".env"), "HIT env\n", "utf8");
    await writeFile(join(root, ".git", "HEAD"), "HIT git\n", "utf8");
    await writeFile(join(root, "node_modules", "pkg", "index.ts"), "HIT nm\n", "utf8");
    await writeFile(join(root, "src", "p.ts"), "one\nHIT::v2 here\nthree\nHIT::v2 again\nfive\n", "utf8");
    await writeFile(join(root, "src", "deep", "a.ts"), "HIT deep\n", "utf8");
    await writeFile(join(root, "src", ".hid", "x.ts"), "HIT hid\n", "utf8");
    await writeFile(join(root, ".wudao", "w.md"), "HIT w\n", "utf8");
    await writeFile(join(root, "sparse.txt"), ["l1", "l2", "HIT a", "l4", "HIT b", "l6", "l7", "l8", "HIT c", "l10"].join("\n"), "utf8");
    await writeFile(join(root, "b.bin"), "HIT\0bin\n", "utf8");
    // I1: parity holds on a workspace with NO ignore rules (spec §5.1 — rg
    // respects .gitignore, the JS walker does not; that divergence is pinned
    // in the dedicated .gitignore test below).
    const js = createGrepTool({ workspaceRoot: root, preferRipgrep: false });
    const rg = createGrepTool({ workspaceRoot: root, preferRipgrep: true });
    const cases: Record<string, unknown>[] = [
      // findings 1: --hidden must not widen the dot face (path "." / "./src")
      { pattern: "HIT", path: "." },
      { pattern: "HIT", path: "./" },
      { pattern: "HIT", path: "./src" },
      { pattern: "HIT", path: ".github" },
      { pattern: "HIT", path: ".github/.nested" },
      { pattern: "HIT", glob: ".github/**" },
      { pattern: "HIT", glob: ".wudao/**" },
      { pattern: "HIT", glob: ".env" },
      // finding 2: node_modules skipped by default, reachable when named
      { pattern: "HIT" },
      { pattern: "HIT", path: "node_modules/pkg" },
      // finding 3: single-file count carries the filename
      { pattern: "v2", path: "src/p.ts", output_mode: "count" },
      { pattern: "v2", path: "src/p.ts", output_mode: "content" },
      // finding 4: truncation never leaks a dropped match's context line
      { pattern: "HIT", path: "sparse.txt", output_mode: "content", context: 1, head_limit: 1 },
      { pattern: "HIT", path: "sparse.txt", output_mode: "content", context: 1, head_limit: 2 },
      { pattern: "HIT", output_mode: "content", context: 1, head_limit: 3 },
      // finding 5: .git hard-excluded on both engines
      { pattern: "git", path: ".git" },
      { pattern: "HIT", glob: ".git/**" },
      // finding 6: glob applies to an explicit single file
      { pattern: "HIT", path: "src/p.ts", glob: "*.md" },
      { pattern: "HIT", path: "src/p.ts", glob: "*.ts" },
      // shared rules: binary skip, line model, hidden single file
      { pattern: "HIT", path: "b.bin" },
      { pattern: "^$", output_mode: "content" },
      { pattern: "HIT", path: "src/.hid/x.ts" },
      { pattern: "HIT", path: "src", glob: "*.ts" },
    ];
    for (const args of cases) {
      const a = await js.execute(args);
      const b = await rg.execute(args);
      expect(b.content, JSON.stringify(args)).toBe(a.content);
    }
  });

  it("I1: rg respects .gitignore (spec §5.1); the JS fallback does not (documented divergence)", async () => {
    // rg applies .gitignore by its default rules inside a git repo (a .git
    // dir present — the normal workspace shape; we do not pass
    // --no-require-git so a user's global gitignore cannot leak in).
    await mkdir(join(root, ".git"), { recursive: true });
    await writeFile(join(root, ".gitignore"), "ignored.txt\n", "utf8");
    await writeFile(join(root, "ignored.txt"), "HIT ignored\n", "utf8");
    await writeFile(join(root, "kept.txt"), "HIT kept\n", "utf8");
    const js = createGrepTool({ workspaceRoot: root, preferRipgrep: false });
    // JS fallback never parses .gitignore — matches both files.
    expect((await js.execute({ pattern: "HIT" })).content).toBe("ignored.txt\nkept.txt");
    if (!hasRg) return; // rg-only half skips when no real rg is on PATH
    const rg = createGrepTool({ workspaceRoot: root, preferRipgrep: true });
    expect((await rg.execute({ pattern: "HIT" })).content).toBe("kept.txt");
    // An explicitly named ignored file is still reachable in rg (explicit path
    // args bypass ignore rules) — the JS answer stays the same single path.
    expect((await rg.execute({ pattern: "HIT", path: "ignored.txt" })).content).toBe("ignored.txt");
  });
});
