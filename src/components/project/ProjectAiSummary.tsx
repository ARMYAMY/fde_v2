import { Bot, RefreshCw } from "lucide-react";
import { trpc } from "@/providers/trpc";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

export function ProjectAiSummary({
  projectId,
  canManage,
  enabled,
}: {
  projectId: number;
  canManage: boolean;
  enabled: boolean;
}) {
  const utils = trpc.useUtils();
  const summary = trpc.projectMemory.getSummary.useQuery(
    { projectId },
    { enabled, retry: false }
  );
  const regenerate = trpc.projectMemory.regenerateSummary.useMutation({
    onSuccess: () => utils.projectMemory.getSummary.invalidate({ projectId }),
  });
  if (!enabled) return null;
  const data = summary.data?.item?.summaryJson as
    Record<string, unknown> | undefined;
  return (
    <Card className="border-violet-200">
      <CardHeader>
        <div className="flex items-center justify-between gap-3">
          <CardTitle className="flex items-center gap-2 text-base">
            <Bot className="h-4 w-4 text-violet-600" />
            最新项目摘要
          </CardTitle>
          {canManage && (
            <Button
              size="sm"
              variant="outline"
              disabled={regenerate.isPending}
              onClick={() => regenerate.mutate({ projectId })}
            >
              <RefreshCw
                className={regenerate.isPending ? "animate-spin" : ""}
              />
              重新生成
            </Button>
          )}
        </div>
      </CardHeader>
      <CardContent>
        {!data ? (
          <p className="text-sm text-slate-500">
            确认第一条AI候选后，系统会仅依据正式事实生成摘要。
          </p>
        ) : (
          <div className="space-y-3">
            <div className="flex gap-2 text-xs">
              <span
                className={
                  summary.data?.stale ? "text-amber-600" : "text-emerald-600"
                }
              >
                {summary.data?.stale
                  ? "摘要已过期，等待更新"
                  : "与当前项目事实一致"}
              </span>
              <span className="text-slate-400">
                修订 {summary.data?.item?.memoryRevision}
              </span>
            </div>
            <p className="whitespace-pre-wrap text-sm leading-6 text-slate-700">
              {String(data.objective ?? "")}
            </p>
            {["currentProgress", "risksAndBlockers", "nextActions"].map(key =>
              Array.isArray(data[key]) && (data[key] as unknown[]).length ? (
                <section key={key}>
                  <p className="text-xs font-semibold text-slate-500">
                    {key === "currentProgress"
                      ? "当前进展"
                      : key === "risksAndBlockers"
                        ? "风险与阻塞"
                        : "下一步"}
                  </p>
                  <ul className="mt-1 list-disc space-y-1 pl-5 text-sm text-slate-700">
                    {(data[key] as unknown[]).map((item, i) => (
                      <li key={i}>{String(item)}</li>
                    ))}
                  </ul>
                </section>
              ) : null
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
