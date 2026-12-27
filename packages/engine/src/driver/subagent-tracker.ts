// 2026-12-27 subagent-view — per-session 子代理运行表（driver 内）。
// 每次 task 派发（前台 t-N / 后台 bg-N）登记一条；settle 更新状态；子代理
// LoopEvent 更新 lastTool/turns；用户 steer 分两路（running → steer 回调；
// settled → followUp 回调 resume 其 sidechain，状态回 running）。纯内存、
// 零 IO；list() 供 DriverStatus.subagents 推送。
import type { LoopEvent } from "@wudao-org/core";
import type { SubagentStatusWire } from "../protocol/core.js";

// wire 形状的单一真相在 protocol/core（web 经 @wudao-org/engine/protocol 消费）；
// tracker 只 re-export，不另造镜像。
export type { SubagentStatusWire } from "../protocol/core.js";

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
  clear(opts?: { readonly silent?: boolean }): void;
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
    ...(e.callId !== undefined ? { callId: e.callId } : {}),
  });
  return {
    // 2026-12-27 subagent-view Task 7：driver 在 tool_call_started/finished
    // 的 task 分支读写该字段（SubagentTrackPort.currentToolCallId）；显式
    // 声明为可变属性——task-tool 的 execute 同步调用栈内读取它。
    currentToolCallId: undefined,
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
        // 2026-12-27 终审 I3（继承行为，记录在案，不改行为）：running 子代理的
        // steer 只进 mailbox，在子代理下一次模型调用顶部排空（与 registry/
        // mailbox 的「下一模型调用生效」语义一致）。若在飞调用直接收口（最终
        // 回答 / maxTurns），消息不会被追加——用户已见输入清空而 steer 丢失。
        e.steer(text);
        return "steered";
      }
      if (e.followUp === undefined) throw new Error(`subagent ${id} has no transcript to resume`);
      e.status = "running";
      e.settledAt = undefined;
      // 2026-12-27 终审 doc fix：resume 是新一轮——上一轮的 turns/lastTool 不
      // 得冒充本轮进度。
      e.turns = undefined;
      e.lastTool = undefined;
      notify();
      void e.followUp(text).then(
        () => { e.status = "done"; e.settledAt = Date.now(); notify(); },
        () => { e.status = "failed"; e.settledAt = Date.now(); notify(); },
      );
      return "resumed";
    },
    clear(opts) {
      // 空表清空零通知（值不变零帧纪律）；有表才 notify → emit 掉状态帧。
      // { silent: true }：轮换漏斗用——清空须在 swapSessionRuntime 之前且
      // 不触发中途 emit（swap 内部会 emit；中途 emit 会带旧 runtime 或旧表）。
      if (entries.size === 0) return;
      entries.clear();
      if (opts?.silent !== true) notify();
    },
  };
}
