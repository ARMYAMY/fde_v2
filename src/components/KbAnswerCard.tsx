import { AlertTriangle, BookOpen, Database, ExternalLink, Layers3 } from 'lucide-react';
import { Link } from 'react-router';
import { Card, CardContent } from '@/components/ui/card';

type Source = {
  id: number;
  sourceType: string;
  sourceId: number;
  customerName: string | null;
  title: string;
  excerpt: string;
  sourceUpdatedAt: number | null;
  href: string | null;
};

const ROUTE_META = {
  sql: { label: '基于数据库实时统计', icon: Database, color: 'text-blue-700 bg-blue-50' },
  rag: { label: '基于知识库检索', icon: BookOpen, color: 'text-emerald-700 bg-emerald-50' },
  hybrid: { label: '数据库筛选 + 知识库分析', icon: Layers3, color: 'text-violet-700 bg-violet-50' },
} as const;

const SOURCE_LABELS: Record<string, string> = {
  customer_profile: '客户资料', transcript: '拜访原稿', visit_summary: '拜访总结',
  action_item: '承诺任务', pain_point: '客户痛点', faq: 'FAQ', talk_track: '沟通话术',
  risk: '风险', ai_opportunity: 'AI 场景', stakeholder: '关键人', weekly_progress: '周进展',
  milestone: '里程碑', database_statistics: '实时统计',
};

function formatDate(value: number | null) {
  if (!value) return null;
  const millis = value < 1_000_000_000_000 ? value * 1000 : value;
  const date = new Date(millis);
  return Number.isNaN(date.getTime()) ? null : date.toLocaleDateString('zh-CN');
}

export function KbAnswerCard({
  answer,
  sources,
  routeType,
  degraded,
}: {
  answer: string;
  sources: Source[];
  routeType: 'sql' | 'rag' | 'hybrid';
  degraded: boolean;
}) {
  const route = ROUTE_META[routeType];
  const RouteIcon = route.icon;
  return (
    <div className="space-y-4">
      <Card className="border-[#dce6f2] shadow-sm">
        <CardContent className="space-y-4 p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-semibold text-[#1a2332]">AI 回答</h2>
            <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs ${route.color}`}>
              <RouteIcon className="h-3.5 w-3.5" />{route.label}
            </span>
          </div>
          {degraded && (
            <div className="flex items-start gap-2 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              AI 总结服务暂不可用，当前展示的是系统从数据库直接提取的证据，不包含模型推断。
            </div>
          )}
          <div className="whitespace-pre-wrap text-sm leading-7 text-[#374151]">{answer}</div>
        </CardContent>
      </Card>
      <Card>
        <CardContent className="p-5">
          <div className="mb-3 flex items-center gap-2">
            <BookOpen className="h-4 w-4 text-[#3b82f6]" />
            <h3 className="font-medium text-[#1a2332]">参考来源</h3>
            <span className="text-xs text-[#9ca3af]">{sources.length} 条</span>
          </div>
          {sources.length === 0 ? <p className="text-sm text-[#9ca3af]">当前没有可引用的业务资料。</p> : (
            <div className="space-y-3">
              {sources.map((source, index) => {
                const date = formatDate(source.sourceUpdatedAt);
                const body = (
                  <div className="rounded-lg border border-[#e5e7eb] p-3 transition-colors hover:bg-[#f8fafc]">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-xs font-semibold text-[#3b82f6]">S{index + 1}</span>
                          <span className="text-xs text-[#6b7280]">{SOURCE_LABELS[source.sourceType] || source.sourceType}</span>
                          {source.customerName && <span className="text-xs text-[#9ca3af]">{source.customerName}</span>}
                          {date && <span className="text-xs text-[#9ca3af]">{date}</span>}
                        </div>
                        <p className="mt-1 text-sm font-medium text-[#1a2332]">{source.title}</p>
                        <p className="mt-1 line-clamp-3 text-xs leading-5 text-[#6b7280]">{source.excerpt}</p>
                      </div>
                      {source.href && <ExternalLink className="h-4 w-4 shrink-0 text-[#9ca3af]" />}
                    </div>
                  </div>
                );
                const key = `${source.sourceType}-${source.sourceId}-${index}`;
                return source.href ? <Link key={key} to={source.href}>{body}</Link> : <div key={key}>{body}</div>;
              })}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
