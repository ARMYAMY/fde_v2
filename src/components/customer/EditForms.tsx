import { useState } from 'react';
import { FormField, FormInput, FormTextarea, FormSelect, FormActions } from '@/components/common/EditableList';
import { normalizeRiskLevel } from '@/lib/riskLevel';
import type { PocScenario, PainPoint, AiOpportunity, TalkTrack, FaqItem, RiskItem } from '@/types/customer';

// ── POC Scenario Form ───────────────────────────────────

export function PocEditForm({ item, onSave, onCancel }: { item: PocScenario | null; onSave: (item: PocScenario) => void; onCancel: () => void }) {
  const [form, setForm] = useState<PocScenario>(item || { name: '', goal: '', success_criteria: [], steps: [], key_points: [], likely_questions: [] });
  const linesToArr = (s: string) => s.split('\n').filter(Boolean);
  return (
    <div className="space-y-3">
      <FormField label="场景名称" required><FormInput value={form.name} onChange={v => setForm({ ...form, name: v })} placeholder="POC场景名称" /></FormField>
      <FormField label="目标"><FormTextarea value={form.goal || ''} onChange={v => setForm({ ...form, goal: v })} placeholder="POC目标" /></FormField>
      <FormField label="成功标准（每行一个）"><FormTextarea value={(form.success_criteria || []).join('\n')} onChange={v => setForm({ ...form, success_criteria: linesToArr(v) })} placeholder="每行一个成功标准" rows={2} /></FormField>
      <FormField label="执行步骤（每行一个）"><FormTextarea value={(form.steps || []).join('\n')} onChange={v => setForm({ ...form, steps: linesToArr(v) })} placeholder="每行一个步骤" rows={2} /></FormField>
      <FormField label="关键讲解点（每行一个）"><FormTextarea value={(form.key_points || []).join('\n')} onChange={v => setForm({ ...form, key_points: linesToArr(v) })} placeholder="每行一个关键讲解点" rows={2} /></FormField>
      <FormField label="可能被问到的问题（每行一个）"><FormTextarea value={(form.likely_questions || []).join('\n')} onChange={v => setForm({ ...form, likely_questions: linesToArr(v) })} placeholder="每行一个问题" rows={2} /></FormField>
      <FormActions onSave={() => onSave(form)} onCancel={onCancel} />
    </div>
  );
}

// ── Pain Point Form ─────────────────────────────────────

export function PainEditForm({ item, onSave, onCancel }: { item: PainPoint | null; onSave: (item: PainPoint) => void; onCancel: () => void }) {
  const [form, setForm] = useState<PainPoint>(item || { pain: '', impact: '', urgency: 'medium' });
  return (
    <div className="space-y-3">
      <FormField label="痛点描述" required><FormInput value={form.pain} onChange={v => setForm({ ...form, pain: v })} placeholder="痛点描述" /></FormField>
      <FormField label="影响"><FormInput value={form.impact || ''} onChange={v => setForm({ ...form, impact: v })} placeholder="业务影响" /></FormField>
      <FormField label="紧急程度">
        <FormSelect value={form.urgency || 'medium'} onChange={v => setForm({ ...form, urgency: v as PainPoint['urgency'] })} options={[
          { value: 'high', label: '高' }, { value: 'medium', label: '中' }, { value: 'low', label: '低' },
        ]} />
      </FormField>
      <FormActions onSave={() => onSave(form)} onCancel={onCancel} />
    </div>
  );
}

// ── AI Opportunity Form ─────────────────────────────────

export function OppEditForm({ item, onSave, onCancel }: { item: AiOpportunity | null; onSave: (item: AiOpportunity) => void; onCancel: () => void }) {
  const [form, setForm] = useState<AiOpportunity>(item || { scenario: '', type: 'explicit', priority: 'P1', value: '', difficulty: '', risk: '' });
  return (
    <div className="space-y-3">
      <FormField label="场景名称" required><FormInput value={form.scenario} onChange={v => setForm({ ...form, scenario: v })} placeholder="AI场景名称" /></FormField>
      <div className="grid grid-cols-2 gap-3">
        <FormField label="优先级">
          <FormSelect value={form.priority || 'P1'} onChange={v => setForm({ ...form, priority: v as AiOpportunity['priority'] })} options={[
            { value: 'P0', label: 'P0' }, { value: 'P1', label: 'P1' }, { value: 'P2', label: 'P2' },
          ]} />
        </FormField>
        <FormField label="类型">
          <FormSelect value={form.type || 'explicit'} onChange={v => setForm({ ...form, type: v as AiOpportunity['type'] })} options={[
            { value: 'explicit', label: '明确需求' }, { value: 'potential', label: '潜在需求' },
          ]} />
        </FormField>
      </div>
      <FormField label="业务价值"><FormTextarea value={form.value || ''} onChange={v => setForm({ ...form, value: v })} placeholder="业务价值描述" rows={2} /></FormField>
      <FormField label="落地难度"><FormInput value={form.difficulty || ''} onChange={v => setForm({ ...form, difficulty: v })} placeholder="低/中/高" /></FormField>
      <FormField label="风险"><FormInput value={form.risk || ''} onChange={v => setForm({ ...form, risk: v })} placeholder="风险描述" /></FormField>
      <FormActions onSave={() => onSave(form)} onCancel={onCancel} />
    </div>
  );
}

// ── Talk Track Form ─────────────────────────────────────

export function TalkEditForm({ item, onSave, onCancel }: { item: TalkTrack | null; onSave: (item: TalkTrack) => void; onCancel: () => void }) {
  const [form, setForm] = useState<TalkTrack>(item || { scene: '', script: '', type: 'value_guidance' });
  return (
    <div className="space-y-3">
      <FormField label="适用场景"><FormInput value={form.scene || ''} onChange={v => setForm({ ...form, scene: v })} placeholder="适用场景描述" /></FormField>
      <FormField label="话术内容" required><FormTextarea value={form.script} onChange={v => setForm({ ...form, script: v })} placeholder="推荐话术内容" rows={4} /></FormField>
      <FormField label="话术类型">
        <FormSelect value={form.type || 'value_guidance'} onChange={v => setForm({ ...form, type: v as TalkTrack['type'] })} options={[
          { value: 'value_guidance', label: '价值引导' }, { value: 'tech_explanation', label: '技术解释' },
          { value: 'risk_clarification', label: '风险澄清' }, { value: 'objection_handling', label: '异议处理' },
          { value: 'next_step', label: '推进下一步' },
        ]} />
      </FormField>
      <FormField label="意图"><FormInput value={form.intent || ''} onChange={v => setForm({ ...form, intent: v })} placeholder="话术意图" /></FormField>
      <FormField label="风险提示"><FormInput value={form.risk || ''} onChange={v => setForm({ ...form, risk: v })} placeholder="使用风险" /></FormField>
      <FormActions onSave={() => onSave(form)} onCancel={onCancel} />
    </div>
  );
}

// ── FAQ Form ────────────────────────────────────────────

export function FaqEditForm({ item, onSave, onCancel }: { item: FaqItem | null; onSave: (item: FaqItem) => void; onCancel: () => void }) {
  const [form, setForm] = useState<FaqItem>(() => {
    if (!item) return { question: '', answer: '', risk: 'low' };
    const risk = normalizeRiskLevel(item.risk);
    return { ...item, risk: risk === 'unknown' ? 'low' : risk };
  });
  return (
    <div className="space-y-3">
      <FormField label="问题" required><FormInput value={form.question} onChange={v => setForm({ ...form, question: v })} placeholder="客户问题" /></FormField>
      <FormField label="推荐回答" required><FormTextarea value={form.answer} onChange={v => setForm({ ...form, answer: v })} placeholder="推荐回答内容" rows={3} /></FormField>
      <div className="grid grid-cols-2 gap-3">
        <FormField label="风险等级">
          <FormSelect value={normalizeRiskLevel(form.risk)} onChange={v => setForm({ ...form, risk: v as FaqItem['risk'] })} options={[
            { value: 'low', label: '低风险' }, { value: 'medium', label: '中风险' }, { value: 'high', label: '高风险' },
          ]} />
        </FormField>
        <FormField label="问题类型"><FormInput value={form.type || ''} onChange={v => setForm({ ...form, type: v })} placeholder="如：技术/合规/商务" /></FormField>
      </div>
      <FormField label="需内部确认">
        <label className="flex items-center gap-2 cursor-pointer">
          <input
            type="checkbox"
            checked={form.needs_internal_confirmation || false}
            onChange={e => setForm({ ...form, needs_internal_confirmation: e.target.checked })}
            className="w-4 h-4 rounded border-zinc-300 text-[#ed1c24] focus:ring-[#ed1c24]"
          />
          <span className="text-xs text-[#71717a]">回答前需内部确认</span>
        </label>
      </FormField>
      <FormActions onSave={() => onSave(form)} onCancel={onCancel} />
    </div>
  );
}

// ── Risk Form ───────────────────────────────────────────

export function RiskEditForm({ item, onSave, onCancel }: { item: RiskItem | null; onSave: (item: RiskItem) => void; onCancel: () => void }) {
  const [form, setForm] = useState<RiskItem>(item || { risk: '', level: 'medium', category: 'general' });
  return (
    <div className="space-y-3">
      <FormField label="风险描述" required><FormTextarea value={form.risk} onChange={v => setForm({ ...form, risk: v })} placeholder="风险描述" rows={2} /></FormField>
      <div className="grid grid-cols-2 gap-3">
        <FormField label="风险等级">
          <FormSelect value={form.level || 'medium'} onChange={v => setForm({ ...form, level: v as RiskItem['level'] })} options={[
            { value: 'high', label: '高风险' }, { value: 'medium', label: '中风险' }, { value: 'low', label: '低风险' },
          ]} />
        </FormField>
        <FormField label="类别">
          <FormSelect value={form.category || 'general'} onChange={v => setForm({ ...form, category: v })} options={[
            { value: 'general', label: '通用' }, { value: '技术', label: '技术' }, { value: '法务', label: '法务' },
            { value: '合规', label: '合规' }, { value: '商务', label: '商务' }, { value: '产品', label: '产品' },
          ]} />
        </FormField>
      </div>
      <FormField label="缓解措施"><FormInput value={form.mitigation || ''} onChange={v => setForm({ ...form, mitigation: v })} placeholder="缓解措施" /></FormField>
      <FormActions onSave={() => onSave(form)} onCancel={onCancel} />
    </div>
  );
}
