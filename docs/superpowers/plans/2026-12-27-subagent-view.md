# 子代理视图 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 会话里能看见子代理的执行过程（底部 tab 条 + 子代理完整对话视图），并能给子代理追加指令（运行中 steer）/ 追问（已结束 resume）。

**Architecture:** engine 新增 per-session `SubagentTracker`（driver 内）把每次 task 派发（前台 t-N / 后台 bg-N）登记为一条运行记录，随 `DriverStatus.subagents` 推到前端；默认 spawn 自动分配 child session（`side-<id>.jsonl`）作为可读 transcript；新增两个 op：`subagentHistory`（读 sidechain 投影）与 `subagentSteer`（运行中走 steering mailbox、已结束走 resume）。web 在输入框上方加 `SubagentTabs` 条，选中子代理后 `ChatColumn` 换渲染子代理历史、`InputBox` 提交路由到 `subagentSteer`。

**Tech Stack:** TypeScript ESM strict，vitest + jsdom，pnpm workspace。

## Global Constraints

- 只在 `wudao-harness/` 里写代码；绝不 `git add -A`（列文件提交）；不碰 `pnpm-lock.yaml`。
- 语义变更弧收口纪律：棘轮帽（`packages/cli/tests/file-size-discipline.test.ts`）同 commit 显式改帽并写明理由；census 钉（protocol 87/72 计数、vaulted-mirror）同 commit 随源演进；改 engine 源码先 `pnpm --filter @wudao-org/engine build` 再跑 cli/web 测试。
- 协议加性：老 server 缺席字段 → 消费端静默（`subagents?` 缺席 = tab 条不渲染）。
- 不改变 `message_child`（模型 steer 子代理）现有行为与 `[steer from parent]` 文案。
- 不把子代理对话混进主会话上下文（主会话只看到 task 工具结果）。
- 前台/后台子代理都进 tab；默认 spawn 自动落 sidechain（shareContext fork 除外——core 拒绝 fork 带 session）。
- 子代理视图不支持附件/图片（附件 chip 禁用）。

---

### Task 1: core — steer 归属 `from` 变体（用户 steer 文案）

**Files:**
- Modify: `packages/core/src/agents/steer.ts`（`formatSteerText` 加 `from` 参数 + 新常量）
- Modify: `packages/core/src/agents/registry.ts`（`steer(id, content, from?)`）
- Modify: `packages/core/src/index.ts`（导出 `STEER_FROM_USER_PREFIX`）
- Test: `packages/core/tests/subagent-view-steer.test.ts`（新建）

**Interfaces:**
- Produces: `formatSteerText(content: string, from?: "parent" | "user"): string`；`STEER_FROM_USER_PREFIX = "[steer from user]"`；`AgentRegistry.steer(id: string, content: string, from?: "parent" | "user"): void`

- [ ] **Step 1: 写失败测试** `packages/core/tests/subagent-view-steer.test.ts`

```ts
import { describe, it, expect } from "vitest";
import { formatSteerText, STEER_FROM_PARENT_PREFIX, STEER_FROM_USER_PREFIX } from "../src/agents/steer.js";
import { createAgentRegistry } from "../src/agents/registry.js";
import type { ModelClient } from "../src/ports/model-client.js";

describe("steer 归属 from 变体", () => {
  it("缺省/from=parent 仍用 [steer from parent]（既有字节不变）", () => {
    expect(formatSteerText("x")).toBe(`${STEER_FROM_PARENT_PREFIX}\nx`);
    expect(formatSteerText("x", "parent")).toBe(`${STEER_FROM_PARENT_PREFIX}\nx`);
  });
  it("from=user 用 [steer from user]", () => {
    expect(STEER_FROM_USER_PREFIX).toBe("[steer from user]");
    expect(formatSteerText("y", "user")).toBe("[steer from user]\ny");
  });
  it("registry.steer 的 from 参数把归属文案传给 child 的 steering drain", async () => {
    const inputs: string[] = [];
    const model: ModelClient = {
      async generate(input) {
        for (const m of input.messages) if (m.role === "user") inputs.push(m.content);
        return { role: "assistant", content: "done" };
      },
    };
    const registry = createAgentRegistry({ maxConcurrent: 1, hardCap: 2, childTurns: 2, graceTools: [] });
    const role = { id: "r", name: "r", description: "d", systemPrompt: "s", toolNames: [], source: "builtin" } as never;
    const spawned = registry.spawn({
      model, allTools: [], role, prompt: "go",
      session: undefined,
    });
    // steer before the child runs its first model call (queued/running)
    registry.steer(spawned.id, "hello", "user");
    await registry.awaitAgents({ ids: [spawned.id], mode: "all" });
    expect(inputs.some((c) => c === "[steer from user]\nhello")).toBe(true);
  });
});
```

> 注：若 `role` 形状或 `spawn` 必填字段与 `packages/core/src/agents/registry.ts` 的 `AgentSpawnSpec` 有差，按实际类型补字段（不要改生产类型）；`allTools: []` 时 `runSubagent` 仍会跑一次模型调用（脚本模型直接答）。

- [ ] **Step 2: 跑测试确认失败**

Run: `cd packages/core && npx vitest run tests/subagent-view-steer.test.ts`
Expected: FAIL — `formatSteerText` 不认第二参 / `STEER_FROM_USER_PREFIX` 未导出。

- [ ] **Step 3: 实现** `packages/core/src/agents/steer.ts`

```ts
export const STEER_FROM_PARENT_PREFIX = "[steer from parent]";
export const STEER_FROM_USER_PREFIX = "[steer from user]";

export function formatSteerText(content: string, from: "parent" | "user" = "parent"): string {
  const prefix = from === "user" ? STEER_FROM_USER_PREFIX : STEER_FROM_PARENT_PREFIX;
  return `${prefix}\n${content}`;
}
```

`packages/core/src/agents/registry.ts`：

```ts
  steer(id: string, content: string, from: "parent" | "user" = "parent"): void {
    ...
      entry.mailbox.submit(formatSteerText(content, from));
```
（只改签名与 `formatSteerText` 调用，其余不动。）

`packages/core/src/index.ts`：把 `STEER_FROM_USER_PREFIX` 加进 steer 的 export 名单（与 `STEER_FROM_PARENT_PREFIX` 同处）。

- [ ] **Step 4: 跑测试确认通过** `cd packages/core && npx vitest run tests/subagent-view-steer.test.ts tests/omega99-60-steer.test.ts` → 全绿。

- [ ] **Step 5: 提交**

```bash
git add packages/core/src/agents/steer.ts packages/core/src/agents/registry.ts packages/core/src/index.ts packages/core/tests/subagent-view-steer.test.ts
git commit -m "feat(core): steer 归属 from 变体——用户 steer 用 [steer from user]"
```

---

### Task 2: engine — 默认 spawn 自动分配 child session（sidechain 持久化）

**Files:**
- Modify: `packages/engine/src/agents/task-tool.ts`（`profile` 解析后自动分配 session）
- Modify: `packages/cli/tests/agents-lineage.test.ts`（「无 child session 不可 resume」钉随源演进）
- Test: `packages/cli/tests/agents-lineage.test.ts`（新增一钉）

**Interfaces:**
- Consumes: Task 1 无依赖
- Produces: 默认 task spawn（非 fork）的 `session = { mode: "new", id: newSessionId(), store }` → `side-<id>.jsonl` 落盘。

- [ ] **Step 1: 写失败测试**（在 `packages/cli/tests/agents-lineage.test.ts` 的 `describe("task tool — callIds + budget wiring", ...)` 内加）

```ts
  it("默认 spawn（无 session 参数）自动分配 child session 并落 sidechain 文件", async () => {
    const registry = createSessionRegistry();
    const model = recordingModel([answer("auto-session done")]);
    const t = task(model, registry);
    const r = await t.execute({ description: "auto", prompt: "p", background: true });
    expect(r.content).toContain('"session":{"mode":"new","id":"');
    await registry.awaitAgents({ ids: ["bg-1"], mode: "all" });
    const id = /"id":"([^"]+)"/.exec(r.content)?.[1] as string;
    const { readdirSync } = await import("node:fs");
    expect(readdirSync(join(root, ".wudao", "sessions"))).toContain(`side-${id}.jsonl`);
  });
```

并把既有钉「a source that ran without a child session cannot be resumed」改为 fork 语义：

```ts
  it("a shareContext fork source has no child session — resumeFrom refuses", async () => {
    const registry = createSessionRegistry();
    const model = recordingModel([answer("forked")]);
    const t = task(model, registry);
    // fork 子代理需要父上下文：给 getForkContext 一个空壳
    await t.execute({ description: "f", prompt: "p", shareContext: true });
    // fork 走同步分支（recordDispatch settled:true 且无 sessionId）
    const r = await t.execute({ description: "r", prompt: "p", background: true, resumeFrom: "t-1" });
    expect(r.isError).toBe(true);
    expect(r.content).toContain("child session");
  });
```

> 注：`task()` 工厂需要 `getForkContext` 才能跑 fork 分支；若 `task()` 未传，按 `packages/cli/tests/agents-task.test.ts` 的既有 fork 测试方式补 `getForkContext: () => ({ systemPrompt: "s", tools: [], messages: [] })`（只在测试里）。

- [ ] **Step 2: 跑测试确认失败**

Run: `cd packages/cli && npx vitest run tests/agents-lineage.test.ts`
Expected: 新钉 FAIL（无 session id）；旧钉「无 child session 不可 resume」FAIL（现在有 session 了，resumeFrom 成功）。

- [ ] **Step 3: 实现** `packages/engine/src/agents/task-tool.ts`

在 `const profile = resolveRole(roster, roleName);` 的 `if (!profile) {...}` 之后加：

```ts
  // 2026-12-27 subagent-view: 默认 spawn 自动分配 child session，让
  // transcript 落 side-<id>.jsonl（子代理视图 + 结束后追问的前提）。
  // shareContext / fork 子代理重放父上下文、没有自己的 transcript（core
  // runSubagent 明确拒绝 fork+session）——保持无 session。
  if (session === undefined && !(shareContext || profile.id === "fork")) {
    session = { mode: "new", id: newSessionId(), store: createJsonlSessionStore(join(ctx.workspaceRoot, ".wudao", "sessions")) };
  }
```

（`newSessionId` / `createJsonlSessionStore` 已在文件顶部 import；`join` 已 import。）

- [ ] **Step 4: 跑测试确认通过**

Run: `cd packages/cli && npx vitest run tests/agents-lineage.test.ts tests/agents-task.test.ts tests/agents-scope.test.ts`
Expected: 全绿（若 `agents-task.test.ts` 的某些钉断言「无 session 的回执无 session 字段」——按新语义随源演进：默认 spawn 回执现在带 `"session":{"mode":"new","id":"…"}`，把断言改为「含 session 字段」或改为对 fork 断言）。

- [ ] **Step 5: 提交**

```bash
git add packages/engine/src/agents/task-tool.ts packages/cli/tests/agents-lineage.test.ts packages/cli/tests/agents-task.test.ts
git commit -m "feat(engine): 默认 task spawn 自动分配 child session（sidechain 持久化）"
```

---

### Task 3: engine — `SubagentTracker` 模块 + `DriverStatus.subagents` 字段

**Files:**
- Create: `packages/engine/src/driver/subagent-tracker.ts`
- Modify: `packages/engine/src/protocol/core.ts`（`SubagentStatusWire` + `DriverStatus.subagents?`）
- Modify: `packages/engine/src/driver/agent-driver.ts`（建 tracker、box 回填、`buildStatus` 带 `subagents`）
- Modify: `packages/engine/src/driver/types.ts`（`AgentDriverOptions.subagentTrackBox?`）
- Modify: `packages/engine/src/driver/session.ts`（建 box、传给 `buildToolSet` 与 `createAgentDriver`）
- Test: `packages/engine/tests/subagent-tracker.test.ts`（新建）

**Interfaces:**
- Produces:
  - `SubagentStatusWire = { id, role, description, sessionId, status: "running"|"done"|"failed"|"aborted", startedAt, settledAt?, lastTool?, turns? }`
  - `SubagentTracker`：`track(info: { id; role; description; sessionId; steer?; followUp? }): void`、`settle(id, status: "done"|"failed"|"aborted"): void`、`onChildEvent(id, event: LoopEvent): void`、`list(): readonly SubagentStatusWire[]`、`get(id): SubagentStatusWire | undefined`、`steer(id, text): "steered"|"resumed"`、`byToolCallId(toolCallId): SubagentStatusWire | undefined`
  - `SubagentTrackPort = Pick<SubagentTracker, "track"|"settle"|"onChildEvent">`
  - `AgentDriverOptions.subagentTrackBox?: { current?: SubagentTrackPort }`
  - `DriverStatus.subagents?: readonly SubagentStatusWire[]`

- [ ] **Step 1: 写失败测试** `packages/engine/tests/subagent-tracker.test.ts`

```ts
import { describe, it, expect } from "vitest";
import { createSubagentTracker } from "../src/driver/subagent-tracker.js";

describe("SubagentTracker", () => {
  it("track 登记 running 条目并出现在 list()", () => {
    const t = createSubagentTracker();
    t.track({ id: "bg-1", role: "coder", description: "fix", sessionId: "s1" });
    const list = t.list();
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ id: "bg-1", role: "coder", description: "fix", sessionId: "s1", status: "running" });
    expect(typeof list[0]!.startedAt).toBe("number");
  });
  it("settle 更新状态与 settledAt，onChange 触发", () => {
    let n = 0;
    const t = createSubagentTracker({ onChange: () => { n += 1; } });
    t.track({ id: "bg-1", role: "coder", description: "fix", sessionId: "s1" });
    t.settle("bg-1", "done");
    const e = t.get("bg-1")!;
    expect(e.status).toBe("done");
    expect(typeof e.settledAt).toBe("number");
    expect(n).toBeGreaterThanOrEqual(2);
  });
  it("onChildEvent 更新 lastTool 与 turns", () => {
    const t = createSubagentTracker();
    t.track({ id: "bg-1", role: "coder", description: "fix", sessionId: "s1" });
    t.onChildEvent("bg-1", { type: "turn_started", turn: 3 } as never);
    t.onChildEvent("bg-1", { type: "tool_call_started", turn: 3, toolCallId: "c1", toolName: "read_file", input: {} } as never);
    expect(t.get("bg-1")!.turns).toBe(3);
    expect(t.get("bg-1")!.lastTool).toBe("read_file");
  });
  it("steer: running 走 steer 回调返回 steered；settled 走 followUp 返回 resumed 并回 running", async () => {
    const t = createSubagentTracker();
    const steered: string[] = [];
    let followUpText = "";
    t.track({ id: "bg-1", role: "coder", description: "fix", sessionId: "s1", steer: (x) => steered.push(x), followUp: async (x) => { followUpText = x; } });
    expect(t.steer("bg-1", "more")).toBe("steered");
    expect(steered).toEqual(["more"]);
    t.settle("bg-1", "done");
    expect(t.steer("bg-1", "again")).toBe("resumed");
    expect(t.get("bg-1")!.status).toBe("running");
    await new Promise((r) => setTimeout(r, 0));
    expect(followUpText).toBe("again");
    expect(t.get("bg-1")!.status).toBe("done");
  });
  it("steer 未知 id 抛错", () => {
    const t = createSubagentTracker();
    expect(() => t.steer("nope", "x")).toThrow(/unknown subagent/);
  });
});
```

- [ ] **Step 2: 跑测试确认失败** `cd packages/engine && npx vitest run tests/subagent-tracker.test.ts` → FAIL（模块不存在）。

- [ ] **Step 3: 实现** `packages/engine/src/driver/subagent-tracker.ts`

```ts
// 2026-12-27 subagent-view — per-session 子代理运行表（driver 内）。
// 每次 task 派发（前台 t-N / 后台 bg-N）登记一条；settle 更新状态；子代理
// LoopEvent 更新 lastTool/turns；用户 steer 分两路（running → steer 回调；
// settled → followUp 回调 resume 其 sidechain，状态回 running）。纯内存、
// 零 IO；list() 供 DriverStatus.subagents 推送。
import type { LoopEvent } from "@wudao-org/core";

export interface SubagentStatusWire {
  readonly id: string;
  readonly role: string;
  readonly description: string;
  readonly sessionId: string;
  readonly status: "running" | "done" | "failed" | "aborted";
  readonly startedAt: number;
  readonly settledAt?: number;
  readonly lastTool?: string;
  readonly turns?: number;
}

export interface SubagentTrackInfo {
  readonly id: string;
  readonly role: string;
  readonly description: string;
  readonly sessionId: string;
  readonly callId?: string;
  /** loop 的 tool_call id（task 工具调用的 ev.toolCallId）——driver 的
   *  tool_call_finished 按它把 task 条目的 subagent 字段填上（Task 7）。 */
  readonly toolCallId?: string;
  readonly steer?: (text: string) => void;
  readonly followUp?: (text: string) => Promise<void>;
}

export interface SubagentTrackPort {
  readonly track: (info: SubagentTrackInfo) => void;
  readonly settle: (id: string, status: "done" | "failed" | "aborted") => void;
  readonly onChildEvent: (id: string, event: LoopEvent) => void;
  /** driver 在 tool_call_started(ev.toolName === "task") 时置、finished 清空；
   *  task-tool 的 track() 读它拿 toolCallId（同一次 execute 同步调用栈内）。 */
  currentToolCallId?: string;
}

export interface SubagentTracker extends SubagentTrackPort {
  list(): readonly SubagentStatusWire[];
  get(id: string): SubagentStatusWire | undefined;
  byToolCallId(toolCallId: string): SubagentStatusWire | undefined;
  steer(id: string, text: string): "steered" | "resumed";
  clear(): void;
}

interface Entry {
  readonly id: string;
  readonly role: string;
  readonly description: string;
  readonly sessionId: string;
  readonly callId?: string;
  readonly toolCallId?: string;
  status: "running" | "done" | "failed" | "aborted";
  readonly startedAt: number;
  settledAt?: number;
  lastTool?: string;
  turns?: number;
  readonly steer?: (text: string) => void;
  readonly followUp?: (text: string) => Promise<void>;
}

export function createSubagentTracker(deps: { readonly onChange?: () => void } = {}): SubagentTracker {
  const entries = new Map<string, Entry>();
  const notify = (): void => { deps.onChange?.(); };
  const wire = (e: Entry): SubagentStatusWire => ({
    id: e.id,
    role: e.role,
    description: e.description,
    sessionId: e.sessionId,
    status: e.status,
    startedAt: e.startedAt,
    ...(e.settledAt !== undefined ? { settledAt: e.settledAt } : {}),
    ...(e.lastTool !== undefined ? { lastTool: e.lastTool } : {}),
    ...(e.turns !== undefined ? { turns: e.turns } : {}),
  });
  return {
    track(info) {
      const entry: Entry = {
        id: info.id,
        role: info.role,
        description: info.description,
        sessionId: info.sessionId,
        ...(info.callId !== undefined ? { callId: info.callId } : {}),
        ...(info.toolCallId !== undefined ? { toolCallId: info.toolCallId } : {}),
        status: "running",
        startedAt: Date.now(),
        ...(info.steer !== undefined ? { steer: info.steer } : {}),
        ...(info.followUp !== undefined ? { followUp: info.followUp } : {}),
      };
      entries.set(entry.id, entry);
      notify();
    },
    settle(id, status) {
      const e = entries.get(id);
      if (e === undefined) return;
      e.status = status;
      e.settledAt = Date.now();
      notify();
    },
    onChildEvent(id, event) {
      const e = entries.get(id);
      if (e === undefined) return;
      if (event.type === "turn_started") e.turns = event.turn;
      else if (event.type === "tool_call_started") e.lastTool = event.toolName;
      else return;
      notify();
    },
    list() {
      return [...entries.values()].map(wire);
    },
    get(id) {
      const e = entries.get(id);
      return e === undefined ? undefined : wire(e);
    },
    byToolCallId(toolCallId) {
      for (const e of entries.values()) if (e.toolCallId === toolCallId) return wire(e);
      return undefined;
    },
    steer(id, text) {
      const e = entries.get(id);
      if (e === undefined) throw new Error(`unknown subagent "${id}"`);
      if (e.status === "running") {
        if (e.steer === undefined) throw new Error(`subagent ${id} has no steer channel`);
        e.steer(text);
        return "steered";
      }
      if (e.followUp === undefined) throw new Error(`subagent ${id} has no transcript to resume`);
      e.status = "running";
      e.settledAt = undefined;
      notify();
      void e.followUp(text).then(
        () => { e.status = "done"; e.settledAt = Date.now(); notify(); },
        () => { e.status = "failed"; e.settledAt = Date.now(); notify(); },
      );
      return "resumed";
    },
    clear() { entries.clear(); },
  };
}
```

`packages/engine/src/protocol/core.ts`：`DriverStatus` 里（`memorySignature` 附近）加

```ts
  /** 2026-12-27 subagent-view — 本会话的子代理运行表（tab 条 / 子代理视图
   *  的数据源）。OPTIONAL：老 server 缺席 → tab 条不渲染（零噪音）。 */
  readonly subagents?: readonly SubagentStatusWire[];
```
并在同文件（`DriverStatus` 上方）加 `export interface SubagentStatusWire { ... }`（内容同 tracker 里的声明——wire 形状镜像；避免跨文件 import 循环：core.ts 是协议文件，可放这里，tracker 从协议 re-export 或独立声明均可；以编译通过为准）。

`packages/engine/src/driver/types.ts`：`AgentDriverOptions` 加
```ts
  /** 2026-12-27 subagent-view — task 工具的派发登记盒（driver 回填 tracker）。 */
  subagentTrackBox?: { current?: import("./subagent-tracker.js").SubagentTrackPort };
```

`packages/engine/src/driver/session.ts`：在 `const stopTreeBox: ... = {};` 旁加
```ts
  const subagentTrackBox: { current?: import("./subagent-tracker.js").SubagentTrackPort } = {};
```
传给 `buildToolSet({...})`（`subagentTrack: subagentTrackBox`）与 `createAgentDriver({... subagentTrackBox, ...})`。

`packages/engine/src/driver/agent-driver.ts`：在 `const stopTree = new StopCoordinator();` 附近加

```ts
  // 2026-12-27 subagent-view — 子代理运行表（status.subagents 的数据源）。
  const subagentTracker = createSubagentTracker({ onChange: () => emit() });
  if (o.subagentTrackBox !== undefined) o.subagentTrackBox.current = subagentTracker;
```
`buildStatus()` 返回对象里加（`memorySignature` 附近）：
```ts
      ...(subagentTracker.list().length > 0 ? { subagents: subagentTracker.list() } : {}),
```
文件顶部 import `createSubagentTracker`。

- [ ] **Step 4: 跑测试确认通过** `cd packages/engine && npx vitest run tests/subagent-tracker.test.ts` + `cd packages/engine && npx tsc -p tsconfig.build.json`（编译过）。

- [ ] **Step 5: 提交**

```bash
git add packages/engine/src/driver/subagent-tracker.ts packages/engine/src/protocol/core.ts packages/engine/src/driver/types.ts packages/engine/src/driver/session.ts packages/engine/src/driver/agent-driver.ts packages/engine/tests/subagent-tracker.test.ts
git commit -m "feat(engine): SubagentTracker + DriverStatus.subagents（子代理运行表）"
```

---

### Task 4: engine — task-tool 接线（track/settle/onChildEvent/前台 mailbox/followUp）

**Files:**
- Modify: `packages/engine/src/agents/task-tool-support.ts`（`AgentsTaskToolOptions.subagentTrack?`；`runChild` 加可选 `onEvent`/`steering`）
- Modify: `packages/engine/src/agents/task-tool.ts`（ctx 透传；前后台两路登记/结算/事件/steer/followUp）
- Modify: `packages/engine/src/services/tools.ts`（`buildToolSet` 把 `subagentTrack` 透传给 `createAgentsTaskTool`）
- Test: `packages/cli/tests/subagent-track.test.ts`（新建）

**Interfaces:**
- Consumes: Task 1 `formatSteerText(content, from)`；Task 2 默认 session；Task 3 `SubagentTrackPort`（`track({id, role, description, sessionId, callId?, steer?, followUp?})`, `settle(id, status)`, `onChildEvent(id, event)`）
- Produces: task 派发时登记 tracker；前台 steer 走 per-dispatch `SteerMailbox`；后台 steer 走 `registry.steer(id, text, "user")`；followUp 走 `runChild({ session: { mode: "resume", id, store }, prompt: text })`

- [ ] **Step 1: 写失败测试** `packages/cli/tests/subagent-track.test.ts`

```ts
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AssistantMessage, ModelClient, ModelInput, Tool } from "@wudao-org/core";
import { createAgentsTaskTool, createSessionRegistry } from "../src/agents/index.js";
import type { AgentRegistry } from "../src/agents/index.js";
import { createSubagentTracker } from "@wudao-org/engine/driver/subagent-tracker";

let root: string;
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), "subtrack-")); });
afterEach(async () => { try { await rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 }); } catch { /* raced */ } });

const answer = (text: string): AssistantMessage => ({ role: "assistant", content: text });
function recording(responses: readonly AssistantMessage[]): ModelClient & { inputs: ModelInput[] } {
  const inputs: ModelInput[] = [];
  let i = 0;
  return {
    inputs,
    async generate(input) { inputs.push({ ...input, messages: [...input.messages] }); const r = responses[i]; i += 1; if (!r) throw new Error("exhausted"); return r; },
  };
}
const ALL_TOOLS: readonly Tool[] = [];
function task(model: ModelClient, registry: AgentRegistry, tracker: ReturnType<typeof createSubagentTracker>): Tool {
  return createAgentsTaskTool({ model, allTools: ALL_TOOLS, registry, workspaceRoot: root, runId: "t", defaultEffort: "off", statsPath: join(root, "stats.json"), subagentTrack: { current: tracker } });
}

describe("task-tool → SubagentTracker 接线", () => {
  it("后台 spawn 登记 bg-N 并在 settle 后变 done；lastTool 来自子代理事件", async () => {
    const tracker = createSubagentTracker();
    const registry = createSessionRegistry();
    const t = task(recording([answer("ok")]), registry, tracker);
    const r = await t.execute({ description: "b", prompt: "p", background: true });
    const list = tracker.list();
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ id: "bg-1", role: "general-purpose", description: "b", status: "running" });
    expect(list[0]!.sessionId).toMatch(/.+/);
    await registry.awaitAgents({ ids: ["bg-1"], mode: "all" });
    expect(tracker.get("bg-1")!.status).toBe("done");
    expect(tracker.get("bg-1")!.callId).toBeDefined();
  });
  it("前台 dispatch 登记 t-N，settle 后 done；running 时 steer 回调可注入用户指令", async () => {
    const tracker = createSubagentTracker();
    const registry = createSessionRegistry();
    const t = task(recording([answer("sync ok")]), registry, tracker);
    const r = await t.execute({ description: "f", prompt: "p" });
    expect(r.content).toContain("ok");
    expect(tracker.get("t-1")!.status).toBe("done");
  });
  it("settled 后 steer → resumed：followUp 以 resume session 跑一轮", async () => {
    const tracker = createSubagentTracker();
    const registry = createSessionRegistry();
    const model = recording([answer("first"), answer("second")]);
    const t = task(model, registry, tracker);
    await t.execute({ description: "b", prompt: "p", background: true });
    await registry.awaitAgents({ ids: ["bg-1"], mode: "all" });
    expect(tracker.steer("bg-1", "follow up")).toBe("resumed");
    await new Promise((r) => setTimeout(r, 30));
    expect(tracker.get("bg-1")!.status).toBe("done");
    expect(model.inputs.length).toBe(2);
    expect(model.inputs[1]!.messages.some((m) => m.role === "user" && m.content.includes("follow up"))).toBe(true);
  });
});
```

> 注：`@wudao-org/engine` 的 subpath 导出若未包含 `driver/subagent-tracker`，按 `packages/engine/package.json` 的 exports 惯例从 `../src/agents/index.js` 或 engine 根导出；亦可把 `createSubagentTracker` 从 `packages/engine/src/agents/index.ts` 再导出供测试用（加一行 export）。

- [ ] **Step 2: 跑测试确认失败** `cd packages/cli && npx vitest run tests/subagent-track.test.ts` → FAIL。

- [ ] **Step 3: 实现**

`packages/engine/src/agents/task-tool-support.ts`：
- `AgentsTaskToolOptions` 加 `readonly subagentTrack?: { current?: import("../driver/subagent-tracker.js").SubagentTrackPort };`
- `runChild` 的 `o` 加两个可选：`readonly onEvent?: (event: LoopEvent) => void;` 与 `readonly steering?: LoopOptions["steering"];`
- `runChild` 里：`const onEvent = ...` 之后改成链式：

```ts
  const baseEvent = ctx.onSubagentUsage !== undefined
    ? subagentEventWithUsage(ctx.onSubagentEvent, ctx.onSubagentUsage, o.model ?? ctx.model)
    : ctx.onSubagentEvent;
  const onEvent = o.onEvent !== undefined
    ? (e: LoopEvent) => { o.onEvent!(e); baseEvent?.(e); }
    : baseEvent;
```
- `loopOptions` 里加 `...(o.steering !== undefined ? { steering: o.steering } : {}),`

`packages/engine/src/agents/task-tool.ts`：
- `executeTask` 的 `ctx` 加 `readonly subagentTrack?: { current?: import("../driver/subagent-tracker.js").SubagentTrackPort };`
- `createAgentsTaskTool` 的 executeTask 调用参数里透传 `...(options.subagentTrack !== undefined ? { subagentTrack: options.subagentTrack } : {}),`
- import：`createSteerMailbox, formatSteerText` 从 `@wudao-org/core`（已在 core 导出）。

**前台分支**（`if (!background)` 块内）改造：

```ts
  if (!background) {
    ctx.recordDispatch(callId, { sessionId: session?.id, settled: false });
    ctx.stopTree?.register?.(callId, session?.id);
    const mailbox = createSteerMailbox();
    const track = ctx.subagentTrack?.current;
    if (track !== undefined && session?.id !== undefined) {
      track.track({
        id: callId, role: profile.id, description, sessionId: session.id, callId,
        ...(ctx.subagentTrack?.currentToolCallId !== undefined ? { toolCallId: ctx.subagentTrack.currentToolCallId } : {}),
        steer: (text: string) => mailbox.submit(formatSteerText(text, "user")),
        followUp: (text: string) => runChild(ctx, {
          childRole, prompt: text, forkFrom: undefined,
          session: { mode: "resume", id: session!.id!, store: session!.store },
          notes: [], model: childModel, allTools: childTools, budgetTurns,
          onEvent: (e: LoopEvent) => track.onChildEvent(callId, e),
        }).then(() => undefined),
      });
    }
    let runInfo: { turns: number; budgetLimited: boolean } | undefined;
    let answer: string;
    try {
      answer = await runChild(ctx, {
        childRole, prompt: childPrompt, forkFrom: undefined, session, notes: meta,
        ...(childApprovals !== undefined ? { childApprovals } : {}),
        model: childModel, allTools: childTools, budgetTurns,
        ...(effortToSend !== undefined ? { effortSent: effortToSend } : {}),
        ...(reportSchema !== undefined ? { finalTool: FINAL_OUTPUT_TOOL_NAME } : {}),
        ...(promptImages !== undefined ? { promptImages } : {}),
        steering: { take: () => mailbox.take() },
        ...(track !== undefined ? { onEvent: (e: LoopEvent) => track.onChildEvent(callId, e) } : {}),
        onResult: (info) => { runInfo = info; },
      });
      track?.settle(callId, "done");
    } catch (err) {
      track?.settle(callId, "failed");
      throw err;
    } finally {
      ctx.stopTree?.settle?.(callId);
    }
    ...
```
（`childPrompt` 等既有变量保持。）

**后台分支**（`spawned = ctx.registry.spawn({...})` 之后，`ctx.recordDispatch(callId, { bgId: spawned.id, ... })` 附近）加：

```ts
  const track = ctx.subagentTrack?.current;
  if (track !== undefined && session?.id !== undefined) {
    track.track({
      id: spawned.id, role: profile.id, description, sessionId: session.id, callId,
      ...(ctx.subagentTrack?.currentToolCallId !== undefined ? { toolCallId: ctx.subagentTrack.currentToolCallId } : {}),
      steer: (text: string) => ctx.registry.steer(spawned.id, text, "user"),
      followUp: (text: string) => runChild(ctx, {
        childRole, prompt: text, forkFrom: undefined,
        session: { mode: "resume", id: session!.id!, store: session!.store },
        notes: [], model: childModel, allTools: childTools, budgetTurns,
        onEvent: (e: LoopEvent) => track.onChildEvent(spawned.id, e),
      }).then(() => undefined),
    });
    // 结算回写：挂到 registry 的 onSettle（spawn 已传 onSettle，这里包一层）
  }
```
> 结算回写：`spawn` 的 spec 已有 `onSettle`（记录 budget 样本）。把 `onSettle` 里追加 `track?.settle(spawned.id, result.aborted === true ? "aborted" : result.ok ? "done" : "failed")`——需要在 spawn 前先定义 `let trackId: string | undefined;` 在 onSettle 里用 `trackId`（spawn 返回后赋值）。同时子代理事件：spawn spec 的 `onEvent` 也包一层 `(e) => { if (trackId !== undefined) track?.onChildEvent(trackId, e); baseEvent?.(e); }`。实现时按 `spawn({...})` 现有 `onSettle`/`onEvent` 写法改：先取 `const baseOnEvent = ctx.onSubagentUsage !== undefined ? subagentEventWithUsage(...) : ctx.onSubagentEvent;`，再包一层。

`packages/engine/src/services/tools.ts`：`buildToolSet` 的 opts 加 `readonly subagentTrack?: { current?: import("../driver/subagent-tracker.js").SubagentTrackPort };`，`createAgentsTaskTool({...})` 里透传 `...(opts.subagentTrack !== undefined ? { subagentTrack: opts.subagentTrack } : {}),`。

- [ ] **Step 4: 跑测试确认通过** `cd packages/cli && npx vitest run tests/subagent-track.test.ts tests/agents-lineage.test.ts tests/agents-task.test.ts` → 全绿。

- [ ] **Step 5: 提交**

```bash
git add packages/engine/src/agents/task-tool-support.ts packages/engine/src/agents/task-tool.ts packages/engine/src/services/tools.ts packages/cli/tests/subagent-track.test.ts
git commit -m "feat(engine): task 派发接 SubagentTracker（前后台登记/结算/事件/前台 mailbox/followUp）"
```

---

### Task 5: engine/server/transport — `subagentHistory` + `subagentSteer` op

**Files:**
- Modify: `packages/engine/src/protocol/core.ts`（`ClientOp` 加两 op）
- Modify: `packages/engine/src/protocol/ops.ts`（结果类型）
- Modify: `packages/engine/src/transport/driver-port.ts`、`client.ts`、`http-sse-client.ts`
- Modify: `packages/engine/src/protocol/wire.ts`（`isRetryableMutation` 加 `subagentSteer`）
- Modify: `packages/server/src/vault.ts`（`isVaultedMutation` 加 `subagentSteer`）
- Modify: `packages/server/src/index.ts`（两个 case）
- Modify: `packages/engine/src/driver/resume.ts`（`projectSubagentHistory`）
- Modify: `packages/engine/src/driver/agent-driver.ts`（两个 driver 方法）
- Modify: `packages/engine/src/driver/contract.ts`（`AgentDriver` 接口两方法）
- Modify: `packages/server/PROTOCOL.md`（两行）
- Test: `packages/engine/tests/subagent-ops.test.ts`、`packages/server/tests/subagent-ops.test.ts`、更新 `packages/web/tests/protocol.test.ts` 与 `packages/server/tests/vaulted-mirror.test.ts` 计数

**Interfaces:**
- Consumes: Task 3 `SubagentTracker`、Task 4 tracker 数据
- Produces:
  - `ClientOp`：`{ op: "subagentHistory"; id: string }`（读，不 vault）、`{ op: "subagentSteer"; id: string; text: string }`（写，vaulted）
  - `SubagentHistoryResult = { ok: true; entries: HistoryEntry[]; cursor: number } | { ok: false; error: string }`
  - `SubagentSteerResult = { ok: true; mode: "steered" | "resumed" } | { ok: false; error: string }`
  - `client.subagentHistory(id)`、`client.subagentSteer(id, text)`
  - `projectSubagentHistory(messages): HistoryEntry[]`

- [ ] **Step 1: 写失败测试**

`packages/engine/tests/subagent-ops.test.ts`（driver 级，用 `createAgentDriver` + 真 `SubagentTracker` 或直接调用 driver 方法）：

```ts
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAgentDriver } from "../src/driver/agent-driver.js";
import { createSubagentTracker } from "../src/driver/subagent-tracker.js";
import { createJsonlSessionStore } from "@wudao-org/core";

let root: string;
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), "subops-")); });
afterEach(async () => { try { await rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 }); } catch { /* raced */ } });

const model = { async generate() { return { role: "assistant" as const, content: "x" }; } };

describe("driver subagentHistory / subagentSteer", () => {
  it("subagentHistory 读 sidechain 并投影（user/assistant 条目）", async () => {
    const tracker = createSubagentTracker();
    const store = createJsonlSessionStore(join(root, ".wudao", "sessions"));
    await store.appendSidechain("s1", { role: "user", content: "brief" });
    await store.appendSidechain("s1", { role: "assistant", content: "answer" });
    tracker.track({ id: "bg-1", role: "coder", description: "d", sessionId: "s1" });
    const driver = createAgentDriver({ model, tools: [], systemPrompt: "s", workspaceRoot: root, subagentTracker: tracker } as never);
    const r = await driver.subagentHistory("bg-1");
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.entries.some((e) => e.kind === "user" && e.text === "brief")).toBe(true);
      expect(r.entries.some((e) => e.kind === "assistant" && e.text === "answer")).toBe(true);
      expect(r.cursor).toBe(2);
    }
  });
  it("subagentSteer 未知 id → ok:false", async () => {
    const tracker = createSubagentTracker();
    const driver = createAgentDriver({ model, tools: [], systemPrompt: "s", workspaceRoot: root, subagentTracker: tracker } as never);
    const r = await driver.subagentSteer("nope", "x");
    expect(r.ok).toBe(false);
  });
  it("subagentSteer 运行中 → steered（走 tracker 的 steer 回调）", async () => {
    const tracker = createSubagentTracker();
    const seen: string[] = [];
    tracker.track({ id: "bg-1", role: "coder", description: "d", sessionId: "s1", steer: (t) => seen.push(t) });
    const driver = createAgentDriver({ model, tools: [], systemPrompt: "s", workspaceRoot: root, subagentTracker: tracker } as never);
    const r = await driver.subagentSteer("bg-1", "go");
    expect(r).toEqual({ ok: true, mode: "steered" });
    expect(seen).toEqual(["go"]);
  });
});
```

10a) `packages/engine/src/driver/types.ts`：`AgentDriverOptions` 加 `subagentTracker?: import("./subagent-tracker.js").SubagentTracker;`（测试直注用；driver 优先用它，否则自建）。
10b) `packages/engine/src/driver/agent-driver.ts`：Task 3 那行改为 `const subagentTracker = o.subagentTracker ?? createSubagentTracker({ onChange: () => emit() });`

`packages/server/tests/subagent-ops.test.ts`（仿 `omega99-316-side-question-op.test.ts` 的 `createUiServer` + `opRoundTrip` 形状，至少钉 3 条）：`subagentHistory` 校验 id 必填 + 透传 + 无 handler 拒答；`subagentSteer` 校验 id/text 必填 + 透传 + 无 handler 拒答。

- [ ] **Step 2: 跑测试确认失败** `cd packages/engine && npx vitest run tests/subagent-ops.test.ts`；`cd packages/server && npx vitest run tests/subagent-ops.test.ts` → FAIL。

- [ ] **Step 3: 实现**

1) `packages/engine/src/protocol/core.ts` 的 `ClientOp` union（`agentRootSwitch` 附近）加：

```ts
  /** 2026-12-27 subagent-view — 读一个子代理的 transcript（读，不 vault）：
   *  sidechain 文件投影成 HistoryEntry[]，cursor=消息数（前端判新内容）。 */
  | { op: "subagentHistory"; id: string }
  /** 2026-12-27 subagent-view — 用户给子代理发消息：运行中=steer（下一次
   *  模型调用生效，[steer from user]）；已结束=resume 该 sidechain 起新一轮。
   *  写副作用，vaulted（steerNow 同族）。 */
  | { op: "subagentSteer"; id: string; text: string }
```

2) `packages/engine/src/protocol/ops.ts` 加：

```ts
/** 2026-12-27 subagent-view — subagentHistory 的回执。 */
export type SubagentHistoryResult =
  | { readonly ok: true; readonly entries: readonly HistoryEntry[]; readonly cursor: number }
  | { readonly ok: false; readonly error: string };

/** 2026-12-27 subagent-view — subagentSteer 的回执。 */
export type SubagentSteerResult =
  | { readonly ok: true; readonly mode: "steered" | "resumed" }
  | { readonly ok: false; readonly error: string };
```
（`HistoryEntry` 从 `./core.js` import，若 ops.ts 尚未 import。）

3) `packages/engine/src/transport/driver-port.ts`（`memoryList` 附近）：

```ts
  /** 2026-12-27 subagent-view — 子代理 transcript 读取。 */
  subagentHistory?(id: string): Promise<unknown>;
  /** 2026-12-27 subagent-view — 用户对子代理的 steer/追问。 */
  subagentSteer?(id: string, text: string): Promise<unknown>;
```

4) `client.ts` 与 `http-sse-client.ts` 各加：

```ts
  /** 2026-12-27 subagent-view: 读子代理 transcript。 */
  subagentHistory(id: string): Promise<SubagentHistoryResult> {
    return this.sendOp<SubagentHistoryResult>({ op: "subagentHistory", id });
  }
  /** 2026-12-27 subagent-view: 给子代理发消息（运行中 steer / 已结束 resume）。 */
  subagentSteer(id: string, text: string): Promise<SubagentSteerResult> {
    return this.sendOp<SubagentSteerResult>({ op: "subagentSteer", id, text });
  }
```
（import 类型；两个文件的 import 行都要加 `SubagentHistoryResult, SubagentSteerResult`。）

5) `packages/engine/src/protocol/wire.ts` 的 `isRetryableMutation`：在 mutation case 里加 `case "subagentSteer":`（带一行注释）。

6) `packages/server/src/vault.ts` 的 `isVaultedMutation`：同样加 `case "subagentSteer":`。

7) `packages/server/src/index.ts` 加两个 case（仿 `memoryList` / `memoryDecide`）：

```ts
        case "subagentHistory": {
          if (opts.driver.subagentHistory === undefined) {
            reply(undefined, "subagentHistory not supported by this driver");
            return;
          }
          if (typeof o.id !== "string" || o.id.trim() === "") {
            reply(undefined, "subagentHistory needs a non-empty id string");
            return;
          }
          void opts.driver.subagentHistory(o.id.trim()).then(
            (r) => reply(r),
            (err) => reply(undefined, errText(err)),
          );
          return;
        }
        case "subagentSteer": {
          if (opts.driver.subagentSteer === undefined) {
            reply(undefined, "subagentSteer not supported by this driver");
            return;
          }
          if (typeof o.id !== "string" || o.id.trim() === "") {
            reply(undefined, "subagentSteer needs a non-empty id string");
            return;
          }
          if (typeof o.text !== "string" || o.text.trim() === "") {
            reply(undefined, "subagentSteer needs a non-empty text string");
            return;
          }
          void opts.driver.subagentSteer(o.id.trim(), o.text).then(
            (r) => reply(r),
            (err) => reply(undefined, errText(err)),
          );
          return;
        }
```

8) `packages/engine/src/driver/resume.ts` 加（`resumeEntries` 之后）：

```ts
/** 2026-12-27 subagent-view — 子代理 transcript 投影（与主会话同一套
 *  HistoryEntry 投影；去掉恢复分隔条）。 */
export function projectSubagentHistory(messages: readonly AgentMessage[]): HistoryEntry[] {
  return buildResumeProjection(messages, "subagent").entries.filter((e) => e.kind !== "divider");
}
```

9) `packages/engine/src/driver/contract.ts` 的 `AgentDriver` 接口加：

```ts
  /** 2026-12-27 subagent-view: 读子代理 transcript（sidechain 投影）。 */
  subagentHistory(id: string): Promise<{ readonly ok: true; readonly entries: readonly HistoryEntry[]; readonly cursor: number } | { readonly ok: false; readonly error: string }>;
  /** 2026-12-27 subagent-view: 给子代理发消息（运行中 steer / 已结束 resume）。 */
  subagentSteer(id: string, text: string): Promise<{ readonly ok: true; readonly mode: "steered" | "resumed" } | { readonly ok: false; readonly error: string }>;
```

10) `packages/engine/src/driver/agent-driver.ts`：options 加 `subagentTracker?: SubagentTracker`（有则用，否则自建——改 Task 3 那行：`const subagentTracker = o.subagentTracker ?? createSubagentTracker({ onChange: () => emit() });`，onChange 仍需 emit——直传时也包：`const tracker = o.subagentTracker ?? createSubagentTracker(); tracker.setOnChange?.(...)` 按实际实现调整；最简单：`createSubagentTracker({ onChange })` 只在自建时；直传的测试用例不依赖 emit）。

driver 对象里加两个方法：

```ts
    async subagentHistory(id: string) {
      const entry = subagentTracker.get(id);
      if (entry === undefined) return { ok: false as const, error: `unknown subagent "${id}"` };
      const store = sessionStore ?? (o.workspaceRoot !== undefined ? createJsonlSessionStore(join(o.workspaceRoot, ".wudao", "sessions")) : undefined);
      if (store === undefined) return { ok: false as const, error: "no session store" };
      const entries = await store.loadSidechainEntries(entry.sessionId);
      const messages = entries.filter((e): e is AgentMessage => "role" in e);
      return { ok: true as const, entries: projectSubagentHistory(messages), cursor: messages.length };
    },
    async subagentSteer(id: string, text: string) {
      try {
        const mode = subagentTracker.steer(id, text);
        emit();
        return { ok: true as const, mode };
      } catch (e) {
        return { ok: false as const, error: e instanceof Error ? e.message : String(e) };
      }
    },
```
（import `projectSubagentHistory`、`AgentMessage` 已有。）

11) `packages/server/PROTOCOL.md` 加两行（表格里 `settingsListModels` 附近）：

```
| subagentHistory | `{"op":"subagentHistory","id":"bg-1"}` | 2026-12-27 subagent-view：读子代理 transcript（sidechain 投影成 HistoryEntry[]）；回执 `{ok:true, entries[], cursor}` 或 `{ok:false, error}`；读面不 vault |
| subagentSteer | `{"op":"subagentSteer","id":"bg-1","text":"…"}` | 2026-12-27 subagent-view：用户给子代理发消息——运行中=steer（`[steer from user]`，下一次模型调用生效）；已结束=resume 其 sidechain 起新一轮；回执 `{ok:true, mode:"steered"\|"resumed"}` 或 `{ok:false, error}`；写面 vaulted |
```

12) census 更新：`packages/web/tests/protocol.test.ts` reads 加 `{ op: "subagentHistory", id: "bg-1" }`，mutations 加 `{ op: "subagentSteer", id: "bg-1", text: "t" }`，`expect(actions.size).toBe(87)` → `89`（注释注明）；`packages/server/tests/vaulted-mirror.test.ts` 同样两表加条目，`expect(actions.size).toBe(72)` → `74`。

- [ ] **Step 4: 跑测试确认通过**

Run: `cd packages/engine && npx vitest run tests/subagent-ops.test.ts && cd ../server && npx vitest run tests/subagent-ops.test.ts tests/vaulted-mirror.test.ts && cd ../web && npx vitest run tests/protocol.test.ts`
Expected: 全绿。

- [ ] **Step 5: 提交**

```bash
git add packages/engine/src/protocol/core.ts packages/engine/src/protocol/ops.ts packages/engine/src/transport/driver-port.ts packages/engine/src/transport/client.ts packages/engine/src/transport/http-sse-client.ts packages/engine/src/protocol/wire.ts packages/server/src/vault.ts packages/server/src/index.ts packages/engine/src/driver/resume.ts packages/engine/src/driver/contract.ts packages/engine/src/driver/agent-driver.ts packages/server/PROTOCOL.md packages/engine/tests/subagent-ops.test.ts packages/server/tests/subagent-ops.test.ts packages/web/tests/protocol.test.ts packages/server/tests/vaulted-mirror.test.ts
git commit -m "feat(engine,server): subagentHistory / subagentSteer 两 op（协议/校验/vault/census）"
```

---

### Task 6: web — `SubagentTabs` + `useSubagentView` + `ChatColumn` 视图切换 + 输入框路由

**Files:**
- Create: `packages/web/src/components/SubagentTabs.tsx`
- Create: `packages/web/src/use-subagent-view.ts`
- Modify: `packages/web/src/components/ChatColumn.tsx`（props 加 `subagentView`；子代理视图渲染；tab 条；输入路由）
- Modify: `packages/web/src/components/InputBox.tsx`（`attachDisabled?: boolean` 禁附件 chip）
- Modify: `packages/web/src/components/App.tsx`（调 hook 并把 `subagentView` 传给 `ChatColumn`）
- Modify: `packages/web/src/styles/20-composer.css`（`.subagent-tabs` / `.subagent-tab` / `.subagent-dot` / `.subagent-role` / `.subagent-close` / `.subagent-head` 样式）
- Test: `packages/web/tests/subagent-tabs.test.tsx`（新建）

**Interfaces:**
- Consumes: Task 5 `client.subagentHistory(id)` / `client.subagentSteer(id, text)`；Task 3 `DriverStatus.subagents`
- Produces: `SubagentTabs`（props `{ subs, selected, onSelect, onClose, now? }`，导出 `SUBAGENT_TAB_TTL_MS`、`visibleSubagents`）、`useSubagentView({ client, sessionId, subs, notify })` → `SubagentView`（`{ subs, visible, selected, entries, select(id|null), close(id), send(text) }`）

- [ ] **Step 1: 写失败测试** `packages/web/tests/subagent-tabs.test.tsx`

```tsx
// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { SubagentTabs, SUBAGENT_TAB_TTL_MS, visibleSubagents } from "../src/components/SubagentTabs.js";
import type { SubagentStatusWire } from "../src/protocol.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | null = null;
const mount = (el: React.ReactElement): HTMLElement => { const c = document.createElement("div"); document.body.appendChild(c); root = createRoot(c); act(() => { root?.render(el); }); return c; };
afterEach(() => { act(() => { root?.unmount(); }); root = null; document.body.innerHTML = ""; });

const sub = (over: Partial<SubagentStatusWire> = {}): SubagentStatusWire => ({
  id: "bg-1", role: "general-purpose", description: "调研", sessionId: "s1", status: "running", startedAt: 1000, ...over,
});

describe("SubagentTabs", () => {
  it("无子代理时不渲染", () => {
    const c = mount(<SubagentTabs subs={[]} selected={null} onSelect={() => {}} onClose={() => {}} />);
    expect(c.querySelector(".subagent-tabs")).toBeNull();
  });
  it("渲染 主对话 + 各子代理（带角色），点选回调", () => {
    const onSelect = vi.fn();
    const c = mount(<SubagentTabs subs={[sub(), sub({ id: "bg-2", role: "coder", status: "done", settledAt: 2000 })]} selected={null} onSelect={onSelect} onClose={() => {}} now={() => 3000} />);
    expect(c.querySelector(".subagent-tabs")).not.toBeNull();
    const tabs = [...c.querySelectorAll("[data-subagent-tab]")];
    expect(tabs.map((t) => t.getAttribute("data-subagent-tab"))).toEqual(["bg-1", "bg-2"]);
    expect(c.textContent).toContain("general-purpose");
    expect(c.textContent).toContain("coder");
    act(() => { (tabs[0]!.querySelector("button") as HTMLButtonElement).click(); });
    expect(onSelect).toHaveBeenCalledWith("bg-1");
  });
  it("已结束的 tab 变灰、带 ✕；180s 后自动消失（选中的不消失）", () => {
    const onClose = vi.fn();
    const done = sub({ id: "bg-2", status: "done", settledAt: 1000 });
    const c = mount(<SubagentTabs subs={[done]} selected={null} onSelect={() => {}} onClose={onClose} now={() => 1000 + SUBAGENT_TAB_TTL_MS + 1} />);
    expect(c.querySelector('[data-subagent-tab="bg-2"]')).toBeNull();
    const c2 = mount(<SubagentTabs subs={[done]} selected={"bg-2"} onSelect={() => {}} onClose={onClose} now={() => 1000 + SUBAGENT_TAB_TTL_MS + 1} />);
    expect(c2.querySelector('[data-subagent-tab="bg-2"]')).not.toBeNull();
    expect(c2.querySelector(".subagent-close")).not.toBeNull();
  });
  it("visibleSubagents 纯函数：running 恒在；settled 在 TTL 内且在选中/未超时", () => {
    const done = sub({ id: "bg-2", status: "done", settledAt: 1000 });
    expect(visibleSubagents([done], null, 1000 + 10)).toHaveLength(1);
    expect(visibleSubagents([done], null, 1000 + SUBAGENT_TAB_TTL_MS + 1)).toHaveLength(0);
    expect(visibleSubagents([done], "bg-2", 1000 + SUBAGENT_TAB_TTL_MS + 1)).toHaveLength(1);
  });
});
```

- [ ] **Step 2: 跑测试确认失败** `cd packages/web && npx vitest run tests/subagent-tabs.test.tsx` → FAIL。

- [ ] **Step 3: 实现**

`packages/web/src/components/SubagentTabs.tsx`（新建）：

```tsx
// 2026-12-27 subagent-view — 底部子代理 tab 条（A 方案：输入框上方）。
// 主对话 + 各子代理（状态点 + bg-N + 角色）。已结束的 tab 变灰、带 ✕；
// 180 秒后自动消失（选中的不自动消失）。没有子代理时不渲染。
import type { SubagentStatusWire } from "../protocol.js";

/** 已结束子代理 tab 的自动消失时长。 */
export const SUBAGENT_TAB_TTL_MS = 180_000;

/** 纯函数：tab 条上可见的子代理（running 恒在；settled 在 TTL 内或在选中态）。 */
export function visibleSubagents(
  subs: readonly SubagentStatusWire[],
  selected: string | null,
  now: number,
): readonly SubagentStatusWire[] {
  return subs.filter((s) => {
    if (s.status === "running") return true;
    if (s.id === selected) return true;
    const settledAt = s.settledAt ?? s.startedAt;
    return now - settledAt <= SUBAGENT_TAB_TTL_MS;
  });
}

const dotClass = (s: SubagentStatusWire): string =>
  s.status === "running" ? "running" : s.status === "done" ? "done" : "failed";

export function SubagentTabs(props: {
  readonly subs: readonly SubagentStatusWire[];
  readonly selected: string | null;
  readonly onSelect: (id: string | null) => void;
  readonly onClose: (id: string) => void;
  readonly now?: () => number;
}): React.JSX.Element | null {
  const { subs, selected, onSelect, onClose, now = Date.now } = props;
  const visible = visibleSubagents(subs, selected, now());
  if (visible.length === 0) return null;
  return (
    <div className="subagent-tabs" role="tablist" aria-label="对话切换">
      <div className={`subagent-tab${selected === null ? " on" : ""}`}>
        <button type="button" role="tab" aria-selected={selected === null} onClick={() => onSelect(null)}>{"主对话"}</button>
      </div>
      {visible.map((s) => {
        const on = selected === s.id;
        return (
          <div
            key={s.id}
            className={`subagent-tab${on ? " on" : ""}${s.status === "running" ? "" : " ended"}`}
            data-subagent-tab={s.id}
          >
            <button type="button" role="tab" aria-selected={on} onClick={() => onSelect(s.id)}>
              <span className={`subagent-dot ${dotClass(s)}`} aria-hidden={true} />
              <span className="subagent-id">{s.id}</span>
              <span className="subagent-role">{s.role}</span>
            </button>
            {s.status !== "running" ? (
              <button type="button" className="subagent-close" aria-label={`关闭 ${s.id} 标签`} onClick={() => onClose(s.id)}>{"✕"}</button>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}
```

`packages/web/src/use-subagent-view.ts`（新建）：

```ts
// 2026-12-27 subagent-view — web 子代理视图状态（按 sessionId 分键——「只有
// 设置是全局的」）。选中/关闭的 tab、子代理 transcript 的拉取（运行中 1s
// 轮询，cursor 变了才换 entries）、输入框发送（subagentSteer）。
import { useCallback, useEffect, useRef, useState } from "react";
import type { HistoryEntry, SubagentStatusWire, UiClient } from "./protocol.js";
import type { NoticeVariant } from "./notice-variant.js";

export interface SubagentView {
  readonly subs: readonly SubagentStatusWire[];
  readonly visible: readonly SubagentStatusWire[];
  readonly selected: string | null;
  readonly entries: readonly HistoryEntry[];
  readonly select: (id: string | null) => void;
  readonly close: (id: string) => void;
  readonly send: (text: string) => void;
}

export function useSubagentView(input: {
  readonly client: UiClient;
  readonly sessionId: string | null;
  readonly subs: readonly SubagentStatusWire[] | undefined;
  readonly notify: (text: string, variant?: NoticeVariant) => void;
}): SubagentView {
  const { client, sessionId, subs, notify } = input;
  const key = sessionId ?? "";
  const [selectedBy, setSelectedBy] = useState<Record<string, string | null>>({});
  const [closedBy, setClosedBy] = useState<Record<string, readonly string[]>>({});
  const [entries, setEntries] = useState<readonly HistoryEntry[]>([]);
  const cursorRef = useRef(-1);
  const all = subs ?? [];
  const closed = closedBy[key] ?? [];
  const selected = selectedBy[key] ?? null;
  const visible = all.filter((s) => !closed.includes(s.id));
  const select = useCallback((id: string | null) => { setSelectedBy((m) => ({ ...m, [key]: id })); }, [key]);
  const close = useCallback((id: string) => {
    setClosedBy((m) => ({ ...m, [key]: [...(m[key] ?? []), id] }));
    setSelectedBy((m) => (m[key] === id ? { ...m, [key]: null } : m));
  }, [key]);
  const target = selected === null ? undefined : all.find((s) => s.id === selected);
  const running = target?.status === "running";
  useEffect(() => {
    if (selected === null) { setEntries([]); setCursor(-1); return; }
    let alive = true;
    const load = (): void => {
      void client.subagentHistory(selected).then((r) => {
        if (!alive || !r.ok) return;
        if (r.cursor !== cursorRef.current) {  // cursor 变了才替换（避免无谓重渲染）
          cursorRef.current = r.cursor;
          setEntries(r.entries);
        }
      }).catch(() => { /* degraded */ });
    };
    load();
    if (!running) return () => { alive = false; };
    const t = setInterval(load, 1000);
    return () => { alive = false; clearInterval(t); };
  }, [client, selected, running]);
  const send = useCallback((text: string) => {
    if (selected === null) return;
    void client.subagentSteer(selected, text).then((r) => {
      if (!r.ok) notify(`发给子代理失败：${r.error}`, "warn");
    }).catch((e: unknown) => notify(`发给子代理失败：${e instanceof Error ? e.message : String(e)}`, "warn"));
  }, [client, selected, notify]);
  return { subs: all, visible, selected, entries, select, close, send };
}
```

> 实现注：`setEntries` 里的 cursor 比较——把 `cursor` 放 ref 里比较（`cursorRef.current !== r.cursor` 才 `setEntries(r.entries)`）以避免闭包陈旧；测试只钉 `subagentHistory` 被调用与 entries 落地。

`packages/web/src/components/InputBox.tsx`：`InputBoxProps` 加 `readonly attachDisabled?: boolean;`；attach chip 的 `disabled={!connected}` 改 `disabled={!connected || props.attachDisabled === true}`（`props` 已解构或按现有风格取）。

`packages/web/src/components/ChatColumn.tsx`：
- props 加 `readonly subagentView: SubagentView;`（import type）。
- 顶部解构 `const sv = props.subagentView;`。
- 会话流区：当 `sv.selected !== null` 时，**替换** `<HistoryList .../>` + `<LiveArea .../>`（保留顶部 BranchBar 等主车道专属的隐藏：`viewingMain` 已判主车道，子代理视图时这些 `viewingMain` 分支照常渲染但 HistoryList 换子代理的）：

```tsx
      {sv.selected !== null ? (
        <div className="subagent-view" data-subagent-view={sv.selected}>
          <div className="subagent-head">
            <span className="who">{sv.selected}</span>
            <span className="meta">{sv.subs.find((s) => s.id === sv.selected)?.role ?? ""} · {sv.subs.find((s) => s.id === sv.selected)?.description ?? ""}</span>
            <button type="button" className="subagent-back" onClick={() => sv.select(null)}>← 主对话</button>
          </div>
          <HistoryList history={sv.entries} notify={notify} />
        </div>
      ) : (
        <HistoryList ...原样... />
      )}
```
（`LiveArea` 仅在 `sv.selected === null` 时渲染。）

- 输入框上方加 tab 条（在 `<SideQaLane .../>` 之前）：

```tsx
          <SubagentTabs subs={sv.visible} selected={sv.selected} onSelect={sv.select} onClose={sv.close} />
```
- InputBox：`onSubmit` 改为

```tsx
          onSubmit={(text, images, files) => {
            if (sv.selected !== null) { sv.send(text); return; }
            return onSubmit(text, images, files);
          }}
```
- `idlePlaceholder`：`sv.selected !== null ? (target?.status === "running" ? \`给 ${sv.selected} 追加指令（下一次模型调用生效）…\` : \`继续 ${sv.selected} 的会话…\`) : composerTip`
- `attachDisabled={sv.selected !== null}`

`packages/web/src/components/App.tsx`：在 `useLaneView` 等 hook 附近加

```tsx
  const subagentView = useSubagentView({ client, sessionId: view.sessionId ?? null, subs: status?.subagents, notify });
```
并把 `subagentView={subagentView}` 传给 `<ChatColumn ... />`。

`packages/web/src/styles/20-composer.css` 追加：

```css
/* 2026-12-27 subagent-view — 底部子代理 tab 条（A 方案：输入框上方）。 */
.subagent-tabs { max-width: calc(var(--content-max) + var(--sp-8)); width: 100%; margin: 0 auto var(--sp-1); display: flex; align-items: center; gap: var(--sp-1); overflow-x: auto; scrollbar-width: none; }
.subagent-tabs::-webkit-scrollbar { width: 0; display: none; }
.subagent-tab { flex: none; display: inline-flex; align-items: center; gap: var(--sp-1); height: var(--ctl-h); padding: 0 var(--sp-2); border: 1px solid var(--hair-1); border-radius: var(--radius-sm); background: var(--surface); color: var(--text-2); font-size: var(--fs-ui); }
.subagent-tab.on { background: var(--accent-weak); color: var(--accent); border-color: var(--accent); font-weight: var(--fw-strong); }
.subagent-tab.ended { opacity: .55; }
.subagent-tab button { border: 0; background: none; color: inherit; font: inherit; cursor: pointer; display: inline-flex; align-items: center; gap: var(--sp-1); padding: 0; }
.subagent-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--text-3); flex: none; }
.subagent-dot.running { background: var(--accent); }
.subagent-dot.done { background: var(--ok); }
.subagent-dot.failed, .subagent-dot.aborted { background: var(--danger); }
.subagent-role { font-size: var(--fs-caption); color: var(--text-3); font-weight: var(--fw-regular); }
.subagent-close { border: 0; background: none; color: var(--text-3); font-size: var(--fs-caption); cursor: pointer; padding: 0 var(--sp-1); }
.subagent-close:hover { color: var(--text-1); }
.subagent-head { display: flex; align-items: center; gap: var(--sp-2); padding: var(--sp-2) var(--sp-3); border: 1px solid var(--hair-1); border-radius: var(--radius-md); background: var(--surface); font-size: var(--fs-ui); }
.subagent-head .who { font-family: var(--mono); font-weight: var(--fw-strong); }
.subagent-head .meta { color: var(--text-3); font-size: var(--fs-caption); }
.subagent-back { margin-left: auto; border: 0; background: none; color: var(--text-2); font-size: var(--fs-caption); cursor: pointer; }
.subagent-back:hover { color: var(--text-1); }
```

- [ ] **Step 4: 跑测试确认通过** `cd packages/web && npx vitest run tests/subagent-tabs.test.tsx`；再跑 `npx tsc -p tsconfig.json --noEmit` 与既有 `tests/provider-tab.test.tsx` 等受影响面（ChatColumn props 变更可能需在测试里补 `subagentView` 夹具——按测试文件的 mock 形状补一个最小 `SubagentView` 对象）。

- [ ] **Step 5: 提交**

```bash
git add packages/web/src/components/SubagentTabs.tsx packages/web/src/use-subagent-view.ts packages/web/src/components/ChatColumn.tsx packages/web/src/components/InputBox.tsx packages/web/src/components/App.tsx packages/web/src/styles/20-composer.css packages/web/tests/subagent-tabs.test.tsx
git commit -m "feat(web): SubagentTabs + useSubagentView + ChatColumn 子代理视图与输入路由"
```

---

### Task 7: web — task 卡徽标 +「查看子代理」+ `summarizeToolCall("task")`

**Files:**
- Modify: `packages/engine/src/services/log.ts`（`summarizeToolCall` 加 `case "task"`）
- Modify: `packages/engine/src/protocol/core.ts`（tool HistoryEntry 加 `subagent?` 字段）
- Modify: `packages/engine/src/driver/agent-driver.ts`（tool_call_finished 的 task 条目附带 `subagent`）
- Modify: `packages/web/src/components/ToolCallCard.tsx`（task 徽标 + 查看按钮）
- Modify: `packages/web/src/components/HistoryList.tsx`（把 `onOpenSubagent` 透传到 ToolCallCard）
- Test: `packages/cli/tests/log.test.ts`（加一条）；`packages/web/tests/subagent-task-card.test.tsx`（新建）

**Interfaces:**
- Consumes: Task 3 tracker（`byToolCallId` + `SubagentTrackPort.currentToolCallId`）、Task 4 tracker 登记（`toolCallId` 携带）
- Produces: `summarizeToolCall("task", { description })` → description；`HistoryEntry`（tool）`subagent?: { id: string; role: string; description: string }`；`ToolCallCard` prop `onOpenSubagent?: (id: string) => void`

- [ ] **Step 1: 写失败测试**

`packages/cli/tests/log.test.ts` 的 `summarizeToolCall` describe 内加：

```ts
  it("task -> description", () => { expect(summarizeToolCall("task", { description: "调研登录" })).toBe("调研登录"); });
```

`packages/web/tests/subagent-task-card.test.tsx`：

```tsx
// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ToolCallCard } from "../src/components/ToolCallCard.js";
import type { HistoryEntry } from "../src/protocol.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | null = null;
const mount = (el: React.ReactElement): HTMLElement => { const c = document.createElement("div"); document.body.appendChild(c); root = createRoot(c); act(() => { root?.render(el); }); return c; };
afterEach(() => { act(() => { root?.unmount(); }); root = null; document.body.innerHTML = ""; });

describe("task 工具卡 — 子代理徽标与查看入口", () => {
  it("task 条目带 subagent → 渲染 bg-1 · role 徽标 +「查看子代理」按钮，点击回调 id", () => {
    const onOpen = vi.fn();
    const entry = { kind: "tool", name: "task", summary: "调研登录", resultPreview: "done", subagent: { id: "bg-1", role: "general-purpose", description: "调研登录" } } as HistoryEntry;
    const c = mount(<ToolCallCard entry={entry as never} onOpenSubagent={onOpen} />);
    expect(c.textContent).toContain("bg-1");
    expect(c.textContent).toContain("general-purpose");
    const btn = [...c.querySelectorAll("button")].find((b) => b.textContent === "查看子代理") as HTMLButtonElement;
    expect(btn).toBeTruthy();
    act(() => { btn.click(); });
    expect(onOpen).toHaveBeenCalledWith("bg-1");
  });
  it("普通 tool 条目无 subagent → 无徽标无按钮", () => {
    const entry = { kind: "tool", name: "read_file", summary: "a.ts", resultPreview: "x" } as HistoryEntry;
    const c = mount(<ToolCallCard entry={entry as never} />);
    expect(c.textContent).not.toContain("查看子代理");
  });
});
```

- [ ] **Step 2: 跑测试确认失败** `cd packages/cli && npx vitest run tests/log.test.ts`；`cd packages/web && npx vitest run tests/subagent-task-card.test.tsx` → FAIL。

- [ ] **Step 3: 实现**

1) `packages/engine/src/services/log.ts` 的 `summarizeToolCall` switch 加：
```ts
    case "task": return get("description");
```

2) `packages/engine/src/protocol/core.ts` 的 tool `HistoryEntry` 加：
```ts
      /** 2026-12-27 subagent-view：task 工具条目携带的子代理身份（徽标 +
       *  「查看子代理」入口）。可选、append-only。 */
      subagent?: { readonly id: string; readonly role: string; readonly description: string };
```

3) `packages/engine/src/driver/agent-driver.ts`：
   - 在 `tool_call_started` 分支（`busyEntries.set(ev.toolCallId, busyTool)` 附近）加：`if (ev.toolName === "task" && o.subagentTrackBox !== undefined) o.subagentTrackBox.currentToolCallId = ev.toolCallId;`
   - 在 `tool_call_finished` 分支清：`if (ev.toolName === "task" && o.subagentTrackBox !== undefined) o.subagentTrackBox.currentToolCallId = undefined;`
   - 在 `appendHistory({ kind: "tool", ... })` 处附带 `subagent` 字段：

```ts
                  const subagentInfo = meta.name === "task" && !ev.isError
                    ? (() => { const s = subagentTracker.byToolCallId(ev.toolCallId); return s === undefined ? undefined : { id: s.id, role: s.role, description: s.description }; })()
                    : undefined;
                  appendHistory({
                    kind: "tool",
                    name: meta.name,
                    summary: meta.summary,
                    isError: ev.isError,
                    resultPreview: ev.result,
                    ...(ev.durationMs !== undefined ? { durationMs: ev.durationMs } : {}),
                    ...(file !== undefined ? { file } : {}),
                    ...(subagentInfo !== undefined ? { subagent: subagentInfo } : {}),
                  });
```
   - 注：`subagentTracker` 是 Task 3 在 driver 里创建的实例；`subagentTrackBox.currentToolCallId` 字段由 Task 3 的 `SubagentTrackPort` 声明。

4) `packages/web/src/components/ToolCallCard.tsx`：`ToolCallCard` props 加 `onOpenSubagent?: (id: string) => void;`；tool 分支：
   - 头行（`<button className="head">` 内）name 之后加徽标 `<span className="subagent-badge">{`${entry.subagent.id} · ${entry.subagent.role}`}</span>`（span 可嵌套）。
   - 「查看子代理」按钮**不能**放 head 内（button 嵌套 button 不合法）——放在 head 之后、`.tc-in` 之前的一行：

```tsx
      {entry.subagent !== undefined && props.onOpenSubagent !== undefined ? (
        <div className="tc-subagent">
          <button type="button" className="open-subagent" onClick={() => props.onOpenSubagent!(entry.subagent!.id)}>查看子代理</button>
        </div>
      ) : null}
```

5) `packages/web/src/components/HistoryList.tsx`：`HistoryList` props 加 `onOpenSubagent?: (id: string) => void;`，透传到 `HistoryItem` → `ToolCallCard`。

6) `packages/web/src/components/ChatColumn.tsx`：给 `<HistoryList ... onOpenSubagent={(id) => sv.select(id)} />` 接线。

7) CSS（20-composer.css 或 10-toolcards.css）：`.subagent-badge` / `.open-subagent` 小样式。

- [ ] **Step 4: 跑测试确认通过** `cd packages/cli && npx vitest run tests/log.test.ts`；`cd packages/web && npx vitest run tests/subagent-task-card.test.tsx`。

- [ ] **Step 5: 提交**

```bash
git add packages/engine/src/services/log.ts packages/engine/src/protocol/core.ts packages/engine/src/driver/agent-driver.ts packages/web/src/components/ToolCallCard.tsx packages/web/src/components/HistoryList.tsx packages/web/src/components/ChatColumn.tsx packages/web/src/styles/20-composer.css packages/cli/tests/log.test.ts packages/web/tests/subagent-task-card.test.tsx
git commit -m "feat(web,engine): task 卡子代理徽标 +「查看子代理」+ summarizeToolCall(task)"
```

---

### Task 8: 收口 — 棘轮帽、全包测试、evals、构建

**Files:**
- Modify: `packages/cli/tests/file-size-discipline.test.ts`（帽：agent-driver / session / tools / server/index / client / http-sse-client / InputBox——按实测 + 理由）
- Modify: 任何因 Task 6/7 改变 props 而红的 web 测试夹具（补 `subagentView` 等）

- [ ] **Step 1: 棘轮门跑一遍，按报红改帽**

Run: `cd packages/cli && npx vitest run tests/file-size-discipline.test.ts`
Expected: 报若干文件超帽；逐个把 `WHITELIST` 的值改成实测行数并写理由（`// <N>=2026-12-27 subagent-view：<加了什么> +<增量>`）。

- [ ] **Step 2: 全包测试**

Run:
```
cd packages/core && npx vitest run
cd ../engine && npx vitest run
cd ../server && npx vitest run
cd ../web && npx vitest run
cd ../evals && npx vitest run
```
Expected: 全绿（改 engine 后先 `pnpm --filter @wudao-org/engine build`；cli 全量在 build 后单独跑）。

- [ ] **Step 3: 提交收口**

```bash
git add packages/cli/tests/file-size-discipline.test.ts
git commit -m "chore: 棘轮帽随 subagent-view 演进"
```

- [ ] **Step 4: 打包装机实机验证**（用户侧）：设置 → 会话里跑一个带 `task` 子代理的任务 → 底部出现 tab 条 → 点开子代理看完整对话 → 输入框给运行中子代理发指令 → 结束后点开追问。

