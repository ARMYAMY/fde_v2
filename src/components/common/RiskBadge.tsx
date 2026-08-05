import { cn } from '@/lib/utils';
import { AlertTriangle, AlertCircle, CheckCircle } from 'lucide-react';

interface RiskBadgeProps {
  level?: string;
  className?: string;
  showLabel?: boolean;
}

export default function RiskBadge({ level, className, showLabel = true }: RiskBadgeProps) {
  const normalized = (level || 'low').toLowerCase();

  const config: Record<string, { bg: string; text: string; border: string; icon: typeof AlertTriangle; label: string }> = {
    high: {
      bg: 'bg-red-50',
      text: 'text-red-700',
      border: 'border-red-200',
      icon: AlertTriangle,
      label: '高风险',
    },
    medium: {
      bg: 'bg-orange-50',
      text: 'text-orange-700',
      border: 'border-orange-200',
      icon: AlertCircle,
      label: '中风险',
    },
    low: {
      bg: 'bg-green-50',
      text: 'text-green-700',
      border: 'border-green-200',
      icon: CheckCircle,
      label: '低风险',
    },
  };

  const c = config[normalized] || config.low;
  const Icon = c.icon;

  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium border',
        c.bg,
        c.text,
        c.border,
        className
      )}
    >
      <Icon className="w-3 h-3" />
      {showLabel && c.label}
    </span>
  );
}
