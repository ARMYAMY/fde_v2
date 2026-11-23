import {
  Users,
  Briefcase,
  AlertTriangle,
  MessageSquareQuote,
} from 'lucide-react';

interface OverviewStatsProps {
  customerCount: number;
  projectCount: number;
  highRiskCount: number;
  newTalkTrackCount: number;
}

export function OverviewStats({
  customerCount,
  projectCount,
  highRiskCount,
  newTalkTrackCount,
}: OverviewStatsProps) {
  const stats = [
    {
      label: '本周客户',
      value: customerCount,
      icon: Users,
      color: '#ed1c24',
      bg: '#eff6ff',
    },
    {
      label: '推进项目',
      value: projectCount,
      icon: Briefcase,
      color: '#6366f1',
      bg: '#eef2ff',
    },
    {
      label: '高风险项',
      value: highRiskCount,
      icon: AlertTriangle,
      color: '#ef4444',
      bg: '#fef2f2',
    },
    {
      label: '新增话术',
      value: newTalkTrackCount,
      icon: MessageSquareQuote,
      color: '#10b981',
      bg: '#ecfdf5',
    },
  ];

  return (
    <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
      {stats.map((s) => (
        <div
          key={s.label}
          className="bg-white rounded-xl border border-[#e4e4e7] p-4 flex items-center gap-3"
        >
          <div
            className="w-11 h-11 rounded-lg flex items-center justify-center flex-shrink-0"
            style={{ backgroundColor: s.bg }}
          >
            <s.icon className="w-5 h-5" style={{ color: s.color }} />
          </div>
          <div className="min-w-0">
            <div className="text-2xl font-bold text-[#18181b] leading-tight">
              {s.value}
            </div>
            <div className="text-xs text-[#71717a] truncate">{s.label}</div>
          </div>
        </div>
      ))}
    </div>
  );
}
