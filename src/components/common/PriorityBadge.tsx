import { cn } from '@/lib/utils';

interface PriorityBadgeProps {
  priority?: string;
  className?: string;
}

export default function PriorityBadge({ priority, className }: PriorityBadgeProps) {
  const p = (priority || 'P1').toUpperCase();

  const config: Record<string, { bg: string; text: string }> = {
    P0: { bg: 'bg-red-100', text: 'text-red-700' },
    P1: { bg: 'bg-blue-100', text: 'text-blue-700' },
    P2: { bg: 'bg-gray-100', text: 'text-gray-600' },
  };

  const c = config[p] || config.P1;

  return (
    <span
      className={cn(
        'inline-flex items-center justify-center px-2 py-0.5 rounded text-xs font-bold',
        c.bg,
        c.text,
        className
      )}
    >
      {p}
    </span>
  );
}
