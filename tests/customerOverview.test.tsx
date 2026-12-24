// @vitest-environment happy-dom
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import CustomerOverview from '../src/features/customer/CustomerOverview';
import type { CustomerOverviewModel } from '../src/features/customer/customerOverviewModel';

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
