# 上下文收集（调研）设计：搜索工具面 + 探索纪律 + 子代理报告契约

- **日期**：2026-12-28
- **状态**：设计已获用户批准（三节逐节确认），待写实施计划
- **方案**：A（工具面补齐 + 提示词纠偏）。方案 B（强制侦察门）/C（仓库索引自动注入）明确不做，留待 evals 观察。

## 1. 用户的问题（原话）

> 针对复杂问题，wudao harness 收集上下文（阅读相关文件）等过程，非常粗糙，好像 claude code 会把相关的文件中相关的内容都读进去，wudao harness 好像调研不够全面，很容易找不到相关的信息，然后执行的时候，忽略了这些相关的信息，导致任务没能高效、高质量完成

用户确认四种症状并存（多选全中）：**搜索工具太弱 / 没去充分搜 / 搜到但细节丢了 / 读到的内容不好用**。

## 2. 根因（代码实锤）

| # | 事实 | 位置 |
| --- | --- | --- |
| 1 | `grep` 只有 `pattern` 一个参数：整仓逐文件读入做正则，无 path/glob/上下文行/output_mode/大小写/上限；dot 目录默认不扫 | `packages/core/src/tools/grep.ts:10-15` |
| 2 | `grep` 命中 100 条**静默停**（`hits.length >= 100` 直接 break），模型以为"就这些" | `packages/core/src/tools/grep.ts` execute 循环 |
| 3 | `glob` 只有 `pattern`，200 条静默 `slice(0,200)`；无 `path` 锚点 | `packages/core/src/tools/glob.ts` |
| 4 | `read_file` 返回原文**无行号**（`readTextWindow` 直接 `join("\n")`），而提示词要求 "Reference code as file_path:line_number" | `packages/core/src/tools/read-file.ts:116-154` |
| 5 | 没有 `list_dir`：`glob dir/*` 只列文件看不到子目录，导航没有趁手工具 | `packages/engine/src/services/tools.ts`（工具池无 ls 类工具） |
| 6 | 提示词把探索往外推：标题即 "context is a budget — SCALE via delegation"；"Do not read everything yourself when a survey can be delegated"；"Read source material yourself only when: changing it…"；"compacted mid-task → do not resume direct file reading — delegate" | `packages/engine/src/services/prompt.ts:100-110` |
| 7 | 子代理 `general-purpose` 只要求"findings ordered by importance"的摘要，不要求引用片段/行号/未查项；主 agent 执行时只剩摘要 | `packages/core/src/agents/roster.ts:87-100` |
| 8 | `task` 工具 guideline 写着 "do not redo its work yourself"，与"改之前自己打开关键文件"相冲突 | `packages/engine/src/agents/task-tool.ts:108-111` |
| 9 | 搜索是纯 JS 走查器：每次 grep 把整个工作区文件逐个读进内存，不尊重 `.gitignore`；大仓慢到模型不敢多搜 | `packages/core/src/tools/workspace.ts:185-204` |

## 3. 参考项目对照（跨项目证据）

| 项目 | grep 参数面 | read 行号 | 列目录 | 搜索后端 |
| --- | --- | --- | --- | --- |
| Claude Code | pattern, path, glob, type, output_mode（**默认 files_with_matches**）, -A/-B/-C, -n, -i, head_limit, offset, multiline | 有（cat -n，`padStart(6)→`） | 无（Bash ls） | rg |
| pi | pattern, path, glob, ignoreCase, literal, context, limit=100 | 无 | `ls` 工具（500 条，带截断标记） | rg + fd |
| deepseek-harness | pattern, path, include | 有（`read-render` 逐行编号） | — | 打包的 `@vscode/ripgrep`（`--no-ignore --hidden`，排 VCS） |
| OpenHarness | pattern, root, file_glob, case_sensitive, limit=200 | 有（`%6d\t`） | — | rg 优先 + Python 兜底 |
| HarnessX | pattern, path, glob, type, output_mode（默认 files_with_matches）, -i/-n/-A/-B/-C, head_limit=250, offset, multiline | 有 | — | — |
| kimi-code | pattern, path, glob, type, output_mode（默认 files_with_matches）, -i/-n/-A/-B/-C, head_limit=250 | 有（`N\t`）；Read 描述写明"多文件同轮并行 Read" | Bash ls | rg |
| open-harness | pattern, dirPath, glob, ignoreCase, offset, limit | 有 | `listFiles`（dirPath/recursive/offset/limit） | JS |

提示词层的参考：

- CC 主提示词：`do not propose changes to code you haven't read. If a user asks about or wants you to modify a file, read it first. Understand existing code before suggesting modifications.` —— 无"把探索甩给子代理"的条。
- CC `general-purpose` 子代理：`search broadly when you don't know where something lives. Use Read when you know the specific file path.` / `Start broad and narrow down. Use multiple search strategies if the first doesn't yield results.` / `Be thorough: Check multiple locations, consider different naming conventions, look for related files.`
- CC Explore 子代理（专职只读搜索）：`spawn multiple parallel tool calls for grepping and reading files`；主 agent 拿报告后自己读关键文件。
- kimi-code Read 描述：`When you need several files, prefer to read them in parallel: emit multiple Read calls in a single response instead of reading one file per turn.`
- qwen-code plan 工作流：`Explore — use read-only tools... multiple parallel exploration passes (directly or via agents when appropriate)... Build a global understanding of how the relevant pieces fit together before deciding on local edits.`
- pi：不加说教，靠工具描述与短 guidelines（`Use read to examine files instead of cat or sed.`）。

## 4. 目标与非目标

**做：**

1. `grep` 扩到 7 参数 + 显式截断提示 + rg 优先/JS 兜底。
2. `glob` 加 `path` 锚点 + 截断提示。
3. 新增 `list_dir`（文件/目录带类型、limit、截断提示）。
4. `read_file` 输出带行号（CC 格式），`[elided]` 探针对齐。
5. 系统提示词探索纪律重写（`TASK_DISCIPLINE_SECTION` 标题 + 4 条）。
6. 子代理 `general-purpose` prompt 重写；`task` 工具 guidelines 改写。
7. 工具自述（`promptGuidelines`）同步 grep/glob/read_file。
8. 确定性 eval 夹具 `det-82-context-gathering` + 既有测试/快照改动面。

**非目标：**

- 不做强制侦察门（方案 B）、不做仓库索引/自动注入（方案 C）。
- 不引入 npm 依赖的 rg（`@vscode/ripgrep` 等）；不新增 `type`/`multiline`/`literal` 参数（glob 可覆盖；暂不铺）。
- 不改 `listWorkspaceFiles` 的 `node_modules` 跳过规则、不改权限/沙箱语义。
- 不做 live 套件（用户选定确定性夹具）。
- 不做 opt-in 行号（默认不编号则模型不会用）。

## 5. 设计

### 5.1 工具面（`packages/core/src/tools/`）

#### grep（`grep.ts`）

| 参数 | 语义 |
| --- | --- |
| `pattern`（必填） | 正则，不变 |
| `path` | 限定目录或文件；走 `resolveWorkspacePathProbing`（同一道边界检查 + 139 B6 Unicode 空格拼写候选探测，同 read_file/glob）；`path` 显式指到 dot 目录时允许进入（`literalDotSegments` 语义，同 `glob.ts`）；只走该子树 |
| `glob` | 文件过滤：不含 `/` 时匹配 basename（`*.ts`）；含 `/` 时匹配工作区相对路径（`globToRegex` 的 `**` 语义） |
| `output_mode` | `files_with_matches`（**默认**，对齐 CC/kimi/HarnessX）\| `content` \| `count` |
| `context` | 仅 content 模式：命中行前后各 N 行。命中行 `path:line: text`；上下文行 `path-line- text`；相邻块用 `--` 分隔（对齐 grep `-C` 习惯） |
| `case_insensitive` | 默认 false |
| `head_limit` | 默认 100；`0` = 不限（仍受 `capOutputLines` 2000 行/50KB 保护） |

- 截断显式回话：命中数触到 `head_limit` 追加一行
  `… (truncated at head_limit=N — narrow with path/glob, or raise head_limit; 0 = no limit)`。
  计的是命中项（content=命中行、files_with_matches=文件、count=文件行）；`context` 上下文行不计入；命中数恰好等于 `head_limit` 也提示（无法区分是否还有更多）。
- `files_with_matches` 输出：每行一个工作区相对路径（排序）；`count`：`path: N` 行（排序）。
- **后端**：`createGrepTool(options)` 加 `preferRipgrep?: boolean`（core 默认 **false**——单测/evals 直接构造保持确定性；engine 生产装配点显式传 `true`）。当 `preferRipgrep:true` 且有系统 `rg` 时 `execFile("rg", [...固定argv, "--", root])`（不经 shell；根走 `--`）；否则落回现有 JS 走查器。两路径在**无忽略规则的工作区**输出逐字节一致（格式与集合；路径统一为工作区相对路径，都排序成 `path:line: text`）。有 `.gitignore` 时 rg 尊重它；JS 兜底不解析 `.gitignore`（与今天行为相同）——这一差异文档化。
  - rg 语义随默认：尊重 `.gitignore`、跳过 VCS 目录；`path` 或 `glob` 显式点名 dot 文件/目录时允许进入（`--hidden`/`--no-ignore` 按需开关）。
  - `core` 保持零 npm 依赖（只 `child_process.execFile("rg")`）。
  - 测试：core 单测不传即 JS 路径（默认 false）；rg 对齐测试显式传 `preferRipgrep:true`（检测不到 rg 则 skip）；det-82 的 rg 子项同。
- 描述/`promptGuidelines` 写两段式：
  - `"First pass: output_mode 'files_with_matches' shows where something lives; then 'content' with context shows it in place."`
  - `"Scope with path/glob when you know the area; raise head_limit when a search hits the cap."`

#### glob（`glob.ts`）

- 加 `path`（目录锚点；pattern 相对该目录匹配，输出仍是工作区相对路径）；走 `resolveWorkspacePathProbing`；`path` 中点名 dot 目录允许进入。
- 命中数 >200 时追加截断提示（现在静默 `slice(0,200)`）。
- `promptGuidelines`: `"Map an area's files before reading them — every match is a path you can read_file."`

#### list_dir（新文件 `list-dir.ts`，参照 pi `ls` + open-harness `listFiles`）

- 参数：`path`（默认根）、`limit`（默认 500）。
- 返回：按名称排序，每行一个条目；目录以 `/` 结尾（如 `src/`），文件不带后缀（如 `README.md`）；非递归。超过 `limit` 时追加 `… (truncated at limit=N — raise limit to see more)`。
- `path` 走 `resolveWorkspacePathProbing`；不存在或指向文件 → `list_dir failed: not a directory: <path>`（isError）。列全部条目（含 dot 条目；不筛 `node_modules` 等），按名字排序。
- `isReadOnly: () => true`、`isConcurrencySafe: () => true`。
- 注册面（缺一处就会 fail-closed 或钉测试红）：
  - 主工具池 `readOnlyTools` 顺序 `[glob, grep, list_dir]`（即主工具序 `read_file, glob, grep, list_dir, write_file, …`）；
  - 子代理池 `defaultChildToolsFor`（`task-tool-support.ts`）；
  - 权限只读集 `READ_TOOLS`（`permission-modes.ts`）与 `PLAN_MODE_TOOLS`（`plan.ts`）——漏了会被当未知工具 fail-closed/plan 模式拒；
  - `DEFAULT_ROLE_TOOLS`（`agents/contract.ts`）、`DEFAULT_STEP_TOOLS`（`workflow/schema.ts`）、`NATIVE_AGENT_TOOL_NAMES`（`services/plugin-loaders.ts`）；
  - 只读角色 `toolNames`（`general-purpose` / `adversarial-reviewer` / `consultant` / `manager`）；
  - `plan.ts` 的 `buildPlanPrompt` 文本里的只读工具清单。

#### read_file（`read-file.ts`）

- 输出带行号，格式对齐 CC 的 Read：`${num.padStart(6, " ")}→${line}`；行号从 `offset`（1-based，默认 1）起算。
- `rev` 读同样编号（共用同一 formatter）；空文件保持返回空串；分页提示行（`… (N more lines / M more KB — call again with offset=…)`）保持**不带行号**的纯提示行；50KB/2000 行窗口不变。
- `[elided]` 探针：从 `messages.some(m => m.content.includes(out))` 改为比对**编号后的窗口**（同一个格式化函数确定性生成）。
- `promptGuidelines`：现有两条 + `"When several independent files matter, read them in the same turn (parallel calls)."`
- 影响面：`read-file-cache.test.ts` / `read-file.test.ts` 等断言"原样返回"的测试要改；`provenance: "user-file"` 语义不变。

### 5.2 系统提示词（`packages/engine/src/services/prompt.ts`）

`TASK_DISCIPLINE_SECTION` 标题改为：

```
# Task discipline (understand before you act — delegate for breadth, read for depth)
```

删除现有 3 条（`FAN OUT surveys` 原文 / `Read source material yourself only when...` / `compacted → do not resume direct file reading`），换成 4 条：

```markdown
- Understand before you act: do not propose or make changes to code you have not read. When the task names a file, read it first. When the area is unfamiliar, map it first — grep (output_mode "files_with_matches" shows where something lives; then "content" with context shows it in place) and glob find the candidates, then read the files that matter. Search broadly when you don't know where something lives; try more than one pattern, spelling, or naming convention before concluding it isn't there.
- Read what the change depends on: the files you will edit, the files that call or import them, and the tests that cover them. Independent candidate files go in the SAME turn (parallel read_file calls) — not one file per turn.
- FAN OUT surveys: for any whole-project or multi-package question — (1) map the areas with one quick search; (2) dispatch ONE subagent PER area in a single turn, each with a focused brief (report every finding with path:line and the evidence it rests on); (3) treat their reports as a map, not the territory — open the key files a report hinges on yourself before you change or rely on them, then synthesize. Subagents do the reading in THEIR context — this is how you cover the WHOLE project without running out of context.
- If context has been compacted mid-task (you see a summary of earlier work), the summary is a pointer, not the record: re-read the specific files you need before acting on them; do not assume the summary preserves exact names, numbers, or code.
```

其余条目（CLASSIFY / deadline 预算 / exploratory questions / DON'T over-verify / 大结果记要点 / conversation is truth）原样保留。TIER 结构不变（只在 TIER 1 的 task-discipline 段内改字节）。

### 5.3 子代理契约

**`general-purpose` systemPrompt（`packages/core/src/agents/roster.ts:87-100`）** 改为：

```markdown
You are a focused research sub-agent. Your context is disposable — use it aggressively.
- Search broadly before narrowing: glob the area; grep for the key terms — output_mode "files_with_matches" first to see where something lives, then "content" with context around the hits. When a search comes up empty, try another pattern, spelling, or location before concluding it is not there. Read independent files in parallel — several read_file calls in one turn.
- READ EVERYTHING relevant to your brief: read the files you find relevant (you have plenty of turns; do not stop after one or two files).
- Report a map of the area: each relevant file and its role, then findings ordered by importance. Every finding cites path:line and quotes the exact snippet it rests on — the caller cannot see the files you read.
- Say explicitly what you could NOT check. An unmarked gap is a false clean bill.
- Finish with the files the caller should open before changing anything. This report is ALL the caller receives — it must stand alone.
```

**`task` 工具 `promptGuidelines`（`packages/engine/src/agents/task-tool.ts:108-111`）** 改为三条：

```
- Give it a complete, self-contained brief; a child cannot see this conversation.
- Use it for breadth — a whole area or many files — not as a substitute for reading the files you will change.
- A child's report is a map, not evidence: open the files its findings hinge on yourself (read_file) before you change or rely on them.
```

（`adversarial-reviewer` / `consultant` / `manager` 的 prompt 已含"必须读代码、带证据"，不动。）

### 5.4 代价声明（仓库规矩）

- 系统提示词字节变化 → 一次跨版本冷轮（`cold turn expected`），会话内仍冻结。
- 子代理角色 prompt 变化 → 子代理冷轮。
- tool schema/描述变化 + 新工具 `list_dir` 进工具数组与工具指南 → 一次冷轮（与提示词同批声明）+ 重录 evals 快照（`WUDAO_SNAPSHOT=record` 重录 `snap-01/02/03`）。
- `tool-description-budget.test.ts` 总预算（当前 4650）按惯例申报上调并在注释写明理由。

## 6. 验收

### 6.1 新 det 套件：`det-82-context-gathering`（`packages/evals/src/suites/`）

多文件 fixture 工作区：

```
src/parser.ts            定义 parseHeader()，常量 "HDR::v2"
packages/ui/parser.ts    同名干扰文件（不含该定义）
docs/adr/0007-header.md  约束 "分隔符必须是 ::，不能是 :"
tests/header.test.ts     断言 "HDR::v2" 的测试
.github/workflows/ci.yml 含 CI_RUNNER_FACT（dot 目录配置事实）
fixtures/many/m-001…140.txt  每个含 needle（测 head_limit 截断）
src/large.ts             2400 行（测 offset/limit + 行号）
```

`createRecordingModel` + 真实工具 + `runLoop`，断言：

| # | 调用 | 断言 |
| --- | --- | --- |
| 1 | `grep {pattern:"parseHeader", output_mode:"files_with_matches"}` | 返回含 `src/parser.ts`，一行一路径、不混内容行 |
| 2 | `grep {pattern:"分隔符", path:"docs"}` | 只在 docs 下命中；`path:line: text` 格式 |
| 3 | `grep {pattern:"HDR::v2", glob:"*.ts", output_mode:"content", context:1}` | 命中行 `:`、上下文行 `-`、块间 `--` |
| 4 | `grep {pattern:"needle"}`（140 处命中） | 带 `truncated at head_limit=100` 提示 |
| 5 | `grep {pattern:"CI_RUNNER_FACT", path:".github"}` | 点名 dot 目录可搜到 |
| 6 | `glob {pattern:"**/*.ts", path:"src"}` | 工作区相对路径 |
| 7 | glob 命中 >200 | 带截断提示 |
| 8 | `list_dir {}` / `list_dir {limit:3}` | 目录/文件带类型；超限带提示 |
| 9 | `read_file {path:"src/large.ts", offset:2300, limit:5}` | 每行 `${num.padStart(6)}→${text}`，行号从 2300 起；分页提示保留 |
| 10 | 最终回答 | 含 fixture 事实串 `HDR::v2` |

另加文字面断言（同套件内）：

- `buildSystemPrompt()` 含新探索纪律句（`understand before you act` / `Read what the change depends on` / `map, not the territory`）。
- 工具指南含 grep/glob/read 的新 guidelines（两段式、parallel calls）。
- `BUILTIN_ROLES["general-purpose"].systemPrompt` 含 `path:line`、`quotes the exact snippet`、`could NOT check`。
- `task` 工具 guidelines 含 `map, not evidence`。

rg 分支：同套件再跑一遍步骤 1–5；机器上无 `rg` 则跳过该子项；要求 rg 输出每条 match 行与 JS 兜底路径逐字节一致。

### 6.2 既有测试/快照改动面

- `packages/core/tests/grep.test.ts`、`glob.test.ts`、`read-file.test.ts`、`read-file-cache.test.ts`、`output-caps.test.ts`：默认 output_mode / 行号格式改断言。
- `packages/core/tests/tool-description-budget.test.ts`：申报上调总预算。
- `prompt-tiers.test.ts` / `prompt.test.ts`：按新文案改断言（三层结构不变）。
- `packages/evals/snapshots/snap-01`、`snap-02`、`snap-03`：重录。
- `packages/evals/tests/suites.test.ts`：确定性套件计数 82 → 83。
- 新增 core 单测：`list_dir`（类型/边界/截断）、grep 参数矩阵（path/glob/context/output_mode/case_insensitive/head_limit/截断提示）、rg 对齐测试（无 rg 则 skip）。
- 钉住工具序/只读工具集的测试（加 `list_dir` 后逐处更新）：`cli/tests/constitution.test.ts:407`、`cli/tests/agents-roster.test.ts:36,98`、`cli/tests/agents-task.test.ts:174`、`cli/tests/workflow-runner.test.ts:93`、`cli/tests/omega99-236-doc-suite.test.ts:145`、`cli/tests/omega99-112-browser.test.ts:68`、`cli/tests/sidecar.test.ts:355`、`cli/tests/companion-lane.test.ts:284,291`、`evals/src/suites/deterministic.ts:1107,2017,2973`（及 det-05 的 `READ_ONLY_TOOLS` 494、`evals/src/workloop.ts:161` 的 `READ_TOOLS`）。
- `core/tests/unicode-path-spelling.test.ts` 的「grep 无路径参数、不在作用面」注释：grep 有了 `path` 后改口径（三处新/改 `path` 都走 `resolveWorkspacePathProbing`）。

## 7. 实施顺序建议

1. core 工具：`grep` 参数矩阵 + 截断 + rg 后端（含 JS 兜底）→ `glob` path/截断 → `list_dir` → `read_file` 行号 + elision 探针；对应 core 单测同步改。
2. engine 注册：`list_dir` 进主工具池与只读角色 toolNames。
3. 提示词：`TASK_DISCIPLINE_SECTION`、`general-purpose` prompt、`task` guidelines、工具 guidelines；对应 prompt 测试。
4. evals：新 `det-82-context-gathering` + 计数 pin；重录快照。
5. 跑全量门（按仓库纪律：build 后单独跑全量套件）。
