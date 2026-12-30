import { readdir, stat } from "node:fs/promises";
import { buildTool } from "./tool.js";
import { resolveWorkspacePathProbing } from "./workspace.js";

export const LIST_DIR_DEFAULT_LIMIT = 500;

/** list_dir: one directory's entries, non-recursive. Reference shape: pi ls +
 *  a reference harness listFiles (directories marked with a trailing slash).
 *  Note: isDirectory() is the Dirent's own type — a symlink to a directory
 *  reports false and is listed without a trailing slash (no extra stat per
 *  entry). */
export function createListDirTool(options: { workspaceRoot: string }) {
  return buildTool({
    name: "list_dir",
    promptSnippet: "list a directory's entries (directories end with /)",
    // 2026-12-28 上下文收集弧 3：M24 declaration — NEW tool: name + description
    // + parameters schema + promptSnippet + promptGuidelines (the guide section
    // is name-sorted, so list_dir inserts between grep and read_file) = ONE
    // cross-version cold turn (cold turn expected); frozen within a session.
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
        // 参数校验在副作用之前：limit 先于路径解析/stat 校验。
        const limit = raw.limit === undefined ? LIST_DIR_DEFAULT_LIMIT : raw.limit;
        if (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1) {
          throw new Error(`limit must be a positive integer (got ${String(raw.limit)})`);
        }
        const rel = typeof raw.path === "string" && raw.path !== "" ? raw.path : ".";
        const r = await resolveWorkspacePathProbing(options.workspaceRoot, rel);
        if (!r.ok) return { content: `list_dir failed: ${r.error}`, isError: true };
        const st = await stat(r.path.absPath).catch(() => undefined);
        if (st === undefined) return { content: `list_dir failed: path not found: ${rel}`, isError: true };
        if (!st.isDirectory()) return { content: `list_dir failed: not a directory: ${rel}`, isError: true };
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
