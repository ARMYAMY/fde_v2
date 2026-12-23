# 客户候选与已确认档案比对

[Issue #224](https://github.com/ARMYAMY/fde_v2/issues/224) 提供[比对规则](../../../domain/customer/compareProfileCandidates.ts)、[结果契约](../../../contracts/customerProfileComparison.ts)和[候选行内组件](../../../src/components/customer/CustomerProfileComparison.tsx)。三者可用合成数据验证。正式核对页还需接入版本化候选和具备读取权限的已确认档案。

## 字段与判定

| #222 类别 | 可比对的档案字段 | 判定 |
|---|---|---|
| 承诺 `commitment` | 同一客户的正式行动项，取行动内容、承诺方和到期日 | 同一行动内容和承诺方、候选未补充或改变到期日为重复。旧档案未记录到期日、候选给出有效日期为补充。同一行动中承诺方不同或两个明确日期互斥为冲突。成功读取档案后无对应记录，显示「无旧值」并归入补充。 |
| 需求 `need`、风险 `risk`、人员态度 `attitude` | 待 #205/#206 确定行级或字段级确认来源 | 显示候选和「暂无法比对」。单次历史拜访的 AI JSON、整次总结的确认状态以及行动项的 AI 建议字段均缺少这里需要的事实来源。 |

行动内容比较忽略首尾空白、连续空白和句尾句号。#222 原始承诺里的 `existingItemId` 可提供同事项的查找线索，经同客户、确认状态校验后才展示旧值。遇到多条匹配、内容缺失或变化、其他承诺方的同文但未能确认关联、无法核实的日期时，显示「待核对」。原文措辞保留在结果里，任意同义改写仍需人工核对。到期日缺省表示候选未提供该字段。

## 核对页和 #225 的接入

1. 使用 [#222](https://github.com/ARMYAMY/fde_v2/issues/222) 的 `visitAnalysisHistory.get({ visitId, summaryId })` 定位已授权的分析快照。服务端从拜访关联取得稳定 `customerGroupId`，以快照的 `analysisVersion` 填充结果的 `candidateVersion`。#222 候选含分析内稳定 ID、类别和内容。承诺的 `existingItemId` 由分析侧从同一快照的 `summary.commitments` 对应原记录提供。关联需随原候选携带，编辑后的排序和承诺方变化不影响来源定位。
2. 比对端仅读取该客户、当前可见且已确认的档案字段。承诺首期可依据正式行动项的人工采纳来源核验内容，单纯确认行动状态不足以证明内容被采纳。服务端从已授权的拜访推导客户，仅查询该客户的已确认事实。现有 `actionItem.list` 仅校验登录，客户组由客户端传入。成功读取的空列表传 `[]`，缺来源、权限或读取失败传 `null`。候选和旧值分别从分析快照和当前档案取得，刷新档案后重做比对。
3. 在 [#56](https://github.com/ARMYAMY/fde_v2/issues/56) 的分类编辑列表中，按候选 ID 将 `<CustomerProfileComparison item={item} />` 放在对应行内。使用当前编辑值重算，保留分析和候选身份。#223 的原文入口使用相同候选 ID。共享页面由 #224 协调，相同拜访补录的新结果使用独立分析版本，沿用 [#78](https://github.com/ARMYAMY/fde_v2/issues/78) 的拜访归属。
4. [#225](https://github.com/ARMYAMY/fde_v2/issues/225) 在比对列表后按整轮挂载一次 `CustomerArchiveReview`。传入 `reviewKey` 和 `groups`。按 `groupKey` 分组，沿用比对顺序，以 `candidateId + candidateVersion` 标识组内候选。相同目标与字段使用同一 `fieldKey`。只有明确对应的档案行才有 `targetKey`，旧值附带 `version` 和 `sourceVisitId`。整轮 `reviewKey` 需要客户、拜访、分析与已确认档案的快照版本，当前契约提供匹配行的版本，快照版本待正式档案接口确认。
5. #225 当前预览接收单个字段的字符串或字符串列表。接入层需按适用操作将结构化 `newValue` 和 `oldValues` 投影到可处置字段，例如已知目标的到期日。结构化行动项整体仍用于比对展示。重复候选保留旧值和来源，缺少目标或状态为 `needs_review`、`unavailable` 时禁止据此自动覆盖。

## 第七阶段承诺快照

`visitAnalysis.confirmedCommitments` 通过[应用用例](../../../api/application/customer/confirmedCommitments.ts)在同一同步事务中复用固定材料结果校验、纯读主档授权和[完整行动项读取](../../../db/repositories/customer/confirmedCommitments.ts)。主档授权复用原 `authorize/masterAccess` 及已批准只读客户范围，纯读 header 保留未归组拜访原状。原主档兼容入口继续使用原历史关联行为。

快照将已接受 create 候选形成的承诺、来源待核实的历史承诺和里程碑系统行动项分别标明。正式当前值保留合法人工编辑。内容采纳来源与最新补证据来源分开返回引用，原文按来源独立鉴权。全量相关行的排序 ID、版本及来源资格组成快照版本，覆盖新增、修改、删除和资格变化。当前编辑候选可投影到只读查询，服务器复用正式存储指纹规则，关联该候选的历史待核实行。

来源待核实仅使相关候选依赖旧值的比较和覆盖进入待核对。独立新承诺仍可追加预览，正式采用时由第八阶段重新检查实际指纹、唯一约束、当前权限和版本。决定契约位于 [customerConfirmedCommitments](../../../contracts/customerConfirmedCommitments.ts)，区分固定 `candidateVersion = analysisVersion` 与可推进的 `expectedCandidateVersion`，操作为 create、update、attach_evidence 和 defer。覆盖字段限于 content、dueDate。承诺方覆盖、合并及其他类别继续保留原 Issue 待办。

正式宿主接线及隔离 CI 验证继续按第六、七阶段顺序推进。专属集成测试覆盖固定引用、主档与原文权限、来源证明、快照变化、存储指纹和读取前后未归组记录、正式值、版本、关联及审计保持一致。测试定义的实际结果绑定后续 CI 提交记录。

## #352 承诺采用接口

正式核对已由 ExistingVisitRecording 调用同一承诺采用核心，累计回读与来源分别走 confirmedArchive/commitmentSource。联合调用使用同步 `reviewCommitmentsIn` 和严格 `readMaterialCandidatesIn`，原独立入口兼容；新写入只认固定 candidateBindings，旧无绑定历史仅兼容读取或暂缓。类型、输入输出、跨入口已采用识别、事务回滚、净依赖及共享文件交接见 [#352 交接](../../tasks/352-commitment-adoption.md)。#375 统一业务账与最终联合挂接仍待对应负责人接入，当前不宣称组合验收完成。

正式处置按原候选操作、目标和严格绑定资格提供选项。纯业务 `domain/customer/commitmentAcceptance.ts` 持有原有行动项内容规范化、覆盖目标关联及原始日期校验，由界面与应用复用；技术侧 `candidateDedupe` 继续生成指纹并兼容重导出旧函数名。只读比对的展示等价不授予采用资格，最终值仍由服务端事务复核。
