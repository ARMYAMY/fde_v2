# AGENTS.md（任何 AI/人协作开发者必读）

1. 先读 `docs/项目协作与质量规则.md`（R1–R11 全部适用）。
2. 接入智能体/工作流（openJiuwen AI 中台）前，必须读并遵循 `docs/ai-middle-agent-integration-spec.md`：
   - 只在注册表加 moduleKey，调用处用 `resolveOpenJiuwenTargets(moduleKey)`；
   - 只绑定平台稳定 ID（agentId/workflowId），不持久化名称或渠道短码；
   - 每次调用按 `docs/ai-middle-audit.md` 落审计。
3. **改任何 UI 前必须读并执行 `docs/ui-design-spec.md`（硬约束，不等用户提醒）。**
4. 开工前 `node scripts/preflight-gate.mjs --init --scope ...`，收尾跑同范围门禁 + 真实客户端 `ui-smoke`。
5. 默认只落本地测试环境，不碰生产（218.23.116.223 / fde-v2.service），不 `git add -A`。

## UI 与视觉规范（摘要，全文见 `docs/ui-design-spec.md`）

- 主题：品牌红 `#ed1c24`（`--primary: 355 84% 52%`）+ zinc/slate 灰阶，红白灰调性；必须复用现有工作台/报价/合同组件，**不自创设计系统**。
- 图标：**禁用 emoji**；功能入口/卡片统一线性图标（lucide 或 game-icons `presetIcons`），颜色走 `currentColor`；图标位 = 品牌红浅底方块/圆角容器 + 图标 + 标题；语义匹配、小尺寸清晰；全站一次性铺到位，只在该有图标处放。
- 有意不加图标：报价/合同模块页头（红短线 + eyebrow 自有语言）、空状态定制插画、客户详情深色战报卡标题、四个详情页。
- SVG：纯 SVG 不引位图；空态分级（页面级大幅插画 / 小空态 130px spot / 表格内不放）；统一「红白灰点阵 + 淡红光晕 + 白色单据浮签 + 品牌红点缀」；装饰 SVG 只在卡片/空态/统计卡内；统计卡微型 SVG 与指标语义绑定，只用真实数据。
- 布局：列表 = 红短线页头 + 可关闭引导横幅 + 4 张真实统计卡 + 工具栏 + 真实分页；详情页头动作单行（主红/次白/低频更多）；窄屏表格改卡片。
- 控件：图标 16px；主按钮红投影+高光、hover 变深、按下 1px、焦点红 ring；次按钮微阴影；下拉一并打磨。
- 弹窗/Toast：统一 `QuoteDialog`/`AppConfirm`/`AppNotifications`；说明 zinc-500、破坏性 red-600；不用 list-disc，改「关键词+说明」两列 `<dl>`。
- 动效：260ms、上浮 6px、40/80/120/150ms 错峰，一次性；全产品共用同一套类；reduced-motion 与打印全关。
- 验收：真实客户端 1440/1024/390（含 375），console 0、横向溢出 0，改前/改后截图；游戏图标 CC BY 3.0 对外需署名。
