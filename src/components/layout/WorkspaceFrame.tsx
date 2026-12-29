import { useState, type ComponentType, type ReactNode } from 'react';
import { ChevronRight, ExternalLink, Menu, X } from 'lucide-react';
import { cn } from '@/lib/utils';

export type WorkspaceFrameNavItem = {
  path: string;
  label: string;
  icon: ComponentType<{ className?: string }>;
  badge?: number;
  planned?: boolean;
  externalUrl?: string;
  externalLabel?: string;
};

type WorkspaceFrameProps = {
  navItems: WorkspaceFrameNavItem[];
  activePath: string;
  onNavigate: (path: string) => void;
  children: ReactNode;
  sidebarExtra?: ReactNode;
  sidebarFooter?: ReactNode;
  headerRight?: ReactNode;
  brandSubtitle?: string;
};

export function WorkspaceFrame({
  navItems,
  activePath,
  onNavigate,
  children,
  sidebarExtra,
  sidebarFooter,
  headerRight,
  brandSubtitle = '客户培训作战台',
}: WorkspaceFrameProps) {
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const isActive = (path: string) => activePath === path || (path !== '/' && activePath.startsWith(`${path}/`));

  return (
    <div className="flex min-h-screen bg-[#f5f6fa]">
      {sidebarOpen && <button aria-label="关闭侧边栏" className="fixed inset-0 z-40 bg-black/40 lg:hidden" onClick={() => setSidebarOpen(false)} />}
      <aside className={cn(
        'fixed left-0 top-0 z-50 flex h-screen w-64 flex-col border-r border-zinc-200 bg-white text-zinc-700 transition-transform duration-200 ease-in-out lg:sticky',
        sidebarOpen ? 'translate-x-0' : '-translate-x-full lg:translate-x-0',
      )}>
        <div className="flex items-center justify-between border-b border-zinc-100 px-5 py-4">
          <div className="flex items-center gap-3">
            <img src="/logo.png" alt="神州鲲泰" className="h-8 w-auto object-contain" />
            <div><h1 className="text-sm font-bold tracking-wide text-zinc-800">AI FDE</h1><p className="text-[10px] text-zinc-400">{brandSubtitle}</p></div>
          </div>
          <button aria-label="关闭侧边栏" className="text-zinc-400 hover:text-zinc-600 lg:hidden" onClick={() => setSidebarOpen(false)}><X className="h-5 w-5" /></button>
        </div>
        <nav aria-label="主导航" className="flex-1 space-y-1 overflow-y-auto px-3 py-4">
          {navItems.map(item => {
            const external = Boolean(item.externalUrl);
            const active = !external && isActive(item.path);
            const className = cn(
              'flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left text-sm transition-colors',
              active ? 'bg-[#ed1c24]/10 font-medium text-[#ed1c24]' : 'text-zinc-500 hover:bg-zinc-100 hover:text-zinc-800',
            );
            const content = <>
              <item.icon className="h-[18px] w-[18px] shrink-0" /><span>{item.label}</span>
              {external && <span className="ml-auto flex items-center gap-1 rounded-full bg-red-50 px-1.5 py-0.5 text-[9px] font-semibold text-red-600">{item.externalLabel ?? '外部应用'}<ExternalLink className="h-2.5 w-2.5" /></span>}
              {!external && item.planned && <span className="ml-auto rounded-full bg-red-50 px-1.5 py-0.5 text-[9px] font-semibold text-red-600">新增规划</span>}
              {!external && !item.planned && item.badge !== undefined && item.badge > 0 && <span className="ml-auto flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-red-500 px-1 text-[10px] font-medium text-white">{item.badge > 99 ? '99+' : item.badge}</span>}
              {!external && !item.planned && !(item.badge !== undefined && item.badge > 0) && active && <ChevronRight className="ml-auto h-3.5 w-3.5" />}
            </>;
            return external ? <a key={item.path} href={item.externalUrl} target="_blank" rel="noopener noreferrer" aria-label={`${item.label}（在新标签打开）`} onClick={() => setSidebarOpen(false)} className={className}>{content}</a>
              : <button key={item.path} aria-current={active ? "page" : undefined} onClick={() => { onNavigate(item.path); setSidebarOpen(false); }} className={className}>{content}</button>;
          })}
          {sidebarExtra}
        </nav>
        {sidebarFooter && <div className="border-t border-zinc-100 px-4 py-3" onClick={event => {
          if (event.target instanceof Element && event.target.closest("button, a")) setSidebarOpen(false);
        }}>{sidebarFooter}</div>}
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        {/* 顶部吸顶栏必须完全不透明：曾用 bg-white/90 + backdrop-blur-sm，内容滚动到栏下时会出现一条半透明白雾，
            横穿报价单汇总卡等正文（详见报价单详情页汇总框遮罩问题）。改为实心白底 + 极浅分隔阴影。 */}
        <header className="sticky top-0 z-30 border-b border-zinc-200 bg-white shadow-[0_1px_0_rgba(24,24,27,0.04)]"><div className="flex min-h-[57px] items-center gap-3 px-4 py-3"><button aria-label="打开侧边栏" className="rounded-lg p-1.5 text-zinc-700 hover:bg-black/5 lg:hidden" onClick={() => setSidebarOpen(true)}><Menu className="h-5 w-5" /></button><div className="flex-1" />{headerRight ?? <div className="text-xs text-zinc-500">{new Date().toLocaleDateString('zh-CN', { year: 'numeric', month: 'long', day: 'numeric', weekday: 'long' })}</div>}</div></header>
        <main className="flex-1 overflow-x-clip p-4 lg:p-6">{children}</main>
      </div>
    </div>
  );
}
