// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { SubagentTabs, SUBAGENT_TAB_CAP, SUBAGENT_TAB_TTL_MS, splitSubagentTabs, visibleSubagents } from "../src/components/SubagentTabs.js";
import { useSubagentView } from "../src/use-subagent-view.js";
import { ChatColumn } from "../src/components/ChatColumn.js";
import type { ComposerImageDraft } from "../src/attachments.js";
import { createInputHistory } from "../src/input-state.js";
import type { ComposerView } from "@wudao-org/engine/viewmodel";
import type { SubagentStatusWire, UiClient } from "../src/protocol.js";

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
    // 在 TTL 内的已结束 tab：变灰（.ended）+ 带 ✕（点击回调 onClose）。
    const c3 = mount(<SubagentTabs subs={[done]} selected={null} onSelect={() => {}} onClose={onClose} now={() => 1000 + 10} />);
    const ended = c3.querySelector('[data-subagent-tab="bg-2"]') as HTMLElement;
    expect(ended.classList.contains("ended")).toBe(true);
    const closeBtn = ended.querySelector(".subagent-close") as HTMLButtonElement;
    expect(closeBtn).not.toBeNull();
    act(() => { closeBtn.click(); });
    expect(onClose).toHaveBeenCalledWith("bg-2");
  });
  it("状态点三态：running/done/failed + aborted 走 aborted 类（CSS 有对应红点规则）", () => {
    const c = mount(<SubagentTabs
      subs={[sub({ id: "bg-1" }), sub({ id: "bg-2", status: "done", settledAt: 2000 }), sub({ id: "bg-3", status: "aborted", settledAt: 2000 })]}
      selected={null} onSelect={() => {}} onClose={() => {}} now={() => 3000} />);
    expect(c.querySelector('[data-subagent-tab="bg-1"] .subagent-dot')?.classList.contains("running")).toBe(true);
    expect(c.querySelector('[data-subagent-tab="bg-2"] .subagent-dot')?.classList.contains("done")).toBe(true);
    expect(c.querySelector('[data-subagent-tab="bg-3"] .subagent-dot')?.classList.contains("aborted")).toBe(true);
  });
  it("TTL 到期自动重渲染（无外因重渲时已结束 tab 自动消失）", () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(2000);
      const done = sub({ id: "bg-2", status: "done", settledAt: 1000 });
      const c = mount(<SubagentTabs subs={[done]} selected={null} onSelect={() => {}} onClose={() => {}} now={() => Date.now()} />);
      expect(c.querySelector('[data-subagent-tab="bg-2"]')).not.toBeNull();
      act(() => { vi.advanceTimersByTime(SUBAGENT_TAB_TTL_MS + 10); });
      expect(c.querySelector('[data-subagent-tab="bg-2"]')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
  it("visibleSubagents 纯函数：running 恒在；settled 在 TTL 内且在选中/未超时", () => {
    const done = sub({ id: "bg-2", status: "done", settledAt: 1000 });
    expect(visibleSubagents([done], null, 1000 + 10)).toHaveLength(1);
    expect(visibleSubagents([done], null, 1000 + SUBAGENT_TAB_TTL_MS + 1)).toHaveLength(0);
    expect(visibleSubagents([done], "bg-2", 1000 + SUBAGENT_TAB_TTL_MS + 1)).toHaveLength(1);
  });

  // 2026-12-27 用户反馈 ②：subagent 很多（如 100 个）时不再铺一条长滚动带——
  // 直接展示上限 SUBAGENT_TAB_CAP，其余收进「更多 N」浮层。
  it("100 个子代理：tab 条只直出上限个 + 一个「更多 N」按钮（不是 100 个 tab）", () => {
    const many = Array.from({ length: 100 }, (_, i) => sub({ id: `bg-${i + 1}`, status: "running" }));
    const c = mount(<SubagentTabs subs={many} selected={null} onSelect={() => {}} onClose={() => {}} now={() => 1000} />);
    expect(c.querySelectorAll("[data-subagent-tab]").length).toBe(SUBAGENT_TAB_CAP);
    const more = c.querySelector("[data-subagent-more]") as HTMLButtonElement;
    expect(more).not.toBeNull();
    expect(more.textContent).toContain(`更多 ${100 - SUBAGENT_TAB_CAP}`);
    // 点开「更多」→ 浮层菜单列出被折叠的子代理，点选回调 onSelect。
    const onSelect = vi.fn();
    const c2 = mount(<SubagentTabs subs={many} selected={null} onSelect={onSelect} onClose={() => {}} now={() => 1000} />);
    act(() => { (c2.querySelector("[data-subagent-more]") as HTMLButtonElement).click(); });
    const items = [...c2.querySelectorAll("[data-subagent-more-item]")];
    expect(items.length).toBe(100 - SUBAGENT_TAB_CAP);
    act(() => { (items[0] as HTMLButtonElement).click(); });
    expect(onSelect).toHaveBeenCalledWith(items[0]!.getAttribute("data-subagent-more-item"));
  });
  it("splitSubagentTabs 纯函数：≤cap 原样；>cap 优先保 running 与当前选中", () => {
    const few = [sub({ id: "bg-1" }), sub({ id: "bg-2", status: "done", settledAt: 2000 })];
    expect(splitSubagentTabs(few, null).hidden).toEqual([]);
    const many = Array.from({ length: 12 }, (_, i) => sub({ id: `bg-${i + 1}`, status: "done", settledAt: 2000 }));
    many[10] = sub({ id: "bg-11", status: "running" });
    const split = splitSubagentTabs(many, "bg-12");
    expect(split.shown.length).toBe(SUBAGENT_TAB_CAP);
    expect(split.shown.some((s) => s.id === "bg-11")).toBe(true); // running 保
    expect(split.shown.some((s) => s.id === "bg-12")).toBe(true); // 选中保
    expect(split.hidden.length).toBe(12 - SUBAGENT_TAB_CAP);
  });
});

// ---------------------------------------------------------------------------
// 2026-12-27 subagent-view — useSubagentView（按 sessionId 分键 / 拉取 / 发送）
// ---------------------------------------------------------------------------
interface FakeClient {
  readonly client: UiClient;
  readonly history: ReturnType<typeof vi.fn>;
  readonly steer: ReturnType<typeof vi.fn>;
}
const fakeClient = (over: { entries?: readonly { kind: string; text: string }[]; cursor?: number; steerOk?: boolean } = {}): FakeClient => {
  const history = vi.fn().mockResolvedValue({ ok: true, entries: over.entries ?? [], cursor: over.cursor ?? 2 });
  const steer = vi.fn().mockResolvedValue(over.steerOk === false ? { ok: false, error: "boom" } : { ok: true, mode: "steered" });
  return { client: { subagentHistory: history, subagentSteer: steer } as unknown as UiClient, history, steer };
};

let last: ReturnType<typeof useSubagentView> | null = null;
function Harness(props: { client: UiClient; sessionId: string | null; subs: readonly SubagentStatusWire[]; notify: (t: string, v?: string) => void }): null {
  last = useSubagentView({ client: props.client, sessionId: props.sessionId, subs: props.subs, notify: props.notify as never });
  return null;
}

describe("useSubagentView", () => {
  afterEach(() => { last = null; });
  it("select 后拉取 subagentHistory 并落地 entries；选中态按 sessionId 分键", async () => {
    const fc = fakeClient({ entries: [{ kind: "assistant", text: "子代理回答" }], cursor: 3 });
    const subs = [sub()];
    mount(<Harness client={fc.client} sessionId="sA" subs={subs} notify={() => {}} />);
    await act(async () => { last!.select("bg-1"); });
    expect(last!.selected).toBe("bg-1");
    expect(fc.history).toHaveBeenCalledWith("bg-1");
    expect(last!.entries).toEqual([{ kind: "assistant", text: "子代理回答" }]);
    // 切到会话 B：选中态独立（B 无选中），A 的选中不串。
    await act(async () => { root?.render(<Harness client={fc.client} sessionId="sB" subs={subs} notify={() => {}} />); });
    expect(last!.selected).toBeNull();
    expect(last!.entries).toEqual([]);
  });
  it("终审：select 一个曾被 ✕ 关闭的 id 会把它从 closedBy 移除（tab 条重新显示）", async () => {
    const fc = fakeClient();
    const done = sub({ id: "bg-2", status: "done", settledAt: 2000 });
    mount(<Harness client={fc.client} sessionId="sA" subs={[done]} notify={() => {}} />);
    await act(async () => { last!.close("bg-2"); });
    expect(last!.visible).toEqual([]);
    await act(async () => { last!.select("bg-2"); });
    expect(last!.selected).toBe("bg-2");
    expect(last!.visible.map((s) => s.id)).toEqual(["bg-2"]);
  });
  it("send：选中时调 subagentSteer；失败走 notify(warn)", async () => {
    const fc = fakeClient({ steerOk: false });
    const notify = vi.fn();
    mount(<Harness client={fc.client} sessionId="sA" subs={[sub()]} notify={notify} />);
    await act(async () => { last!.select("bg-1"); });
    await act(async () => { last!.send("再加一条"); });
    expect(fc.steer).toHaveBeenCalledWith("bg-1", "再加一条");
    expect(notify).toHaveBeenCalledWith("发给子代理失败：boom", "warn");
  });
  it("close：从 visible 移除并复位选中（回到主对话）", async () => {
    const fc = fakeClient();
    const done = sub({ id: "bg-2", status: "done", settledAt: 2000 });
    mount(<Harness client={fc.client} sessionId="sA" subs={[done]} notify={() => {}} />);
    await act(async () => { last!.select("bg-2"); });
    await act(async () => { last!.close("bg-2"); });
    expect(last!.visible).toEqual([]);
    expect(last!.selected).toBeNull();
  });
  it("切选到另一个子代理：旧 entries 先清（不闪上一子代理的 transcript）+ 重新拉取", async () => {
    const history = vi.fn()
      .mockResolvedValueOnce({ ok: true, entries: [{ kind: "assistant", text: "A" }], cursor: 1 })
      .mockResolvedValueOnce({ ok: true, entries: [{ kind: "assistant", text: "B" }], cursor: 1 });
    const client = { subagentHistory: history, subagentSteer: vi.fn() } as unknown as UiClient;
    const subs = [sub({ id: "bg-1" }), sub({ id: "bg-2" })];
    mount(<Harness client={client} sessionId="sA" subs={subs} notify={() => {}} />);
    await act(async () => { last!.select("bg-1"); });
    expect(last!.entries).toEqual([{ kind: "assistant", text: "A" }]);
    await act(async () => { last!.select("bg-2"); });
    expect(last!.entries).toEqual([{ kind: "assistant", text: "B" }]);
    expect(history).toHaveBeenLastCalledWith("bg-2");
  });
  it("评审修 1 — 同 id 跨会话（t-1 在 A/B 都被选中）：切会话必须重拉，entries 是 B 的不是 A 的（cursor 相同也不被压掉）", async () => {
    // 三轮回复按调用序：A → B → 回 A。两次 cursor 全同（=1）——旧实现
    // cursorRef 残留会压掉 B 的更新（不重渲）。
    const seq: readonly (readonly { kind: string; text: string }[])[] = [
      [{ kind: "assistant", text: "A的transcript" }],
      [{ kind: "assistant", text: "B的transcript" }],
      [{ kind: "assistant", text: "A的transcript（归来）" }],
    ];
    let call = 0;
    const history = vi.fn().mockImplementation(() => {
      const entries = seq[Math.min(call, seq.length - 1)]!;
      call += 1;
      return Promise.resolve({ ok: true, entries, cursor: 1 });
    });
    const client = { subagentHistory: history, subagentSteer: vi.fn() } as unknown as UiClient;
    const subs = [sub({ id: "t-1", status: "running" })];
    const notify = (): void => {};
    mount(<Harness client={client} sessionId="sA" subs={subs} notify={notify} />);
    await act(async () => { last!.select("t-1"); });
    expect(last!.entries).toEqual([{ kind: "assistant", text: "A的transcript" }]);
    // 切到 SESSION B 并选中同 id 的 t-1（B 自己的）。
    await act(async () => { root?.render(<Harness client={client} sessionId="sB" subs={subs} notify={notify} />); });
    await act(async () => { last!.select("t-1"); });
    expect(last!.entries).toEqual([{ kind: "assistant", text: "B的transcript" }]);
    // 回到 SESSION A：selectedBy["sA"] 仍是 t-1（selected 不变）——effect 必须
    // 因 key 变化重跑，entries 回 A 的（旧实现：不重跑，B 的挂在 A 下）。
    await act(async () => { root?.render(<Harness client={client} sessionId="sA" subs={subs} notify={notify} />); });
    expect(last!.selected).toBe("t-1");
    await act(async () => {});
    expect(last!.entries).toEqual([{ kind: "assistant", text: "A的transcript（归来）" }]);
  });
});

// ---------------------------------------------------------------------------
// 评审修 1 Finding 2 — ChatColumn 级：子代理视图带附件提交必须拒绝（lease 保留 rail）
// ---------------------------------------------------------------------------
function chatColumnFixture(over: Partial<Parameters<typeof ChatColumn>[0]> = {}): Parameters<typeof ChatColumn>[0] {
  const noop = (): void => {};
  return {
    client: {
      branchLeaves: () => Promise.resolve([]),
      memoryList: () => Promise.resolve([]),
    } as unknown as Parameters<typeof ChatColumn>[0]["client"],
    notify: vi.fn(),
    status: null,
    view: {
      capable: false, viewingMain: true, sid: null, key: "", sessionId: null,
      busy: false, history: [], historyEpoch: 0,
      model: undefined, mode: undefined, pendingPermission: null, live: undefined, agentRoot: undefined,
    },
    gateStatus: null,
    viewModel: null,
    composerVM: { mode: { value: "workspace", label: "工作区", next: "auto" }, model: null } as ComposerView,
    recap: { payload: null, onDismiss: noop },
    history: [],
    awaitingNames: [],
    heroLatest: null,
    runningEditPaths: new Set<string>(),
    branchFace: {
      armedEdit: null, branchRefresh: 0, forkBadgeKeys: new Set<string>(), forkEchoText: null,
      armFromTurn: noop, onForkTurn: noop, cancelArmedEdit: noop, onTurnTook: noop,
    },
    drafts: {
      draftRef: { current: "" }, onBufferChange: noop, onImagesChange: noop, onFilesChange: noop,
      imageSeed: null, fileSeed: null, onImageSeedApplied: noop, onFileSeedApplied: noop,
      seedDraft: null, setSeedDraft: noop,
    },
    jump: { onScroll: noop, jump: noop, show: false },
    roots: {
      panelRoot: "/w", agentRoot: "", bootRoot: "", rootCard: null,
      switchPanelRoot: noop, onOpenOtherWorkspace: noop, onAgentRootSwitch: noop, onAgentRootKeep: noop,
    },
    sideLane: { sideQas: [], askSideQuestion: noop, promoteSideQa: noop },
    modelDefaults: { pickModel: noop, persistModelDefault: noop, persistEffortProviderDefault: noop, recentModels: [] },
    chatRef: { current: null },
    busy: false,
    onSubmit: vi.fn(),
    onInterrupt: noop,
    onShield: noop,
    onCycleMode: noop,
    onDraftApplied: noop,
    onMentionApplied: noop,
    onHistoryOpenFile: noop,
    onErrorAction: noop,
    onRecallSteer: noop,
    onSteerNow: noop,
    onDetachTool: noop,
    onPickSession: noop,
    onResumeLatest: noop,
    onAskFromHistory: noop,
    recoveryMorning: null,
    recoveryLine: null,
    commands: [],
    connected: true,
    composerTip: "吩咐悟道——/ 选命令，@ 引用文件",
    uiMode: "advanced",
    editDraft: null,
    mentionArm: null,
    resumeRows: null,
    clearPending: false,
    refreshGateStatus: noop,
    inputHistory: createInputHistory(),
    onInputHistory: noop,
    subagentView: { subs: [], visible: [], selected: null, entries: [], select: noop, close: noop, send: noop },
    ...over,
  };
}

describe("ChatColumn 子代理视图 — 附件提交守卫（评审修 1 Finding 2）", () => {
  it("子代理视图带 staged 图片提交：不调 subagentSteer、不调主 onSubmit、notify warn、文本保留（lease 返回 false）", async () => {
    const file = new File([new Uint8Array([1, 2, 3])], "a.png", { type: "image/png" });
    const draft: ComposerImageDraft = {
      id: "d1", name: "a.png", mediaType: "image/png", byteLength: 3, url: "blob:mock", file,
    };
    const send = vi.fn();
    const notify = vi.fn();
    const mainSubmit = vi.fn();
    const c = mount(
      <ChatColumn
        {...chatColumnFixture({
          notify,
          onSubmit: mainSubmit,
          subagentView: {
            subs: [sub({ id: "bg-1" })], visible: [sub({ id: "bg-1" })], selected: "bg-1", entries: [],
            select: () => {}, close: () => {}, send,
          },
          drafts: {
            ...chatColumnFixture().drafts,
            imageSeed: { drafts: [draft], nonce: 1 },
          },
        })}
      />,
    );
    const ta = c.querySelector("textarea.wudao-input") as HTMLTextAreaElement;
    expect(ta).not.toBeNull();
    // type text so the lease branch has text too
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value")?.set;
      setter?.call(ta, "看这张图");
      ta.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(c.querySelector(".img-rail .img-thumb")).not.toBeNull();
    await act(async () => {
      ta.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    // flush lease (FileReader base64 read + onSubmit promise).
    for (let i = 0; i < 6; i += 1) {
      await act(async () => { await new Promise<void>((r) => { setTimeout(r, 0); }); });
    }
    expect(send).not.toHaveBeenCalled();
    expect(mainSubmit).not.toHaveBeenCalled();
    expect(notify).toHaveBeenCalledWith("子代理视图不支持附件——请切回主对话发送", "warn");
    // lease false: rail + text kept for retry.
    expect(c.querySelector(".img-rail .img-thumb")).not.toBeNull();
    expect((c.querySelector("textarea.wudao-input") as HTMLTextAreaElement).value).toBe("看这张图");
  });
});

// ---------------------------------------------------------------------------
// 2026-12-27 终审 I1/I2 — ChatColumn 子代理视图：占位符（busy 主车道时仍显）
// + 侧车道视图不展示主车道子代理面。
// ---------------------------------------------------------------------------
describe("ChatColumn 子代理视图 — I1 占位符 + I2 侧车道隔离", () => {
  it("I1：主车道 busy 时选中 running 子代理，占位符是子代理提示（不是主车道排队提示）", () => {
    const c = mount(
      <ChatColumn
        {...chatColumnFixture({
          busy: true,
          subagentView: {
            subs: [sub({ id: "bg-1", status: "running" })],
            visible: [sub({ id: "bg-1", status: "running" })],
            selected: "bg-1", entries: [],
            select: () => {}, close: () => {}, send: () => {},
          },
        })}
      />,
    );
    const ta = c.querySelector("textarea.wudao-input") as HTMLTextAreaElement;
    expect(ta.placeholder).toBe("给 bg-1 追加指令（下一次模型调用生效）…");
    expect(ta.placeholder).not.toContain("排队");
  });
  it("I1：选中已结束子代理，占位符是「继续 … 的会话…」", () => {
    const done = sub({ id: "bg-2", status: "done", settledAt: 2000 });
    const c = mount(
      <ChatColumn
        {...chatColumnFixture({
          busy: true,
          subagentView: {
            subs: [done], visible: [done], selected: "bg-2", entries: [],
            select: () => {}, close: () => {}, send: () => {},
          },
        })}
      />,
    );
    const ta = c.querySelector("textarea.wudao-input") as HTMLTextAreaElement;
    expect(ta.placeholder).toBe("继续 bg-2 的会话…");
  });
  it("I2：侧车道视图（viewingMain=false）不渲染子代理 tab 条，也不进子代理视图", () => {
    const c = mount(
      <ChatColumn
        {...chatColumnFixture({
          view: {
            ...chatColumnFixture().view,
            viewingMain: false, sid: "lane-1", key: "lane-1", sessionId: "lane-1",
          },
          subagentView: {
            subs: [sub({ id: "bg-1" })], visible: [sub({ id: "bg-1" })],
            selected: "bg-1", entries: [],
            select: () => {}, close: () => {}, send: () => {},
          },
        })}
      />,
    );
    expect(c.querySelector(".subagent-tabs")).toBeNull();
    expect(c.querySelector(".subagent-view")).toBeNull();
    // 主对话路径照旧（占位符走主车道的 composerTip，不进入子代理提示）。
    const ta = c.querySelector("textarea.wudao-input") as HTMLTextAreaElement;
    expect(ta.placeholder).toBe("吩咐悟道——/ 选命令，@ 引用文件");
    // 子代理视图头也渲染状态点 + 状态词（主车道选中时）。
  });
  it("子代理视图头渲染状态点 + 状态词（running=运行中）", () => {
    const c = mount(
      <ChatColumn
        {...chatColumnFixture({
          subagentView: {
            subs: [sub({ id: "bg-1", status: "running" })],
            visible: [sub({ id: "bg-1", status: "running" })],
            selected: "bg-1", entries: [],
            select: () => {}, close: () => {}, send: () => {},
          },
        })}
      />,
    );
    expect(c.querySelector(".subagent-view .subagent-head .subagent-dot.running")).not.toBeNull();
    expect(c.querySelector(".subagent-head")?.textContent).toContain("运行中");
  });
});
