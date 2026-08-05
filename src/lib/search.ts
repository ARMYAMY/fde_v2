import Fuse from 'fuse.js';
import {
  getAllCustomers,
  getAllScenarios,
  getAllFaq,
  getAllTalkTracks,
  getAllEvidence,
  getAllPainPoints,
} from './customers';
import type { SearchResultItem } from '@/types/customer';

let fuseInstance: Fuse<SearchResultItem> | null = null;

export function buildSearchIndex() {
  const customers = getAllCustomers();
  const scenarios = getAllScenarios();
  const faqs = getAllFaq();
  const talkTracks = getAllTalkTracks();
  const evidences = getAllEvidence();
  const painPoints = getAllPainPoints();

  const allItems: SearchResultItem[] = [
    ...customers.map(c => ({
      item: c.indexItem as unknown as Record<string, unknown>,
      score: 0,
      type: 'customer' as const,
      customerId: c.id,
      customerName: c.display_name,
    })),
    ...scenarios.map(s => ({
      item: s as unknown as Record<string, unknown>,
      score: 0,
      type: 'scenario' as const,
      customerId: s.customerId,
      customerName: s.customerName,
    })),
    ...faqs.map(f => ({
      item: f as unknown as Record<string, unknown>,
      score: 0,
      type: 'faq' as const,
      customerId: f.customerId,
      customerName: f.customerName,
    })),
    ...talkTracks.map(t => ({
      item: t as unknown as Record<string, unknown>,
      score: 0,
      type: 'talk_track' as const,
      customerId: t.customerId,
      customerName: t.customerName,
    })),
    ...evidences.map(e => ({
      item: e as unknown as Record<string, unknown>,
      score: 0,
      type: 'evidence' as const,
      customerId: e.customerId,
      customerName: e.customerName,
    })),
    ...painPoints.map(p => ({
      item: p as unknown as Record<string, unknown>,
      score: 0,
      type: 'pain_point' as const,
      customerId: p.customerId,
      customerName: p.customerName,
    })),
  ];

  fuseInstance = new Fuse(allItems, {
    keys: [
      { name: 'item.name', weight: 3 },
      { name: 'item.industry', weight: 2 },
      { name: 'item.summary', weight: 2 },
      { name: 'item.scenario', weight: 2 },
      { name: 'item.question', weight: 2 },
      { name: 'item.answer', weight: 1 },
      { name: 'item.script', weight: 2 },
      { name: 'item.scene', weight: 1.5 },
      { name: 'item.quote', weight: 2 },
      { name: 'item.pain', weight: 1.5 },
      { name: 'item.risk', weight: 1 },
      { name: 'customerName', weight: 2 },
    ],
    threshold: 0.4,
    includeScore: true,
    shouldSort: true,
  });

  return fuseInstance;
}

export function search(query: string): SearchResultItem[] {
  if (!fuseInstance) {
    buildSearchIndex();
  }
  if (!fuseInstance || !query.trim()) return [];

  const results = fuseInstance.search(query.trim());
  return results.slice(0, 50).map(r => ({
    ...r.item,
    score: r.score || 0,
  }));
}

export function getSearchIndex() {
  if (!fuseInstance) {
    buildSearchIndex();
  }
  return fuseInstance;
}
