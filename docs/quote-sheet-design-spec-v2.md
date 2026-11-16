# 报价单最终呈现页设计规格 v2（2026-11-15）

> 落码前先出规格。改前对照截图：`C:\Users\54191\.hermes-web-ui\upload\default\e9ffa4b93c7cc9b2.png`（痛点：调试红框残留、红色滥用、行高过大、签署区左右不对称、分隔线过浅、页脚弱）。

## 一、设计取舍（为什么这样更好看 / 更专业）

1. **红色只做「点」，不做「面」**：正式商务报价单惯例是黑白灰为底、红/金只强调一两个关键点。改后红色仅用于：抬头分隔线（2px 细线）、价税合计数字、印章。删除浅红底色块与大红框，价税合计改为「浅灰底 + 左侧 3px 品牌红竖条」，对比克制、一眼定位。
2. **行高压缩、密度提高**：明细行 py-3 → py-2.5，副标题并入主行（分类标签跟随标题同行或紧贴），一页可容纳 8–10 行而非 4 行，消除空旷感。
3. **表格结构增强**：行分隔线 zinc-100 → zinc-200；表头加 1.5px 下边线；金额列统一 tabular-nums；规格列格式统一为「N 单位」（模板拼接，不再混写）。
4. **签署区左右对称**：甲方用虚线「客户盖章处」占位框，乙方盖章框尺寸与位置完全对称（同一 grid 单元格、同一 size）；签字线等长；日期填写位加下划线；提示语两栏都出现。
5. **页脚强化**：单号加粗 mono；免责声明字号 10px → 10.5px、颜色 zinc-400 → zinc-500；页脚与签署区之间用 1.5px 分隔线。
6. **字体层级收敛为 4 档**：抬头 24px / 区块标题 13px semibold / 正文 12–12.5px / 辅助 10–10.5px（宽字距灰字），不再出现 5 档混杂。
7. **打印一致性**：`@page` A4 竖版 margin 14mm 12mm；`tr { page-break-inside: avoid }`；抬头/合计/签署区 `break-inside: avoid`；表格允许分页并重复表头（`thead { display: table-header-group }`）；打印时金额保持品牌红（quote-doc 例外已存在，扩展覆盖新类名）。

## 二、字号与行距表

| 元素 | 字号/行距 | 备注 |
|---|---|---|
| 抬头「报价单」 | 24px / 1.0，字距 0.3em | 右上 |
| 客户名 | 17px / 1.5 semibold | 左上 |
| 项目名称 | 13px / 1.5 medium | |
| 区块标题（报价明细等） | 13px semibold | |
| 明细正文 | 12.5px / 1.5 | 行 padding 10px |
| 明细副行（分类/依据） | 10.5px / 1.4 | zinc-500 |
| 金额 | 12.5px tabular-nums medium | 负数 emerald-700 |
| 小计行 | 12px，值 13px semibold | |
| 价税合计数字 | 30px semibold | 品牌红 #a30c1c |
| 大写金额 | 11.5px | 紧跟合计下方 |
| 条款正文 | 12px / 1.6 | |
| 签署区 | 12px；签名行线距 12px | |
| 页脚 | 10.5px | zinc-500 |

## 三、颜色表（含打印友好）

| 用途 | 色 | 打印 |
|---|---|---|
| 正文 | zinc-900 #18181b | 纯黑 |
| 次要文字 | zinc-500 #71717a | 纯黑（quote-doc-muted 保持灰阶） |
| 品牌红（抬头线/合计数字/印章） | #d00018 线、#a30c1c 合计、#c8102e 印章 | 保留（quote-doc 例外） |
| 价税合计底 | zinc-50 + 左 3px 红条 | 保留底色 |
| 表头底 | zinc-50 | 保留 |
| 边线 | zinc-200 #e4e4e7（行）、zinc-300（表头/虚线） | 保留 |
| 负数金额 | emerald-700 #047857 | 保留 |

禁用：大面积红底、红色边框盒、红色按钮样式出现在文档内。

## 四、A4 页面与分页规则

- 纸宽 840px 屏幕预览（≈ A4 210mm 缩放）；打印 @page 竖版。
- 顺序：抬头 → 致客户/元信息 → 明细表 → 合计区 → 条款 → 签署区 → 页脚。
- 分页：明细表可跨页且 thead 重复；合计区、条款区、签署区各 `break-inside: avoid`；签署区若放不下整块推到下页。
- 页边距：上下 14mm、左右 12mm（沿用现有 @page）。

## 五、组件清单

| 组件 | 改动 |
|---|---|
| QuoteSheetDocument.tsx | 版式重做（本规格）；红底合计改灰底红条；签署区对称；行高压缩 |
| QuoteSeal.tsx | 保留，去掉外部多余包装 |
| QuotePresentationPanel.tsx | 已支持条款编辑；补充：编辑后即时预览刷新（依赖 trpc invalidate，已具备） |
| QuoteDetail.tsx | 导出按钮区扩展：PDF（打印）、Excel(xlsx)、PNG（封面+整页）、HTML 自包含 |
| quoteExportHtml.ts（新） | 生成自包含 HTML（内联样式+SVG 印章），数据全部来自 breakdown/presentation |
| quoteExportXlsx.ts（新） | SheetJS 生成 xlsx：抬头信息+明细+小计/折扣/税/合计+大写，公式用真实数值，可再计算 |
| quoteExportPng.ts（新） | 封面 PNG：SVG 渲染（标题/客户/编号/总价/日期），数据来自报价，不硬编码 |

## 六、可编辑字段与校验

- 编辑入口：QuotePresentationPanel（已有）+ 明细行编辑走既有 Builder/修订流程（金额规则后端为准，前端不自造）。
- 校验：数量/单价非负、折扣 0–100、必填拦截——沿用后端 zod schema（QuotePresentationSchema max 限制）；前端只做即时提示。
- 金额联动：任何明细/折扣修改走「创建新修订」流程，服务端 bindQuoteConfigToPriceBook 重新计算，小计/税/大写自动正确。

## 七、导出格式与字段映射

| 格式 | 内容 | 数据来源 | 留痕 |
|---|---|---|---|
| PDF/打印 | 整份报价单 | QuoteSheetDocument | recordExport(print) |
| Excel xlsx | 抬头信息+明细+合计 | breakdownJson + presentationJson | recordExport(client_xlsx) |
| PNG 封面 | 标题/客户/编号/总价/日期 | 同上 | recordExport(cover_png) |
| HTML 自包含 | 完整单据 | 同上 | recordExport(client_html) |
| CSV 客户版/内部版 | 已有 | quoteExport.ts | 既有 |

## 八、验证清单

1. 屏幕版截图（详情页 1440 宽）。
2. A4 预览截图（列表快速预览弹窗）。
3. 打印 PDF 首页截图（无头 Chromium print to pdf）。
4. xlsx 用 Python openpyxl 重新打开验证数值与页内一致。
5. PNG 尺寸/内容检查。
6. 编辑一条明细→新修订金额联动验证（改数量后小计/税/合计/大写全对）。
7. 非法输入被拦证据（负数数量、折扣越界）。
8. pnpm test / typecheck / build 全绿。
