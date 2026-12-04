# 客户候选与已确认档案比对

[Issue #224](https://github.com/ARMYAMY/fde_v2/issues/224) 提供[比对规则](../../../domain/customer/compareProfileCandidates.ts)、[结果契约](../../../contracts/customerProfileComparison.ts)和[候选行内组件](../../../src/components/customer/CustomerProfileComparison.tsx)。三者可用合成数据验证。正式核对页还需接入版本化候选和具备读取权限的已确认档案。

## 字段与判定

| #222 类别 | 可比对的档案字段 | 判定 |
|---|---|---|
| 承诺 `commitment` | 同一客户的正式行动项，取行动内容、承诺方和到期日 | 同一行动内容和承诺方、候选未补充或改变到期日为重复。旧档案未记录到期日、候选给出有效日期为补充。同一行动中承诺方不同或两个明确日期互斥为冲突。成功读取档案后无对应记录，显示「无旧值」并归入补充。 |
| 需求 `need`、风险 `risk`、人员态度 `attitude` | 待 #205/#206 确定行级或字段级确认来源 | 显示候选和「暂无法比对」。单次历史拜访的 AI JSON、整次总结的确认状态以及行动项的 AI 建议字段均缺少这里需要的事实来源。 |

行动内容比较忽略首尾空白、连续空白和句尾句号。#222 原始承诺里的 `existingItemId` 可提供同事项的查找线索，经同客户、确认状态校验后才展示旧值。遇到多条匹配、措辞变化或不能核实的日期，显示「待核对」。原文措辞保留在结果里，任意同义改写仍需人工核对。到期日缺省表示候选未提供该字段。

## 核对页和 #225 的接入

1. 使用 [#222](https://github.com/ARMYAMY/fde_v2/issues/222) 计划中的 `visitAnalysisHistory.get({ visitId, summaryId })` 定位已授权的分析快照。服务端从拜访关联取得稳定 `customerGroupId`，以快照的 `analysisVersion` 填充结果的 `candidateVersion`。按当前 #222 契约，`candidateId` 是分析内稳定的字符串。如需使用 `existingItemId`，由分析适配层从对应的原始承诺显式传入。
2. 比对端仅读取该客户、当前可见且已确认的档案字段。承诺首期可依据正式行动项的人工采纳来源核验内容，单纯确认行动状态不足以证明内容被采纳。成功读取的空列表传 `[]`，缺来源、权限或读取失败传 `null`。候选和旧值分别从分析快照和当前档案取得，刷新档案后重做比对。避免调用会触发回填的客户分组列表。
3. 在 [#56](https://github.com/ARMYAMY/fde_v2/issues/56) 的分类编辑列表中，按候选 ID 将 `<CustomerProfileComparison item={item} />` 放在对应行内。使用当前编辑值重算，保留分析和候选身份。#223 的原文入口使用相同候选 ID。共享页面由 #224 协调，相同拜访补录的新结果使用独立分析版本，沿用 [#78](https://github.com/ARMYAMY/fde_v2/issues/78) 的拜访归属。
4. [#225](https://github.com/ARMYAMY/fde_v2/issues/225) 在比对列表后按整轮挂载一次 `CustomerArchiveReview`。传入 `reviewKey` 和 `groups`。按 `groupKey` 分组，沿用比对顺序，以 `candidateId + candidateVersion` 标识组内候选。相同目标与字段使用同一 `fieldKey`。只有明确对应的档案行才有 `targetKey`，旧值附带 `version` 和 `sourceVisitId`。整轮 `reviewKey` 需要客户、拜访、分析与已确认档案的快照版本，当前契约提供匹配行的版本，快照版本待正式档案接口确认。
5. 预览使用结构化 `newValue` 和 `oldValues`，字段选择依照 #225 的适用操作约定。重复候选保留旧值和来源，缺少目标或状态为 `needs_review`、`unavailable` 时禁止据此自动覆盖。确认行动项可用操作后再接入正式页面。

当前未注册比对 HTTP 路由。真实入口联调须用同一合成客户浏览并刷新档案，同时校验同名异客户、未授权读取、旧版分析、无旧值和档案读取失败，核对正式字段及版本未改变。
