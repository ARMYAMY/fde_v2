import { useState, type ReactNode } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';

export interface ReportGroupProps {
  /** 序号，如 "一" "二" */
  index: string;
  /** 分组标题 */
  title: string;
  /** 图标 */
  icon?: ReactNode;
  /** 强调色 hex，用于序号圆标、色条、徽章 */
  accentColor: string;
  /** 子元素 */
  children: ReactNode;
  /** 右侧附加信息（如条目数） */
  badge?: ReactNode;
  /** 是否默认展开 */
  defaultExpanded?: boolean;
}

export function ReportGroup({
  index,
  title,
  icon,
  accentColor,
  children,
  badge,
  defaultExpanded = true,
}: ReportGroupProps) {
  const [expanded, setExpanded] = useState(defaultExpanded);

  return (
    <div className="report-group rounded-xl border border-[#e4e4e7] overflow-hidden print:overflow-visible bg-white shadow-sm">
      {/* Header bar — tinted band */}
      <button
        onClick={() => setExpanded(!expanded)}
        className="report-group-header w-full flex items-center gap-3 px-5 py-4 transition-colors hover:brightness-[0.98]"
        style={{ backgroundColor: `${accentColor}0f` }}
      >
        {/* Index circle */}
        <div
          className="w-8 h-8 rounded-lg flex items-center justify-center text-sm font-bold flex-shrink-0"
          style={{
            backgroundColor: accentColor,
            color: '#ffffff',
          }}
        >
          {index}
        </div>
        {icon && <span className="flex-shrink-0">{icon}</span>}
        <span className="text-base font-bold text-[#18181b]">{title}</span>
        {badge && (
          <span
            className="ml-2 text-xs px-2 py-0.5 rounded-full font-medium"
            style={{ backgroundColor: `${accentColor}1f`, color: accentColor }}
          >
            {badge}
          </span>
        )}
        <div className="ml-auto no-print">
          {expanded ? (
            <ChevronDown className="w-4 h-4 text-[#a1a1aa]" />
          ) : (
            <ChevronRight className="w-4 h-4 text-[#a1a1aa]" />
          )}
        </div>
      </button>

      {/* Content — 始终渲染，折叠时隐藏；打印时强制显示，不依赖用户展开状态 */}
      <div className={expanded ? 'px-5 pb-5 pt-4 space-y-5' : 'hidden print:block px-5 pb-5 pt-4 space-y-5'}>
        {children}
      </div>
    </div>
  );
}
