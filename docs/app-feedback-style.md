# 全站提示与确认弹窗规范（2026-11-18）

> 适用范围：报价、合同、客户、项目、人员、用户管理等全部页面。
> 目标：结束「内联彩色横幅 + 浏览器原生 confirm + 各自手写 toast」并存的状态，操作反馈只保留两类出口：右上角通知中心与统一确认弹窗。

## 1. 通知中心（Toast）

组件：`src/components/common/AppNotifications.tsx`，入口 `NotificationProvider` + `useNotify()`，在 `src/main.tsx` 全局挂载。

### 结构

| 部件 | 规格 |
|---|---|
| 外框 | 白底 97% 不透明、`rounded-xl`、`border-zinc-200/80`、轻投影 + 背景模糊 |
| 图标底盒 | 28px 圆角方盒 + hairline ring；成功 emerald、失败 rose、信息品牌红 |
| 标题 | 12.5px / 500 / `zinc-900` |
| 说明 | 11.5px / 常规 / `zinc-500`，最多两行语义 |
| 关闭 | 右上角 14px 线性 X，`zinc-400 → zinc-600` |
| 进度条 | 底部 2px，按语义色 50% 透明度收缩，悬停/聚焦时暂停 |

### 行为

- 位置固定右上角（`top: 68px`，右 16px），移动端宽度 `calc(100vw - 24px)`；打印隐藏。
- 最多同时 3 条；相同 `dedupeKey` 或相同「语义 + 标题」只保留一条，并重置倒计时。
- 默认时长：成功/信息 3.6s，失败 6s；可传 `durationMs`，`0` 表示不自动消失。
- 入场 200ms 上浮淡入、退场 160ms 淡出；`prefers-reduced-motion` 与打印下关闭动效。
- 每个提示使用 `role="status"`（失败 `role="alert"`），容器 `aria-label="系统通知"`。

### 用法

```tsx
const notify = useNotify();
notify.success("Excel 报价单已开始下载", "本次导出已记录留痕。", { dedupeKey: "quote-export-excel" });
notify.error("保存失败", message, { dedupeKey: "price-book-save-failed" });
notify.info("已继续上次未保存的报价", "需求材料和人工修改均已保留。", { icon: History });
```

### 边界

- 只承载「一次操作的结果」：复制、下载、保存、删除、恢复、提交。
- 页面级持续状态仍用内联说明，不改成 toast：导出被禁用原因、历史版本提示、列表加载失败、表单校验、草稿无法暂存。
- 不再新增内联绿色成功横幅/琥珀错误横幅；同类信息不得另起一套通知组件。

## 2. 统一确认弹窗

组件：`src/components/common/AppConfirm.tsx`，入口 `ConfirmProvider` + `useConfirm()`。

- Promise API：`const confirmed = await confirm({...})`，调用方按 `true/false` 继续业务，不再使用 `window.confirm`。
- 结构沿用报价/合同弹窗规范：白底 16px 圆角、28px 图标底盒、16px 标题、12px 说明、细分隔线、取消在左 / 主操作在右。
- 破坏性操作（删除、作废、停用、撤销、归档）：`tone: "danger"`，rose 图标底盒 + 品牌红 `red-600` 主按钮，默认焦点落在「取消」。
- 非破坏性操作（复制、转为项目、批准）：`tone: "brand"`，默认焦点落在主操作。
- 说明文案写清对象与影响，不写「确定吗？」这类空泛句子。

```tsx
const confirmDialog = useConfirm();
const confirmed = await confirmDialog({
  title: "删除这份报价？",
  description: "将从报价列表和统计中隐藏，物理数据不会删除，之后可在「已删除」中恢复。",
  confirmLabel: "确认删除",
  tone: "danger",
  icon: Trash2,
});
if (confirmed) await deleteQuote.mutateAsync({ quoteId });
```

## 3. 本次覆盖

| 场景 | 改动 |
|---|---|
| 报价详情导出 Excel / 打印 | 去掉常驻绿色横幅，改为成功后 toast（保留下载已留痕说明） |
| 报价详情复制、修订保存、A4 预览失败 | 统一 toast |
| 显式继续未保存报价（列表「进行中的报价」或刷新该草稿 URL） | 删除手写 `QuoteRestoredToast`，改为通知中心；等价目表加载完再提示。「新建报价」入口始终从空白开始，不弹恢复提示 |
| 新建报价生成失败 | toast（保存弹窗内表单错误仍内联） |
| 价目表保存 | 成功/失败 toast |
| 合同复制、下载、保存、状态更新、重新生成、批注操作 | 统一 toast |
| 客户确认单复制、下载、保存、重新生成 | 统一 toast |
| 估算「待确认事项」复制 / 导出 / 飞书 / 回填 | 统一 toast |
| 报价删除/恢复、Agent 令牌撤销/清空 | 统一确认弹窗 + 结果 toast |
| 报价记忆、复盘样本删除 | 统一确认弹窗 |
| 客户拜访删除、员工/项目分配删除、项目移出成员/转正/归档 | 统一确认弹窗 |
| 用户管理取消管理员/设为管理员/禁用/启用/重新批准 | 统一确认弹窗 |
| API 设置停用团队 AI、openJiuwen 停用 | 统一确认弹窗 |
| 通用可编辑列表删除项 | 统一确认弹窗 |

## 4. 验证

- 类型检查：本 lane 改动文件 0 新增错误（基线自身 89 个未合并文件错误不计入）。
- 单元/组件测试：`pnpm test` 715/721 通过；剩余 6 个失败全部位于 `api/services` / `api/routers`（合同迁移函数、AI 设置路由等基线未合并文件），与本轮 UI 改动无关。受影响的 4 个 UI 测试文件（quoteList / quotePriceBook / quoteRetroPanel / quoteBuilderFlow）统一挂载 `AppProviders` 后 42/42 通过。
- 真实客户端：主工作树当前界面 + 本 lane 改动，在本地独立端口跑通登录、导出、进入新建报价、报价删除确认、移动端窄屏。
- 截图：`D:/agent/fde_v2/notify-verify-20261118/screens/`
- 页面冒烟：`/quotes`、`/quotes/builder`、`/quotes/price-book`、`/quotes/agent`、`/quotes/:id`、`/quotes/:id/confirmation`、`/contracts`、`/user-admin`、`/projects`、`/customers` 均无 console/page error。
- 前端产物：验证沙箱 `vite build` 通过（1783 modules → 7.47s）。

