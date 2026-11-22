import { cn } from '@/lib/utils';
import type { ReactNode } from 'react';

interface SectionCardProps {
  title: string;
  children: ReactNode;
  className?: string;
  action?: ReactNode;
}

export default function SectionCard({ title, children, className, action }: SectionCardProps) {
  return (
    <div className={cn('bg-white rounded-xl border border-[#e4e4e7] shadow-sm', className)}>
      <div className="flex items-center justify-between px-5 py-4 border-b border-[#f4f4f5]">
        <h3 className="text-sm font-semibold text-[#18181b]">{title}</h3>
        {action}
      </div>
      <div className="p-5">{children}</div>
    </div>
  );
}
