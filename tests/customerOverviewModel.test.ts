import { describe, expect, it } from 'vitest';
import { customerOverviewModel, overviewVisitDate } from '../src/features/customer/customerOverviewModel';

describe('客户概览资料映射', () => {
  it('保留来源日期和原始栏目，不把独立痛点与场景自动关联', () => {
    const model = customerOverviewModel({
      summary: '虚构客户业务背景', visitNumber: 2,
      visitAt: new Date('2026-12-11T07:20:00Z'),
      createdAt: new Date('2026-12-21T07:20:00Z'),
      data: {
        priority_poc_scenarios: [{ name: '原始 AI 场景' }],
        stakeholders: [{ speaker: '虚构联系人甲', role: '业务负责人', concerns: '准确率、效率', evidence_quote: '先验证样本' }],
      },
    }, {
      painPoints: [{ pain: '人工录入耗时', impact: '容易遗漏' }],
      pocScenarios: [{ name: '资料提取验证', goal: '人工确认提取结果', successCriteria: ['必要字段完整'] }],
    });
    expect(model.sourceLabel).toContain('2026/12/11');
    expect(model.sourceLabel).not.toContain('2026/12/21');
    expect(model.sourceLabel).toContain('单次沟通资料');
    expect(model.needs).toEqual([]);
    expect(model.businessPains).toEqual(['人工录入耗时']);
    expect(model.scenes).toEqual([{ name: '资料提取验证', goal: '人工确认提取结果', criteria: ['必要字段完整'] }]);
    expect(model.contacts[0]).toMatchObject({ name: '虚构联系人甲', concerns: ['准确率', '效率'], quote: '先验证样本' });
    expect(model.workflow).toBe('');
  });

  it('零拜访和旧资料缺字段时返回空态所需的值', () => {
    expect(customerOverviewModel()).toMatchObject({
      summary: '', needs: [], scenes: [], contacts: [], procurement: [], sourceLabel: '暂无已整理的沟通资料',
    });
    expect(customerOverviewModel({ summary: '旧摘要', data: { stakeholders: null, priority_poc_scenarios: '旧格式' } })).toMatchObject({
      summary: '旧摘要', scenes: [], contacts: [],
    });
    expect(overviewVisitDate({ visitAt: 'bad-date', createdAt: '2026-12-11T07:20:00Z' })).toContain('登记 2026/12/11');
  });

  it('模块中已删除的场景和痛点不会从原始 AI 稿重新出现', () => {
    const model = customerOverviewModel({ data: {
      priority_poc_scenarios: [{ name: '已删除场景' }],
      business_pain_points: [{ pain: '已删除痛点' }],
    } }, { pocScenarios: [], painPoints: [] });
    expect(model.scenes).toEqual([]);
    expect(model.businessPains).toEqual([]);
  });
});
