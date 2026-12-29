import { describe, expect, it } from 'vitest';
import type { FactField, KnowledgeSnapshot, Source } from '@contracts/customerKnowledge';
import { cumulativeOverviewModel } from '../../src/features/customer/cumulativeOverviewModel';
import { customerCumulativeOverviewModel } from '../../src/features/customer/customerOverviewModel';

const groupId = 41;
const firstVisit: Source = { visitId: 101, batchId: 201, version: 1 };
const secondVisit: Source = { visitId: 102, batchId: 202, version: 1 };
const supplement: Source = { visitId: 101, batchId: 203, version: 2 };

function fact(fieldKey: FactField, itemId: string, value: string, sourceRefs = [firstVisit], revision = 1): KnowledgeSnapshot['items'][number] {
  return { fieldKey, itemId, value, sourceRefs, revision };
}

function snapshot(items: KnowledgeSnapshot['items'], snapshotVersion = 'snapshot-1'): KnowledgeSnapshot {
  return { customerGroupId: groupId, snapshotVersion, items };
}

function project(input: KnowledgeSnapshot) {
  const model = cumulativeOverviewModel(input.customerGroupId, { status: 'ready', snapshot: input });
  if (!('sections' in model)) throw new Error('预期成功读取的累计展示模型');
  return model;
}

describe('客户累计概览的完整快照只读投影', () => {
  it('第二次拜访只改总览并增加场景时保留完整快照中的旧值和固定来源', () => {
    const oldNeed = fact('need', 'need-1', '减少重复录入');
    const oldPain = fact('pain', 'pain-1', '手工核对耗时');
    const oldScene = fact('poc', 'scene-1', '资料核对试点');
    const first = project(snapshot([
      fact('overview', 'main', '合成客户初次调研'), oldNeed, oldPain, oldScene,
    ]));
    // These are full confirmed snapshots, not a simulation of adoption decisions.
    const second = project(snapshot([
      fact('overview', 'main', '合成客户已确认试点范围', [secondVisit], 2),
      oldNeed, oldPain, oldScene,
      fact('poc', 'scene-2', '新增表单提取试点', [secondVisit]),
    ], 'snapshot-2'));

    expect(second.snapshotVersion).toBe('snapshot-2');
    expect(second.sections.summary.items[0]).toMatchObject({
      value: '合成客户已确认试点范围', revision: 2, sourceRefs: [secondVisit],
    });
    expect(second.sections.summary.items[0].key).toBe(first.sections.summary.items[0].key);
    expect(second.sections.needs).toEqual(first.sections.needs);
    expect(second.sections.businessPains).toEqual(first.sections.businessPains);
    expect(second.sections.scenes.items[0]).toEqual(first.sections.scenes.items[0]);
    expect(second.sections.scenes.items.map(item => item.value)).toEqual(['资料核对试点', '新增表单提取试点']);
  });

  it('原拜访补录更新同条目并仅补证据时保留身份、修订号和每份材料版本', () => {
    const before = project(snapshot([
      fact('need', 'need-1', '减少重复录入'),
      fact('pain', 'pain-1', '手工核对耗时'),
    ]));
    const after = project(snapshot([
      fact('need', 'need-1', '减少重复录入并逐条确认', [supplement], 2),
      fact('pain', 'pain-1', '手工核对耗时', [firstVisit, secondVisit, supplement], 3),
    ], 'snapshot-supplement'));

    expect(after.sections.needs.items[0]).toMatchObject({
      itemId: 'need-1', revision: 2, value: '减少重复录入并逐条确认', sourceRefs: [supplement],
    });
    expect(after.sections.needs.items[0].key).toBe(before.sections.needs.items[0].key);
    expect(after.sections.businessPains.items[0]).toMatchObject({
      revision: 3, value: '手工核对耗时', sourceRefs: [firstVisit, secondVisit, supplement],
    });
    expect(after.sections.businessPains.items[0].key).toBe(before.sections.businessPains.items[0].key);
  });

  it('新快照中删除或不再可见的条目不从旧投影复活，保留单值删除槽版本', () => {
    const old = project(snapshot([
      fact('overview', 'main', '旧总览'), fact('need', 'need-1', '旧诉求'),
    ]));
    const current = project({
      ...snapshot([], 'snapshot-deleted'),
      deletedSlots: [{ fieldKey: 'overview', itemId: 'main', revision: 2 }],
    });

    expect(current.status).toBe('empty');
    expect(current.sections.summary).toEqual({ status: 'empty', items: [] });
    expect(current.sections.needs).toEqual({ status: 'empty', items: [] });
    expect(current.deletedSlots).toEqual([{ fieldKey: 'overview', itemId: 'main', revision: 2 }]);
    expect(JSON.stringify(current)).not.toContain('旧总览');
    expect(JSON.stringify(current)).not.toContain('旧诉求');
    expect(old.sections.needs.items[0].value).toBe('旧诉求');
  });

  it('按权威快照顺序显示，同文和跨字段同 ID 不合并，修订推进不影响 key', () => {
    const rows = [fact('need', 'b', '同一段合成文本'), fact('need', 'a', '同一段合成文本')];
    const before = project(snapshot([...rows, fact('pain', 'b', '同一段合成文本')]));
    const after = project(snapshot(rows.map(item => ({ ...item, revision: 2 })), 'snapshot-2'));

    expect(before.sections.needs.items.map(item => item.itemId)).toEqual(['b', 'a']);
    expect(after.sections.needs.items.map(item => item.key)).toEqual(before.sections.needs.items.map(item => item.key));
    expect(before.sections.needs.items[0].key).not.toBe(before.sections.businessPains.items[0].key);
    expect(before.sections.needs.items[0].key).not.toBe(before.sections.needs.items[1].key);
    const otherCustomer = project({ ...snapshot(rows), customerGroupId: 42 });
    expect(otherCustomer.sections.needs.items[0].key).not.toBe(before.sections.needs.items[0].key);
  });

  it('七类纯文本各归原版块，不解析姓名、JSON、当前推进、场景子字段或表态', () => {
    const profile = '{"workflow":"待核对","procurement":"待确认"}';
    const contact = '联系人姓名已匿名；角色与表态待结构化确认';
    const poc = '场景甲\n目标：待确认；标准：待核对';
    const model = project(snapshot([
      fact('overview', 'main', '累计总览'), fact('profile', 'main', profile),
      fact('need', 'n', '核心诉求'), fact('contact', 'c', contact),
      fact('pain', 'p', '业务痛点'), fact('poc', 's', poc), fact('talk', 't', '沟通参考'),
    ]));

    expect(model.sections.summary.items.map(item => item.value)).toEqual(['累计总览']);
    expect(model.sections.profile.items.map(item => item.value)).toEqual([profile]);
    expect(model.sections.needs.items.map(item => item.value)).toEqual(['核心诉求']);
    expect(model.sections.contacts.items.map(item => item.value)).toEqual([contact]);
    expect(model.sections.businessPains.items.map(item => item.value)).toEqual(['业务痛点']);
    expect(model.sections.scenes.items.map(item => item.value)).toEqual([poc]);
    expect(model.sections.talkTracks.items.map(item => item.value)).toEqual(['沟通参考']);
    expect(model.sections.contacts.items[0]).not.toHaveProperty('name');
    expect(model.sections.contacts.items[0]).not.toHaveProperty('attitude');
    expect(model.sections.scenes.items[0]).not.toHaveProperty('goal');
    for (const key of ['workflow', 'statements', 'procurement', 'nextActions'] as const) {
      expect(model.sections[key]).toEqual({ status: 'unsupported' });
      expect(model.sections[key]).not.toHaveProperty('items');
    }
  });

  it.each(['not-connected', 'loading', 'error'] as const)('%s 与成功空快照不同，失败后不返回先前已确认内容', status => {
    project(snapshot([fact('need', 'n', '仅旧成功快照可见')]));
    const result = cumulativeOverviewModel(groupId, { status });
    expect(result).toEqual({ status, customerGroupId: groupId });
    expect(result).not.toHaveProperty('sections');
    expect(result).not.toHaveProperty('snapshotVersion');
    expect(JSON.stringify(result)).not.toContain('仅旧成功快照可见');
  });

  it('成功空快照仅表示无可见已确认内容，未支持字段与可支持空字段可区分', () => {
    const empty = project(snapshot([], 'visible-empty'));
    expect(empty.status).toBe('empty');
    expect(empty.snapshotVersion).toBe('visible-empty');
    expect(empty.deletedSlots).toEqual([]);
    expect(empty.sections.summary).toEqual({ status: 'empty', items: [] });
    expect(empty.sections.workflow).toEqual({ status: 'unsupported' });
    const partial = project(snapshot([fact('overview', 'main', '仅总览有可见内容')]));
    expect(partial.status).toBe('ready');
    expect(partial.sections.summary.status).toBe('ready');
    expect(partial.sections.needs).toEqual({ status: 'empty', items: [] });
    expect(partial.sections.procurement).toEqual({ status: 'unsupported' });
  });

  it('异客户快照拒绝展示且不输出源客户内容或版本', () => {
    const result = cumulativeOverviewModel(42, { status: 'ready', snapshot: snapshot([fact('need', 'n', '客户甲内容')]) });
    expect(result).toEqual({ status: 'error', customerGroupId: 42 });
    expect(result).not.toHaveProperty('sections');
    expect(result).not.toHaveProperty('snapshotVersion');
  });

  it('可读取冻结输入，输出条目、来源与删除槽不与输入共享可变对象，不增加编辑动作', () => {
    const input: KnowledgeSnapshot = {
      ...snapshot([fact('contact', 'c', '联系人姓名已匿名', [{ ...firstVisit }])]),
      deletedSlots: [{ fieldKey: 'profile', itemId: 'main', revision: 2 }],
    };
    const before = JSON.stringify(input);
    input.items.forEach(item => {
      item.sourceRefs.forEach(Object.freeze);
      Object.freeze(item.sourceRefs);
      Object.freeze(item);
    });
    input.deletedSlots?.forEach(Object.freeze);
    Object.freeze(input.items);
    Object.freeze(input.deletedSlots);
    Object.freeze(input);
    const model = project(input);

    expect(JSON.stringify(input)).toBe(before);
    expect(model.sections.contacts.items[0]).not.toBe(input.items[0]);
    expect(model.sections.contacts.items[0].sourceRefs).not.toBe(input.items[0].sourceRefs);
    expect(model.sections.contacts.items[0].sourceRefs[0]).not.toBe(input.items[0].sourceRefs[0]);
    expect(model.deletedSlots).not.toBe(input.deletedSlots);
    expect(model.deletedSlots[0]).not.toBe(input.deletedSlots?.[0]);
    expect(model.sections.contacts.items[0].value).toBe('联系人姓名已匿名');
    expect(model.sections.contacts.items[0]).not.toHaveProperty('actions');
    expect(model).not.toHaveProperty('canEdit');
  });
});

describe('客户累计概览模型入口', () => {
  it('显式累计入口保留完整快照与来源，旧展示字段不填单访或猜结构', () => {
    const input = snapshot([
      fact('overview', 'main', '累计客户总览', [firstVisit], 2),
      fact('contact', 'contact-1', '联系人姓名已匿名；角色尚未结构化'),
    ]);
    const before = JSON.stringify(input);
    const model = customerCumulativeOverviewModel(groupId, { status: 'ready', snapshot: input });
    expect(model).toMatchObject({
      summary: '', needs: [], workflow: '', businessPains: [], scenes: [], contacts: [], procurement: [],
    });
    expect(model.sourceLabel).toContain('已确认累计');
    expect(model.cumulative).toMatchObject({
      status: 'ready', customerGroupId: groupId, snapshotVersion: input.snapshotVersion,
      sections: {
        summary: { items: [{ itemId: 'main', revision: 2, value: '累计客户总览', sourceRefs: [firstVisit] }] },
        contacts: { items: [{ value: '联系人姓名已匿名；角色尚未结构化' }] },
        workflow: { status: 'unsupported' }, statements: { status: 'unsupported' },
        procurement: { status: 'unsupported' }, nextActions: { status: 'unsupported' },
      },
    });
    expect(JSON.stringify(input)).toBe(before);
  });

  it.each(['not-connected', 'loading', 'error'] as const)('累计模型保留 %s 状态而不提供旧展示值', status => {
    const model = customerCumulativeOverviewModel(groupId, { status });
    expect(model.cumulative).toEqual({ status, customerGroupId: groupId });
    expect(model.summary).toBe('');
    expect(model.scenes).toEqual([]);
    expect(model.contacts).toEqual([]);
  });

  it('异客户读取失败与成功无可见内容可区分', () => {
    const input = snapshot([fact('need', 'n', '合成客户内容')]);
    expect(customerCumulativeOverviewModel(42, { status: 'ready', snapshot: input }).cumulative).toEqual({ status: 'error', customerGroupId: 42 });
    const empty = customerCumulativeOverviewModel(groupId, { status: 'ready', snapshot: { ...input, items: [] } });
    expect(empty.cumulative).toMatchObject({ status: 'empty', snapshotVersion: input.snapshotVersion });
  });
});
