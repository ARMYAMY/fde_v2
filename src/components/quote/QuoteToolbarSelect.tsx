import type { ReactNode } from "react";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

export type QuoteToolbarSelectOption<T extends string> = {
  value: T;
  label: string;
};

/**
 * 报价详情工具条上的胶囊选择器：微型标签＋图标砖＋自绘选项面板。
 * 不用原生 select —— Windows 的系统弹层字体、行高和高亮都脱离页面风格，长选项还会被裁。
 * 面板经 Radix Portal 挂到 body，宽度按最长选项撑开，不会被触发按钮的窄宽度挤压。
 */
export function QuoteToolbarSelect<T extends string>({
  label,
  ariaLabel,
  value,
  options,
  onChange,
  disabled = false,
  icon,
}: {
  label: string;
  ariaLabel: string;
  value: T;
  options: readonly QuoteToolbarSelectOption<T>[];
  onChange: (value: T) => void;
  disabled?: boolean;
  icon: ReactNode;
}) {
  const current = options.find(option => option.value === value) ?? options[0];

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild disabled={disabled}>
        <button
          type="button"
          aria-label={ariaLabel}
          disabled={disabled}
          className="group relative inline-flex h-9 items-center gap-2 rounded-lg border border-zinc-200/90 bg-white pl-1.5 pr-7 text-left shadow-[0_1px_2px_rgba(24,24,27,0.04)] transition-colors hover:border-zinc-300 focus-visible:border-red-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-100/80 data-[state=open]:border-red-200 data-[state=open]:ring-2 data-[state=open]:ring-red-100/80 disabled:cursor-not-allowed disabled:opacity-50"
        >
          <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-zinc-50 text-zinc-500 ring-1 ring-inset ring-zinc-200/70 transition-colors group-hover:text-zinc-700 group-data-[state=open]:bg-red-50 group-data-[state=open]:text-red-600 group-data-[state=open]:ring-red-100">
            {icon}
          </span>
          <span className="flex flex-col justify-center">
            <span className="text-[9px] font-medium uppercase leading-none tracking-[0.14em] text-zinc-400">{label}</span>
            <span className="mt-[3px] text-[11px] font-semibold leading-[14px] text-zinc-800">{current?.label}</span>
          </span>
          <svg
            aria-hidden
            viewBox="0 0 12 12"
            className="pointer-events-none absolute right-2 top-1/2 h-3 w-3 -translate-y-1/2 text-zinc-400 transition-transform duration-200 group-hover:text-zinc-500 group-data-[state=open]:rotate-180"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="m3 4.5 3 3 3-3" />
          </svg>
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        className="max-w-[calc(100vw-24px)] min-w-[var(--radix-dropdown-menu-trigger-width)]"
      >
        <DropdownMenuRadioGroup value={value} onValueChange={next => onChange(next as T)}>
          {options.map(option => (
            <DropdownMenuRadioItem key={option.value} value={option.value}>
              {option.label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
