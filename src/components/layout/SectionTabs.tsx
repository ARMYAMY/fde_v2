import { Link, useNavigate } from "react-router";
import type { ComponentType, KeyboardEvent } from "react";
import { cn } from "@/lib/utils";

export type SectionTab = { key: string; label: string; href: string; icon: ComponentType<{ className?: string }> };

export function SectionTabs({ label, id, items, active }: { label: string; id: string; items: SectionTab[]; active: string }) {
  const navigate = useNavigate();
  function move(event: KeyboardEvent<HTMLAnchorElement>, index: number) {
    const offset = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
    if (!offset && event.key !== "Home" && event.key !== "End") return;
    event.preventDefault();
    const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1 : (index + offset + items.length) % items.length;
    navigate(items[next].href);
    requestAnimationFrame(() => document.getElementById(id + "-" + items[next].key)?.focus());
  }
  return <nav aria-label={label} className="min-w-0 rounded-xl border border-zinc-200/80 bg-white p-1.5 shadow-sm print:hidden">
    <div role="tablist" aria-label={label} className="flex min-w-0 gap-1 overflow-x-auto">
      {items.map((item, index) => <Link key={item.key} id={id + "-" + item.key} role="tab" aria-selected={active === item.key} tabIndex={active === item.key ? 0 : -1}
        to={item.href} onKeyDown={event => move(event, index)}
        className={cn("inline-flex min-w-fit flex-1 items-center justify-center gap-2 rounded-lg px-4 py-3 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500",
          active === item.key ? "bg-red-50 text-red-600" : "text-zinc-500 hover:bg-zinc-50 hover:text-zinc-800")}>
        <item.icon className="h-4 w-4 shrink-0" />{item.label}
      </Link>)}
    </div>
  </nav>;
}
