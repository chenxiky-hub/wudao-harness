// 2026-12-27 subagent-view — task-tool → SubagentTracker 接线：
// 后台 spawn 登记 bg-N / 前台 dispatch 登记 t-N；settle 回写状态；子代理事件
// 更新 lastTool/turns；settled 后 steer → followUp 以 resume session 跑一轮。
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AssistantMessage, ModelClient, ModelInput, Tool } from "@wudao-org/core";
import { buildTool } from "@wudao-org/core";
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

async function until(cond: () => boolean, ms = 2000): Promise<void> {
  const start = Date.now();
  while (!(await cond())) {
    if (Date.now() - start > ms) throw new Error("condition not met in time");
    await new Promise((r) => setTimeout(r, 5));
  }
}

/** 修 1 的 gated model：call 1 直接答（首轮 settle）；call 2（resume 轮首调）
 *  挂起等 release()，返回一个 tool call 逼 loop 走下一轮（steer drain 点）；
 *  call 3 答。inputs 记全部请求。 */
function resumeHoldModel(): { readonly model: ModelClient; readonly inputs: ModelInput[]; readonly release: () => void; readonly calls: () => number } {
  const inputs: ModelInput[] = [];
  let call = 0;
  let release: (() => void) | undefined;
  const responses: AssistantMessage[] = [
    answer("first"),
    { role: "assistant", content: "", toolCalls: [{ id: "call-r1", name: "stub", arguments: {} }] },
    answer("third"),
  ];
  return {
    inputs,
    release: () => { const r = release; release = undefined; r?.(); },
    calls: () => call,
    model: {
      async generate(input) {
        inputs.push({ ...input, messages: [...input.messages] });
        call += 1;
        if (call === 2) await new Promise<void>((res) => { release = res; });
        const r = responses[call - 1];
        if (!r) throw new Error("exhausted");
        return r;
      },
    },
  };
}

const stubTool: Tool = buildTool({
  name: "stub",
  description: "stub tool",
  parameters: { type: "object", properties: {} },
  execute: async () => ({ content: "ok" }),
});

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
  it("前台 running 时 steer 走 mailbox：子代理下一模型调用收到 [steer from user]", async () => {
    const tracker = createSubagentTracker();
    const registry = createSessionRegistry();
    // First model call returns a tool call so the child loop takes another turn;
    // the second call must see the steered user turn.
    const responses: AssistantMessage[] = [
      { role: "assistant", content: "", toolCalls: [{ id: "call-1", name: "stub", arguments: {} }] },
      answer("after steer"),
    ];
    let call = 0;
    let release: (() => void) | undefined;
    const inputs: ModelInput[] = [];
    const model: ModelClient = {
      async generate(input) {
        inputs.push({ ...input, messages: [...input.messages] });
        call += 1;
        if (call === 1) await new Promise<void>((r) => { release = r; });
        const r = responses[call - 1];
        if (!r) throw new Error("exhausted");
        return r;
      },
    };
    const stub: Tool = buildTool({
      name: "stub",
      description: "stub tool",
      parameters: { type: "object", properties: {} },
      execute: async () => ({ content: "ok" }),
    });
    const t = createAgentsTaskTool({
      model, allTools: [stub], registry, workspaceRoot: root, runId: "t",
      defaultEffort: "off", statsPath: join(root, "stats.json"), subagentTrack: { current: tracker },
    });
    const run = t.execute({ description: "f", prompt: "p" });
    await new Promise((r) => setTimeout(r, 20));
    expect(tracker.steer("t-1", "redirect now")).toBe("steered");
    release?.();
    const r = await run;
    expect(r.content).toContain("after steer");
    expect(inputs.length).toBe(2);
    expect(inputs[1]!.messages.some((m) => m.role === "user" && m.content.startsWith("[steer from user]") && m.content.includes("redirect now"))).toBe(true);
    expect(tracker.get("t-1")!.status).toBe("done");
  });
  // 修 1（评审）：resume 轮在飞时再 steer——路由必须跟当前活跃轮（原 mailbox
  // 已无人 drain / 原 registry 条目已 settle），二次 steer 不得丢失或抛错。
  it("前台 resume 轮在飞时 steer：落 resume 轮 mailbox，下一模型调用收到", async () => {
    const tracker = createSubagentTracker();
    const registry = createSessionRegistry();
    const h = resumeHoldModel();
    const t = createAgentsTaskTool({
      model: h.model, allTools: [stubTool], registry, workspaceRoot: root, runId: "t",
      defaultEffort: "off", statsPath: join(root, "stats.json"), subagentTrack: { current: tracker },
    });
    await t.execute({ description: "f", prompt: "p" });
    expect(tracker.get("t-1")!.status).toBe("done");
    expect(tracker.steer("t-1", "follow up")).toBe("resumed");
    await until(() => h.calls() >= 2);
    expect(tracker.get("t-1")!.status).toBe("running");
    expect(tracker.steer("t-1", "second")).toBe("steered");
    h.release();
    await until(() => tracker.get("t-1")!.status === "done");
    expect(h.inputs.length).toBe(3);
    expect(h.inputs[2]!.messages.some((m) => m.role === "user" && m.content.includes("second"))).toBe(true);
  });
  it("后台 resume 轮在飞时 steer：不抛 already-settled，落 resume 轮 mailbox", async () => {
    const tracker = createSubagentTracker();
    const registry = createSessionRegistry();
    const h = resumeHoldModel();
    const t = createAgentsTaskTool({
      model: h.model, allTools: [stubTool], registry, workspaceRoot: root, runId: "t",
      defaultEffort: "off", statsPath: join(root, "stats.json"), subagentTrack: { current: tracker },
    });
    await t.execute({ description: "b", prompt: "p", background: true });
    await registry.awaitAgents({ ids: ["bg-1"], mode: "all" });
    expect(tracker.get("bg-1")!.status).toBe("done");
    expect(tracker.steer("bg-1", "follow up")).toBe("resumed");
    await until(() => h.calls() >= 2);
    expect(tracker.get("bg-1")!.status).toBe("running");
    expect(tracker.steer("bg-1", "second")).toBe("steered");
    h.release();
    await until(() => tracker.get("bg-1")!.status === "done");
    expect(h.inputs.length).toBe(3);
    expect(h.inputs[2]!.messages.some((m) => m.role === "user" && m.content.includes("second"))).toBe(true);
  });
});
