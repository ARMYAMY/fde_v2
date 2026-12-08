import { lazyPage } from "@/lib/lazyPage";
import { Suspense } from "react";
import { Link, Navigate, useLocation } from "react-router";
import { ExternalLink, HelpCircle, Library, Lightbulb, Loader2, MessageSquareQuote, Search } from "lucide-react";
import { SectionTabs, type SectionTab } from "@/components/layout/SectionTabs";
import { MOSAIC_ASSET_CENTER_URL } from "@/config/externalApps";

const SearchPage = lazyPage(() => import("./GlobalSearch"));
const FaqPage = lazyPage(() => import("./FaqCenter"));
const TalkPage = lazyPage(() => import("./TalkTracks"));
const ScenarioPage = lazyPage(() => import("./Scenarios"));
const tabs: SectionTab[] = [
  { key: "search", label: "搜索与问答", href: "/library/search", icon: Search },
  { key: "scenarios", label: "场景机会", href: "/library/scenarios", icon: Lightbulb },
  { key: "talk-tracks", label: "话术", href: "/library/talk-tracks", icon: MessageSquareQuote },
  { key: "faq", label: "FAQ", href: "/library/faq", icon: HelpCircle },
];
export default function KnowledgeLibrary() {
  const location = useLocation();
  const active = location.pathname.split("/")[2] || "search";
  if (!tabs.some(tab => tab.key === active)) return <Navigate to="/library/search" replace />;
  return <section className="min-w-0 space-y-5">
    <header className="flex flex-wrap items-start justify-between gap-3">
      <div><p className="mb-2 text-[10px] font-medium uppercase tracking-[0.2em] text-zinc-400">FDE · KNOWLEDGE</p>
        <h1 className="flex items-center gap-2 text-2xl font-semibold text-zinc-900"><Library className="h-6 w-6 text-red-600" />知识库</h1>
        <p className="mt-2 text-sm text-zinc-500">集中查找场景、话术与常见问题，复用已有知识。</p></div>
      <a href={MOSAIC_ASSET_CENTER_URL} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-2 rounded-lg border border-zinc-200 bg-white px-3 py-2 text-sm text-zinc-600 hover:bg-zinc-50">资产中心<ExternalLink className="h-3.5 w-3.5" /><span className="sr-only">（在新标签打开）</span></a>
    </header>
    <SectionTabs id="knowledge" label="知识库内容" items={tabs} active={active} />
    <div role="tabpanel" aria-labelledby={"knowledge-" + active} className="min-w-0 rounded-xl border border-zinc-200/80 bg-white p-4 sm:p-6">
      <Suspense fallback={<p role="status" className="flex items-center gap-2 py-12 text-sm text-zinc-500"><Loader2 className="h-4 w-4 animate-spin" />正在加载知识…</p>}>
        {active === "search" ? <SearchPage /> : active === "faq" ? <FaqPage /> : active === "talk-tracks" ? <TalkPage /> : <ScenarioPage />}
      </Suspense>
    </div>
    <p className="text-xs text-zinc-400">知识内容的查看与维护权限沿用原有规则。</p>
    <Link to="/process-recording" className="inline-flex text-sm text-red-600 hover:underline">从拜访资料生成知识包 →</Link>
  </section>;
}
