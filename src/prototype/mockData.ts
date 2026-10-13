import type { DeliveryVersion, RepositoryEvent } from './types';

export const initialVersions: DeliveryVersion[] = [
  {
    id: 'v10',
    versionNo: 'V1.0',
    name: '第一阶段交付版',
    status: 'accepted',
    releaseDate: '2026-10-10',
    scope: '完成多格式附件识别、约定字段抽取、JSON结构化输出和缺失字段保护，形成可供宜运业务人员试用的第一阶段版本。',
    requirements: [
      { id: 'REQ-001', title: '支持PDF、图片、Excel和Word附件', status: 'delivered' },
      { id: 'REQ-002', title: '按约定JSON结构返回结果', status: 'delivered' },
      { id: 'REQ-003', title: '提取主单字段和箱明细', status: 'delivered' },
      { id: 'REQ-004', title: '原文缺失字段保持为空', status: 'delivered' },
    ],
    artifacts: [
      { id: 'a1', type: 'demo', name: '宜运邮件处理演示系统', detail: '内部演示环境 · 已部署' },
      { id: 'a2', type: 'document', name: '第一阶段交付说明', detail: 'DOCX · 已归档' },
      { id: 'a3', type: 'repository', name: 'cargoplus-mail-agent', detail: 'release/v1.0 · 7d21c9a' },
      { id: 'a4', type: 'deployment', name: '宜运验收环境', detail: '2026-10-10发布 · 运行正常' },
    ],
    tests: [{ id: 't1', name: '第一阶段验收测试', passed: 52, failed: 0, conclusion: '核心流程全部通过，可进入客户验收。' }],
    environment: '宜运验收环境 · 华南节点',
    knownIssues: ['复杂扫描件需要人工复核OCR结果', '少数非标准Excel需补充模板映射'],
    feedback: '字段结构和缺失值处理符合预期，建议下一阶段增加邮件自动回写。',
    acceptance: '客户代表于2026年10月11日确认第一阶段交付通过。',
    owner: '陈家韵',
  },
  {
    id: 'v02',
    versionNo: 'V0.2',
    name: '字段提取优化版',
    status: 'released',
    releaseDate: '2026-09-26',
    scope: '扩展箱明细识别，提高扫描PDF与中英混合附件的提取稳定性。',
    requirements: [
      { id: 'REQ-001', title: '支持PDF、图片、Excel和Word附件', status: 'delivered' },
      { id: 'REQ-003', title: '提取主单字段和箱明细', status: 'delivered' },
      { id: 'REQ-004', title: '原文缺失字段保持为空', status: 'in_progress' },
    ],
    artifacts: [
      { id: 'a5', type: 'demo', name: 'V0.2测试Demo', detail: '内部测试环境' },
      { id: 'a6', type: 'repository', name: 'PR #18 多格式解析流程', detail: '已合并 · 42b7e10' },
    ],
    tests: [{ id: 't2', name: '字段准确率回归', passed: 46, failed: 3, conclusion: '主要格式通过，3项扫描件边界场景待修复。' }],
    environment: 'FDE内部测试环境',
    knownIssues: ['倾斜超过15度的扫描件识别率偏低', '合并单元格可能导致字段位置偏移'],
    feedback: '主流程可用，客户希望继续提高扫描提单识别率。',
    owner: '陈家韵',
  },
  {
    id: 'v01',
    versionNo: 'V0.1',
    name: 'POC演示版',
    status: 'deprecated',
    releaseDate: '2026-08-18',
    scope: '验证从PDF和图片提取核心订舱字段并输出JSON的技术可行性。',
    requirements: [{ id: 'REQ-002', title: '按约定JSON结构返回结果', status: 'delivered' }],
    artifacts: [{ id: 'a7', type: 'demo', name: 'POC页面', detail: '已下线，历史截图可查看' }],
    tests: [],
    knownIssues: ['仅支持PDF与图片', '字段数量有限'],
    owner: '陈家韵',
  },
];

export const initialRepositoryEvents: RepositoryEvent[] = [
  { id: 'gh1', kind: 'release', title: 'Release v1.0.0 第一阶段交付', author: 'chenjiayun', occurredAt: '10月10日 17:40', status: 'linked', versionId: 'v10', requirementId: 'REQ-004' },
  { id: 'gh2', kind: 'tag', title: 'v1.0.0', author: 'chenjiayun', occurredAt: '10月10日 17:32', sha: '7d21c9a', status: 'linked', versionId: 'v10' },
  { id: 'gh3', kind: 'pr', title: 'PR #24 增加缺失字段防编造校验', author: 'amy', occurredAt: '10月9日 14:15', status: 'linked', versionId: 'v10', requirementId: 'REQ-004' },
  { id: 'gh4', kind: 'commit', title: 'fix: normalize container detail output', author: 'liuming', occurredAt: '10月8日 18:03', sha: '9a3f21d', status: 'unmatched' },
  { id: 'gh5', kind: 'pr', title: 'PR #26 OCR confidence warning', author: 'wangqi', occurredAt: '10月8日 10:22', status: 'unmatched' },
  { id: 'gh6', kind: 'commit', title: 'test: add malformed excel fixtures', author: 'chenjiayun', occurredAt: '10月7日 16:48', sha: 'c4a11b8', status: 'unmatched' },
];
