import { Navigate, useSearchParams } from "react-router";
import { GameIcon } from "@/components/icons/GameIcon";
import { presetIconSvg } from "@/components/icons/presetIcons";
import { useAuth } from "@/hooks/useAuth";
import { QuotePageHeader } from "@/components/quote/QuotePageHeader";
import { OpenJiuwenSettingsCard } from "@/components/settings/OpenJiuwenSettingsCard";
import { SenseTimeSettingsCard } from "@/components/settings/SenseTimeSettingsCard";
import { AgentAccessCard } from "@/components/settings/AgentAccessCard";
import { AiAuditPanel } from "@/components/audit/AiAuditPanel";
import { AiPlatformOverviewPanel } from "@/components/audit/AiPlatformOverviewPanel";
import { cn } from "@/lib/utils";

type TabKey = "overview" | "audit" | "settings";

const TABS: Array<{ key: TabKey; label: string; svg: string }> = [
  { key: "overview", label: "对接", svg: presetIconSvg.connection },
  { key: "audit", label: "审计日志", svg: presetIconSvg.auditLog },
  { key: "settings", label: "设置", svg: presetIconSvg.settings },
];

function parseTab(value: string | null): TabKey {
  return value === "audit" || value === "settings" ? value : "overview";
}

/** AI 中台统一页：对接 / 审计日志 / 设置 三个 Tab，后续中台相关能力都扩展在这里。 */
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

  return (
    <div className="quote-theme -mx-4 -my-4 bg-zinc-100/80 px-6 py-8 lg:-mx-6 lg:-my-6">
      <div className="mx-auto w-full max-w-6xl space-y-5">
        <QuotePageHeader
          eyebrow="FDE · AI PLATFORM"
          title="AI 中台"
          description="openJiuwen 主链路与商汤兜底的统一入口：智能体、对接状态、调用审计、外部 Agent 接入与配置都在这里，不再分散到其他页面。"
        />

        <div role="tablist" aria-label="AI 中台功能" className="flex flex-wrap items-center gap-1.5">
          {TABS.map(item => {
            const active = tab === item.key;
            return (
              <button
                key={item.key}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => changeTab(item.key)}
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-200",
                  active ? "bg-zinc-900 text-white" : "bg-zinc-100 text-zinc-600 hover:bg-zinc-200/80",
                )}
              >
                <GameIcon svg={item.svg} size={14} />
                {item.label}
              </button>
            );
          })}
        </div>

        <div key={tab} className="quote-tabs-panel">
          {tab === "overview" && <AiPlatformOverviewPanel />}
          {tab === "audit" && <AiAuditPanel />}
          {tab === "settings" && (
            <div className="space-y-5">
              <div className="flex items-center gap-3 px-1">
                <span className="text-[10px] font-semibold uppercase tracking-[0.16em] text-zinc-400">主链路 · openJiuwen</span>
                <span className="h-px flex-1 bg-zinc-200" />
              </div>
              <OpenJiuwenSettingsCard isAdmin={isAdmin} />
              <div className="flex items-center gap-3 px-1 pt-1">
                <span className="text-[10px] font-semibold uppercase tracking-[0.16em] text-zinc-400">兜底链路 · 商汤 API</span>
                <span className="h-px flex-1 bg-zinc-200" />
              </div>
              <SenseTimeSettingsCard isAdmin={isAdmin} />
              <div className="flex items-center gap-3 px-1 pt-2">
                <span className="text-[10px] font-semibold uppercase tracking-[0.16em] text-zinc-400">外部客户端 · Agent 接入</span>
                <span className="h-px flex-1 bg-zinc-200" />
              </div>
              <AgentAccessCard />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
