// provider-detail-form — 144 P4 §4 外提（ProviderDetail 拆分保帽）：
//   · DetailField —— 表单字段基元（label + 控件槽，.detail-field 全站唯一
//     形；主文件的九处手写包装收敛到一处）。
//   · ModelManagerSection —— 「模型」段（2026-12-26 供应商编辑页重做：
//     表格 + 两独立按钮「拉取模型」/「手动输入」+ 多选候选面板）。
//     添加/拉取/选中的本地状态随段入居（不属 DetailDraft——save/
//     testConnection 均不读）；draft 行的变更经 onRowChange/onRowRemove/
//     onAddRow 回父（editDraft 的 F4 脏标记留在主文件的单一道上）。
// 2026-12-26 重做要点（spec 2026-12-26-provider-editor-redesign）：
//   · 每个组件只做一件事：「拉取模型」只管拉取（再点 = 收起）；「手动输入」
//     只管展开/收起手输行；「添加所选（N）」只管把勾上的加进已添加列表。
//   · 拉取用表单当前的 baseUrl/wire/key/keyless（草稿路径）——不要求先保存，
//     也不要求先测试连接；空 baseUrl 时回落 provider profile（编辑内置/带
//     已存端点的行）。
//   · 候选面板：每行一个 checkbox（已添加的禁用 + 标「已添加」；目录没给
//     上下文长度就显示「—」，绝不编造数字）；一次勾多个 →「添加所选」。
//   · 拉取失败：面板内错误文本 + 「重试」按钮；「手动输入」常驻在旁边。
import { useState } from "react";
import type { UiClient } from "../protocol.js";
import type { PullCandidate } from "./provider-detail-fields.js";
import { errText } from "./provider-detail-fields.js";

/** The form field primitive: label left, control slot right（.detail-field
 *  是 2026-12-01 provider-page rebuild 的字段形——本基元只收编包装，不改
 *  形）。144 P4 §4：九处手写包装 → 一处。 */
export function DetailField(props: {
  readonly label: string;
  /** 附加类（key-field / pair 等既有修饰位）。 */
  readonly className?: string;
  readonly children: React.ReactNode;
}): React.JSX.Element {
  const { label, className, children } = props;
  return (
    <div className={`detail-field${className !== undefined ? ` ${className}` : ""}`}>
      <span className="detail-field-label">{label}</span>
      {children}
    </div>
  );
}

/** The「模型」段——表格（模型名 / 上下文窗口 / 移除）+ 两独立按钮
 *  （拉取模型 / 手动输入）+ 多选候选面板。2026-12-26 供应商编辑页重做。 */
export function ModelManagerSection(props: {
  readonly client: UiClient;
  readonly isCreate: boolean;
  /** The draft's model rows（live edit——每次变更经 onRowChange 回父）。 */
  readonly rows: readonly { readonly name: string; readonly ctx: string }[];
  /** The key input's live draft（拉取的临时凭据道——空串=回落已存凭据）。 */
  readonly keyDraft: string;
  /** 表单当前的 baseUrl / 协议（草稿拉取用；空 baseUrl = 回落 profile）。 */
  readonly baseUrl: string;
  readonly wire: string;
  /** 该行是否 keyless（本地服务免 Key 拉取）。 */
  readonly keyless?: boolean;
  /** 上下文窗口的继承尾巴（占位提示用，与旧 .model-row-ctx placeholder 同源）。 */
  readonly fallbackWindow?: number;
  /** 拉取请求的 provider 参数：编辑态 = card.provider（回落已存凭据），
   *  新建态 = ""（草稿路径不需要 provider）。 */
  readonly providerForPull: string;
  /** F4 脏标记在父——行变更三缝回父（editDraft 单一道）。 */
  readonly onRowChange: (i: number, patch: Partial<{ name: string; ctx: string }>) => void;
  readonly onRowRemove: (i: number) => void;
  readonly onAddRow: (name: string, ctx: string) => void;
}): React.JSX.Element {
  const { client, rows, keyDraft, baseUrl, wire, keyless, fallbackWindow, providerForPull, onRowChange, onRowRemove, onAddRow } = props;
  // --- 段内本地状态（2026-12-26 重做）-----------------------------------
  // pullOpen: 候选面板展开；phase: idle=未拉 / loading / done / error。
  const [pullOpen, setPullOpen] = useState(false);
  const [pulling, setPulling] = useState(false);
  const [pool, setPool] = useState<readonly PullCandidate[] | null>(null);
  const [pullError, setPullError] = useState<{ readonly state: string; readonly message: string } | null>(null);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  // 手动输入行（独立按钮展开/收起）
  const [manualOpen, setManualOpen] = useState(false);
  const [newName, setNewName] = useState("");
  const [newCtx, setNewCtx] = useState("");

  const configured = new Set(rows.map((r) => r.name.trim()).filter((n) => n !== ""));
  const trimmedName = newName.trim();
  const duplicate = trimmedName !== "" && configured.has(trimmedName);
  const canAdd = trimmedName !== "" && !duplicate;

  /** 拉取 /models：草稿路径（表单 baseUrl/wire/keyless + key）→ 候选池。 */
  const pull = (): void => {
    setPulling(true);
    setPullError(null);
    const opts = {
      ...(keyDraft.trim() !== "" ? { key: keyDraft.trim() } : {}),
      ...(baseUrl.trim() !== "" ? { baseUrl: baseUrl.trim() } : {}),
      ...(wire !== "" ? { wire } : {}),
      ...(keyless === true ? { keyless: true } : {}),
    };
    client
      .settingsListModels(providerForPull, opts)
      .then((r) => {
        if (!r.ok) {
          setPullError({ state: r.state, message: r.message });
          return;
        }
        const seen = new Set<string>();
        setPool(
          r.models.filter((m) => {
            if (m.name === "" || seen.has(m.name)) return false;
            seen.add(m.name);
            return true;
          }),
        );
      })
      .catch((e: unknown) => setPullError({ state: "network", message: errText(e) }))
      .finally(() => setPulling(false));
  };

  const togglePull = (): void => {
    if (pullOpen) {
      setPullOpen(false);
      return;
    }
    setPullOpen(true);
    setSelected(new Set());
    pull();
  };

  const toggleCandidate = (name: string, on: boolean): void => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (on) next.add(name);
      else next.delete(name);
      return next;
    });
  };

  /** 添加所选：勾上的候选全部成行（带其 contextLength，缺则空——继承）。 */
  const addSelected = (): void => {
    const poolList = pool ?? [];
    for (const m of poolList) {
      if (!selected.has(m.name)) continue;
      onAddRow(m.name, m.contextLength != null ? String(m.contextLength) : "");
    }
    setSelected(new Set());
    setPullOpen(false);
  };

  const closeManual = (): void => {
    setNewName("");
    setNewCtx("");
    setManualOpen(false);
  };

  const submitManual = (): void => {
    if (!canAdd) return;
    onAddRow(trimmedName, newCtx.trim());
    setNewName("");
    setNewCtx("");
    setManualOpen(false);
  };

  const selectedCount = selected.size;

  return (
    <div className="model-manager">
      <div className="model-manager-head">{"模型"}</div>
      {rows.length === 0 ? (
        <div className="model-empty">{"还没有配置模型 —— 点「拉取模型」从端点读取可用模型，或点「手动输入」自己加一行。"}</div>
      ) : (
        <div className="model-table">
          <div className="model-thead">
            <span>{"模型名"}</span>
            <span className="model-ctx-col">{"上下文窗口"}</span>
            <span />
          </div>
          {rows.map((row, i) => (
            <div key={i} className="model-row">
              <input
                type="text"
                className="wudao-input ctl model-row-name"
                aria-label={`模型名 ${row.name.trim() !== "" ? row.name : `第${i + 1}行`}`}
                placeholder="模型名"
                value={row.name}
                onChange={(e) => onRowChange(i, { name: e.target.value })}
              />
              <input
                type="text"
                className="wudao-input ctl model-row-ctx"
                aria-label={`上下文 ${row.name.trim() !== "" ? row.name : `第${i + 1}行`}`}
                inputMode="numeric"
                placeholder={fallbackWindow != null ? `继承 ${fallbackWindow}` : "继承供应商默认"}
                value={row.ctx}
                onChange={(e) => onRowChange(i, { ctx: e.target.value })}
              />
              <button
                type="button"
                className="ctl model-remove"
                aria-label={`移除模型 ${row.name.trim() !== "" ? row.name : `第${i + 1}行`}`}
                onClick={() => onRowRemove(i)}
              >
                {"✕"}
              </button>
            </div>
          ))}
        </div>
      )}

      {/* 两独立按钮：拉取模型（再点 = 收起候选）/ 手动输入（展开/收起手输行）。
          每个按钮只做一件事（用户 2026-12-26 裁定）。 */}
      <div className="model-tool-row">
        <button
          type="button"
          className="ctl model-pull-toggle"
          aria-label="拉取模型"
          aria-expanded={pullOpen}
          disabled={pulling || (baseUrl.trim() === "" && providerForPull === "")}
          onClick={togglePull}
        >
          {pullOpen ? "收起候选" : "拉取模型"}
        </button>
        <button
          type="button"
          className="ctl model-manual-toggle"
          aria-label="手动输入"
          aria-expanded={manualOpen}
          onClick={() => (manualOpen ? closeManual() : setManualOpen(true))}
        >
          {"手动输入"}
        </button>
      </div>

      {/* 手动输入行：展开才出现；提交/取消后收回。 */}
      {manualOpen ? (
        <div className="model-add">
          <input
            type="text"
            className="wudao-input ctl model-add-name"
            aria-label="模型名称"
            placeholder="模型名…"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                submitManual();
              }
            }}
          />
          <input
            type="text"
            className="wudao-input ctl model-add-ctx"
            aria-label="上下文窗口"
            inputMode="numeric"
            placeholder={fallbackWindow != null ? `留空 = 继承 ${fallbackWindow}` : "留空 = 继承供应商默认"}
            value={newCtx}
            onChange={(e) => setNewCtx(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                submitManual();
              }
            }}
          />
          <button
            type="button"
            className="ctl model-add-ok"
            aria-label="添加模型"
            disabled={!canAdd}
            onClick={submitManual}
          >
            {"添加"}
          </button>
          <button type="button" className="ctl model-add-cancel" aria-label="收起手动输入" onClick={closeManual}>
            {"取消"}
          </button>
          {duplicate ? <span className="model-add-hint">{`该名称已配置——「${trimmedName}」在上方模型列表中`}</span> : null}
        </div>
      ) : null}

      {/* 候选面板（多选）：整页宽度里展开；每行 checkbox；底部「添加所选（N）」。 */}
      {pullOpen && (pool !== null || pullError !== null || pulling) ? (
        <div className="model-pull-panel" role="group" aria-label="可用模型">
          {pulling ? (
            <div className="model-pulling">{"正在拉取 /models…"}</div>
          ) : pullError !== null ? (
            <div className="model-pull-error test-result fail" data-state={pullError.state}>
              <span>{pullError.message}</span>
              <button type="button" className="ctl" onClick={pull}>
                {"重试"}
              </button>
            </div>
          ) : (
            <>
              <div className="model-pull-head">
                <span>{"可用模型"}</span>
                <span>{`${pool?.length ?? 0} 个`}</span>
              </div>
              <div className="model-pull-list">
                {(pool ?? []).map((m) => {
                  const have = configured.has(m.name);
                  return (
                    <label key={m.name} className={`model-pull-opt${have ? " have" : ""}`}>
                      <input
                        type="checkbox"
                        checked={selected.has(m.name)}
                        disabled={have}
                        onChange={(e) => toggleCandidate(m.name, e.target.checked)}
                      />
                      <span className="model-pull-opt-name">{m.name}</span>
                      <span className="model-pull-opt-ctx">{m.contextLength != null ? m.contextLength : "—"}</span>
                      {have ? <span className="model-pull-opt-tag">{"已添加"}</span> : null}
                    </label>
                  );
                })}
              </div>
              <div className="model-pull-foot">
                <span>{selectedCount > 0 ? `已选 ${selectedCount} 个` : "勾选要添加的模型"}</span>
                <button type="button" className="ctl model-add-selected" disabled={selectedCount === 0} onClick={addSelected}>
                  {`添加所选（${selectedCount}）`}
                </button>
              </div>
            </>
          )}
        </div>
      ) : null}
    </div>
  );
}
