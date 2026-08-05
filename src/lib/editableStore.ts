// Editable customer data store - supports CRUD operations persisted to localStorage
import type {
  PainPoint,
  AiOpportunity,
  TalkTrack,
  FaqItem,
  RiskItem,
  PocScenario,
  CommunicationStrategy,
  Evidence,
  CustomerProfile,
  Stakeholder,
} from '@/types/customer';

const EDITABLE_PREFIX = 'ai_fde_editable_';

export interface CustomerEditableData {
  customer_summary: string;
  one_minute_brief: string;
  customer_profile: CustomerProfile;
  stakeholders: Stakeholder[];
  business_pain_points: PainPoint[];
  ai_opportunities: AiOpportunity[];
  priority_poc_scenarios: PocScenario[];
  communication_strategy: CommunicationStrategy;
  visit_playbook: Record<string, unknown>;
  talk_tracks: TalkTrack[];
  faq: FaqItem[];
  training_path: Record<string, unknown>;
  glossary: Array<Record<string, unknown>>;
  risks: RiskItem[];
  open_questions: string[];
  evidence_map: Evidence[];
}

function getStorageKey(customerId: string): string {
  return `${EDITABLE_PREFIX}${customerId}`;
}

export function loadEditableData(customerId: string): CustomerEditableData | null {
  try {
    const raw = localStorage.getItem(getStorageKey(customerId));
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function saveEditableData(customerId: string, data: CustomerEditableData): void {
  localStorage.setItem(getStorageKey(customerId), JSON.stringify(data));
}

export function initEditableData(customerId: string, defaultData: CustomerEditableData): CustomerEditableData {
  const existing = loadEditableData(customerId);
  if (existing) {
    return { ...defaultData, ...existing };
  }
  saveEditableData(customerId, defaultData);
  return defaultData;
}

// ── Generic CRUD helpers ─────────────────────────────────

export function addItem<K extends keyof CustomerEditableData>(
  customerId: string,
  field: K,
  item: CustomerEditableData[K] extends Array<infer E> ? E : never
): void {
  const data = loadEditableData(customerId);
  if (!data) return;
  const arr = (data[field] as unknown[]) || [];
  arr.push(item as unknown);
  (data[field] as unknown[]) = arr;
  saveEditableData(customerId, data);
}

export function updateItem<K extends keyof CustomerEditableData>(
  customerId: string,
  field: K,
  index: number,
  item: CustomerEditableData[K] extends Array<infer E> ? E : never
): void {
  const data = loadEditableData(customerId);
  if (!data) return;
  const arr = (data[field] as unknown[]) || [];
  if (index >= 0 && index < arr.length) {
    arr[index] = item as unknown;
    (data[field] as unknown[]) = arr;
    saveEditableData(customerId, data);
  }
}

export function deleteItem(
  customerId: string,
  field: keyof CustomerEditableData,
  index: number
): void {
  const data = loadEditableData(customerId);
  if (!data) return;
  const arr = (data[field] as unknown[]) || [];
  if (index >= 0 && index < arr.length) {
    arr.splice(index, 1);
    (data[field] as unknown[]) = arr;
    saveEditableData(customerId, data);
  }
}

export function resetToDefaults(customerId: string, defaultData: CustomerEditableData): void {
  saveEditableData(customerId, defaultData);
}
