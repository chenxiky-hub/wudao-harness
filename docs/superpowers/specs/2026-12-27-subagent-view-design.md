# 子代理视图（过程可见 + 用户可追问/加指令）设计

- **日期**：2026-12-27
- **状态**：用户批准原型后实施
- **原型**：`.superpowers/brainstorm/subagent-tabs-mockup.html`（A 方案定稿）

## 1. 用户的问题（原话）

> 目前，一个会话中，开启subagent之后，我根本看不到subagent的执行过程，也没有办法给每个subagent进行追问和增加指令

## 2. 根因（代码实锤）

| # | 事实 | 位置 |
| --- | --- | --- |
| 1 | 子代理的 LoopEvent（`onSubagentEvent`）只有 CLI 的 TUI 接了；engine driver 没接 | `services/tools.ts:425`（有该选项）；`driver/session.ts` 未传 |
| 2 | web 唯一痕迹是主会话 `busyTools` 的 `name:"subagent"` 行（summary=子代理当前工具名，tail 末 3 行），run 收口即清 | `agent-driver.ts:2163-2177` |
| 3 | 子代理 transcript 默认不落盘：只有显式 `session:"new"` 才写 `side-<id>.jsonl` | `engine/agents/task-tool.ts:337-341`（`args.session === undefined` → 无 session） |
| 4 | 只有模型能用 `message_child` 工具 steer 运行中的 child（registry mailbox）；**用户无入口** | `core/agents/steer.ts` |
| 5 | `registry.status()` 有 id/role/status/callId/parentCallId，**无 description / sessionId**，也没进协议 | `core/agents/registry.ts:184`、`protocol/core.ts`（无 subagents 字段） |
| 6 | 前台子代理（阻塞的 task）没有 steering 通道（`runChild` 的 loopOptions 无 `steering`） | `engine/agents/task-tool-support.ts:242` |
| 7 | `summarizeToolCall("task")` 落 default → 空串（task 的 busy 行入参空白） | `services/log.ts:37` |

## 3. 目标与非目标

**做：**
1. 底部选项卡条（A 方案，输入框上方）：`主对话 | ● bg-1 general-purpose | ● bg-2 coder`；选中子代理 → 主区域显示它的完整对话（与主会话同渲染），运行中实时更新。
2. 输入框发给选中的子代理：运行中=追加指令（下一次模型调用生效）；已结束=继续该子代理会话（resume 其 transcript）。
3. tab 生命周期：运行中常驻；结束后变灰、带 ✕ 手动关，180 秒自动消失（选中的不自动消失）。
4. 前台 + 后台子代理都进 tab；默认 spawn 自动落 transcript（`side-<id>.jsonl`）。
5. 主会话流 task 卡：`bg-1 · role` 徽标 + 实时进度（当前工具/轮次）+「查看子代理」直跳。

**非目标：**
- 不改子代理权限/沙箱/预算语义；不改 `message_child` 现有行为。
- 不把子代理对话混进主会话上下文（主会话只看到 task 工具结果）。
- 子代理视图不支持附件/图片（输入框附件 chip 在子代理视图下禁用）。

## 4. 设计

### 4.1 数据层（engine / core）

**① 子代理运行表** `SubagentTracker`（per-session，driver 内，新文件 `driver/subagent-tracker.ts`）：

```ts
interface SubagentRun {
  readonly id: string;          // 后台=registry 的 bg-N；前台=task 的 callId t-N
  readonly role: string;
  readonly description: string; // task 的 description 参数
  readonly sessionId: string;   // sidechain id（默认 spawn 自动分配）
  status: "running" | "done" | "failed" | "aborted";
  readonly startedAt: number;
  settledAt?: number;
  lastTool?: string;            // 从子代理 LoopEvent 更新
  turns?: number;
}
```

- task-tool 在派发点登记（前台/后台都登记），settle 时更新状态。
- 后台：`registry.spawn` 的 `onSettle` 回写；前台：`runChild` 的 finally 回写。
- 子代理 LoopEvent 按子代理 id 包装接进 tracker（更新 lastTool/turns）。

**② 默认持久化**：`executeTask` 在 `session === undefined` 且非 shareContext fork 时自动分配
`{ mode: "new", id: newSessionId(), store }` → 子代理 transcript 落 `side-<id>.jsonl`
（复用现有 `appendSidechain`，每步 flush——落盘已接近实时）。
- 语义变更钉：`agents-lineage.test.ts` 的「无 child session 不可 resume」随源演进
  （现在只有 fork 源不可 resume）。

**③ 用户 steer 通道**：
- 后台（bg-N）：走 `registry.steer`（现有 mailbox）——加 `from: "user"` 变体，归属文案
  `[steer from user]`（区别于模型的 `[steer from parent]`）。
- 前台（t-N）：给每次派发建 `SteerMailbox`，挂到子代理的 `loopOptions.steering`
  （与后台 registry 的 `childSteering` 同形）。
- 已结束：`resume` 该 sidechain（`session: { mode: "resume", id, store }`）起新一轮，
  状态回 running。

**④ 协议（加性，老 server 零破坏）**：
- `DriverStatus.subagents?: SubagentStatusWire[]`
  （id/role/description/status/sessionId/lastTool/turns）——随 state 帧推（change-detect 同 bgPoll）。
- 新 op `subagentHistory { id }` → `{ ok, entries: HistoryEntry[], cursor }`
  （读 sidechain 文件 → 与主会话同形投影；cursor 供前端判断是否有新内容）。
- 新 op `subagentSteer { id, text }` → `{ ok: true, mode: "steered" | "resumed" } | { ok: false, error }`。

### 4.2 前端（web）

**① 底部 tab 条**（A 方案，输入框上方）——`SubagentTabs` 组件，放在 `ChatColumn` 的 composer 上方：

```
[主对话]  [● bg-1 general-purpose]  [○ bg-2 coder ✕]
```

- 数据源：`status.subagents`（state 帧）+ 当前选中 `viewSub`（App 状态，按 sessionId 分键）。
- 状态点：运行中=accent 实心；已结束=ok 实心灰化；失败/中止=danger。
- tab 上显示角色；已结束的 tab 变灰、带 ✕（手动关）。
- 180 秒自动消失：已结束的子代理 `settledAt + 180s` 到点后从 tab 条移除（前端计时器；
  选中的那个不自动消失，直到切走或手动关）。
- 没有子代理时 tab 条不渲染。

**② 子代理视图**——选中 tab 后，`ChatColumn` 的会话流位换成子代理内容：

- 顶部子代理头：`bg-1 · general-purpose · 描述 · ● 运行中 · ← 主对话`。
- 用同一个 `HistoryList` 渲染 `subagentHistory(id)` 的 entries。
- 运行中轮询 `subagentHistory(id)`（cursor 变了才重渲染）；已结束只拉一次。
- `InputBox` placeholder 换成「给 bg-1 追加指令（下一次模型调用生效）…」/「继续 bg-1 的会话…」；
  提交走 `subagentSteer(id, text)`。
- 发送后：运行中 → 输入框清空 + 子代理流里出现 `[steer from user]` 用户行；
  已结束 → 子代理状态回 running，开始轮询新内容。

**③ 主会话流里的 task 卡**：

- `task` 工具条目：`task` 名旁加 `bg-1 · general-purpose` 徽标 + 右缘「查看子代理」按钮
  （点了切到该子代理 tab）。
- 运行中（busy 行）：显示当前工具名 + 轮次（来自 tracker 的 lastTool/turns）。
- 补 `summarizeToolCall` 的 `task` 分支（用 `description`）。

**④ 输入框路由**：

- `viewSub === null` → 原 `onSubmit`（主会话）。
- `viewSub !== null` → `client.subagentSteer(viewSub, text)`。
- 简化面：子代理视图不支持附件/图片（附件 chip 禁用）。

**⑤ 边界**：

- 切换会话/切到别的 tab 时 `viewSub` 复位到 null（按 sessionId 分键，回该会话时保留其选中）。
- 子代理视图下不显示主会话的 PlanReview / 权限卡等（它们是主车道的）。

## 5. 测试

- core：默认 child session 自动分配（新钉）；`registry.steer` 的 `from: "user"` 归属文案；
  前台 steering mailbox。
- engine：`SubagentTracker`（登记/更新/状态转换）；`subagentHistory` 投影
  （sidechain → HistoryEntry[]）；`subagentSteer` 三态（running 后台/running 前台/settled resume）；
  `DriverStatus.subagents` 字段。
- server：两个新 op 的分发 + 校验；`DriverStatus.subagents` 透传。
- web：`SubagentTabs` 渲染（主对话 + 各子代理 + 状态点 + ✕ + 180s 消失）；子代理视图
  （header + HistoryList + 输入框路由 `subagentSteer`）；task 卡徽标 +「查看子代理」；
  `summarizeToolCall("task")`。
- 语义变更钉：`agents-lineage.test.ts` 的「无 child session 不可 resume」随源演进。

## 6. 影响面

| 文件 | 改动 |
| --- | --- |
| `packages/core/src/agents/{registry,steer,subagent}.ts` | steer 的 from 变体；默认 session 语义 |
| `packages/engine/src/agents/{task-tool,task-tool-support}.ts` | 登记 tracker；默认 session；前台 mailbox |
| `packages/engine/src/driver/{agent-driver,session,lanes}.ts` + 新 `subagent-tracker.ts` | tracker 接线；subagents 状态字段 |
| `packages/engine/src/services/{tools,log}.ts` | onSubagentEvent 接线；summarizeToolCall("task") |
| `packages/engine/src/protocol/{core,ops}.ts`、`packages/server/src/index.ts`、`transport/{client,http-sse-client,driver-port}.ts` | 新 op + 字段 |
| `packages/web/src/components/{ChatColumn,InputBox,HistoryList,ToolCallCard}.tsx` + 新 `SubagentTabs.tsx` | 前端 |

棘轮帽：`agent-driver.ts`(6039)、`server/index.ts`(2853)、`client.ts`(1105)、`http-sse-client.ts`(1127)。
