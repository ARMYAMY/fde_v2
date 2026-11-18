/**
 * 报价参谋「核对提示」的展示收口：模型返回的是自由文本，直接渲染会把 _items、context
 * 这类内部字段名和「未做任何改单」这类过程说明漏到用户面前。这里统一：
 * 中文化字段名、剔除过程/边界说明、合并「明细为空」重复行，最多保留 4 条。
 * 服务端生成新结果与恢复历史任务时都走同一套规则，避免旧会话继续显示技术词。
 */

const WARNING_FIELD_NAMES: Array<[RegExp, string]> = [
  [/\b[_*`]*items?[_*`]*\b/gi, "明细"],
  [/\b[_*`]*context[_*`]*\b/gi, "当前报价"],
  [/\b[_*`]*marginPercent[_*`]*\b/gi, "毛利率"],
  [/\b[_*`]*marginCents[_*`]*\b/gi, "毛利额"],
  [/\b[_*`]*redlineBreaches[_*`]*\b/gi, "红线项"],
  [/\b[_*`]*approvalRequired[_*`]*\b/gi, "审批要求"],
  [/\b[_*`]*costUnknown[_*`]*\b/gi, "成本缺失"],
  [/\b[_*`]*actions?[_*`]*\b/gi, "修改动作"],
  [/\b[_*`]*intent[_*`]*\b/gi, "意图"],
  [/\b[_*`]*warnings?[_*`]*\b/gi, "提示"],
];
/** 纯过程/边界说明，不是「核对」项；常由模型把 reply 里的内容复述进 warnings。 */
const PROCESS_ONLY_WARNING = /本次请求与报价无关|与报价无关|未做任何改单|未执行任何(修改|动作)|没有做任何(修改|改单)|报价保持不变|本次未修改|不属于报价(职责)?范围|超出报价(职责)?范围|不在报价(职责)?范围|(打开|点|去|回)[^。；]{0,6}修订(窗口|页)?|走修订/;
/** 明细不可逐行核对的同义说法：统一收敛成一句，不多行重复。 */
const EMPTY_ITEMS_WARNING = /未载入明细|明细[^。；，]{0,10}(为空|缺失|未回传|未提供|未载入|没有明细|无法(逐行|逐项)?核对)|明细行[^。；，]{0,6}(为空|缺失|未回传|未提供|未载入)/;

function humanizeWarning(text: string): string {
  let next = text.trim();
  for (const [pattern, label] of WARNING_FIELD_NAMES) next = next.replace(pattern, label);
  return next
    .replace(/\s+([\u4e00-\u9fff])/g, "$1")
    .replace(/([\u4e00-\u9fff])\s+/g, "$1")
    .replace(/[：:]\s*$/g, "")
    .trim();
}

/** 单条提示限长，优先在分句处截断，避免小字提示区出现一整段。 */
function compactWarning(text: string): string {
  if (text.length <= 80) return text;
  const cut = text.slice(0, 80);
  const boundary = Math.max(cut.lastIndexOf("；"), cut.lastIndexOf("。"), cut.lastIndexOf("，"));
  return boundary >= 30 ? cut.slice(0, boundary + 1) : `${cut}…`;
}

/**
 * 详情页（detail）本身不传明细、也看不到明细，这条结构性限制不再反复弹提示；
 * 新建/修订场景明细确实为空时，才保留一句「明细为空，无法逐行核对」。
 */
export function sanitizeCopilotWarnings(
  warnings: string[],
  opts: { stage: string; itemsEmpty: boolean }
): string[] {
  const kept: string[] = [];
  let emptyAdded = false;
  for (const raw of warnings) {
    const humanized = humanizeWarning(raw);
    if (!humanized || PROCESS_ONLY_WARNING.test(humanized)) continue;
    if (EMPTY_ITEMS_WARNING.test(humanized)) {
      if (opts.itemsEmpty && opts.stage !== "detail" && !emptyAdded) { kept.push("明细为空，无法逐行核对。"); emptyAdded = true; }
      continue;
    }
    if (kept.includes(humanized)) continue;
    kept.push(compactWarning(humanized));
    if (kept.length >= 4) break;
  }
  return kept;
}
