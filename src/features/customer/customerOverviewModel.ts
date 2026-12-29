import { normalizeStakeholdersForSave } from '@contracts/stakeholders';
import { cumulativeOverviewModel } from './cumulativeOverviewModel';
import type { CumulativeOverviewModel, CumulativeOverviewRead } from './cumulativeOverviewModel';

export interface CustomerOverviewModel {
  summary: string;
  needs: string[];
  workflow: string;
  businessPains: string[];
  scenes: { name: string; goal: string; criteria: string[] }[];
  contacts: { name: string; role: string; concerns: string[]; attitude: string; quote: string }[];
  procurement: { label: string; value: string }[];
  sourceLabel: string;
  cumulative?: CumulativeOverviewModel;
}

interface OverviewVisit {
  summary?: string | null;
  data?: unknown;
  visitNumber?: number | null;
  visitAt?: Date | string | null;
  createdAt?: Date | string | null;
}

interface OverviewModules {
  pocScenarios: unknown[];
  painPoints: unknown[];
}

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : {};
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function rows(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.map(record) : [];
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.map(text).filter(Boolean) : [];
}

export function overviewVisitDate(visit: OverviewVisit): string {
  for (const [value, prefix] of [[visit.visitAt, '拜访'], [visit.createdAt, '登记']] as const) {
    if (!value) continue;
    const date = new Date(value instanceof Date ? value.getTime() : value);
    if (Number.isFinite(date.getTime())) return `${prefix} ${date.toLocaleDateString('zh-CN')}`;
  }
  return '日期未记录';
}

// 将已授权读取的拜访资料映射为页面字段，保留各类内容原有的业务含义。
export function customerOverviewModel(visit?: OverviewVisit, modules: OverviewModules = { pocScenarios: [], painPoints: [] }): CustomerOverviewModel {
  const data = record(visit?.data);
  return {
    summary: text(data.one_minute_brief) || text(visit?.summary),
    // 这些字段来自独立的会议分析，当前通过页面上的“查看会议”入口读取。
    needs: [],
    workflow: '',
    procurement: [],
    businessPains: rows(modules.painPoints).map(row => text(row.pain)).filter(Boolean),
    scenes: rows(modules.pocScenarios).filter(row => text(row.name)).map(row => ({
      name: text(row.name), goal: text(row.goal), criteria: strings(row.successCriteria),
    })),
    contacts: normalizeStakeholdersForSave(data.stakeholders).map(person => ({
      name: person.speaker, role: person.role, concerns: person.concerns,
      attitude: person.attitude, quote: person.evidence_quote,
    })),
    sourceLabel: visit
      ? `${visit.visitNumber ? `第 ${visit.visitNumber} 次拜访` : '沟通记录'} · ${overviewVisitDate(visit)} · 单次沟通资料`
      : '暂无已整理的沟通资料',
  };
}

// Explicit cumulative mode: never supply a visit or reuse its missing fields.
export function customerCumulativeOverviewModel(customerGroupId: number, read: CumulativeOverviewRead): CustomerOverviewModel {
  return {
    ...customerOverviewModel(),
    sourceLabel: '已确认累计档案',
    cumulative: cumulativeOverviewModel(customerGroupId, read),
  };
}
