import type { ReactNode } from "react";
import { Navigate, useSearchParams } from "react-router";
import { Plug } from "lucide-react";
import { GameIcon } from "@/components/icons/GameIcon";
import { presetIconSvg } from "@/components/icons/presetIcons";
import { useAuth } from "@/hooks/useAuth";
import { QuotePageHeader } from "@/components/quote/QuotePageHeader";
import { OpenJiuwenSettingsCard } from "@/components/settings/OpenJiuwenSettingsCard";
import { AgentWorkflowPanel } from "@/components/settings/AgentWorkflowPanel";
import { DataDirectoryCard } from "@/components/settings/DataDirectoryCard";
import { SenseTimeSettingsCard } from "@/components/settings/SenseTimeSettingsCard";
import { AgentAccessCard } from "@/components/settings/AgentAccessCard";
import { AiAuditPanel } from "@/components/audit/AiAuditPanel";
import { AiPlatformOverviewPanel } from "@/components/audit/AiPlatformOverviewPanel";
import { cn } from "@/lib/utils";

type TabKey = "overview" | "agents" | "data" | "access" | "audit" | "settings";

const TABS: Array<{ key: TabKey; label: string; icon: ReactNode }> = [
  { key: "overview", label: "对接", icon: <GameIcon svg={presetIconSvg.connection} size={14} /> },
  { key: "agents", label: "智能体与工作流", icon: <GameIcon svg={presetIconSvg.templateAgent} size={14} /> },
  { key: "data", label: "知识库与记忆库", icon: <GameIcon svg={presetIconSvg.knowledgePack} size={14} /> },
  { key: "access", label: "Agent 接入", icon: <Plug className="size-3.5" aria-hidden /> },
  { key: "audit", label: "审计日志", icon: <GameIcon svg={presetIconSvg.auditLog} size={14} /> },
  { key: "settings", label: "设置", icon: <GameIcon svg={presetIconSvg.settings} size={14} /> },
];

function parseTab(value: string | null): TabKey {
  return value === "audit" || value === "settings" || value === "data" || value === "agents" || value === "access"
    ? value
    : "overview";
}

/** AI 中台统一页：对接 / 智能体与工作流 / 知识库与记忆库 / Agent 接入 / 审计日志 / 设置 六个 Tab。 */
export default function AiMiddle() {
  const { isAdmin } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const tab = parseTab(searchParams.get("tab"));

  if (!isAdmin) return <Navigate to="/dashboard" replace />;

  const changeTab = (next: TabKey) => {
    const params = new URLSearchParams(searchParams);
    if (next === "overview") params.delete("tab");
    else params.set("tab", next);
    setSearchParams(params, { replace: true });
  };
  const moveTab = (current: TabKey, direction: "prev" | "next" | "first" | "last") => {
    const index = TABS.findIndex(item => item.key === current);
    const next = direction === "first" ? TABS[0]
      : direction === "last" ? TABS[TABS.length - 1]
        : TABS[(index + (direction === "next" ? 1 : TABS.length - 1)) % TABS.length];
    changeTab(next.key);
    requestAnimationFrame(() => document.getElementById(`ai-middle-tab-${next.key}`)?.focus());
  };

  return (
    <div className="quote-theme -mx-4 -my-4 bg-zinc-100/80 px-6 py-8 lg:-mx-6 lg:-my-6">
      <div className="mx-auto w-full max-w-6xl space-y-5">
        <QuotePageHeader
          eyebrow="FDE · AI PLATFORM"
          title="AI 中台"
          description="openJiuwen 主链路与商汤兜底的统一入口：智能体、知识库与记忆库、对接状态、调用审计、外部 Agent 接入与配置都在这里，不再分散到其他页面。"
        />

        <div role="tablist" aria-label="AI 中台功能" className="flex flex-wrap items-center gap-1.5">
          {TABS.map(item => {
            const active = tab === item.key;
            return (
              <button
                key={item.key}
                id={`ai-middle-tab-${item.key}`}
                type="button"
                role="tab"
                aria-selected={active}
                aria-controls={`ai-middle-panel-${item.key}`}
                tabIndex={active ? 0 : -1}
                onClick={() => changeTab(item.key)}
                onKeyDown={event => {
                  if (event.key === "ArrowRight") { event.preventDefault(); moveTab(item.key, "next"); }
                  else if (event.key === "ArrowLeft") { event.preventDefault(); moveTab(item.key, "prev"); }
                  else if (event.key === "Home") { event.preventDefault(); moveTab(item.key, "first"); }
                  else if (event.key === "End") { event.preventDefault(); moveTab(item.key, "last"); }
                }}
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-200",
                  active ? "bg-zinc-900 text-white" : "bg-zinc-100 text-zinc-600 hover:bg-zinc-200/80",
                )}
              >
                {item.icon}{item.label}
              </button>
            );
          })}
        </div>

        <div
          key={tab}
          id={`ai-middle-panel-${tab}`}
          role="tabpanel"
          aria-labelledby={`ai-middle-tab-${tab}`}
          tabIndex={0}
          className="quote-tabs-panel"
        >
          {tab === "overview" && <AiPlatformOverviewPanel />}
          {tab === "agents" && <AgentWorkflowPanel isAdmin={isAdmin} />}
          {tab === "data" && <DataDirectoryCard isAdmin={isAdmin} />}
          {tab === "access" && <AgentAccessCard />}
          {tab === "audit" && <AiAuditPanel />}
          {tab === "settings" && (
            <div className="space-y-5">
              {/* 两张卡自带「主链路 / 兜底链路」的卡头，不再用弱分隔线分组 */}
              <OpenJiuwenSettingsCard isAdmin={isAdmin} />
              <SenseTimeSettingsCard isAdmin={isAdmin} />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
