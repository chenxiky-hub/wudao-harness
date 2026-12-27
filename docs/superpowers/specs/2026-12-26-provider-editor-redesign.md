# 供应商设置页重做（弹窗 → 整页编辑）

- **日期**：2026-12-26
- **状态**：用户批准原型后实施
- **原型**：`.superpowers/brainstorm/provider-editor-mockup.html`（v2，本地文件）

## 1. 用户的问题（原话）

> 我发现 provider 增加供应商和模型的操作，交互还是非常别扭，还是得先保存供应商，
> 然后二次点击编辑，才能拉取模型，整个过程太烂了，重新设计设置页面里面的供应商编辑
> 页面和操作

> 这里的组件，布局太难看了，乱七八糟的。每个组件只能有一个功能。我希望不要再弹窗了，
> 在原页面进行跳转，增加返回，你觉得呢

## 2. 根因（当前代码事实）

| # | 事实 | 位置 |
| --- | --- | --- |
| 1 | 创建态「拉取模型」禁用：`disabled={pulling \|\| isCreate}` | `provider-detail-form.tsx:228` |
| 2 | 创建态粘贴的 API Key 不落盘：`save()` isCreate 分支只调 `settingsSaveProvider`，不调 `settingsSaveKey` | `ProviderDetail.tsx:332-355` |
| 3 | 创建态没有 provider 行 → 服务端 `settingsListModels` 无法查 profile（`loadEffectiveProfiles().get(id)`) → 无端点可拉 | `provider-registry-ops.ts:325` |
| 4 | 拉取菜单「选一个候选即成行 → 菜单立刻关闭」：加 5 个模型要开 5 次 | `provider-detail-form.tsx:110-120` |
| 5 | 详情是 480px 弹窗（`.modal-card.pvd`），字段单列、模型行 + 拉取面板 + 手输行都挤在一个滚动体里 | `ProviderTab.tsx:490`、`80-provider.css:96` |

## 3. 目标

1. 新建供应商不保存即可「拉取模型」：用表单当前的 baseUrl / 协议 / Key 现拉。
2. 「拉取模型」「手动输入」「添加所选」「测试连接」各是一个只做一件事的按钮/控件。
3. 拉到的候选一次勾多个，「添加所选（N）」一次成行；已添加的置灰标「已添加」。
4. 目录没给上下文长度就留空（继承供应商默认），行内可补。
5. 一次「保存」落两样：新建时注册表条目 + 表单里粘的 API Key（有才落）。
6. 供应商编辑从弹窗改为设置页内整页跳转：列表 ↔ 编辑页，带「← 返回」。

## 4. 设计

### 4.1 服务端：`settingsListModels` 增草稿路径

协议：`{ op: "settingsListModels"; provider?: string; key?: string; baseUrl?: string; wire?: string; keyless?: boolean }`

- **带 `baseUrl` → 草稿路径**：不查 profile；endpoint = baseUrl；key = `key`（空且非 keyless → `no-key` 态）；
  wire = `wire` 参数（`anthropic` 走 `/v1/models` + x-api-key；否则 `/models` + Bearer）；
  keyless 允许无 key。解析与失败分类复用现逻辑。
- **不带 `baseUrl` → 原路径**，逐字节不变（provider 必填）。
- server 校验：provider 或 baseUrl 至少给一个；baseUrl 必须 http(s) URL；wire 必须字符串；keyless 必须布尔。
- 现有 `settingsListModels(provider, opts)` 签名扩 opts `{ key?, baseUrl?, wire?, keyless? }`，
  client/http-sse-client/driver-port/settings-ops 转发。

### 4.2 前端：整页编辑

- `ProviderTab` 内部两态：`view: "list" | "detail"`。
  - 列表态：搜索 + 「＋ 添加供应商」+ 行列表 + 预设行（原样）。
  - 点行进/「＋ 添加供应商」→ detail 态，整页替换（不再 `.scrim` 弹窗）。
  - 编辑页头行：`← 返回` + 标题 + 状态 meta（新建：`未保存`；编辑：id + `自定义`）+ 编辑态右端 `删除供应商`。
  - 返回/取消 → 列表态。
- `ProviderDetail` 去掉弹窗专用结构（三段式滚动区不再需要；页面本身滚动）。
- 新建态保存：先 `settingsSaveProvider`，成功后若 `keyDraft` 非空再 `settingsSaveKey(id, key)`。
  回执区分：有 Key「已添加供应商 X · Key 已保存」；无 Key「已添加供应商 X —— 保存 Key 后即可使用」。
- 模型段（`ModelManagerSection`）：
  - 表格：表头 `模型名 / 上下文窗口 / （空）`；行内 name（mono）与 ctx 输入 + `✕` 移除。
  - 工具行：`拉取模型`（再点 = 收起候选）与 `手动输入`（展开/收起手输行）两个独立按钮。
  - 手输行：`模型名…` + `上下文（可空）` + `添加` + `取消`；重名/空名拦在「添加」按钮 + 行内错因。
  - 候选面板：checkbox 行（模型名 + ctx 或「—」+ 已添加置灰标），底部 `添加所选（N）`（N=0 禁用）。
    选中后当场勾选即时更新按钮计数；点「添加所选」→ 全部成行、选中清空、面板收起。
  - 拉取失败：面板内错误文本 + `重试` 按钮。
  - 拉取调用：`client.settingsListModels(providerForWire, { key, baseUrl, wire, keyless })`
    - 编辑态：`providerForWire = card.provider`，`baseUrl` 用表单当前值（空则不传 → 回落已存 profile）。
    - 新建态：`providerForWire = ""` 不传（或传表单 id 允许回落已存凭据，按 probeDraft 先例），`baseUrl = 表单 baseUrl`。

### 4.3 保留不变

- 测试连接（编辑态 `settingsTestConnection`；新建态 `settingsProbeDraft`）行为不变；不再自动拉取。
- 测试连接与拉取模型互不依赖。
- 行为段（Persona 绑定 / 推理档绑定）原样搬进新布局。
- 预设行、搜索、invalid 行等列表侧不变。
- persona 详情弹窗仍用 `.modal-card.pvd` 样式（不动 `provider-modal-fit.test.tsx` 的钉）。

## 5. 测试

- engine：`settingsListModels` 草稿路径单测（baseUrl+key+wire 拉成功；无 key 非 keyless → no-key；
  keyless 无 key 成功；anthropic wire 走 /v1/models；失败分类）。
- server：协议校验（provider/baseUrl 至少一个；baseUrl 非 http(s) 拒；wire/keyless 类型）。
- web：
  - 整页编辑：点行进 → 不再有 `.scrim`；有「← 返回」；返回回列表。
  - 新建态「拉取模型」可用，带表单 baseUrl/key 发 settingsListModels。
  - 多选：勾 2 个 → 「添加所选（2）」→ 两行成行，面板收起，已添加置灰。
  - 新建保存：有 Key → settingsSaveProvider + settingsSaveKey 两 op；无 Key → 只 saveProvider，回执「保存 Key 后即可使用」。
  - 手输行：添加/取消/重名拦截。
- 既有测试随源演进（DOM 形状改了：provider-tab/provider-detail/provider-detail-form/arc144）。
