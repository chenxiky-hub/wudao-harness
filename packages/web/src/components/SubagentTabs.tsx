// 2026-12-27 subagent-view — 底部子代理 tab 条（A 方案：输入框上方）。
// 主对话 + 各子代理（状态点 + bg-N + 角色）。已结束的 tab 变灰、带 ✕；
// 180 秒后自动消失（选中的不自动消失）。没有子代理时不渲染。
import { useEffect, useState } from "react";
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
  s.status === "running" ? "running" : s.status === "done" ? "done" : s.status === "aborted" ? "aborted" : "failed";

export function SubagentTabs(props: {
  readonly subs: readonly SubagentStatusWire[];
  readonly selected: string | null;
  readonly onSelect: (id: string | null) => void;
  readonly onClose: (id: string) => void;
  readonly now?: () => number;
}): React.JSX.Element | null {
  const { subs, selected, onSelect, onClose, now = Date.now } = props;
  const visible = visibleSubagents(subs, selected, now());
  // 2026-12-27 评审修 1（次要）：TTL 过期需要一次重渲染才生效——在有「会过期
  // 的已结束 tab」时定时到最早到期点触发一帧（选中的不设闹钟：它永不过期）。
  const [, setTick] = useState(0);
  const expiring = visible.filter((s) => s.status !== "running" && s.id !== selected);
  useEffect(() => {
    if (expiring.length === 0) return;
    const earliest = Math.min(...expiring.map((s) => (s.settledAt ?? s.startedAt) + SUBAGENT_TAB_TTL_MS));
    const wait = Math.max(0, earliest - now()) + 1;
    const t = setTimeout(() => setTick((n) => n + 1), wait);
    return () => clearTimeout(t);
  }, [subs, selected, now, expiring.length]);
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
