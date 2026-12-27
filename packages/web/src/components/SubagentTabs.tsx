// 2026-12-27 subagent-view — 底部子代理 tab 条（A 方案：输入框上方）。
// 主对话 + 各子代理（状态点 + bg-N + 角色）。已结束的 tab 变灰、带 ✕；
// 180 秒后自动消失（选中的不自动消失）。没有子代理时不渲染。
import { useEffect, useRef, useState } from "react";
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

/** tab 条最多直接展示的子代理 tab 数（主对话 + 「更多」另计）。100 个
 *  subagent 时不再横向铺满一条长滚动带：running 与当前选中的永不折叠，
 *  其余收进「更多 N」浮层（菜单内全量可点选）。 */
export const SUBAGENT_TAB_CAP = 8;

/** 纯函数：把可见子代理分成「直接展示的 tab」与「收进更多菜单的」。
 *  优先保住 running 与当前选中（它们最可能是用户想看的），其余按原序。 */
export function splitSubagentTabs(
  visible: readonly SubagentStatusWire[],
  selected: string | null,
  cap: number = SUBAGENT_TAB_CAP,
): { readonly shown: readonly SubagentStatusWire[]; readonly hidden: readonly SubagentStatusWire[] } {
  if (visible.length <= cap) return { shown: visible, hidden: [] };
  const keep = new Set<string>();
  const pick = (s: SubagentStatusWire | undefined): void => {
    if (s !== undefined && keep.size < cap) keep.add(s.id);
  };
  // 选中优先（用户正在看的 tab 永不被折叠），其次 running，再次其余按原序。
  pick(visible.find((s) => s.id === selected));
  for (const s of visible) if (s.status === "running") pick(s);
  for (const s of visible) pick(s);
  return {
    shown: visible.filter((s) => keep.has(s.id)),
    hidden: visible.filter((s) => !keep.has(s.id)),
  };
}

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
  const { shown, hidden } = splitSubagentTabs(visible, selected);
  return (
    <div className="subagent-tabs">
      <div className="subagent-tabs-list" role="tablist" aria-label="对话切换">
        <div className={`subagent-tab${selected === null ? " on" : ""}`}>
          <button type="button" role="tab" aria-selected={selected === null} onClick={() => onSelect(null)}>{"主对话"}</button>
        </div>
        {shown.map((s) => {
          const on = selected === s.id;
          return (
            <div
              key={s.id}
              className={`subagent-tab${on ? " on" : ""}${s.status === "running" ? "" : " ended"}`}
              data-subagent-tab={s.id}
            >
              <button type="button" role="tab" aria-selected={on} onClick={() => onSelect(s.id)} title={s.description}>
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
      {hidden.length > 0 ? (
        <SubagentOverflow
          hidden={hidden}
          selected={selected}
          onSelect={onSelect}
          onClose={onClose}
        />
      ) : null}
    </div>
  );
}

/** 「更多 N」溢出按钮 + 固定定位浮层菜单（菜单列出被折叠的子代理）。
 *  浮层用 position:fixed 锚在按钮上方——.subagent-tabs-list 是横向滚动容器
 *  （overflow-x:auto 会把 absolute 子元素裁掉），fixed 不受其裁剪。 */
function SubagentOverflow(props: {
  readonly hidden: readonly SubagentStatusWire[];
  readonly selected: string | null;
  readonly onSelect: (id: string | null) => void;
  readonly onClose: (id: string) => void;
}): React.JSX.Element {
  const { hidden, selected, onSelect, onClose } = props;
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ readonly left: number; readonly bottom: number } | null>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const close = (): void => { setOpen(false); };
  useEffect(() => {
    if (!open) return;
    const onDown = (e: Event): void => {
      const t = e.target as Node;
      if (btnRef.current?.contains(t) === true) return;
      if (menuRef.current?.contains(t) === true) return;
      close();
    };
    const onKey = (e: KeyboardEvent): void => { if (e.key === "Escape") close(); };
    const onResize = (): void => { close(); };
    document.addEventListener("pointerdown", onDown);
    window.addEventListener("keydown", onKey);
    window.addEventListener("resize", onResize);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", onResize);
    };
  }, [open]);

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        className="subagent-more"
        aria-haspopup="menu"
        aria-expanded={open}
        data-subagent-more={hidden.length}
        onClick={() => {
          if (open) { close(); return; }
          const r = btnRef.current?.getBoundingClientRect();
          if (r !== undefined) {
            const width = Math.min(320, window.innerWidth * 0.8);
            setPos({
              left: Math.max(8, Math.min(r.left, window.innerWidth - width - 8)),
              bottom: window.innerHeight - r.top + 4,
            });
          }
          setOpen(true);
        }}
      >
        {`更多 ${hidden.length}`}
      </button>
      {open ? (
        <div
          ref={menuRef}
          className="menu subagent-more-menu"
          role="menu"
          aria-label="更多子代理"
          style={{ left: `${pos?.left ?? 8}px`, bottom: `${pos?.bottom ?? 8}px` }}
        >
          {hidden.map((s) => (
            <div key={s.id} className="subagent-more-row">
              <button
                type="button"
                role="menuitem"
                className={`menu-item subagent-more-item${s.id === selected ? " on" : ""}${s.status === "running" ? "" : " ended"}`}
                data-subagent-more-item={s.id}
                title={s.description}
                onClick={() => {
                  onSelect(s.id);
                  close();
                }}
              >
                <span className={`subagent-dot ${dotClass(s)}`} aria-hidden={true} />
                <span className="subagent-id">{s.id}</span>
                <span className="subagent-role">{s.role}</span>
              </button>
              {s.status !== "running" ? (
                <button
                  type="button"
                  className="subagent-close"
                  aria-label={`关闭 ${s.id} 标签`}
                  onClick={() => { onClose(s.id); }}
                >
                  {"✕"}
                </button>
              ) : null}
            </div>
          ))}
        </div>
      ) : null}
    </>
  );
}
