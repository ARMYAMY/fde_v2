import { useState } from 'react';
import { Plus, X, Pencil } from 'lucide-react';

// ── Types ───────────────────────────────────────────

interface CommunicationStrategy {
  core_message: string;
  main_line: string;
  key_points: string[];
  avoid_topics: string[];
  recommended_approach: string;
  best_message: string;
}

interface VisitPlaybook {
  opening_script: string;
  pre_meeting: Record<string, string[]>;
  post_meeting: Record<string, unknown>;
}

interface TrainingPath {
  quick_start: string[];
  learning_goals: string[];
  deep_dive: string[];
  recommended_order: string[];
  practice_scenarios: string[];
}

interface GlossaryEntry {
  term: string;
  definition: string;
}

interface MethodologyEditFormProps {
  commStrategy: CommunicationStrategy;
  visitPlaybook: VisitPlaybook;
  trainingPath: TrainingPath;
  glossary: GlossaryEntry[];
  onSave: (data: {
    communication_strategy: CommunicationStrategy;
    visit_playbook: VisitPlaybook;
    training_path: TrainingPath;
    glossary: GlossaryEntry[];
  }) => void;
  onCancel: () => void;
}

// ── Helpers ─────────────────────────────────────────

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
  const inputClass = "w-full px-2 py-1.5 text-sm rounded border border-[#e5e5e0] focus:outline-none focus:ring-1 focus:ring-[#3b82f6] bg-white";
  return (
    <div className="space-y-1">
      <label className="text-xs font-medium text-[#374151]">{label}</label>
      {textarea ? (
        <textarea value={value} onChange={e => onChange(e.target.value)} placeholder={placeholder} rows={rows || 2} className={inputClass + " resize-vertical"} />
      ) : (
        <input value={value} onChange={e => onChange(e.target.value)} placeholder={placeholder} className={inputClass} />
      )}
    </div>
  );
}

function TagInput({
  tags,
  onChange,
  placeholder,
}: {
  tags: string[];
  onChange: (tags: string[]) => void;
  placeholder?: string;
}) {
  const [input, setInput] = useState('');

  const addTag = () => {
    const trimmed = input.trim();
    if (trimmed && !tags.includes(trimmed)) {
      onChange([...tags, trimmed]);
      setInput('');
    }
  };

  const removeTag = (i: number) => onChange(tags.filter((_, idx) => idx !== i));

  return (
    <div className="space-y-1">
      <div className="flex flex-wrap gap-1">
        {tags.map((t, i) => (
          <span key={i} className="inline-flex items-center gap-1 px-2 py-0.5 bg-blue-50 text-blue-600 text-xs rounded-full">
            {t}
            <button onClick={() => removeTag(i)} className="hover:text-red-500"><X className="w-3 h-3" /></button>
          </span>
        ))}
      </div>
      <div className="flex gap-1">
        <input
          value={input}
          onChange={e => setInput(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); addTag(); } }}
          placeholder={placeholder || '输入后按回车添加'}
          className="flex-1 px-2 py-1 text-xs rounded border border-[#e5e5e0] focus:outline-none focus:ring-1 focus:ring-[#3b82f6]"
        />
        <button onClick={addTag} className="px-2 py-1 bg-[#3b82f6] text-white text-xs rounded hover:bg-[#2563eb]">
          <Plus className="w-3 h-3" />
        </button>
      </div>
    </div>
  );
}

// ── Main Component ──────────────────────────────────

export default function MethodologyEditForm({
  commStrategy,
  visitPlaybook,
  trainingPath,
  glossary,
  onSave,
  onCancel,
}: MethodologyEditFormProps) {
  const [cs, setCs] = useState<CommunicationStrategy>({
    core_message: commStrategy.core_message || '',
    main_line: commStrategy.main_line || '',
    key_points: [...(commStrategy.key_points || [])],
    avoid_topics: [...(commStrategy.avoid_topics || [])],
    recommended_approach: commStrategy.recommended_approach || '',
    best_message: commStrategy.best_message || '',
  });

  const [vp, setVp] = useState<VisitPlaybook>({
    opening_script: visitPlaybook.opening_script || '',
    pre_meeting: { ...(visitPlaybook.pre_meeting ?? {}) } as Record<string, string[]>,
    post_meeting: { ...(visitPlaybook.post_meeting ?? {}) } as Record<string, unknown>,
  });

  const [tp, setTp] = useState<TrainingPath>({
    quick_start: [...(trainingPath.quick_start || [])],
    learning_goals: [...(trainingPath.learning_goals || [])],
    deep_dive: [...(trainingPath.deep_dive || [])],
    recommended_order: [...(trainingPath.recommended_order || [])],
    practice_scenarios: [...(trainingPath.practice_scenarios || [])],
  });

  const [gl, setGl] = useState<GlossaryEntry[]>(
    glossary.length > 0 ? glossary.map(g => ({ ...g })) : [{ term: '', definition: '' }]
  );

  const preMeetingLabels: Record<string, string> = {
    background_to_read: '阅读背景',
    cases_to_prepare: '准备案例',
    demos_to_prepare: '准备Demo',
    questions_to_confirm: '确认问题',
    materials_to_bring: '携带材料',
  };

  const updateGl = (i: number, patch: Partial<GlossaryEntry>) => {
    setGl(prev => prev.map((g, idx) => idx === i ? { ...g, ...patch } : g));
  };

  return (
    <div className="space-y-6">
      {/* Communication Strategy */}
      <div className="space-y-3">
        <h4 className="text-sm font-semibold text-[#1a2332] flex items-center gap-1">
          <Pencil className="w-3.5 h-3.5 text-[#3b82f6]" /> 沟通策略
        </h4>
        <Field label="核心信息" value={cs.core_message} onChange={v => setCs({ ...cs, core_message: v })} placeholder="核心传达信息" />
        <Field label="主推主线" value={cs.main_line} onChange={v => setCs({ ...cs, main_line: v })} placeholder="主推话术主线" />
        <div className="space-y-1">
          <label className="text-xs font-medium text-[#374151]">关键要点</label>
          <TagInput tags={cs.key_points} onChange={v => setCs({ ...cs, key_points: v })} placeholder="添加关键要点" />
        </div>
        <div className="space-y-1">
          <label className="text-xs font-medium text-red-400">避免话题</label>
          <TagInput tags={cs.avoid_topics} onChange={v => setCs({ ...cs, avoid_topics: v })} placeholder="添加避免话题" />
        </div>
        <Field label="最佳实践" value={cs.recommended_approach} onChange={v => setCs({ ...cs, recommended_approach: v })} placeholder="推荐方法" />
        <Field label="最佳话术" value={cs.best_message} onChange={v => setCs({ ...cs, best_message: v })} placeholder="最佳话术" />
      </div>

      {/* Visit Playbook */}
      <div className="space-y-3">
        <h4 className="text-sm font-semibold text-[#1a2332]">拜访指南</h4>
        <Field label="开场话术" value={vp.opening_script} onChange={v => setVp({ ...vp, opening_script: v })} placeholder="开场话术" textarea rows={3} />

        {/* Pre-meeting */}
        <div className="space-y-2">
          <label className="text-xs font-medium text-[#374151]">会前准备</label>
          {Object.entries(preMeetingLabels).map(([key, label]) => (
            <div key={key} className="ml-2">
              <TagInput
                tags={asStrArr(vp.pre_meeting?.[key])}
                onChange={v => setVp({ ...vp, pre_meeting: { ...vp.pre_meeting, [key]: v } })}
                placeholder={label}
              />
            </div>
          ))}
        </div>

        {/* Post-meeting */}
        <div className="space-y-2">
          <label className="text-xs font-medium text-[#374151]">会后跟进</label>
          <div className="grid sm:grid-cols-2 gap-2 ml-2">
            <Field label="24小时内行动" value={(vp.post_meeting?.action_24h as string[] || []).join('\n')} onChange={v => setVp({ ...vp, post_meeting: { ...vp.post_meeting, action_24h: v.split('\n').filter(Boolean) } })} placeholder="每行一个行动" textarea />
            <Field label="3天内行动" value={(vp.post_meeting?.action_3d as string[] || []).join('\n')} onChange={v => setVp({ ...vp, post_meeting: { ...vp.post_meeting, action_3d: v.split('\n').filter(Boolean) } })} placeholder="每行一个行动" textarea />
            <Field label="下次会议目标" value={String(vp.post_meeting?.next_meeting_goal || '')} onChange={v => setVp({ ...vp, post_meeting: { ...vp.post_meeting, next_meeting_goal: v } })} placeholder="下次会议目标" />
            <Field label="需客户配合" value={(vp.post_meeting?.needs_customer as string[] || []).join('\n')} onChange={v => setVp({ ...vp, post_meeting: { ...vp.post_meeting, needs_customer: v.split('\n').filter(Boolean) } })} placeholder="每行一个" textarea />
            <Field label="需内部准备" value={(vp.post_meeting?.needs_internal as string[] || []).join('\n')} onChange={v => setVp({ ...vp, post_meeting: { ...vp.post_meeting, needs_internal: v.split('\n').filter(Boolean) } })} placeholder="每行一个" textarea />
          </div>
        </div>
      </div>

      {/* Training Path */}
      <div className="space-y-3">
        <h4 className="text-sm font-semibold text-[#1a2332]">学习路径</h4>
        <div className="space-y-1">
          <label className="text-xs font-medium text-[#374151]">快速入门</label>
          <TagInput tags={tp.quick_start} onChange={v => setTp({ ...tp, quick_start: v })} placeholder="添加快速入门主题" />
        </div>
        <div className="space-y-1">
          <label className="text-xs font-medium text-[#374151]">学习目标</label>
          <TagInput tags={tp.learning_goals} onChange={v => setTp({ ...tp, learning_goals: v })} placeholder="添加学习目标" />
        </div>
        <div className="space-y-1">
          <label className="text-xs font-medium text-[#374151]">深入学习</label>
          <TagInput tags={tp.deep_dive} onChange={v => setTp({ ...tp, deep_dive: v })} placeholder="添加深入学习主题" />
        </div>
        <div className="space-y-1">
          <label className="text-xs font-medium text-[#374151]">推荐学习顺序</label>
          <TagInput tags={tp.recommended_order} onChange={v => setTp({ ...tp, recommended_order: v })} placeholder="按顺序添加" />
        </div>
        <div className="space-y-1">
          <label className="text-xs font-medium text-[#374151]">练习场景</label>
          <TagInput tags={tp.practice_scenarios} onChange={v => setTp({ ...tp, practice_scenarios: v })} placeholder="添加练习场景" />
        </div>
      </div>

      {/* Glossary */}
      <div className="space-y-3">
        <h4 className="text-sm font-semibold text-[#1a2332]">术语表</h4>
        {gl.map((g, i) => (
          <div key={i} className="flex gap-2 items-start">
            <div className="flex-1 grid sm:grid-cols-2 gap-2">
              <Field label="术语" value={g.term} onChange={v => updateGl(i, { term: v })} placeholder="术语" />
              <Field label="定义" value={g.definition} onChange={v => updateGl(i, { definition: v })} placeholder="定义说明" />
            </div>
            {gl.length > 1 && (
              <button onClick={() => setGl(prev => prev.filter((_, idx) => idx !== i))} className="mt-5 text-red-500 hover:text-red-700">
                <X className="w-4 h-4" />
              </button>
            )}
          </div>
        ))}
        <button onClick={() => setGl(prev => [...prev, { term: '', definition: '' }])}
          className="inline-flex items-center gap-1 px-3 py-1.5 bg-[#3b82f6] text-white text-xs rounded-lg hover:bg-[#2563eb]">
          <Plus className="w-3.5 h-3.5" /> 添加术语
        </button>
      </div>

      {/* Actions */}
      <div className="flex gap-2 pt-2 border-t border-[#e5e5e0]">
        <button
          onClick={() => onSave({ communication_strategy: cs, visit_playbook: vp, training_path: tp, glossary: gl.filter(g => g.term.trim()) })}
          className="px-4 py-2 bg-[#3b82f6] text-white text-xs rounded-lg hover:bg-[#2563eb]"
        >
          保存
        </button>
        <button
          onClick={onCancel}
          className="px-4 py-2 border border-[#e5e5e0] text-[#6b7280] text-xs rounded-lg hover:bg-[#f5f5f0]"
        >
          取消
        </button>
      </div>
    </div>
  );
}

// ── Helper ──────────────────────────────────────────

function asStrArr(v: unknown): string[] {
  if (Array.isArray(v)) return v.filter((i): i is string => typeof i === 'string');
  return [];
}
