import { forwardRef, useImperativeHandle, useRef, useState } from 'react';
import { Plus, X } from 'lucide-react';
import { Pencil } from 'lucide-react';
import {
  INFLUENCE_OPTIONS,
  influenceLabel,
  normalizeConcerns,
  normalizeStakeholder,
  normalizeStakeholdersForSave,
  type StakeholderRecord,
} from '@contracts/stakeholders';

// ── Types ───────────────────────────────────────────

interface CustomerProfile {
  name: string;
  industry: string;
  ai_maturity: string;
  core_business: string[];
  key_constraints: string[];
  size: string;
  location: string;
  regions: string;
  current_tools: string[];
  known_projects: string[];
}

interface ProfileEditFormProps {
  profile: CustomerProfile;
  stakeholders: StakeholderRecord[];
  onSave: (profile: CustomerProfile, stakeholders: StakeholderRecord[]) => void;
  onCancel: () => void;
}

// ── Helper: Tag Input ───────────────────────────────

interface TagInputHandle {
  /** 返回“已添加标签 + 尚未回车的输入”，用于保存时兜底提交。 */
  pendingTags: () => string[];
}

const TagInput = forwardRef<TagInputHandle, {
  tags: string[];
  onChange: (tags: string[]) => void;
  placeholder?: string;
}>(function TagInput({ tags, onChange, placeholder }, ref) {
  const [input, setInput] = useState('');

  const addTag = () => {
    const trimmed = input.trim();
    if (!trimmed) return;
    if (!tags.includes(trimmed)) {
      onChange([...tags, trimmed]);
    }
    setInput('');
  };

  const pendingTags = () => {
    const trimmed = input.trim();
    if (!trimmed || tags.includes(trimmed)) return tags;
    return [...tags, trimmed];
  };

  useImperativeHandle(ref, () => ({ pendingTags }));

  const removeTag = (i: number) => onChange(tags.filter((_, idx) => idx !== i));

  return (
    <div className="space-y-1">
      <div className="flex flex-wrap gap-1">
        {tags.map((t, i) => (
          <span key={i} className="inline-flex items-center gap-1 px-2 py-0.5 bg-red-50 text-red-600 text-xs rounded-full">
            {t}
            <button type="button" onClick={() => removeTag(i)} className="hover:text-red-500"><X className="w-3 h-3" /></button>
          </span>
        ))}
      </div>
      <div className="flex gap-1">
        <input
          value={input}
          onChange={e => setInput(e.target.value)}
          onBlur={addTag}
          onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); addTag(); } }}
          placeholder={placeholder || '输入后按回车添加'}
          className="flex-1 px-2 py-1 text-xs rounded border border-[#e4e4e7] focus:outline-none focus:ring-1 focus:ring-[#ed1c24]"
        />
        <button type="button" onClick={addTag} className="px-2 py-1 bg-[#ed1c24] text-white text-xs rounded hover:bg-[#d00018]">
          <Plus className="w-3 h-3" />
        </button>
      </div>
    </div>
  );
});

// ── Helper: Text Field ──────────────────────────────

function Field({
  label,
  value,
  onChange,
  placeholder,
  textarea,
  rows,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  textarea?: boolean;
  rows?: number;
}) {
  const inputClass = "w-full px-2 py-1.5 text-sm rounded border border-[#e4e4e7] focus:outline-none focus:ring-1 focus:ring-[#ed1c24] bg-white";
  return (
    <div className="space-y-1">
      <label className="text-xs font-medium text-[#3f3f46]">{label}</label>
      {textarea ? (
        <textarea value={value} onChange={e => onChange(e.target.value)} placeholder={placeholder} rows={rows || 2} className={inputClass + " resize-vertical"} />
      ) : (
        <input value={value} onChange={e => onChange(e.target.value)} placeholder={placeholder} className={inputClass} />
      )}
    </div>
  );
}

// ── Main Component ──────────────────────────────────

const emptyStakeholder = (): StakeholderRecord => ({
  role: '',
  speaker: '',
  influence: 'medium',
  attitude: '',
  concerns: [],
  evidence_quote: '',
});

export default function ProfileEditForm({ profile, stakeholders, onSave, onCancel }: ProfileEditFormProps) {
  const [p, setP] = useState<CustomerProfile>({
    name: profile.name || '',
    industry: profile.industry || '',
    ai_maturity: profile.ai_maturity || '',
    core_business: normalizeConcerns(profile.core_business),
    key_constraints: normalizeConcerns(profile.key_constraints),
    size: profile.size || '',
    location: profile.location || '',
    regions: profile.regions || '',
    current_tools: normalizeConcerns(profile.current_tools),
    known_projects: normalizeConcerns(profile.known_projects),
  });

  const [stk, setStk] = useState<StakeholderRecord[]>(() =>
    stakeholders.length > 0
      ? stakeholders.map(normalizeStakeholder)
      : [emptyStakeholder()]
  );

  // 保存时兜底取回各关键人“关注点”输入框中尚未回车的文本，避免点击保存时丢标签。
  const concernInputs = useRef<Array<TagInputHandle | null>>([]);

  const updateStk = (i: number, patch: Partial<StakeholderRecord>) => {
    setStk(prev => prev.map((s, idx) => idx === i ? { ...s, ...patch } : s));
  };

  const addStk = () => setStk(prev => [...prev, emptyStakeholder()]);

  const removeStk = (i: number) => setStk(prev => prev.filter((_, idx) => idx !== i));

  const handleSave = () => {
    const withPendingConcerns = stk.map((s, i) => ({
      ...s,
      concerns: concernInputs.current[i]?.pendingTags() ?? s.concerns,
    }));
    onSave(
      {
        ...p,
        core_business: normalizeConcerns(p.core_business),
        key_constraints: normalizeConcerns(p.key_constraints),
        current_tools: normalizeConcerns(p.current_tools),
        known_projects: normalizeConcerns(p.known_projects),
      },
      normalizeStakeholdersForSave(withPendingConcerns),
    );
  };

  return (
    <div className="space-y-6">
      {/* Customer Profile */}
      <div className="space-y-3">
        <h4 className="text-sm font-semibold text-[#18181b] flex items-center gap-1">
          <Pencil className="w-3.5 h-3.5 text-[#ed1c24]" /> 客户画像
        </h4>
        <div className="grid sm:grid-cols-2 gap-3">
          <Field label="客户名称" value={p.name} onChange={v => setP({ ...p, name: v })} placeholder="如：演示制造企业" />
          <Field label="所属行业" value={p.industry} onChange={v => setP({ ...p, industry: v })} placeholder="如：电子元器件" />
          <Field label="AI 成熟度" value={p.ai_maturity} onChange={v => setP({ ...p, ai_maturity: v })} placeholder="初探/试点/规模化/领先" />
          <Field label="企业规模" value={p.size} onChange={v => setP({ ...p, size: v })} placeholder="如：1000人" />
          <Field label="总部地点" value={p.location} onChange={v => setP({ ...p, location: v })} placeholder="如：上海" />
          <Field label="覆盖区域" value={p.regions} onChange={v => setP({ ...p, regions: v })} placeholder="如：华东、华南" />
        </div>
        <div className="space-y-1">
          <label className="text-xs font-medium text-[#3f3f46]">核心业务</label>
          <TagInput tags={p.core_business} onChange={v => setP({ ...p, core_business: v })} placeholder="添加核心业务" />
        </div>
        <div className="space-y-1">
          <label className="text-xs font-medium text-[#3f3f46]">关键约束</label>
          <TagInput tags={p.key_constraints} onChange={v => setP({ ...p, key_constraints: v })} placeholder="添加关键约束" />
        </div>
        <div className="space-y-1">
          <label className="text-xs font-medium text-[#3f3f46]">现有工具</label>
          <TagInput tags={p.current_tools} onChange={v => setP({ ...p, current_tools: v })} placeholder="添加现有工具" />
        </div>
        <div className="space-y-1">
          <label className="text-xs font-medium text-[#3f3f46]">已知项目</label>
          <TagInput tags={p.known_projects} onChange={v => setP({ ...p, known_projects: v })} placeholder="添加已知项目" />
        </div>
      </div>

      {/* Stakeholders */}
      <div className="space-y-3">
        <h4 className="text-sm font-semibold text-[#18181b]">关键人地图</h4>
        {stk.map((s, i) => (
          <div key={i} data-testid="stakeholder-card" className="p-3 rounded-lg border border-[#e4e4e7] bg-[#fafafa] space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-[#71717a]">关键人 #{i + 1}</span>
              {stk.length > 1 && (
                <button type="button" onClick={() => removeStk(i)} className="text-xs text-red-500 hover:text-red-700">
                  <X className="w-3 h-3" />
                </button>
              )}
            </div>
            <div className="grid sm:grid-cols-2 gap-2">
              <Field label="角色" value={s.role} onChange={v => updateStk(i, { role: v })} placeholder="如：CTO" />
              <Field label="说话人标识" value={s.speaker} onChange={v => updateStk(i, { speaker: v })} placeholder="录音中的说话人ID" />
              <div className="space-y-1">
                <label className="text-xs font-medium text-[#3f3f46]">影响力</label>
                <select value={s.influence} onChange={e => updateStk(i, { influence: e.target.value })}
                  className="w-full px-2 py-1.5 text-sm rounded border border-[#e4e4e7] focus:outline-none focus:ring-1 focus:ring-[#ed1c24] bg-white">
                  {INFLUENCE_OPTIONS.map(option => (
                    <option key={option.value} value={option.value}>{option.label}</option>
                  ))}
                  {!INFLUENCE_OPTIONS.some(option => option.value === s.influence) && (
                    <option value={s.influence}>{influenceLabel(s.influence)}</option>
                  )}
                </select>
              </div>
              <Field label="态度" value={s.attitude} onChange={v => updateStk(i, { attitude: v })} placeholder="积极推动/谨慎/观望" />
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium text-[#3f3f46]">关注点</label>
              <TagInput
                ref={node => { concernInputs.current[i] = node; }}
                tags={s.concerns}
                onChange={v => updateStk(i, { concerns: v })}
                placeholder="添加关注点"
              />
            </div>
            <Field label="证据引用" value={s.evidence_quote || ''} onChange={v => updateStk(i, { evidence_quote: v })} placeholder="原话引用" />
          </div>
        ))}
        <button type="button" onClick={addStk} className="inline-flex items-center gap-1 px-3 py-1.5 bg-[#ed1c24] text-white text-xs rounded-lg hover:bg-[#d00018]">
          <Plus className="w-3.5 h-3.5" /> 添加关键人
        </button>
      </div>

      {/* Actions */}
      <div className="flex gap-2 pt-2 border-t border-[#e4e4e7]">
        <button
          type="button"
          onClick={handleSave}
          // 鼠标按下时不要抢走关注点输入框的焦点：否则 blur 先提交标签、
          // 表单瞬间变高会把按钮顶走，导致第一次点击保存落空。
          onMouseDown={event => event.preventDefault()}
          className="px-4 py-2 bg-[#ed1c24] text-white text-xs rounded-lg hover:bg-[#d00018]"
        >
          保存
        </button>
        <button
          type="button"
          onClick={onCancel}
          className="px-4 py-2 border border-[#e4e4e7] text-[#71717a] text-xs rounded-lg hover:bg-[#fafafa]"
        >
          取消
        </button>
      </div>
    </div>
  );
}
