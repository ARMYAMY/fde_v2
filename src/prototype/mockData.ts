import type { AssetCandidate, DeliveryVersion, RepositoryEvent, ReusableAsset } from './types';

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

export const initialCandidates: AssetCandidate[] = [
  { id: 'c1', name: '国际物流邮件字段抽取Prompt', type: 'prompt', problem: '从格式差异较大的邮件和附件中稳定提取约定字段。', appliesTo: '物流、订单、合同等固定字段抽取场景', notFor: '开放式总结或无明确字段定义的文档', sourceVersion: 'V1.0', maintainer: '陈家韵', status: 'candidate' },
  { id: 'c2', name: '多格式附件解析工作流', type: 'workflow', problem: '统一处理PDF、图片、Excel和Word附件。', appliesTo: '包含多种办公文档的自动化流程', notFor: '超大文件和加密文档', sourceVersion: 'V1.0', maintainer: '陈家韵', status: 'candidate' },
  { id: 'c3', name: 'JSON字段完整性校验模块', type: 'module', problem: '校验字段结构并防止模型补写原文不存在的信息。', appliesTo: '要求严格JSON输出的AI抽取项目', notFor: '允许模型自由补全的创作场景', sourceVersion: 'V1.0', maintainer: '刘明', status: 'pending_review' },
  { id: 'c4', name: '缺失字段禁止编造测试集', type: 'test_set', problem: '验证模型在原文缺字段时是否保持为空。', appliesTo: '高准确性、低幻觉的信息抽取项目', notFor: '非结构化创意生成', sourceVersion: 'V1.0', maintainer: '陈家韵', status: 'pending_review' },
  { id: 'c5', name: 'OCR异常处理脚本', type: 'script', problem: '识别低置信度页面并提示人工复核。', appliesTo: '扫描件OCR处理', notFor: '原生文本PDF', sourceVersion: 'V0.2', maintainer: '王琪', status: 'candidate' },
];

export const initialAssets: ReusableAsset[] = [
  {
    id: 'asset1', code: 'AST-2026-0012', name: '多格式附件解析工作流', type: 'workflow', status: 'stable', maturity: 88, version: '2.1.0',
    description: '统一识别PDF、Word、Excel和图片，并输出带来源位置的标准文本。', appliesTo: '邮件附件、订单资料、合同附件等多格式文档处理', notFor: '超过100MB的大文件和加密文件', maintainer: '陈家韵', familiarPeople: ['陈家韵', '刘明', '王琪'], lastValidatedAt: '2026-10-10',
    versions: [{ version: '2.1.0', publishedAt: '2026-10-10', note: '增加低置信度提示和Excel合并单元格处理。' }, { version: '2.0.0', publishedAt: '2026-09-22', note: '增加DOCX和扫描PDF支持。' }],
    usages: [{ project: 'Cargoplus宜运邮件处理智能体系统', version: '2.1.0', result: '第一阶段验收通过', usedAt: '2026-10-10' }, { project: '合同审阅助手', version: '2.0.0', result: '减少约60%解析开发时间', usedAt: '2026-09-28' }],
  },
  {
    id: 'asset2', code: 'AST-2026-0008', name: '结构化抽取防编造校验器', type: 'module', status: 'trial', maturity: 72, version: '1.3.0',
    description: '对模型输出字段进行来源校验，阻止没有证据的字段进入正式结果。', appliesTo: '字段抽取、信息审核、合规录入', notFor: '创作、推荐和自由问答', maintainer: '刘明', familiarPeople: ['刘明', '陈家韵'], lastValidatedAt: '2026-10-08',
    versions: [{ version: '1.3.0', publishedAt: '2026-10-08', note: '增加数组字段逐项证据检查。' }],
    usages: [{ project: 'Cargoplus宜运邮件处理智能体系统', version: '1.3.0', result: '缺失字段测试52项全部通过', usedAt: '2026-10-10' }],
  },
  {
    id: 'asset3', code: 'AST-2025-0041', name: '通用邮件分类Prompt', type: 'prompt', status: 'needs_validation', maturity: 64, version: '1.5.0',
    description: '识别业务邮件意图并分发到不同处理流程。', appliesTo: '客服、销售和供应链邮件', notFor: '即时聊天和短文本', maintainer: '王琪', familiarPeople: ['王琪'], lastValidatedAt: '2026-05-12',
    versions: [{ version: '1.5.0', publishedAt: '2026-05-12', note: '扩展物流邮件分类标签。' }],
    usages: [{ project: '销售邮件助手', version: '1.5.0', result: '准确率约87%，需重新验证新模型', usedAt: '2026-05-12' }],
  },
];
