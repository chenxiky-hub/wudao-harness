import { realpath, stat } from "node:fs/promises";
import { relative, resolve, sep } from "node:path";
import { buildTool } from "./tool.js";
import { pathSpellingCandidates, resolveWorkspacePathProbing, walkWorkspaceFiles } from "./workspace.js";
import { capOutputLines } from "./output-caps.js";

/** ω99-30 (F): the literal dot segments a pattern NAMES — path segments that
 *  start with "." and carry no wildcard (`*` / `?`). Naming a dot directory
 *  in the pattern is the intent signal that lets the walker enter it
 *  (pattern-as-intent: an implicit recursive pattern names nothing, so the
 *  default hidden face is unchanged). `.git` is HARD-EXCLUDED here — the
 *  same immune-protected posture the permission pipeline gives .git: never
 *  reachable, even named. */
export function literalDotSegments(pattern: string): ReadonlySet<string> {
  const segments = new Set<string>();
  for (const seg of pattern.split("/")) {
    // "." (and "..") are path navigation, not a named dot entry — path "."
    // must not widen the hidden face (literal dot segments name entries).
    if (seg !== "." && seg !== ".." && seg.startsWith(".") && !seg.includes("*") && !seg.includes("?")) segments.add(seg);
  }
  segments.delete(".git");
  return segments;
}

export function createGlobTool(options: { workspaceRoot: string }) {
  return buildTool({
    name: "glob",
    promptSnippet: "find files by path pattern",
    // 2026-12-28 上下文收集弧 2：M24 declaration — tool description bytes
    // change (glob 482→570: +path 参数 schema/描述 + 截断提示句) +
    // promptGuidelines 进系统提示词 Tool usage 节 = ONE cross-version cold
    // turn (cold turn expected); frozen within a session (the append rides
    // the tools-array tail slot of the M53 §5 audit, never a mid-session
    // change).
    promptGuidelines: ["Map an area's files before reading them — every match is a path you can read_file."],
    description: "Find files whose path matches a glob pattern ('**/' matches recursively). Returns up to 200 matches, relative to the workspace (output capped at 2000 lines / 50KB). " +
    "Example: {pattern: 'src/**/*.test.ts'} lists the test files under src. " +
    "Do NOT use glob to search file CONTENTS (grep) or to fetch a file you already know the path of (read_file it directly). " +
    "Dot-directories (and dot-files) are skipped unless the pattern names one explicitly (e.g. '.wudao/**'); .git is never matched. " +
    "Output is capped at 200 matches with a truncation note; pass path to anchor the search.",
    parameters: {
      type: "object",
      properties: {
        pattern: { type: "string", description: "Glob pattern, e.g. '**/*.ts' or 'src/*.js'." },
        path: { type: "string", description: "Directory to search in (pattern matches paths relative to it; results stay workspace-relative). Default: workspace root." },
      },
      required: ["pattern"],
      additionalProperties: false,
    },
    isReadOnly: () => true,
    isConcurrencySafe: () => true,
    async execute(raw) {
      try {
        const pattern = raw.pattern as string;
        const pathArg = typeof raw.path === "string" && raw.path !== "" ? raw.path : undefined;
        // realpath the root: resolveWorkspacePathProbing returns realpath'd
        // absPaths (macOS /var → /private/var), so anchors must be compared
        // against the same real root or relative() escapes (grep 同款).
        const root = await realpath(resolve(options.workspaceRoot)).catch(() => resolve(options.workspaceRoot));
        const allowed = new Set<string>(literalDotSegments(pattern));
        let anchorAbs = root;
        let anchorRel = "";
        if (pathArg !== undefined) {
          const r = await resolveWorkspacePathProbing(options.workspaceRoot, pathArg);
          if (!r.ok) return { content: `glob failed: ${r.error}`, isError: true };
          anchorAbs = r.path.absPath;
          const rel = relative(root, anchorAbs).split(sep).join("/");
          // `.git` is HARD-EXCLUDED even when path names it — checked BEFORE
          // stat so `.git/HEAD` / `.git/nope` never leak whether an entry
          // exists inside .git (the same immune-protected posture the
          // permission pipeline gives .git; grep's path anchor answers
          // "(no matches)" too).
          if (rel.split("/").includes(".git")) return { content: "(no matches)" };
          const st = await stat(r.path.absPath).catch(() => undefined);
          if (st === undefined) return { content: `glob failed: path not found: ${pathArg}`, isError: true };
          if (!st.isDirectory()) return { content: `glob failed: not a directory: ${pathArg}`, isError: true };
          anchorRel = rel === "" ? "" : `${rel}/`;
          // Use the WORKSPACE-RELATIVE spelling for the dot-segment intent —
          // an absolute path carries the root's own dot segments (e.g. a
          // root under /abs/.dotws), which are not the caller naming a dot
          // entry inside the workspace (would silently widen the hidden face).
          for (const seg of literalDotSegments(rel)) allowed.add(seg);
        }
        const files = (await walkWorkspaceFiles(root, anchorAbs, allowed)).sort();
        const relToAnchor = files.map((f) => (anchorRel !== "" && f.startsWith(anchorRel) ? f.slice(anchorRel.length) : f));
        const re = globToRegex(pattern);
        const matches = files.filter((_, i) => re.test(relToAnchor[i] ?? ""));
        // 139 B6（pi ERNDL-1783）：模式缝的候选拼写探测——原样命中零开销；
        // 零命中且模式含可映射空格时，对变体模式逐一匹配（复用同一次列
        // 表走查：变体只会改空格字节，点目录字面段不因空格变体而增减）。
        // 唯一变体模式命中 → 返回其匹配 + 提示；多义 → 原样 (no matches)
        // + 提示（绝不静默选边）；零变体命中 → (no matches) 逐字节不变。
        // 变体只改空格字节、不影响锚点：同样对 relToAnchor 用 globToRegex(v) 匹配。
        if (matches.length === 0) {
          const variants = pathSpellingCandidates(pattern).filter((c) => c !== pattern);
          const variantHits: { spelling: string; matches: string[] }[] = [];
          for (const v of variants) {
            const vr = globToRegex(v);
            const vm = files.filter((_, i) => vr.test(relToAnchor[i] ?? "")).sort();
            if (vm.length > 0) variantHits.push({ spelling: v, matches: vm });
          }
          if (variantHits.length === 1) {
            const h = variantHits[0]!;
            const variantTruncated = h.matches.length > 200;
            const keptVariant = h.matches.slice(0, 200);
            return { content: capOutputLines(`${keptVariant.join("\n")}\n[pattern note: pattern '${pattern}' matched nothing; its unique Unicode-space variant '${h.spelling}' did — showing that variant's matches]` + (variantTruncated ? "\n… (truncated at 200 matches — narrow the pattern or use path)" : "")) };
          }
          if (variantHits.length > 1) {
            const list = variantHits.map((h) => `'${h.spelling}'`).join(", ");
            return { content: capOutputLines(`(no matches)\n[pattern note: pattern '${pattern}' matched nothing, but multiple Unicode-space variants match (${list}) — pass one explicitly to disambiguate]`) };
          }
        }
        if (matches.length === 0) return { content: "(no matches)" };
        const truncated = matches.length > 200;
        const kept = matches.slice(0, 200);
        return { content: capOutputLines(kept.join("\n")) + (truncated ? "\n… (truncated at 200 matches — narrow the pattern or use path)" : "") };
      } catch (err) {
        return { content: `glob failed: ${err instanceof Error ? err.message : String(err)}`, isError: true };
      }
    },
  });
}

/** M62 §1: the builtin glob matcher, exported for the CLI's path-gated
 *  context rules (`.wudao/rules/**` `paths:` globs) so rule scoping and the
 *  glob tool agree on semantics — one matcher, no second dialect. */
export function globToRegex(pattern: string): RegExp {
  let re = "";
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === undefined) break;
    if (c === "*") {
      if (pattern[i + 1] === "*") {
        re += ".*";
        i++;
        if (pattern[i + 1] === "/") i++;
      } else {
        re += "[^/]*";
      }
    } else if ("+.^${}()|[]\\".includes(c)) {
      re += "\\" + c;
    } else if (c === "?") {
      re += "[^/]";
    } else {
      re += c;
    }
  }
  return new RegExp(`^${re}$`);
}
