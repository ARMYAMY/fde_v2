# CLAUDE.md

本仓库的协作规则与 AI 接入规范见 `AGENTS.md`，开工前必读：

- `docs/项目协作与质量规则.md`（R1–R11）
- `docs/ai-middle-agent-integration-spec.md`（智能体/工作流接入规范）
- `docs/ai-middle-audit.md`（审计口径）
- **`docs/ui-design-spec.md`（UI 与视觉硬约束，改 UI 前必读）**

## UI 硬约束（摘要）

- 主题：品牌红 `#ed1c24`（`--primary: 355 84% 52%`）+ zinc/slate 灰阶，红白灰调性；复用现有组件，不自创设计系统。
- **禁用 emoji**；功能图标用 lucide 或 game-icons `presetIcons`，颜色走 `currentColor`；图标位 = 品牌红浅底方块 + 图标 + 标题；语义清晰、全站一次铺到位。
- 有意不加图标：报价/合同页头、空态定制插画、客户详情深色战报卡、四个详情页。
- SVG：纯 SVG；空态分级（页面级插画 / 130px spot / 表格内不放）；统一红白灰点阵+光晕+白色单据+品牌红点缀；装饰只在卡片/空态/统计卡内。
- 布局：列表骨架 = 红短线页头 + 可关闭引导横幅 + 4 张真实统计卡 + 工具栏 + 真实分页；窄屏表格改卡片。
- 控件：图标 16px；主按钮红投影/高光/hover/按下/焦点；弹窗统一 `QuoteDialog`；不用 list-disc。
- 动效：260ms、上浮 6px、40/80/120/150ms 错峰、全产品共用同一套类；reduced-motion 与打印关闭。
- 验收：真实客户端 1440/1024/390（含 375）无溢出、console 0；游戏图标 CC BY 3.0 对外需署名。
