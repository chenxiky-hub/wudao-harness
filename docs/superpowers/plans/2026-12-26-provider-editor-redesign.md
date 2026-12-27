# 供应商设置页重做（整页编辑 + 草稿拉取 + 多选）实现计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task.

**Goal:** 新建供应商不保存即可拉取模型并多选添加；供应商编辑从弹窗改为设置页内整页跳转（带返回）；一次保存落注册表 + API Key。

**Architecture:** 服务端给 `settingsListModels` 加草稿路径（带 baseUrl 不查 profile）；前端 ProviderTab 内部两态（list/detail）整页切换；ModelManagerSection 重写为表格 + 两独立按钮（拉取 / 手动输入）+ 多选候选面板。

**Tech Stack:** TS/React/Node ESM，vitest + jsdom，pnpm workspace。

## Global Constraints

- 只在 `wudao-harness/` 里写代码；绝不 `git add -A`（列文件）。
- 不碰 `pnpm-lock.yaml`。
- 测试连接与拉取模型互不依赖（不自动拉取）。
- 编辑态已有 provider 的拉取/测试路径语义不变（草稿路径只在带 baseUrl 时走）。
- 文件行数帽（`packages/cli/tests/file-size-discipline.test.ts`）：
  `packages/engine/src/driver/settings-ops.ts` 1801、`packages/server/src/index.ts` 2815、
  `packages/engine/src/transport/client.ts` 1102、`http-sse-client.ts` 1124 —
  改这些文件超帽要显式改帽并写明理由；优先把新逻辑放无帽文件。
- 语义变更弧收口：改完重跑相关包全量测试 + 棘轮门。
- 跨包测试前重建 dist（改 engine 源码先 build 再跑 web/cli 测试）。

## File Structure

| 文件 | 职责 | 改动 |
| --- | --- | --- |
| `packages/engine/src/driver/provider-registry-ops.ts` | settingsListModels 实现 | 加草稿路径分支 |
| `packages/engine/src/protocol/core.ts` | op 类型 | settingsListModels 加可选字段 |
| `packages/engine/src/transport/driver-port.ts` | driver 端口签名 | opts 扩字段 |
| `packages/engine/src/transport/client.ts` | WS client | opts 透传 |
| `packages/engine/src/transport/http-sse-client.ts` | HTTP client | opts 透传 |
| `packages/engine/src/driver/settings-ops.ts` | 转发 | 签名同步（可能 +0 行） |
| `packages/server/src/index.ts` | op 分发校验 | provider/baseUrl 二选一 + 新字段校验 |
| `packages/web/src/components/provider-detail-form.tsx` | 模型段 | 重写：表格 + 两按钮 + 多选面板 + 手输行 |
| `packages/web/src/components/ProviderDetail.tsx` | 编辑表单 | 整页布局 + 新建保存落 Key |
| `packages/web/src/components/ProviderTab.tsx` | 列表/编辑两态 | view 状态 + 整页切换 + 返回 |
| `packages/web/src/styles/80-provider.css` | 样式 | 新布局样式 |
| `packages/web/tests/*.test.tsx` | 测试 | 新增 + 随源演进 |

---

### Task 1: 服务端 settingsListModels 草稿路径

**Files:** `packages/engine/src/driver/provider-registry-ops.ts`、`packages/engine/src/protocol/core.ts`、
`packages/engine/src/transport/{driver-port,client,http-sse-client}.ts`、`packages/server/src/index.ts`、
`packages/engine/src/driver/settings-ops.ts`

- 协议 `settingsListModels`：`provider?: string; key?: string; baseUrl?: string; wire?: string; keyless?: boolean`
- `settingsListModels(provider, opts)`：`provider` 可为空串；若 `opts.baseUrl?.trim()` 非空 → 草稿路径：
  - endpoint = baseUrl.trim()（去尾 /）
  - key = opts.key?.trim() ?? ""
  - keyless = opts.keyless === true
  - wire = opts.wire（"anthropic" → /v1/models + x-api-key + anthropic-version；否则 /models + Bearer）
  - key 空且非 keyless → `{ ok:false, state:"no-key", ... }`
  - 其余请求/解析/失败分类与现逻辑同（提取共享 helper 避免重复）
- 原路径（无 baseUrl）：行为不变（provider 必填）。
- server 校验：provider 或 baseUrl 至少一个（否则「settingsListModels needs a provider or baseUrl」）；
  baseUrl 必须 http(s) URL；wire 必须字符串；keyless 必须布尔。
- 测试：engine 单测 + server 校验钉 + 更新 `settings-ops.test.ts` 旧校验断言（provider 必填 → 二选一）。

### Task 2: 前端模型段重写（表格 + 两按钮 + 多选面板）

**Files:** `packages/web/src/components/provider-detail-form.tsx`、`80-provider.css`

- props 增：`baseUrl: string; wire: string; keyless?: boolean; providerForWire: string`（新建态传 ""/表单 id）。
- 表格：表头 `模型名 / 上下文窗口 /（空）`；行：name 输入、ctx 输入（placeholder `继承…`）、✕。
- 工具行：`拉取模型` 按钮（open 时文案 `收起候选`）+ `手动输入` 按钮（常驻）。
- 候选面板：checkbox 行（已添加禁用 + 标签 `已添加`；ctx 缺 → `—`）；底部 `添加所选（N）`。
- 手输行：`模型名…` + `上下文（可空）` + `添加` + `取消`；重名/空名拦截。
- 拉取调用 `settingsListModels(providerForWire, { key: keyDraft.trim() || undefined, baseUrl: baseUrl.trim() || undefined, wire: wire || undefined, keyless })`。
- 失败：面板内 error + `重试`。
- 测试：重写 `provider-detail-form.test.tsx` 的模型段钉；新增多选钉。

### Task 3: 整页编辑 + 新建保存落 Key

**Files:** `packages/web/src/components/ProviderTab.tsx`、`ProviderDetail.tsx`、`80-provider.css`

- ProviderTab：`view` state；`detailOpen`/`.scrim` 弹窗退役（provider 详情用整页），列表/编辑页互斥渲染。
- ProviderDetail：整页布局（头行含 `← 返回`/标题/meta/删除供应商；段：接入、模型、行为；页脚保存/取消）。
- 新建保存：`settingsSaveProvider` 成功后若 `keyDraft.trim() !== ""` 再 `settingsSaveKey(id, key)`；
  回执文案区分有 Key/无 Key。
- 测试：改 `provider-tab.test.tsx` 的弹窗相关钉；新增整页跳转/返回与保存落 Key 钉。

### Task 4: 收口

- 全包测试（engine/web/server/cli 契约面）、棘轮门、evals。
- 装机实机验证（桌面端设置页 → 添加供应商 → 拉取模型 → 多选 → 保存 → 会话模型选择器可见）。
