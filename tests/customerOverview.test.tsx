// @vitest-environment happy-dom
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import CustomerOverview from '../src/features/customer/CustomerOverview';
import type { CustomerOverviewModel } from '../src/features/customer/customerOverviewModel';
import { customerCumulativeOverviewModel } from '../src/features/customer/customerOverviewModel';
import type { CumulativeOverviewRead } from '../src/features/customer/cumulativeOverviewModel';
import type { KnowledgeSnapshot } from '@contracts/customerKnowledge';

function sampleModel(): CustomerOverviewModel {
  return {
    summary: '演示企业通过邮件接收订单，由运营人员整理信息。',
    needs: ['减少重复录入和遗漏'],
    workflow: '客户正在准备样本材料',
    businessPains: ['重复录入耗时'],
    scenes: [
      { name: '提取订单信息', goal: '验证必要信息提取', criteria: ['字段完整且可核对'] },
      { name: '核对业务表格', goal: '验证核对效率', criteria: [] },
    ],
    contacts: [{
      name: '演示联系人',
      role: '运营负责人',
      concerns: ['关注信息完整性'],
      attitude: '愿意提供样本进行验证',
      quote: '可以先用脱敏样本确认效果',
    }],
    procurement: [{ label: '预算依据', value: '先验证效果再讨论预算' }],
    sourceLabel: '第 2 次拜访 · 拜访 2026/12/18 · 单次沟通资料',
  };
}

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

async function render(node: ReactNode) {
  await act(async () => root.render(node));
}

function button(label: string): HTMLButtonElement {
  const element = Array.from(host.querySelectorAll('button')).find(item => item.textContent === label);
  if (!element) throw new Error(`找不到按钮 ${label}`);
  return element;
}

function details(label: string): HTMLDetailsElement {
  const summary = Array.from(host.querySelectorAll('summary')).find(item => item.textContent?.startsWith(label));
  const element = summary?.closest('details');
  if (!element) throw new Error(`找不到折叠区 ${label}`);
  return element;
}

describe('客户概览布局', () => {
  it('展示原型板块、真实资料和单次拜访来源', async () => {
    const model = sampleModel();
    await render(<CustomerOverview model={model} />);

    const titles = [
      '客户总览', '业务与需求', '痛点与潜在 POC 场景',
      '采购与决策', '下一步行动', '关键联系人', '关键人表态',
    ];
    for (const title of titles) {
      expect(host.textContent).toContain(title);
    }
    expect(host.textContent).toContain(model.summary);
    expect(host.textContent).toContain(model.needs[0]);
    expect(host.textContent).toContain(model.workflow);
    expect(host.textContent).toContain(model.businessPains[0]);
    expect(host.textContent).toContain(model.scenes[0].goal);
    expect(host.textContent).toContain(model.scenes[0].criteria[0]);
    expect(host.textContent).toContain(model.contacts[0].name);
    expect(host.textContent).toContain(model.contacts[0].concerns[0]);
    expect(details('关键人表态').textContent).toContain(model.contacts[0].attitude);
    expect(details('关键人表态').textContent).toContain(model.contacts[0].quote);
    expect(host.textContent).toContain(model.procurement[0].value);
    expect(host.querySelector('[role="note"]')?.textContent).toContain(`当前展示 · ${model.sourceLabel}`);
  });

  it('查看依据和会议动作分别调用真实入口，行动区提示现有会议内容', async () => {
    const onOpenMeeting = vi.fn();
    const onOpenMaterials = vi.fn();
    await render(
      <CustomerOverview
        model={sampleModel()}
        onOpenMeeting={onOpenMeeting}
        onOpenMaterials={onOpenMaterials}
      />,
    );

    expect(host.textContent).toContain('拜访行动项见单次会议内的 AI 拜访总结。');
    expect(host.textContent).not.toContain('暂无已安排的下一步行动');
    await act(async () => button('查看依据').click());
    expect(onOpenMaterials).toHaveBeenCalledTimes(1);
    expect(onOpenMeeting).not.toHaveBeenCalled();

    await act(async () => button('查看会议').click());
    await act(async () => button('打开单次会议').click());
    expect(onOpenMeeting).toHaveBeenCalledTimes(2);
    expect(onOpenMaterials).toHaveBeenCalledTimes(1);
  });

  it('首场景初始展开，采购与表态初始折叠，并支持用户切换', async () => {
    await render(<CustomerOverview model={sampleModel()} />);
    const firstScene = details('提取订单信息');
    const secondScene = details('核对业务表格');
    const procurement = details('采购与决策');
    const statements = details('关键人表态');
    expect(firstScene.open).toBe(true);
    expect(secondScene.open).toBe(false);
    expect(procurement.open).toBe(false);
    expect(statements.open).toBe(false);

    await act(async () => {
      firstScene.querySelector('summary')!.click();
      secondScene.querySelector('summary')!.click();
      procurement.querySelector('summary')!.click();
      statements.querySelector('summary')!.click();
    });
    expect(firstScene.open).toBe(false);
    expect(secondScene.open).toBe(true);
    expect(procurement.open).toBe(true);
    expect(statements.open).toBe(true);
  });

  it('零拜访显示真实空态，省略没有目标的操作', async () => {
    const model: CustomerOverviewModel = {
      summary: '', needs: [], workflow: '', businessPains: [], scenes: [],
      contacts: [], procurement: [], sourceLabel: '暂无已整理的沟通资料',
    };
    await render(<CustomerOverview model={model} />);

    expect(host.textContent).toContain('暂无客户概况，记录并整理拜访资料后可查看。');
    expect(host.textContent).toContain('整理拜访后可查看核心诉求');
    expect(host.textContent).toContain('整理拜访后可查看推进情况');
    expect(host.textContent).toContain('暂无已记录的 POC 场景');
    expect(host.textContent).toContain('暂无已记录的联系人');
    expect(host.textContent).toContain('记录并整理拜访后可查看行动项');
    expect(host.querySelectorAll('button')).toHaveLength(0);
    expect(host.querySelectorAll('input, textarea, select')).toHaveLength(0);
  });

  it('仅有通用引文的联系人不自动成为关键人表态', async () => {
    const model = sampleModel();
    model.contacts = [
      { name: '仅有引文', role: '业务联系人', concerns: [], attitude: '', quote: '资料通过邮件接收' },
      { name: '空白态度', role: '技术联系人', concerns: [], attitude: '  ', quote: '现有系统已开放接口' },
    ];
    await render(<CustomerOverview model={model} />);

    expect(host.textContent).toContain('仅有引文');
    expect(host.textContent).toContain('空白态度');
    expect(details('关键人表态').textContent).toContain('暂无已记录的关键人表态');
    expect(details('关键人表态').textContent).not.toContain('资料通过邮件接收');
    expect(details('关键人表态').textContent).not.toContain('现有系统已开放接口');
    expect(host.querySelectorAll('.customer-overview__statement')).toHaveLength(0);
  });

  it('保留累计档案插槽及其现有操作', async () => {
    const openArchive = vi.fn();
    await render(
      <CustomerOverview
        model={sampleModel()}
        archive={(
          <section aria-label="已确认累计档案">
            <p>已确认承诺保留来源与版本</p>
            <button type="button" onClick={openArchive}>查看累计依据</button>
          </section>
        )}
      />,
    );

    expect(host.querySelector('[aria-label="已确认累计档案"]')?.textContent).toContain('已确认承诺保留来源与版本');
    await act(async () => button('查看累计依据').click());
    expect(openArchive).toHaveBeenCalledTimes(1);
  });

  it.each(['status', 'alert'])('模块读取%s保留摘要、联系人和独立累计档案', async role => {
    const model = sampleModel();
    const openArchive = vi.fn();
    await render(<CustomerOverview
      model={model}
      moduleStatus={<p role={role}>业务模块正在等待重读</p>}
      archive={<button type="button" onClick={openArchive}>读取累计资料</button>}
    />);

    expect(host.querySelector(`[role="${role}"]`)?.textContent).toBe('业务模块正在等待重读');
    expect(host.textContent).toContain(model.summary);
    expect(host.textContent).toContain(model.contacts[0].name);
    expect(host.textContent).not.toContain(model.businessPains[0]);
    expect(host.textContent).not.toContain(model.scenes[0].name);
    expect(host.textContent).not.toContain('暂无已记录的 POC 场景');
    await act(async () => button('读取累计资料').click());
    expect(openArchive).toHaveBeenCalledTimes(1);
  });
});

function cumulativeSnapshot(): KnowledgeSnapshot {
  const sourceRefs = [{ visitId: 101, batchId: 201, version: 1 }];
  return {
    customerGroupId: 41,
    snapshotVersion: 'confirmed-snapshot-1',
    items: [
      { fieldKey: 'overview', itemId: 'main', revision: 2, value: '累计客户总览', sourceRefs },
      { fieldKey: 'profile', itemId: 'main', revision: 1, value: '累计画像整段文本', sourceRefs },
      { fieldKey: 'need', itemId: 'need-1', revision: 1, value: '累计需求：逐条人工复核', sourceRefs },
      { fieldKey: 'contact', itemId: 'contact-1', revision: 1, value: '联系人姓名已匿名；角色尚未结构化', sourceRefs },
      { fieldKey: 'pain', itemId: 'pain-1', revision: 1, value: '累计痛点：重复录入耗时', sourceRefs },
      { fieldKey: 'poc', itemId: 'poc-1', revision: 1, value: '累计场景：资料提取与复核', sourceRefs },
      { fieldKey: 'talk', itemId: 'talk-1', revision: 1, value: '累计沟通参考：先核对范围', sourceRefs },
    ],
  };
}

// Deliberately keep conflicting legacy data to catch accidental visit fallbacks.
function cumulativeWithLegacy(read: CumulativeOverviewRead): CustomerOverviewModel {
  return { ...sampleModel(), cumulative: customerCumulativeOverviewModel(41, read).cumulative };
}

function cumulativeSection(title: string): HTMLElement {
  const heading = Array.from(host.querySelectorAll('h2, h3')).find(item => item.textContent?.startsWith(title));
  const section = heading?.closest<HTMLElement>('section, article');
  if (!section) throw new Error(`找不到累计版块 ${title}`);
  return section;
}

function cumulativeFact(fieldKey: string, itemId: string): HTMLElement {
  const element = Array.from(host.querySelectorAll<HTMLElement>('.customer-overview__fact'))
    .find(item => item.dataset.itemKey === JSON.stringify([41, fieldKey, itemId]));
  if (!element) throw new Error(`找不到累计条目 ${fieldKey}/${itemId}`);
  return element;
}

function expectNoLegacyFacts() {
  const legacy = sampleModel();
  for (const value of [legacy.summary, legacy.needs[0], legacy.workflow, legacy.businessPains[0],
    legacy.scenes[0].name, legacy.contacts[0].name, legacy.contacts[0].attitude, legacy.procurement[0].value]) {
    expect(host.textContent).not.toContain(value);
  }
}

describe('客户概览累计模式', () => {
  it('七类累计条目回到原版块，保留来源与稳定身份，忽略单访模块状态和旧展示值', async () => {
    const snapshot = cumulativeSnapshot();
    await render(<CustomerOverview
      model={cumulativeWithLegacy({ status: 'ready', snapshot })}
      moduleStatus={<p role="alert">旧单访模块读取失败</p>}
    />);

    expectNoLegacyFacts();
    expect(host.textContent).not.toContain('旧单访模块读取失败');
    expect(host.querySelector('[role="note"]')?.textContent).toBe('当前展示 · 已确认累计档案');
    expect(cumulativeSection('客户总览').contains(cumulativeFact('overview', 'main'))).toBe(true);
    expect(cumulativeSection('客户画像').contains(cumulativeFact('profile', 'main'))).toBe(true);
    expect(cumulativeSection('业务与需求').contains(cumulativeFact('need', 'need-1'))).toBe(true);
    expect(cumulativeSection('业务与需求').contains(cumulativeFact('pain', 'pain-1'))).toBe(true);
    expect(cumulativeSection('痛点与潜在 POC 场景').contains(cumulativeFact('poc', 'poc-1'))).toBe(true);
    expect(cumulativeSection('关键联系人').contains(cumulativeFact('contact', 'contact-1'))).toBe(true);
    expect(cumulativeSection('沟通参考').contains(cumulativeFact('talk', 'talk-1'))).toBe(true);
    expect(host.querySelectorAll('.customer-overview__fact')).toHaveLength(7);
    for (const item of snapshot.items) {
      const element = cumulativeFact(item.fieldKey, item.itemId);
      expect(element.querySelector('.customer-overview__fact-value')?.textContent).toBe(item.value);
      expect(element.querySelector('summary')?.textContent).toContain(`第 ${item.revision} 版`);
      expect(element.textContent).toContain('拜访 #101 · 批次 #201 · 材料第 1 版');
    }
    expect(host.querySelector('[data-snapshot-version]')?.getAttribute('data-snapshot-version')).toBe(snapshot.snapshotVersion);
    expect(host.querySelectorAll('input, textarea, select')).toHaveLength(0);
    expect(host.querySelector('[aria-label="客户累计档案"]')).toBeNull();
  });

  it('匿名联系人、画像和场景只显示纯文本，缺结构字段不猜解析或从单访补齐', async () => {
    const snapshot = cumulativeSnapshot();
    const values = {
      profile: '{"workflow":"画像内推进值","procurement":"画像内采购值"}',
      contact: '联系人姓名已匿名；姓名=不可解析；表态=不可自动入档',
      poc: '场景甲\n目标：待确认；标准：待核对',
    };
    snapshot.items = snapshot.items.map(item => ({ ...item, value: values[item.fieldKey as keyof typeof values] ?? item.value }));
    await render(<CustomerOverview model={cumulativeWithLegacy({ status: 'ready', snapshot })} />);

    expect(cumulativeFact('profile', 'main').querySelector('.customer-overview__fact-value')?.textContent).toBe(values.profile);
    expect(cumulativeFact('contact', 'contact-1').querySelector('.customer-overview__fact-value')?.textContent).toBe(values.contact);
    expect(cumulativeFact('poc', 'poc-1').querySelector('.customer-overview__fact-value')?.textContent).toBe(values.poc);
    expect(host.querySelectorAll('.customer-overview__person, .customer-overview__avatar, .customer-overview__statement')).toHaveLength(0);
    expect(cumulativeSection('业务与需求').textContent).toContain('累计推进信息尚未接入');
    expect(cumulativeSection('业务与需求').textContent).not.toContain('画像内推进值');
    expect(details('采购与决策').textContent).toContain('累计采购与决策信息尚未接入');
    expect(details('采购与决策').textContent).not.toContain('画像内采购值');
    expect(details('关键人表态').textContent).toContain('累计关键人表态尚未接入');
    expect(details('关键人表态').textContent).not.toContain('不可自动入档');
    expect(cumulativeSection('下一步行动').textContent).toContain('独立下一步行动尚未接入');
    expect(cumulativeSection('痛点与潜在 POC 场景').querySelector('dl')).toBeNull();
    expectNoLegacyFacts();
  });

  it('累计字符串中的 HTML 标记保持文本，不创建可执行元素', async () => {
    const snapshot = cumulativeSnapshot();
    const value = '<img src=x onerror="alert(1)"><script>bad()</script>';
    snapshot.items[0].value = value;
    await render(<CustomerOverview model={customerCumulativeOverviewModel(41, { status: 'ready', snapshot })} />);
    expect(cumulativeFact('overview', 'main').querySelector('.customer-overview__fact-value')?.textContent).toBe(value);
    expect(host.querySelector('img, script')).toBeNull();
  });

  it.each([
    ['not-connected', '累计档案尚未连接。'],
    ['loading', '正在读取累计档案…'],
    ['error', '无法读取累计档案，请核对权限或重新读取。'],
  ] as const)('%s 不展示单访旧值，也不伪装成功空快照', async (status, message) => {
    await render(<CustomerOverview model={cumulativeWithLegacy({ status })} onOpenMeeting={vi.fn()} />);
    expect(host.textContent).toContain(message);
    expect(host.textContent).not.toContain('暂无可见的已确认客户总览');
    expect(host.querySelectorAll('.customer-overview__fact')).toHaveLength(0);
    expectNoLegacyFacts();
    if (status === 'error') expect(host.querySelector('[role="alert"]')?.textContent).toBe(message);
    if (status === 'loading') expect(host.querySelector('[role="status"]')?.textContent).toBe(message);
  });

  it('成功无可见条目时显示累计空态，保留未接字段提示而不复活单访内容', async () => {
    const snapshot = { ...cumulativeSnapshot(), items: [] };
    await render(<CustomerOverview model={cumulativeWithLegacy({ status: 'ready', snapshot })} />);
    expect(cumulativeSection('客户总览').textContent).toContain('暂无可见的已确认客户总览');
    expect(cumulativeSection('业务与需求').textContent).toContain('暂无可见的已确认核心诉求');
    expect(cumulativeSection('业务与需求').textContent).toContain('累计推进信息尚未接入');
    expect(host.querySelector('[role="alert"], [role="status"]')).toBeNull();
    expect(host.querySelectorAll('.customer-overview__fact')).toHaveLength(0);
    expectNoLegacyFacts();
  });

  it('同快照版本的可见条目收缩也移除旧内容，不以版本相同复用旧事实', async () => {
    const snapshot = cumulativeSnapshot();
    await render(<CustomerOverview model={cumulativeWithLegacy({ status: 'ready', snapshot })} />);
    const next = { ...snapshot, items: snapshot.items.filter(item => item.fieldKey !== 'overview' && item.fieldKey !== 'contact') };
    await render(<CustomerOverview model={cumulativeWithLegacy({ status: 'ready', snapshot: next })} />);

    expect(host.textContent).not.toContain('累计客户总览');
    expect(host.textContent).not.toContain('联系人姓名已匿名；角色尚未结构化');
    expect(cumulativeSection('客户总览').textContent).toContain('暂无可见的已确认客户总览');
    expect(cumulativeSection('关键联系人').textContent).toContain('暂无可见的已确认联系人');
    expect(host.querySelectorAll('.customer-overview__fact')).toHaveLength(5);
    expect(host.querySelector('[data-snapshot-version]')?.getAttribute('data-snapshot-version')).toBe(snapshot.snapshotVersion);
    expectNoLegacyFacts();
  });

  it('两访更新和原访补证据保持条目 DOM 身份与展开状态，同文不同 ID 不合并', async () => {
    const snapshot = cumulativeSnapshot();
    await render(<CustomerOverview model={customerCumulativeOverviewModel(41, { status: 'ready', snapshot })} />);
    const original = cumulativeFact('pain', 'pain-1');
    const source = original.querySelector<HTMLDetailsElement>('.customer-overview__fact-source')!;
    await act(async () => source.querySelector('summary')!.click());
    expect(source.open).toBe(true);
    const next: KnowledgeSnapshot = {
      ...snapshot, snapshotVersion: 'confirmed-snapshot-2',
      items: [...snapshot.items.map(item => item.fieldKey === 'pain' ? {
        ...item, revision: 3, value: '累计痛点已更新',
        sourceRefs: [...item.sourceRefs, { visitId: 102, batchId: 202, version: 1 }, { visitId: 101, batchId: 203, version: 2 }],
      } : item), {
        fieldKey: 'pain', itemId: 'pain-2', revision: 1, value: '累计痛点已更新',
        sourceRefs: [{ visitId: 102, batchId: 202, version: 1 }],
      }],
    };
    await render(<CustomerOverview model={customerCumulativeOverviewModel(41, { status: 'ready', snapshot: next })} />);

    expect(cumulativeFact('pain', 'pain-1')).toBe(original);
    expect(original.querySelector('details')).toBe(source);
    expect(source.open).toBe(true);
    expect(source.querySelector('summary')?.textContent).toContain('第 3 版');
    expect(Array.from(source.querySelectorAll('li')).map(item => item.textContent)).toEqual([
      '拜访 #101 · 批次 #201 · 材料第 1 版',
      '拜访 #102 · 批次 #202 · 材料第 1 版',
      '拜访 #101 · 批次 #203 · 材料第 2 版',
    ]);
    expect(cumulativeFact('pain', 'pain-2')).not.toBe(original);
    expect(cumulativeSection('业务与需求').querySelectorAll('.customer-overview__fact-value')).toHaveLength(3);
    expect(cumulativeFact('need', 'need-1').textContent).toContain('累计需求：逐条人工复核');
  });

  it('读取失败隐藏旧累计事实，独立承诺档案仍可操作，恢复后显示新值', async () => {
    const snapshot = cumulativeSnapshot();
    const openArchive = vi.fn();
    const archive = <section aria-label="已确认承诺"><p>独立承诺保留</p><button type="button" onClick={openArchive}>查看承诺依据</button></section>;
    await render(<CustomerOverview model={cumulativeWithLegacy({ status: 'ready', snapshot })} archive={archive} />);
    await render(<CustomerOverview model={cumulativeWithLegacy({ status: 'error' })} archive={archive} />);

    expect(host.querySelector('[role="alert"]')).toBeTruthy();
    expect(host.querySelectorAll('.customer-overview__fact')).toHaveLength(0);
    expect(host.textContent).not.toContain('累计客户总览');
    expect(host.querySelector('[aria-label="已确认承诺"]')?.textContent).toContain('独立承诺保留');
    expect(cumulativeSection('下一步行动').textContent).not.toContain('独立承诺保留');
    await act(async () => button('查看承诺依据').click());
    expect(openArchive).toHaveBeenCalledTimes(1);

    const recovered = { ...snapshot, items: [{ ...snapshot.items[0], revision: 3, value: '重新读取后的累计总览' }] };
    await render(<CustomerOverview model={cumulativeWithLegacy({ status: 'ready', snapshot: recovered })} archive={archive} />);
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(host.textContent).toContain('重新读取后的累计总览');
    expectNoLegacyFacts();
  });

  it('总览编辑插槽替换正文但保留来源，临时加载或失败隐藏而不卸载输入', async () => {
    const snapshot = cumulativeSnapshot();
    const save = vi.fn();
    const editor = <section aria-label="总览编辑插槽"><textarea aria-label="累计总览输入" defaultValue="编辑器初始值" /><button type="button" onClick={save}>保存总览草稿</button></section>;
    await render(<CustomerOverview model={customerCumulativeOverviewModel(41, { status: 'ready', snapshot })} overviewEditor={editor} />);
    const wrapper = host.querySelector<HTMLElement>('.customer-overview__editor')!;
    const input = host.querySelector<HTMLTextAreaElement>('[aria-label="累计总览输入"]')!;
    expect(wrapper.hidden).toBe(false);
    expect(cumulativeSection('客户总览').contains(wrapper)).toBe(true);
    expect(host.querySelectorAll('[aria-label="总览编辑插槽"]')).toHaveLength(1);
    expect(cumulativeFact('overview', 'main').querySelector('.customer-overview__fact-value')).toBeNull();
    expect(cumulativeFact('overview', 'main').textContent).toContain('第 2 版');
    expect(cumulativeFact('overview', 'main').textContent).toContain('拜访 #101 · 批次 #201 · 材料第 1 版');
    expect(host.textContent).not.toContain('累计客户总览');
    input.value = '尚未保存的人工草稿';

    for (const status of ['loading', 'error'] as const) {
      await render(<CustomerOverview model={customerCumulativeOverviewModel(41, { status })} overviewEditor={editor} />);
      expect(host.querySelector('.customer-overview__editor')).toBe(wrapper);
      expect(wrapper.hidden).toBe(true);
      expect(host.querySelector('[aria-label="累计总览输入"]')).toBe(input);
      expect(input.value).toBe('尚未保存的人工草稿');
      expect(host.querySelectorAll('.customer-overview__fact')).toHaveLength(0);
    }

    await render(<CustomerOverview model={customerCumulativeOverviewModel(41, { status: 'ready', snapshot })} overviewEditor={editor} />);
    expect(host.querySelector('.customer-overview__editor')).toBe(wrapper);
    expect(wrapper.hidden).toBe(false);
    expect(input.value).toBe('尚未保存的人工草稿');
    await act(async () => button('保存总览草稿').click());
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('未传编辑插槽时保留只读正文，兼容单访模式不会挂载累计编辑器', async () => {
    const snapshot = cumulativeSnapshot();
    await render(<CustomerOverview model={customerCumulativeOverviewModel(41, { status: 'ready', snapshot })} />);
    expect(cumulativeFact('overview', 'main').querySelector('.customer-overview__fact-value')?.textContent).toBe('累计客户总览');
    expect(host.querySelectorAll('input, textarea, select')).toHaveLength(0);
    await render(<CustomerOverview model={sampleModel()} overviewEditor={<textarea aria-label="不应挂载的累计编辑器" />} />);
    expect(host.querySelector('[aria-label="不应挂载的累计编辑器"]')).toBeNull();
    expect(host.textContent).toContain(sampleModel().summary);
  });

  it.each([false, true])('布尔编辑插槽 %s 不隐藏只读累计正文', async overviewEditor => {
    const snapshot = cumulativeSnapshot();
    await render(<CustomerOverview model={customerCumulativeOverviewModel(41, { status: 'ready', snapshot })} overviewEditor={overviewEditor} />);
    expect(cumulativeFact('overview', 'main').querySelector('.customer-overview__fact-value')?.textContent).toBe('累计客户总览');
    expect(host.querySelector('.customer-overview__editor')).toBeNull();
    expect(host.querySelectorAll('input, textarea, select')).toHaveLength(0);
  });
});
