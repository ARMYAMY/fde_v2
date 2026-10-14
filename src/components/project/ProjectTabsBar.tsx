import type { ComponentType } from "react";
import { TabsList, TabsTrigger } from "@/components/ui/tabs";

export type ProjectTabItem = {
  value: string;
  label: string;
  icon?: ComponentType<{ className?: string }>;
  planned?: boolean;
  accent?: "red" | "violet";
};

export function ProjectTabsBar({ items }: { items: ProjectTabItem[] }) {
  return (
    <div className="w-full overflow-x-auto pb-1">
      <TabsList className="h-auto w-max min-w-full flex-nowrap justify-start gap-1 rounded-xl border border-slate-200 bg-white p-1.5 shadow-sm">
        {items.map(item => (
          <TabsTrigger
            key={item.value}
            value={item.value}
            className={
              item.accent === "violet"
                ? "gap-1.5 whitespace-nowrap px-4 data-[state=active]:bg-violet-50 data-[state=active]:text-violet-700"
                : "gap-1.5 whitespace-nowrap px-4 data-[state=active]:bg-red-50 data-[state=active]:text-red-600"
            }
          >
            {item.icon && <item.icon className="h-4 w-4" />}
            {item.label}
            {item.planned && (
              <span className="rounded-full bg-red-100 px-1.5 py-0.5 text-[9px] font-semibold text-red-600">
                新增规划
              </span>
            )}
          </TabsTrigger>
        ))}
      </TabsList>
    </div>
  );
}
