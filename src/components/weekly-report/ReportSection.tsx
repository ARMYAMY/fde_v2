import { useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  RefreshCw,
  Plus,
  X,
  Loader2,
  GripVertical,
  AlertTriangle,
  CheckCircle2,
} from 'lucide-react';

interface StringListSectionProps {
  title: string;
  icon?: React.ReactNode;
  items: string[];
  isEditing: boolean;
  onItemsChange?: (items: string[]) => void;
  onRegenerate?: () => void;
  regenerating?: boolean;
  /** 小节主题色（跟随所在分组） */
  accentColor?: string;
}

export function StringListSection({
  title,
  items,
  isEditing,
  onItemsChange,
  onRegenerate,
  regenerating,
  accentColor = '#ed1c24',
}: StringListSectionProps) {
  const [collapsed, setCollapsed] = useState(false);

  const updateItem = (idx: number, value: string) => {
    const next = [...items];
    next[idx] = value;
    onItemsChange?.(next);
  };

  const addItem = () => {
    onItemsChange?.([...items, '']);
  };

  const removeItem = (idx: number) => {
    onItemsChange?.(items.filter((_, i) => i !== idx));
  };

  return (
    <div>
      {/* Flat sub-section header */}
      <div className="flex items-center gap-2 pb-2 mb-3 border-b border-[#f4f4f5]">
        <div
          className="w-1.5 h-4 rounded-full flex-shrink-0"
          style={{ backgroundColor: accentColor }}
        />
        <span className="text-sm font-semibold text-[#18181b]">{title}</span>
        <span className="text-xs text-[#a1a1aa]">{items.length} 条</span>
        <div className="ml-auto flex items-center gap-1 no-print">
          {onRegenerate && !isEditing && (
            <button
              onClick={onRegenerate}
              disabled={regenerating}
              className="p-1 rounded hover:bg-[#fafafa] text-[#71717a] hover:text-[#ed1c24] transition-colors disabled:opacity-50"
              title="AI 重新生成此部分"
            >
              {regenerating ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <RefreshCw className="w-3.5 h-3.5" />
              )}
            </button>
          )}
          <button
            onClick={() => setCollapsed(!collapsed)}
            className="p-1 rounded hover:bg-[#fafafa] text-[#a1a1aa] transition-colors"
          >
            {collapsed ? (
              <ChevronRight className="w-3.5 h-3.5" />
            ) : (
              <ChevronDown className="w-3.5 h-3.5" />
            )}
          </button>
        </div>
      </div>

      {/* 折叠时仍渲染内容，打印时强制显示 */}
      <div className={collapsed ? 'hidden print:block space-y-2.5' : 'space-y-2.5'}>
          {items.length === 0 && !isEditing && (
            <p className="text-sm text-[#a1a1aa] border border-dashed border-[#e4e4e7] rounded-lg py-3 text-center">
              暂无内容
            </p>
          )}
          {items.map((item, idx) => (
            <div key={idx} className="flex items-start gap-2.5 group">
              {isEditing && (
                <GripVertical className="w-4 h-4 text-[#d4d4d8] mt-2 cursor-grab flex-shrink-0" />
              )}
              <span
                className="mt-[9px] w-1.5 h-1.5 rounded-full flex-shrink-0"
                style={{ backgroundColor: accentColor }}
              />
              {isEditing ? (
                <>
                  <textarea
                    value={item}
                    onChange={(e) => updateItem(idx, e.target.value)}
                    className="flex-1 px-3 py-2 text-sm text-[#3f3f46] bg-[#fafafa] rounded-lg border border-[#e4e4e7] focus:outline-none focus:ring-2 focus:ring-[#ed1c24] resize-none"
                    rows={2}
                  />
                  <button
                    onClick={() => removeItem(idx)}
                    className="p-1 rounded hover:bg-red-50 text-[#a1a1aa] hover:text-red-500 transition-colors"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </>
              ) : (
                <p className="flex-1 text-sm text-[#3f3f46] leading-7">
                  {item}
                </p>
              )}
            </div>
          ))}
          {isEditing && (
            <button
              onClick={addItem}
              className="flex items-center gap-1.5 px-3 py-1.5 text-xs text-[#ed1c24] hover:bg-red-50 rounded-lg transition-colors"
            >
              <Plus className="w-3.5 h-3.5" />
              添加条目
            </button>
          )}
        </div>
    </div>
  );
}

interface ProjectDetail {
  customerName: string;
  currentPhase: string;
  progress: string;
  milestones: string;
  blockers: string;
  resolution: string;
}

interface ProjectDetailSectionProps {
  projects: ProjectDetail[];
  isEditing: boolean;
  onProjectsChange?: (projects: ProjectDetail[]) => void;
  onRegenerate?: () => void;
  regenerating?: boolean;
}

/** 中性/无卡点表述不渲染为提示块 */
const NEUTRAL_BLOCKER = /^\s*(本周无卡点|暂无卡点|无卡点|无阻碍|没有卡点|暂无|无)\s*$/;
/** 中性/无解决进展表述不渲染为提示块 */
const NEUTRAL_RESOLUTION = /^\s*(暂无|无|本周无进展|暂无进展|待定)\s*$/;

export function ProjectDetailSection({
  projects,
  isEditing,
  onProjectsChange,
  onRegenerate,
  regenerating,
}: ProjectDetailSectionProps) {
  const [collapsed, setCollapsed] = useState(false);

  const updateProject = (idx: number, field: string, value: string) => {
    const next = [...projects];
    next[idx] = { ...next[idx], [field]: value };
    onProjectsChange?.(next);
  };

  const addProject = () => {
    onProjectsChange?.([
      ...projects,
      {
        customerName: '',
        currentPhase: '',
        progress: '',
        milestones: '',
        blockers: '',
        resolution: '',
      },
    ]);
  };

  const removeProject = (idx: number) => {
    onProjectsChange?.(projects.filter((_, i) => i !== idx));
  };

  return (
    <div>
      {/* Flat sub-section header */}
      <div className="flex items-center gap-2 pb-2 mb-3 border-b border-[#f4f4f5]">
        <div className="w-1.5 h-4 rounded-full flex-shrink-0 bg-[#6366f1]" />
        <span className="text-sm font-semibold text-[#18181b]">
          项目进度明细
        </span>
        <span className="text-xs text-[#a1a1aa]">{projects.length} 个项目</span>
        <div className="ml-auto flex items-center gap-1 no-print">
          {onRegenerate && !isEditing && (
            <button
              onClick={onRegenerate}
              disabled={regenerating}
              className="p-1 rounded hover:bg-[#fafafa] text-[#71717a] hover:text-[#ed1c24] transition-colors disabled:opacity-50"
              title="AI 重新生成此部分"
            >
              {regenerating ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <RefreshCw className="w-3.5 h-3.5" />
              )}
            </button>
          )}
          <button
            onClick={() => setCollapsed(!collapsed)}
            className="p-1 rounded hover:bg-[#fafafa] text-[#a1a1aa] transition-colors"
          >
            {collapsed ? (
              <ChevronRight className="w-3.5 h-3.5" />
            ) : (
              <ChevronDown className="w-3.5 h-3.5" />
            )}
          </button>
        </div>
      </div>

      {/* 折叠时仍渲染内容，打印时强制显示 */}
      <div className={collapsed ? 'hidden print:block space-y-4' : 'space-y-4'}>
          {projects.length === 0 && !isEditing && (
            <p className="text-sm text-[#a1a1aa] border border-dashed border-[#e4e4e7] rounded-lg py-3 text-center">
              暂无项目明细
            </p>
          )}
          {projects.map((project, idx) => {
            const hasBlocker =
              !!project.blockers && !NEUTRAL_BLOCKER.test(project.blockers);
            const hasResolution =
              !!project.resolution && !NEUTRAL_RESOLUTION.test(project.resolution);
            return (
              <div
                key={idx}
                className="report-project-card relative bg-[#fafaf9] border border-[#e4e4e7] rounded-xl p-4 pl-5 space-y-3"
              >
                {/* Left accent stripe */}
                <div className="absolute left-0 top-0 bottom-0 w-1 rounded-l-xl bg-[#6366f1]" />

                {isEditing ? (
                  <>
                    <div className="flex items-center gap-2">
                      <input
                        value={project.customerName}
                        onChange={(e) =>
                          updateProject(idx, 'customerName', e.target.value)
                        }
                        placeholder="客户名称"
                        className="flex-1 px-3 py-1.5 text-sm font-medium text-[#18181b] bg-white rounded-lg border border-[#e4e4e7] focus:outline-none focus:ring-2 focus:ring-[#ed1c24]"
                      />
                      <button
                        onClick={() => removeProject(idx)}
                        className="p-1 rounded hover:bg-red-50 text-[#a1a1aa] hover:text-red-500 transition-colors"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                    {[
                      { key: 'currentPhase', label: '当前阶段' },
                      { key: 'progress', label: '本周完成情况' },
                      { key: 'milestones', label: '节点进度' },
                      { key: 'blockers', label: '现存卡点' },
                      { key: 'resolution', label: '解决进展' },
                    ].map((field) => (
                      <div key={field.key}>
                        <label className="text-xs text-[#71717a] mb-1 block">
                          {field.label}
                        </label>
                        <textarea
                          value={project[field.key as keyof typeof project]}
                          onChange={(e) =>
                            updateProject(idx, field.key, e.target.value)
                          }
                          className="w-full px-3 py-2 text-sm text-[#3f3f46] bg-white rounded-lg border border-[#e4e4e7] focus:outline-none focus:ring-2 focus:ring-[#ed1c24] resize-none"
                          rows={2}
                        />
                      </div>
                    ))}
                  </>
                ) : (
                  <>
                    {/* Customer name + phase badge */}
                    <div className="flex items-center gap-2 flex-wrap">
                      <h4 className="text-sm font-bold text-[#18181b]">
                        {project.customerName}
                      </h4>
                      {project.currentPhase && (
                        <span className="text-xs px-2 py-0.5 rounded-full bg-[#6366f1]/10 text-[#6366f1] font-medium">
                          {project.currentPhase}
                        </span>
                      )}
                    </div>

                    {/* Progress */}
                    {project.progress && (
                      <p className="text-sm text-[#3f3f46] leading-7">
                        {project.progress}
                      </p>
                    )}

                    {/* Milestones */}
                    {project.milestones && (
                      <div className="flex items-start gap-2 text-xs text-[#71717a]">
                        <span className="flex-shrink-0 px-1.5 py-0.5 rounded bg-white border border-[#e4e4e7]">
                          节点
                        </span>
                        <span className="text-[#3f3f46] leading-5">
                          {project.milestones}
                        </span>
                      </div>
                    )}

                    {/* Blockers / resolution pair */}
                    {(hasBlocker || hasResolution) && (
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        {hasBlocker && (
                          <div className="flex items-start gap-2 bg-red-50 border border-red-100 rounded-lg px-3 py-2.5">
                            <AlertTriangle className="w-3.5 h-3.5 text-red-500 mt-0.5 flex-shrink-0" />
                            <div>
                              <div className="text-xs font-semibold text-red-600 mb-0.5">
                                卡点
                              </div>
                              <p className="text-xs text-red-700 leading-5">
                                {project.blockers}
                              </p>
                            </div>
                          </div>
                        )}
                        {hasResolution && (
                          <div className="flex items-start gap-2 bg-emerald-50 border border-emerald-100 rounded-lg px-3 py-2.5">
                            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500 mt-0.5 flex-shrink-0" />
                            <div>
                              <div className="text-xs font-semibold text-emerald-600 mb-0.5">
                                解决进展
                              </div>
                              <p className="text-xs text-emerald-700 leading-5">
                                {project.resolution}
                              </p>
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                  </>
                )}
              </div>
            );
          })}
          {isEditing && (
            <button
              onClick={addProject}
              className="flex items-center gap-1.5 px-3 py-1.5 text-xs text-[#ed1c24] hover:bg-red-50 rounded-lg transition-colors"
            >
              <Plus className="w-3.5 h-3.5" />
              添加项目
            </button>
          )}
        </div>
    </div>
  );
}
