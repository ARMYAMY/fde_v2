import { Search, ShieldAlert, UserRound } from "lucide-react";
import { useState } from "react";
import { trpc } from "@/providers/trpc";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";

export function ProjectMemoryInsights({
  projectId,
  canManage,
  aiEnabled,
  searchEnabled,
}: {
  projectId: number;
  canManage: boolean;
  aiEnabled: boolean;
  searchEnabled: boolean;
}) {
  const [query, setQuery] = useState("");
  const risks = trpc.projectRisk.list.useQuery(
    { projectId },
    { enabled: aiEnabled, retry: false }
  );
  const stakeholders = trpc.projectStakeholder.list.useQuery(
    { projectId, includeArchived: false },
    { enabled: aiEnabled, retry: false }
  );
  const inbox = trpc.projectMemory.aiInbox.useQuery(
    { projectId, status: "pending" },
    { enabled: aiEnabled && canManage, retry: false }
  );
  const search = trpc.projectMemory.search.useQuery(
    { projectId, query, limit: 10 },
    { enabled: searchEnabled && query.trim().length >= 2, retry: false }
  );
  if (!aiEnabled && !searchEnabled) return null;
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">项目记忆概况</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        {aiEnabled && (
          <div className="grid grid-cols-3 gap-2">
            <div className="rounded-lg bg-red-50 p-3">
              <p className="text-xs text-red-600">未关闭风险</p>
              <p className="mt-1 text-xl font-bold text-red-800">
                {risks.data?.filter(item => item.status !== "closed").length ??
                  0}
              </p>
            </div>
            <div className="rounded-lg bg-blue-50 p-3">
              <p className="text-xs text-blue-600">项目关键人</p>
              <p className="mt-1 text-xl font-bold text-blue-800">
                {stakeholders.data?.length ?? 0}
              </p>
            </div>
            <div className="rounded-lg bg-violet-50 p-3">
              <p className="text-xs text-violet-600">待确认建议</p>
              <p className="mt-1 text-xl font-bold text-violet-800">
                {canManage ? (inbox.data?.length ?? 0) : "—"}
              </p>
            </div>
          </div>
        )}
        {aiEnabled && !!risks.data?.length && (
          <section>
            <p className="flex items-center gap-1 text-xs font-semibold text-slate-500">
              <ShieldAlert className="h-3 w-3" />
              当前风险
            </p>
            <div className="mt-2 flex flex-wrap gap-2">
              {risks.data
                .filter(item => item.status !== "closed")
                .slice(0, 5)
                .map(item => (
                  <Badge key={item.id} variant="outline">
                    {item.code} · {item.description.slice(0, 28)}
                  </Badge>
                ))}
            </div>
          </section>
        )}
        {aiEnabled && !!stakeholders.data?.length && (
          <section>
            <p className="flex items-center gap-1 text-xs font-semibold text-slate-500">
              <UserRound className="h-3 w-3" />
              关键人
            </p>
            <div className="mt-2 flex flex-wrap gap-2">
              {stakeholders.data.slice(0, 8).map(item => (
                <Badge key={item.id} variant="secondary">
                  {item.name}
                  {item.projectRole ? ` · ${item.projectRole}` : ""}
                </Badge>
              ))}
            </div>
          </section>
        )}
        {searchEnabled && (
          <section className="border-t pt-4">
            <div className="relative">
              <Search className="absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
              <Input
                className="pl-9"
                value={query}
                onChange={event => setQuery(event.target.value)}
                placeholder="搜索项目需求、决策、任务、风险和资料"
              />
            </div>
            {query.trim().length >= 2 && (
              <div className="mt-3 space-y-2">
                {search.data?.length ? (
                  search.data.map(item => (
                    <div key={item.id} className="rounded-lg border p-3">
                      <div className="flex items-center justify-between gap-2">
                        <p className="text-sm font-medium">{item.title}</p>
                        <Badge variant="secondary">{item.sourceType}</Badge>
                      </div>
                      <p className="mt-1 line-clamp-3 text-xs text-slate-500">
                        {item.excerpt}
                      </p>
                    </div>
                  ))
                ) : (
                  <p className="text-sm text-slate-400">
                    没有找到相关项目内容。
                  </p>
                )}
              </div>
            )}
          </section>
        )}
      </CardContent>
    </Card>
  );
}
