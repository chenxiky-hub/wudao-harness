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
  // 2026-12-27：切选目标时先清旧 entries（避免上一子代理的 transcript 在新头下闪一帧）。
  // 评审修 1：键含会话 key——子代理 id 按会话计数（t-1/bg-1 跨会话重名），
  // 同 id 在另一会话里也选中时，必须视为换目标（清 entries + 重置 cursor）。
  const loadedForRef = useRef<string | null>(null);
  const all = subs ?? [];
  const closed = closedBy[key] ?? [];
  const selected = selectedBy[key] ?? null;
  const visible = all.filter((s) => !closed.includes(s.id));
  const select = useCallback((id: string | null) => {
    setSelectedBy((m) => ({ ...m, [key]: id }));
    // 2026-12-27 终审 nice-if-cheap：经 task 卡「查看子代理」选中一个曾被
    // ✕ 关闭的 id 时，把它从 closedBy 移除（否则选中了却不在 tab 条里）。
    if (id !== null) {
      setClosedBy((m) => {
        const list = m[key];
        if (list === undefined || !list.includes(id)) return m;
        return { ...m, [key]: list.filter((x) => x !== id) };
      });
    }
  }, [key]);
  const close = useCallback((id: string) => {
    setClosedBy((m) => ({ ...m, [key]: [...(m[key] ?? []), id] }));
    setSelectedBy((m) => (m[key] === id ? { ...m, [key]: null } : m));
  }, [key]);
  const target = selected === null ? undefined : all.find((s) => s.id === selected);
  const running = target?.status === "running";
  useEffect(() => {
    if (selected === null) { setEntries([]); cursorRef.current = -1; loadedForRef.current = null; return; }
    let alive = true;
    const targetKey = `${key}:${selected}`;
    cursorRef.current = -1;
    if (loadedForRef.current !== targetKey) { loadedForRef.current = targetKey; setEntries([]); }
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
    // 评审修 1：key 入依赖——同 id 跨会话选中（A 的 t-1 → B 的 t-1）必须重跑
    // 拉取（否则 A 的 entries 挂在 B 的头下，且 cursorRef 会压掉 B 的更新）。
  }, [client, key, selected, running]);
  const send = useCallback((text: string) => {
    if (selected === null) return;
    void client.subagentSteer(selected, text).then((r) => {
      if (!r.ok) notify(`发给子代理失败：${r.error}`, "warn");
    }).catch((e: unknown) => notify(`发给子代理失败：${e instanceof Error ? e.message : String(e)}`, "warn"));
  }, [client, selected, notify]);
  return { subs: all, visible, selected, entries, select, close, send };
}
