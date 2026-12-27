import { describe, it, expect } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildTool, createScriptedModel, type ModelClient, type ModelInput, type Tool } from "@wudao-org/core";
import { createAgentDriver } from "../src/driver/agent-driver.js";
import { createSubagentTracker } from "../src/driver/subagent-tracker.js";
import { bindProviderPort, type ProviderPort } from "../src/ports/provider-port.js";

// 引擎单测的最小装配（同 steer-semantics）：driver 的 startRun/错误面只在
// providerPort 取三件——测试脚本模型全给缺席值。
bindProviderPort({
  outputEscalationLadderFor: () => undefined,
  outputLimitEscalateFor: () => undefined,
  formatFallbackTrail: () => "",
} as unknown as ProviderPort);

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
  it("终审 doc fix：settled → resumed 时重置 turns/lastTool（上一轮进度不冒充本轮）", async () => {
    const t = createSubagentTracker();
    t.track({ id: "bg-1", role: "coder", description: "fix", sessionId: "s1", followUp: async () => {} });
    t.onChildEvent("bg-1", { type: "turn_started", turn: 4 } as never);
    t.onChildEvent("bg-1", { type: "tool_call_started", turn: 4, toolCallId: "c1", toolName: "read_file", input: {} } as never);
    expect(t.get("bg-1")!.lastTool).toBe("read_file");
    t.settle("bg-1", "done");
    expect(t.steer("bg-1", "again")).toBe("resumed");
    expect(t.get("bg-1")!.turns).toBeUndefined();
    expect(t.get("bg-1")!.lastTool).toBeUndefined();
    await new Promise((r) => setTimeout(r, 0));
  });
  it("steer 未知 id 抛错", () => {
    const t = createSubagentTracker();
    expect(() => t.steer("nope", "x")).toThrow(/unknown subagent/);
  });
});

// —— driver 接线：tracker 建在 driver 内、box 回填、buildStatus 带 subagents ——

function stubModel(): ModelClient {
  const scripted = createScriptedModel([{ role: "assistant", content: "ok" }]);
  return { generate: (input: ModelInput) => scripted.generate(input) };
}

describe("AgentDriver ↔ SubagentTracker 接线", () => {
  it("subagentTrackBox 被回填为 driver 的 tracker；空表时 buildStatus 不带 subagents 字段", () => {
    const box: { current?: import("../src/driver/subagent-tracker.js").SubagentTrackPort } = {};
    const driver = createAgentDriver({
      systemPrompt: "s",
      summarize: (n: string) => n,
      model: stubModel(),
      tools: [],
      subagentTrackBox: box,
    });
    expect(box.current).toBeDefined();
    expect("subagents" in driver.getStatus()).toBe(false);
    driver.dispose();
  });

  it("track 后 buildStatus 带 subagents（与 tracker.list() 一致）；settle 后状态帧更新", () => {
    const box: { current?: import("../src/driver/subagent-tracker.js").SubagentTrackPort } = {};
    const driver2 = createAgentDriver({
      systemPrompt: "s",
      summarize: (n: string) => n,
      model: stubModel(),
      tools: [],
      subagentTrackBox: box,
    });
    const track = box.current!;
    track.track({ id: "bg-1", role: "coder", description: "fix", sessionId: "s1" });
    const st = driver2.getStatus();
    expect(st.subagents).toHaveLength(1);
    expect(st.subagents![0]).toMatchObject({ id: "bg-1", role: "coder", status: "running", sessionId: "s1" });
    track.settle("bg-1", "done");
    // onChange → emit 重建快照；settle 后的帧里状态立刻可见。
    expect(driver2.getStatus().subagents![0]!.status).toBe("done");
    driver2.dispose();
  });

  it("注入的 subagentTracker 优先于自建（box.current 指向同一实例）", () => {
    const box: { current?: import("../src/driver/subagent-tracker.js").SubagentTrackPort } = {};
    const injected = createSubagentTracker();
    const d = createAgentDriver({
      systemPrompt: "s",
      summarize: (n: string) => n,
      model: stubModel(),
      tools: [],
      subagentTracker: injected,
      subagentTrackBox: box,
    });
    expect(box.current).toBe(injected);
    d.dispose();
  });
});

// —— fix round 1 (review Important): tracker 随 sessionId 轮换清空 + clear 通知 ——
describe("SubagentTracker 会话级：sessionId 轮换清空 + clear 通知", () => {
  it("clear() 触发 onChange 通知（表非空时）", () => {
    let n = 0;
    const t = createSubagentTracker({ onChange: () => { n += 1; } });
    t.clear(); // 空表 clear 零通知（值不变零帧）
    expect(n).toBe(0);
    t.track({ id: "bg-1", role: "coder", description: "fix", sessionId: "s1" });
    const before = n;
    t.clear();
    expect(n).toBe(before + 1);
    expect(t.list()).toHaveLength(0);
  });

  it("clear({ silent: true }) 清空但不通知（轮换漏斗用）", () => {
    let n = 0;
    const t = createSubagentTracker({ onChange: () => { n += 1; } });
    t.track({ id: "bg-1", role: "coder", description: "fix", sessionId: "s1" });
    const before = n;
    t.clear({ silent: true });
    expect(t.list()).toHaveLength(0);
    expect(n).toBe(before);
  });

  it("driver.setSessionId 轮换 → getStatus().subagents 缺席（旧会话条目不清来新会话）", () => {
    const box: { current?: import("../src/driver/subagent-tracker.js").SubagentTrackPort } = {};
    const driver = createAgentDriver({
      systemPrompt: "s",
      summarize: (n: string) => n,
      model: stubModel(),
      tools: [],
      subagentTrackBox: box,
    });
    box.current!.track({ id: "bg-1", role: "coder", description: "fix", sessionId: "s1" });
    expect(driver.getStatus().subagents).toHaveLength(1);
    driver.setSessionId("s-new-session");
    expect("subagents" in driver.getStatus()).toBe(false);
    expect(driver.getStatus().subagents).toBeUndefined();
    driver.dispose();
  });

  it("driver.loadHistory 采纳别的会话（轮换）→ subagents 缺席", () => {
    const box: { current?: import("../src/driver/subagent-tracker.js").SubagentTrackPort } = {};
    const driver = createAgentDriver({
      systemPrompt: "s",
      summarize: (n: string) => n,
      model: stubModel(),
      tools: [],
      subagentTrackBox: box,
    });
    box.current!.track({ id: "t-1", role: "coder", description: "fix", sessionId: "s1" });
    expect(driver.getStatus().subagents).toHaveLength(1);
    driver.loadHistory([{ role: "user", content: "other session" }], "other-session");
    expect(driver.getStatus().subagents).toBeUndefined();
    driver.dispose();
  });

  it("同 id setSessionId（会话内 /switch 分支）= 不轮换 → 条目保留", () => {
    const box: { current?: import("../src/driver/subagent-tracker.js").SubagentTrackPort } = {};
    const driver = createAgentDriver({
      systemPrompt: "s",
      summarize: (n: string) => n,
      model: stubModel(),
      tools: [],
      subagentTrackBox: box,
    });
    const sid = driver.getStatus().sessionId;
    box.current!.track({ id: "bg-1", role: "coder", description: "fix", sessionId: "s1" });
    driver.setSessionId(sid);
    expect(driver.getStatus().subagents).toHaveLength(1);
    driver.dispose();
  });
});

// —— fix round 2 (review Important): clear() 的通知落点须在轮换收口之后 ——
describe("SubagentTracker 会话级：轮换帧一致性（clear 在 runtime swap 之后）", () => {
  it("轮换触发的每一帧（新 sessionId）都已带 fresh runtime（mode/model 复位），无旧会话中间态", () => {
    const box: { current?: import("../src/driver/subagent-tracker.js").SubagentTrackPort } = {};
    const driver = createAgentDriver({
      systemPrompt: "s",
      summarize: (n: string) => n,
      model: stubModel(),
      tools: [],
      subagentTrackBox: box,
    });
    // 把旧会话调到非默认档，并登记一条子代理——旧会话态与 fresh 基线可区分。
    driver.setMode("auto");
    box.current!.track({ id: "bg-1", role: "coder", description: "fix", sessionId: "s1" });
    expect(driver.getStatus().mode).toBe("auto");
    expect(driver.getStatus().subagents).toHaveLength(1);

    const frames: import("../src/driver/types.js").DriverStatus[] = [];
    driver.subscribe(() => frames.push(driver.getStatus()));
    driver.setSessionId("s-new-session");

    const newIdFrames = frames.filter((f) => f.sessionId === "s-new-session");
    expect(newIdFrames.length).toBeGreaterThan(0);
    // clear() 的 notify→emit 若发生在 swapSessionRuntime 之前，首帧会是
    // 「新 sessionId + 旧 mode=auto」的中间态（评审修 2 指出的洞）。
    for (const f of newIdFrames) {
      expect(f.mode).toBe("workspace");
      expect("subagents" in f).toBe(false);
    }
    driver.dispose();
  });

  it("同 id setSessionId 不清 tracker（轮换帧 test 的反面）", () => {
    const box: { current?: import("../src/driver/subagent-tracker.js").SubagentTrackPort } = {};
    const driver = createAgentDriver({
      systemPrompt: "s",
      summarize: (n: string) => n,
      model: stubModel(),
      tools: [],
      subagentTrackBox: box,
    });
    const sid = driver.getStatus().sessionId;
    box.current!.track({ id: "bg-1", role: "coder", description: "fix", sessionId: "s1" });
    driver.setSessionId(sid);
    expect(driver.getStatus().subagents).toHaveLength(1);
    driver.dispose();
  });
});

// —— 2026-12-27 subagent-view Task 7：driver 事件循环把 task 调用与子代理
// 身份对上（tool_call_started 置 currentToolCallId → task-tool 读它登记 →
// tool_call_finished 清并给 tool 条目挂 subagent 身份）——
const wait = (ms = 10) => new Promise((r) => setTimeout(r, ms));
async function until(cond: () => boolean | Promise<boolean>, what: string, timeoutMs = 5000): Promise<void> {
  const start = Date.now();
  await wait();
  while (!(await cond())) {
    if (Date.now() - start > timeoutMs) throw new Error(`timeout waiting for ${what}`);
    await wait();
  }
}

describe("AgentDriver — Task 7：task 条目的 subagent 身份（toolCallId 对账）", () => {
  it("tool_call_started 置 currentToolCallId → 登记 → finished 挂 subagent 并清空", async () => {
    const root = await mkdtemp(join(tmpdir(), "subtrack-t7-"));
    const tracker = createSubagentTracker();
    const box: { current?: import("../src/driver/subagent-tracker.js").SubagentTrackPort } = {};
    const seen: Array<string | undefined> = [];
    // task 桩：execute 同步读 box.current.currentToolCallId（同 task-tool 的读法）
    const taskTool: Tool = buildTool({
      name: "task",
      description: "stub task",
      parameters: { type: "object", properties: { description: { type: "string" } }, required: ["description"] },
      execute: async (args) => {
        const cur = box.current?.currentToolCallId;
        seen.push(cur);
        if (cur !== undefined) {
          box.current!.track({ id: "bg-1", role: "general-purpose", description: String(args.description), sessionId: "s1", toolCallId: cur });
          box.current!.settle("bg-1", "done");
        }
        return { content: "spawned" };
      },
    });
    const model: ModelClient = createScriptedModel([
      { role: "assistant", content: "", toolCalls: [{ id: "tc-1", name: "task", arguments: { description: "调研登录" } }] },
      { role: "assistant", content: "done" },
    ]);
    const driver = createAgentDriver({
      systemPrompt: "s",
      summarize: (n: string, input: Record<string, unknown>) => (n === "task" ? String(input.description ?? "") : n),
      model,
      tools: [taskTool],
      workspaceRoot: root,
      onPermissionAsk: async () => ({ kind: "allow" as const }),
      subagentTrackBox: box,
      subagentTracker: tracker,
    });
    try {
      driver.submit("go");
      await until(() => driver.getStatus().busy === false, "run finishes");
      expect(seen).toEqual(["tc-1"]);
      const toolEntry = driver.getHistory().find((e) => e.kind === "tool") as
        | { kind: "tool"; name: string; subagent?: { id: string; role: string; description: string } }
        | undefined;
      expect(toolEntry?.subagent).toEqual({ id: "bg-1", role: "general-purpose", description: "调研登录" });
      // finished 清空——下一轮 task 不会读到旧值。
      expect(box.current!.currentToolCallId).toBeUndefined();
    } finally {
      driver.dispose();
      await rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
    }
  });

  it("task 失败（isError）→ tool 条目不带 subagent 字段", async () => {
    const root = await mkdtemp(join(tmpdir(), "subtrack-t7-err-"));
    const tracker = createSubagentTracker();
    const box: { current?: import("../src/driver/subagent-tracker.js").SubagentTrackPort } = {};
    const taskTool: Tool = buildTool({
      name: "task",
      description: "stub task",
      parameters: { type: "object", properties: { description: { type: "string" } }, required: ["description"] },
      execute: async () => ({ content: "boom", isError: true }),
    });
    const model: ModelClient = createScriptedModel([
      { role: "assistant", content: "", toolCalls: [{ id: "tc-2", name: "task", arguments: { description: "x" } }] },
      { role: "assistant", content: "done" },
    ]);
    const driver = createAgentDriver({
      systemPrompt: "s",
      summarize: (n: string) => n,
      model,
      tools: [taskTool],
      workspaceRoot: root,
      onPermissionAsk: async () => ({ kind: "allow" as const }),
      subagentTrackBox: box,
      subagentTracker: tracker,
    });
    try {
      driver.submit("go");
      await until(() => driver.getStatus().busy === false, "run finishes");
      const toolEntry = driver.getHistory().find((e) => e.kind === "tool") as { kind: "tool"; isError?: boolean; subagent?: unknown } | undefined;
      expect(toolEntry?.isError).toBe(true);
      expect(toolEntry?.subagent).toBeUndefined();
    } finally {
      driver.dispose();
      await rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
    }
  });
});
