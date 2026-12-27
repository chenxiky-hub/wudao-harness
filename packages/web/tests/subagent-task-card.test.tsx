// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ToolCallCard } from "../src/components/ToolCallCard.js";
import { HistoryList } from "../src/components/HistoryList.js";
import { LiveArea } from "../src/components/LiveArea.js";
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
  it("HistoryList 透传 onOpenSubagent → task 卡的按钮可点", () => {
    const onOpen = vi.fn();
    const entry = { kind: "tool", name: "task", summary: "调研登录", resultPreview: "done", subagent: { id: "bg-1", role: "general-purpose", description: "调研登录" } } as HistoryEntry;
    const c = mount(<HistoryList history={[entry]} onOpenSubagent={onOpen} />);
    const btn = [...c.querySelectorAll("button")].find((b) => b.textContent === "查看子代理") as HTMLButtonElement;
    expect(btn).toBeTruthy();
    act(() => { btn.click(); });
    expect(onOpen).toHaveBeenCalledWith("bg-1");
  });
});

// ---------------------------------------------------------------------------
// 2026-12-27 终审 I4 — 运行中 task 卡的子代理实时进度（lastTool · 第 N 轮）
// ---------------------------------------------------------------------------
describe("LiveArea 运行中 task 卡 — 子代理进度", () => {
  it("busy task 行 + 匹配的 running 子代理（lastTool/turns）→ 渲染进度行", () => {
    const live = {
      reasoning: "", answer: "",
      busyTools: [{ name: "task", summary: "调研登录" }],
    };
    const subs = [{
      id: "bg-1", role: "general-purpose", description: "调研登录", sessionId: "s1",
      status: "running" as const, startedAt: 1, lastTool: "read_file", turns: 3,
    }];
    const c = mount(<LiveArea live={live} history={[]} subagents={subs} />);
    expect(c.querySelector(".tc-progress")?.textContent).toBe("read_file · 第 3 轮");
  });
  it("lastTool 缺席时只显轮次；两者皆空不渲染进度行", () => {
    const live = { reasoning: "", answer: "", busyTools: [{ name: "task", summary: "调研" }] };
    const base = { id: "bg-1", role: "general-purpose", description: "调研", sessionId: "s1", status: "running" as const, startedAt: 1 };
    const c = mount(<LiveArea live={live} history={[]} subagents={[{ ...base, turns: 2 }]} />);
    expect(c.querySelector(".tc-progress")?.textContent).toBe("第 2 轮");
    const c2 = mount(<LiveArea live={live} history={[]} subagents={[base]} />);
    expect(c2.querySelector(".tc-progress")).toBeNull();
  });
  it("非 task 工具 / 非 running 子代理 / 描述不匹配 → 无进度行", () => {
    const live = { reasoning: "", answer: "", busyTools: [{ name: "shell", summary: "调研" }] };
    const subs = [{ id: "bg-1", role: "general-purpose", description: "调研", sessionId: "s1", status: "running" as const, startedAt: 1, lastTool: "read_file", turns: 3 }];
    const c = mount(<LiveArea live={live} history={[]} subagents={subs} />);
    expect(c.querySelector(".tc-progress")).toBeNull();
    const c2 = mount(<LiveArea live={{ ...live, busyTools: [{ name: "task", summary: "调研" }] }} history={[]} subagents={[{ ...subs[0]!, status: "done" as const }]} />);
    expect(c2.querySelector(".tc-progress")).toBeNull();
  });
});
