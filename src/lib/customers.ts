import type { CustomerKnowledgePack, CustomerIndexItem, CustomerMeta } from '@/types/customer';
import { getStoredCustomers } from './senseaudio';

import yunhanData from '@/data/customers/yunhan-xincheng.json';
import wagasData from '@/data/customers/wagas.json';
import guojinData from '@/data/customers/guojin-zhengquan.json';
import wanyaoData from '@/data/customers/wanyao-qilong.json';

const rawDataMap: Record<string, unknown> = {
  'yunhan-xincheng': yunhanData,
  'wagas': wagasData,
  'guojin-zhengquan': guojinData,
  'wanyao-qilong': wanyaoData,
};

function normalizeCustomerData(_id: string, raw: unknown): CustomerKnowledgePack {
  const r = raw as Record<string, unknown>;

  // Normalize risks - handle both string[] and object[]
  const rawRisks = (r.risks || []) as Array<unknown>;
  const normalizedRisks = rawRisks.map(risk => {
    if (typeof risk === 'string') {
      return { risk, level: 'medium', category: 'general' };
    }
    const riskObj = risk as Record<string, unknown>;
    return {
      risk: String(riskObj.risk || risk),
      level: String(riskObj.level || 'medium'),
      category: String(riskObj.category || 'general'),
      mitigation: riskObj.mitigation ? String(riskObj.mitigation) : undefined,
    };
  });

  // Normalize talk_tracks - add type if missing
  const rawTalkTracks = (r.talk_tracks || []) as Array<Record<string, unknown>>;
  const normalizedTalkTracks = rawTalkTracks.map(tt => ({
    ...tt,
    type: tt.type || 'value_guidance',
  }));

  // Normalize faq - handle different risk formats
  const rawFaq = (r.faq || []) as Array<Record<string, unknown>>;
  const normalizedFaq = rawFaq.map(faq => ({
    ...faq,
    risk: faq.risk || 'low',
    needs_internal_confirmation: faq.needs_internal_confirmation || false,
  }));

  // Normalize ai_opportunities - handle different type formats
  const rawOpps = (r.ai_opportunities || []) as Array<Record<string, unknown>>;
  const normalizedOpps = rawOpps.map(opp => ({
    ...opp,
    type: opp.type === '明确需求' ? 'explicit' : opp.type === '潜在需求' ? 'potential' : opp.type || 'explicit',
  }));

  // Normalize visit_playbook
  const rawVp = (r.visit_playbook || {}) as Record<string, unknown>;
  const normalizedVp: Record<string, unknown> = { ...rawVp };

  // Handle pre_meeting as array vs object
  if (Array.isArray(rawVp.pre_meeting)) {
    normalizedVp.pre_meeting = {
      background_to_read: rawVp.pre_meeting.filter((item: unknown) => typeof item === 'string'),
      cases_to_prepare: [],
      demos_to_prepare: [],
      questions_to_confirm: [],
      materials_to_bring: [],
    };
  }

  // Handle opening_script vs meeting_opening
  if (rawVp.meeting_opening && !rawVp.opening_script) {
    normalizedVp.opening_script = rawVp.meeting_opening;
  }

  // Handle after_meeting vs post_meeting
  if (rawVp.after_meeting && Array.isArray(rawVp.after_meeting) && !normalizedVp.post_meeting) {
    const afterMeeting = rawVp.after_meeting as unknown[];
    const stringItems = afterMeeting.filter((item: unknown) => typeof item === 'string') as string[];
    normalizedVp.post_meeting = {
      action_24h: stringItems.slice(0, 3),
      action_3d: stringItems.slice(3),
      next_meeting_goal: '',
      needs_customer: [],
      needs_internal: [],
    };
  }

  // Normalize communication_strategy
  const rawCs = (r.communication_strategy || {}) as Record<string, unknown>;
  const normalizedCs = {
    core_message: rawCs.main_line || rawCs.core_message || '',
    key_points: rawCs.key_points || [],
    avoid_topics: rawCs.avoid || rawCs.avoid_topics || [],
    recommended_approach: rawCs.best_message || rawCs.recommended_approach || '',
  };

  return {
    customer_summary: String(r.customer_summary || ''),
    one_minute_brief: String((r as Record<string, unknown>).one_minute_brief || r.customer_summary || ''),
    customer_profile: (r.customer_profile || {}) as CustomerKnowledgePack['customer_profile'],
    stakeholders: (r.stakeholders || []) as CustomerKnowledgePack['stakeholders'],
    business_pain_points: (r.business_pain_points || []) as CustomerKnowledgePack['business_pain_points'],
    ai_opportunities: normalizedOpps as CustomerKnowledgePack['ai_opportunities'],
    priority_poc_scenarios: (r.priority_poc_scenarios || []) as CustomerKnowledgePack['priority_poc_scenarios'],
    communication_strategy: normalizedCs,
    visit_playbook: normalizedVp as CustomerKnowledgePack['visit_playbook'],
    talk_tracks: normalizedTalkTracks as CustomerKnowledgePack['talk_tracks'],
    faq: normalizedFaq as CustomerKnowledgePack['faq'],
    training_path: (r.training_path || {}) as CustomerKnowledgePack['training_path'],
    glossary: (r.glossary || []) as CustomerKnowledgePack['glossary'],
    risks: normalizedRisks as CustomerKnowledgePack['risks'],
    open_questions: (r.open_questions || []) as string[],
    evidence_map: (r.evidence_map || []) as CustomerKnowledgePack['evidence_map'],
  } as CustomerKnowledgePack;
}

function getBuiltinCustomers(): CustomerMeta[] {
  const entries = Object.entries(rawDataMap);
  return entries.map(([id, raw]) => {
    const data = normalizeCustomerData(id, raw);
    const profile = data.customer_profile;

    // Extract priority scenarios
    const pocScenarios = data.priority_poc_scenarios || [];
    const priorityScenarios = pocScenarios.map(poc => poc.name);

    // Extract tags from AI opportunities
    const opps = data.ai_opportunities || [];
    const scenarioSet = new Set<string>();
    opps.forEach(opp => {
      if (opp.scenario) scenarioSet.add(opp.scenario);
    });

    // Extract risk tags
    const risks = data.risks || [];
    const riskTags = risks
      .filter(r => r.level === 'high')
      .map(r => r.risk)
      .slice(0, 3);

    return {
      id,
      display_name: profile.name || id,
      source_file: `${id}_知识包.json`,
      updated_at: '2026-07-03',
      tags: Array.from(scenarioSet).slice(0, 5),
      industry: profile.industry || '未知行业',
      data,
      indexItem: {
        id,
        name: profile.name || id,
        industry: profile.industry || '未知行业',
        summary: data.customer_summary?.slice(0, 120) + '...' || '',
        priority_scenarios: priorityScenarios,
        tags: Array.from(scenarioSet).slice(0, 5),
        file: `${id}.json`,
        ai_maturity: profile.ai_maturity || '未知',
        risk_tags: riskTags,
      } as CustomerIndexItem,
    } as CustomerMeta;
  });
}

function storedToMeta(stored: ReturnType<typeof getStoredCustomers>[0]): CustomerMeta {
  const data = stored.data as CustomerKnowledgePack;
  const opps = data.ai_opportunities || [];
  const scenarioSet = new Set<string>();
  opps.forEach(opp => {
    if (opp.scenario) scenarioSet.add(opp.scenario);
  });
  const risks = (data.risks || []) as Array<{ level?: string; risk: string }>;
  const riskTags = risks
    .filter(r => r.level === 'high')
    .map(r => r.risk)
    .slice(0, 3);
  const pocScenarios = (data.priority_poc_scenarios || []).map(poc => poc.name);

  return {
    id: stored.id,
    display_name: stored.name,
    source_file: '用户上传',
    updated_at: stored.createdAt,
    tags: Array.from(scenarioSet).slice(0, 5),
    industry: stored.industry,
    data,
    indexItem: {
      id: stored.id,
      name: stored.name,
      industry: stored.industry,
      summary: stored.summary?.slice(0, 120) + '...' || '',
      priority_scenarios: pocScenarios,
      tags: Array.from(scenarioSet).slice(0, 5),
      file: `${stored.id}.json`,
      ai_maturity: data.customer_profile?.ai_maturity || '未知',
      risk_tags: riskTags,
    } as CustomerIndexItem,
  } as CustomerMeta;
}

export function getAllCustomers(): CustomerMeta[] {
  const builtin = getBuiltinCustomers();
  const stored = getStoredCustomers();
  const storedMetas = stored.map(storedToMeta);
  return [...builtin, ...storedMetas];
}

export function getCustomerById(id: string): CustomerMeta | undefined {
  // Check builtins first
  const raw = rawDataMap[id];
  if (raw) {
    return getBuiltinCustomers().find(c => c.id === id);
  }
  // Check stored customers
  const stored = getStoredCustomers().find(c => c.id === id);
  if (stored) {
    return storedToMeta(stored);
  }
  return undefined;
}

export function getCustomerIndex(): CustomerIndexItem[] {
  return getAllCustomers().map(c => c.indexItem);
}

// Collect all scenarios across customers
export function getAllScenarios() {
  const customers = getAllCustomers();
  const scenarios: Array<{
    scenario: string;
    customerId: string;
    customerName: string;
    industry: string;
    type: string;
    priority: string;
    value: string;
    difficulty: string;
    risk: string;
  }> = [];

  customers.forEach(c => {
    const opps = c.data.ai_opportunities || [];
    opps.forEach(opp => {
      scenarios.push({
        scenario: opp.scenario,
        customerId: c.id,
        customerName: c.display_name,
        industry: c.industry,
        type: opp.type || 'explicit',
        priority: opp.priority || 'P1',
        value: opp.value || '',
        difficulty: opp.difficulty || '',
        risk: opp.risk || '',
      });
    });
  });

  return scenarios;
}

// Collect all FAQ across customers
export function getAllFaq() {
  const customers = getAllCustomers();
  const faqItems: Array<{
    id?: string;
    question: string;
    answer: string;
    type?: string;
    risk?: string;
    needs_internal_confirmation?: boolean;
    customerId: string;
    customerName: string;
  }> = [];

  customers.forEach(c => {
    const faqs = c.data.faq || [];
    faqs.forEach(faq => {
      faqItems.push({
        ...faq,
        customerId: c.id,
        customerName: c.display_name,
      });
    });
  });

  return faqItems;
}

// Collect all talk tracks across customers
export function getAllTalkTracks() {
  const customers = getAllCustomers();
  const tracks: Array<{
    id?: string;
    scene?: string;
    script: string;
    intent?: string;
    risk?: string;
    customerId: string;
    customerName: string;
    type?: string;
  }> = [];

  customers.forEach(c => {
    const tts = c.data.talk_tracks || [];
    tts.forEach(tt => {
      tracks.push({
        ...tt,
        customerId: c.id,
        customerName: c.display_name,
      });
    });
  });

  return tracks;
}

// Collect all evidence across customers
export function getAllEvidence() {
  const customers = getAllCustomers();
  const evidences: Array<{
    id?: string;
    speaker?: string;
    timestamp?: string;
    quote: string;
    conclusion?: string;
    module?: string;
    customerId: string;
    customerName: string;
  }> = [];

  customers.forEach(c => {
    const evs = c.data.evidence_map || [];
    evs.forEach(ev => {
      evidences.push({
        ...ev,
        customerId: c.id,
        customerName: c.display_name,
      });
    });
  });

  return evidences;
}

// Collect all pain points across customers
export function getAllPainPoints() {
  const customers = getAllCustomers();
  const pains: Array<{
    pain: string;
    impact?: string;
    urgency?: string;
    customerId: string;
    customerName: string;
  }> = [];

  customers.forEach(c => {
    const pts = c.data.business_pain_points || [];
    pts.forEach(p => {
      pains.push({
        ...p,
        customerId: c.id,
        customerName: c.display_name,
      });
    });
  });

  return pains;
}

// Get industry distribution for charts
export function getIndustryDistribution() {
  const customers = getAllCustomers();
  const dist: Record<string, number> = {};
  customers.forEach(c => {
    const industry = c.industry || '其他';
    dist[industry] = (dist[industry] || 0) + 1;
  });
  return Object.entries(dist).map(([name, value]) => ({ name, value }));
}

// Get priority distribution
export function getPriorityDistribution() {
  const scenarios = getAllScenarios();
  const dist: Record<string, number> = {};
  scenarios.forEach(s => {
    const p = s.priority || 'P1';
    dist[p] = (dist[p] || 0) + 1;
  });
  return Object.entries(dist).map(([name, value]) => ({ name, value }));
}

// Get scenario type distribution
export function getScenarioTypeDistribution() {
  const scenarios = getAllScenarios();
  const dist: Record<string, number> = {};
  scenarios.forEach(s => {
    const t = s.type === 'explicit' || s.type === '明确需求' ? '明确需求' : '潜在需求';
    dist[t] = (dist[t] || 0) + 1;
  });
  return Object.entries(dist).map(([name, value]) => ({ name, value }));
}

// Get high risk count
export function getHighRiskCount() {
  const customers = getAllCustomers();
  let count = 0;
  customers.forEach(c => {
    const risks = c.data.risks || [];
    risks.forEach(r => {
      if (r.level === 'high') count++;
    });
  });
  return count;
}
