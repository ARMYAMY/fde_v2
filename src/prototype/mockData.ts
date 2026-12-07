import type { DeliveryVersion, PrototypeWorkspaceState, RepositoryEvent } from './types';

export const prototypeMembers = ['陈家韵', '刘明', '王琪'];

export const initialWorkspaceState: PrototypeWorkspaceState = {
  project: {
    code: 'FDE-2026-0001',
    name: 'DemoWorkspace演示客户邮件处理智能体系统',
    customer: '演示客户',
    owner: '陈家韵',
    status: 'active',
    riskLevel: 'medium',
    visibility: 'internal',
  },
  profile: {
    background: '国际物流邮件和附件格式复杂，人工复制字段效率低且容易出错。',
    objective: '从PDF、图片、Excel和Word中提取约定字段，以JSON结构返回；原文缺失的信息保持为空。',
    scope: '第一阶段覆盖多格式附件解析、字段抽取、结果校验和人工确认。',
    currentSummary: '第一阶段已完成客户验收，正在梳理邮件自动回写和审计需求。',
    origin: 'manual',
  },
  requirements: [
    { id: 'REQ-001', title: '支持PDF、图片、Excel和Word附件', customerStatement: '系统需要识别业务邮件中的常见附件。', businessValue: '减少人工打开和复制附件内容的时间。', priority: 'high', status: 'delivered', owner: '陈家韵', sourceName: '国际物流邮件智能分析系统PRD V0.1', updatedAt: '10月10日 16:20', taskIds: ['TASK-001'], origin: 'manual' },
    { id: 'REQ-002', title: '按约定JSON结构返回结果', customerStatement: '提取结果需要按约定结构返回。', businessValue: '便于后续业务系统直接消费。', priority: 'high', status: 'delivered', owner: '陈家韵', sourceName: '国际物流邮件智能分析系统PRD V0.1', updatedAt: '10月10日 16:20', taskIds: ['TASK-002'], origin: 'manual' },
    { id: 'REQ-003', title: '提取主单字段和箱明细', customerStatement: '提取主单字段和ContainerInfo数组。', businessValue: '替代人工录入订舱和箱明细信息。', priority: 'high', status: 'delivered', owner: '陈家韵', sourceName: '第一阶段交付说明', updatedAt: '10月11日 09:30', taskIds: ['TASK-003'], origin: 'manual' },
    { id: 'REQ-004', title: '原文缺失字段保持为空', customerStatement: '邮件中没有出现的字段不能猜测和编造。', businessValue: '降低错误数据进入业务流程的风险。', priority: 'high', status: 'confirmed', owner: '陈家韵', sourceName: '第一阶段交付说明', updatedAt: '10月11日 09:30', taskIds: ['TASK-004'], origin: 'manual' },
    { id: 'REQ-005', title: '人工确认后回写业务邮件', customerStatement: '识别完成后，业务人员希望确认结果再回写邮件。', businessValue: '把字段抽取结果接回真实业务流程。', priority: 'medium', status: 'proposed', sourceName: '客户沟通记录', updatedAt: '今天 09:20', taskIds: [], origin: 'manual' },
  ],
  decisions: [
    { id: 'DEC-002', title: '采用多格式统一解析流程', problem: '不同附件格式需要统一进入字段抽取流程。', background: '客户邮件包含PDF、图片、Excel和Word。', finalChoice: '使用统一解析层输出标准文本和证据位置。', rationale: '减少格式差异对后续抽取逻辑的影响。', status: 'confirmed', options: [{ title: '统一解析层', pros: '流程一致', cons: '需要维护多个解析器', cost: '中', risk: '特殊格式需要兜底', rejectionReason: '' }], sourceName: '国际物流邮件智能分析系统PRD V0.1', origin: 'manual' },
    { id: 'DEC-004', title: '缺失字段不推测不补写', problem: '模型可能补全原文不存在的信息。', background: '物流字段错误会影响清关和装船。', finalChoice: '没有证据的字段一律返回空值。', rationale: '准确性优先于字段完整率。', status: 'confirmed', options: [{ title: '严格空值策略', pros: '不编造', cons: '需要人工补充部分字段', cost: '低', risk: '完整率指标降低', rejectionReason: '' }], sourceName: '第一阶段交付说明', origin: 'manual' },
  ],
  phases: [
    { id: 'PHASE-001', title: '需求确认', objective: '确认字段范围、输入格式和输出约束。', plannedStart: '2026-07-01', plannedEnd: '2026-07-15', expectedOutcome: '需求基线与字段清单', status: 'completed', origin: 'manual' },
    { id: 'PHASE-002', title: 'POC验证', objective: '验证多格式附件解析和字段抽取可行性。', plannedStart: '2026-07-16', plannedEnd: '2026-08-31', expectedOutcome: '可演示POC', status: 'completed', origin: 'manual' },
    { id: 'PHASE-003', title: '第一阶段交付', objective: '完成核心字段抽取、测试和客户验收。', plannedStart: '2026-09-01', plannedEnd: '2026-10-15', expectedOutcome: '客户可试用版本', status: 'in_progress', origin: 'manual' },
  ],
  tasks: [
    { id: 'TASK-001', phaseId: 'PHASE-002', title: '完成多格式附件解析', description: '打通PDF、图片、Excel和Word解析。', owner: '刘明', priority: 'high', status: 'done', progress: 100, plannedStart: '2026-07-16', plannedEnd: '2026-08-10', dependency: '', requirementIds: ['REQ-001'], expectedOutcome: '四类附件可进入统一解析流程', actualOutcome: '已完成并通过内部测试', origin: 'manual' },
    { id: 'TASK-002', phaseId: 'PHASE-002', title: '实现JSON结构输出', description: '按约定字段结构输出结果。', owner: '刘明', priority: 'high', status: 'done', progress: 100, plannedStart: '2026-08-01', plannedEnd: '2026-08-20', dependency: 'TASK-001', requirementIds: ['REQ-002'], expectedOutcome: '输出符合字段协议', actualOutcome: '已完成', origin: 'manual' },
    { id: 'TASK-003', phaseId: 'PHASE-003', title: '完善主单和箱明细提取', description: '覆盖主单字段和ContainerInfo。', owner: '陈家韵', priority: 'high', status: 'done', progress: 100, plannedStart: '2026-09-01', plannedEnd: '2026-09-25', dependency: 'TASK-002', requirementIds: ['REQ-003'], expectedOutcome: '字段准确率达到验收要求', actualOutcome: '第一阶段验收通过', origin: 'manual' },
    { id: 'TASK-004', phaseId: 'PHASE-003', title: '增加缺失字段防编造校验', description: '没有原文证据时保持空值。', owner: '王琪', priority: 'high', status: 'in_progress', progress: 80, plannedStart: '2026-09-20', plannedEnd: '2026-10-15', dependency: 'TASK-003', requirementIds: ['REQ-004'], expectedOutcome: '缺失字段保持为空', actualOutcome: '', origin: 'manual' },
    { id: 'TASK-005', phaseId: 'PHASE-003', title: '整理下一阶段邮件回写方案', description: '形成下一阶段实现方案和验收范围。', priority: 'medium', status: 'todo', progress: 0, plannedStart: '2026-10-13', plannedEnd: '2026-10-25', dependency: '', requirementIds: [], expectedOutcome: '形成V1.1计划', actualOutcome: '', origin: 'manual' },
  ],
  progress: [
    { id: 'PROG-001', title: '完成第一阶段客户验收', completed: '核心流程52项测试全部通过，客户确认第一阶段交付。', inProgress: '整理下一阶段邮件回写需求。', blockers: '客户邮箱权限尚未确认。', nextStep: '确认回写方式并安排执行任务。', occurredAt: '2026-10-12 16:30', sourceName: 'demo-project邮件处理智能体第一阶段交付说明', origin: 'manual' },
    { id: 'PROG-002', title: 'V0.2发布到内部测试环境', completed: '多格式解析流程完成部署。', inProgress: '扫描件边界场景回归。', blockers: '部分倾斜扫描件识别率较低。', nextStep: '补充异常样本。', occurredAt: '2026-09-26 18:00', origin: 'system' },
  ],
  events: [
    { id: 'EVT-001', category: 'progress', actionType: 'progress_recorded', importance: 'key', title: '完成第一阶段客户验收', summary: '核心流程52项测试通过，客户确认第一阶段交付；下一步确认邮件回写方式。', occurredAt: '2026-10-12 16:30', actor: '陈家韵', origin: 'manual', targetType: 'progress', targetId: 'PROG-001' },
    { id: 'EVT-002', category: 'delivery', actionType: 'delivery_accepted', importance: 'key', title: 'V1.0第一阶段交付版已通过客户验收', summary: '本版关联4项需求、4项交付物和52项通过测试。', occurredAt: '2026-10-12 16:20', actor: '陈家韵', origin: 'system', targetType: 'delivery', targetId: 'v10' },
    { id: 'EVT-003', category: 'progress', actionType: 'project整理', importance: 'normal', title: '完成第一轮需求与决策梳理', summary: '基于2份项目资料，整理并确认4项业务需求和2项项目决策。', occurredAt: '2026-10-11 09:54', actor: '陈家韵', origin: 'system', batchKey: 'initial-facts-20261011' },
    { id: 'EVT-004', category: 'requirement', actionType: 'requirement_linked', importance: 'detail', title: '整理需求REQ-001至REQ-004', summary: '需求已关联PRD和第一阶段交付说明。', occurredAt: '2026-10-11 09:54', actor: '陈家韵', origin: 'system', batchKey: 'initial-facts-20261011', targetType: 'requirement', targetId: 'REQ-001' },
    { id: 'EVT-005', category: 'decision', actionType: 'decision_linked', importance: 'detail', title: '整理决策DEC-002和DEC-004', summary: '保留最终方案、决策依据和来源资料。', occurredAt: '2026-10-11 09:54', actor: '陈家韵', origin: 'system', batchKey: 'initial-facts-20261011', targetType: 'decision', targetId: 'DEC-002' },
    { id: 'EVT-006', category: 'source', actionType: 'source_added', importance: 'detail', title: '关联2份项目资料', summary: '国际物流邮件智能分析系统PRD V0.1、第一阶段交付说明。', occurredAt: '2026-10-11 09:54', actor: '陈家韵', origin: 'system', batchKey: 'initial-facts-20261011', targetType: 'source', targetId: 'SRC-001' },
    { id: 'EVT-007', category: 'progress', actionType: 'progress_recorded', importance: 'key', title: 'V0.2发布到内部测试环境', summary: '多格式解析流程完成部署，扫描件边界场景继续回归。', occurredAt: '2026-09-26 18:00', actor: '系统', origin: 'system', targetType: 'progress', targetId: 'PROG-002' },
  ],
  risks: [
    { id: 'RISK-001', description: '私有化部署可能带来硬件成本和模型能力差异', impact: '影响方案成本和识别效果。', likelihood: 'medium', mitigation: '在正式部署前进行客户环境基准测试。', owner: '陈家韵', status: 'mitigating', origin: 'manual' },
  ],
  stakeholders: [
    { id: 'STAKE-001', name: '演示客户业务负责人', title: '业务负责人', projectRole: '需求确认与验收', concerns: '字段准确性、处理时效和结果可追溯。', influence: 'high', attitude: '支持', lastInteractionAt: '2026-10-11', origin: 'manual' },
  ],
  sources: [
    { id: 'SRC-001', title: '国际物流邮件智能分析系统PRD V0.1', type: 'document', summary: '记录输入格式、字段范围、输出约束和业务背景。', occurredAt: '2026-07-01', status: 'active', version: 1, origin: 'manual' },
    { id: 'SRC-002', title: 'demo-project邮件处理智能体第一阶段交付说明', type: 'document', summary: '记录第一阶段已交付能力、测试结果和后续建议。', occurredAt: '2026-10-10', status: 'active', version: 1, origin: 'manual' },
  ],
};

export const initialVersions: DeliveryVersion[] = [
  {
    id: 'v10',
    versionNo: 'V1.0',
    name: '第一阶段交付版',
    status: 'accepted',
    releaseDate: '2026-10-10',
    scope: '完成多格式附件识别、约定字段抽取、JSON结构化输出和缺失字段保护，形成可供演示客户业务人员试用的第一阶段版本。',
    requirements: [
      { id: 'REQ-001', title: '支持PDF、图片、Excel和Word附件', status: 'delivered' },
      { id: 'REQ-002', title: '按约定JSON结构返回结果', status: 'delivered' },
      { id: 'REQ-003', title: '提取主单字段和箱明细', status: 'delivered' },
      { id: 'REQ-004', title: '原文缺失字段保持为空', status: 'delivered' },
    ],
    artifacts: [
      { id: 'a1', type: 'demo', name: '演示客户邮件处理演示系统', detail: '内部演示环境 · 已部署' },
      { id: 'a2', type: 'document', name: '第一阶段交付说明', detail: 'DOCX · 已归档' },
      { id: 'a3', type: 'repository', name: 'demo-project-mail-agent', detail: 'release/v1.0 · 7d21c9a' },
      { id: 'a4', type: 'deployment', name: '演示客户验收环境', detail: '2026-10-10发布 · 运行正常' },
    ],
    tests: [{ id: 't1', name: '第一阶段验收测试', passed: 52, failed: 0, conclusion: '核心流程全部通过，可进入客户验收。' }],
    environment: '演示客户验收环境 · 华南节点',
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
