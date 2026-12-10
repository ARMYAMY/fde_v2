// Entirely synthetic, immutable r1. Keep identities stable across retries.
export const customerFixture = {
  key: "fde-customer-acceptance-282-r1",
  emptyName: "虚构栖川材料厂｜282零拜访",
  name: "虚构澄岸设备厂｜282两次拜访",
  industry: "虚构设备制造",
  savedSlug: "fde-acceptance-282-r1-saved-visit",
  submissionId: "f2820000-0000-4000-8000-000000000002",
  savedVisitAt: 1793491200,
  pendingVisitAt: 1794096000,
  summary: "合成首次沟通：先核对设备巡检台账，再讨论资料检索；范围和验收指标仍待双方确认。",
  oldOriginal: "合成首次拜访原稿\n虚构工程师岑禾：先核对巡检台账，不承诺上线日期。\n虚构顾问林砂：下一次带两份脱敏样表确认字段。",
  pendingOriginal: "合成第二次拜访原稿\n虚构工程师岑禾：本次提供两份虚构巡检样表，先核对字段含义。\n虚构顾问林砂：资料已登记，尚未发起整理，也未确认入档。",
  participants: "虚构工程师岑禾、虚构顾问林砂",
  script: "请先核对巡检台账的字段范围，再共同确定可验证的试点目标。",
  projectName: "虚构巡检资料核对试点｜282",
} as const;
