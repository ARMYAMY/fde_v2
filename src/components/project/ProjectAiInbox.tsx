import { useMemo, useState } from "react";
import { Bot, Check, Loader2, X } from "lucide-react";
import { trpc } from "@/providers/trpc";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

const labels: Record<string, string> = {
  requirement: "需求",
  decision: "决策",
  action_item: "任务",
  risk: "风险",
  stakeholder: "关键人",
};
const payloadTitle = (payload: Record<string, unknown>) =>
  String(payload.title ?? payload.description ?? payload.name ?? "AI建议");

export function ProjectAiInbox({
  projectId,
  onChanged,
}: {
  projectId: number;
  onChanged: () => Promise<void>;
}) {
  const utils = trpc.useUtils();
  const [type, setType] = useState<
    | "requirement"
    | "decision"
    | "action_item"
    | "risk"
    | "stakeholder"
    | undefined
  >();
  const [phaseByCandidate, setPhaseByCandidate] = useState<
    Record<number, number>
  >({});
  const [editingId, setEditingId] = useState<number | null>(null);
  const [drafts, setDrafts] = useState<Record<number, string>>({});
  const [localError, setLocalError] = useState("");
  const inbox = trpc.projectMemory.aiInbox.useQuery(
    { projectId, type, status: "pending" },
    { retry: false }
  );
  const plan = trpc.projectPlan.list.useQuery({ projectId }, { retry: false });
  const phases = useMemo(() => plan.data?.phases ?? [], [plan.data]);
  const accept = trpc.projectMemory.acceptAiCandidate.useMutation();
  const reject = trpc.projectMemory.rejectAiCandidate.useMutation();
  const refresh = async () => {
    await Promise.all([
      utils.projectMemory.aiInbox.invalidate(),
      utils.project.getOverview.invalidate({ projectId }),
      onChanged(),
    ]);
  };
  const busy = accept.isPending || reject.isPending;
  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-violet-200 bg-gradient-to-r from-violet-50 to-blue-50 p-4">
        <div className="flex items-center gap-2 font-semibold text-violet-900">
          <Bot className="h-5 w-5" />
          AI待确认
        </div>
        <p className="mt-1 text-sm text-violet-700">
          AI只提出带原文证据的建议。只有你确认后，内容才会进入正式项目数据。
        </p>
      </div>
      <div className="flex flex-wrap gap-2">
        {(
          [
            undefined,
            "requirement",
            "decision",
            "action_item",
            "risk",
            "stakeholder",
          ] as const
        ).map(value => (
          <Button
            key={value ?? "all"}
            size="sm"
            variant={type === value ? "default" : "outline"}
            onClick={() => setType(value)}
          >
            {value ? labels[value] : "全部"}
          </Button>
        ))}
      </div>
      {inbox.isLoading ? (
        <div className="flex justify-center py-12">
          <Loader2 className="animate-spin" />
        </div>
      ) : !inbox.data?.length ? (
        <Card>
          <CardContent className="p-10 text-center text-sm text-slate-500">
            当前没有待确认的AI建议。
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-3">
          {inbox.data.map(candidate => {
            const payload = candidate.payloadJson as Record<string, unknown>;
            return (
              <Card key={candidate.id}>
                <CardHeader className="pb-2">
                  <div className="flex items-start justify-between gap-3">
                    <CardTitle className="text-base">
                      {payloadTitle(payload)}
                    </CardTitle>
                    <Badge
                      className="bg-violet-50 text-violet-700"
                      variant="secondary"
                    >
                      {labels[candidate.candidateType]}
                    </Badge>
                  </div>
                </CardHeader>
                <CardContent className="space-y-3">
                  <div className="rounded-lg border-l-4 border-blue-400 bg-blue-50 p-3">
                    <p className="text-xs font-medium text-blue-700">
                      原文证据
                    </p>
                    <p className="mt-1 whitespace-pre-wrap text-sm text-slate-700">
                      {candidate.evidenceQuote}
                    </p>
                  </div>
                  {editingId === candidate.id ? (
                    <textarea
                      className="min-h-64 w-full rounded-lg border bg-white p-3 font-mono text-xs"
                      value={
                        drafts[candidate.id] ?? JSON.stringify(payload, null, 2)
                      }
                      onChange={event =>
                        setDrafts(value => ({
                          ...value,
                          [candidate.id]: event.target.value,
                        }))
                      }
                    />
                  ) : (
                    <pre className="max-h-52 overflow-auto whitespace-pre-wrap rounded-lg bg-slate-50 p-3 text-xs text-slate-600">
                      {JSON.stringify(payload, null, 2)}
                    </pre>
                  )}
                  {candidate.duplicateOfId && (
                    <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">
                      系统发现内容完全相同的现有记录（编号{" "}
                      {candidate.duplicateOfId}
                      ）。你可以只把本次证据关联过去，不新建重复内容。
                    </div>
                  )}
                  {candidate.candidateType === "action_item" && (
                    <select
                      className="h-9 w-full rounded-md border bg-white px-3 text-sm"
                      value={phaseByCandidate[candidate.id] ?? ""}
                      onChange={e =>
                        setPhaseByCandidate(v => ({
                          ...v,
                          [candidate.id]: Number(e.target.value),
                        }))
                      }
                    >
                      <option value="">选择任务所属项目阶段（必选）</option>
                      {phases.map(phase => (
                        <option key={phase.id} value={phase.id}>
                          {phase.code} · {phase.title}
                        </option>
                      ))}
                    </select>
                  )}
                  <div className="flex flex-wrap gap-2">
                    <Button
                      size="sm"
                      disabled={
                        busy ||
                        (candidate.candidateType === "action_item" &&
                          !phaseByCandidate[candidate.id])
                      }
                      onClick={async () => {
                        await accept.mutateAsync({
                          candidateId: candidate.id,
                          expectedVersion: candidate.version,
                          targetMode: ["requirement", "decision"].includes(
                            candidate.candidateType
                          )
                            ? "confirm"
                            : undefined,
                          phaseId: phaseByCandidate[candidate.id],
                        });
                        await refresh();
                      }}
                    >
                      <Check />
                      确认并写入
                    </Button>
                    {["requirement", "decision"].includes(
                      candidate.candidateType
                    ) && (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={busy}
                        onClick={async () => {
                          await accept.mutateAsync({
                            candidateId: candidate.id,
                            expectedVersion: candidate.version,
                            targetMode: "draft",
                          });
                          await refresh();
                        }}
                      >
                        保存为草稿
                      </Button>
                    )}
                    {editingId !== candidate.id ? (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={busy}
                        onClick={() => {
                          setDrafts(value => ({
                            ...value,
                            [candidate.id]: JSON.stringify(payload, null, 2),
                          }));
                          setEditingId(candidate.id);
                        }}
                      >
                        修改建议
                      </Button>
                    ) : (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={busy}
                        onClick={async () => {
                          try {
                            setLocalError("");
                            const editedPayload = JSON.parse(
                              drafts[candidate.id]
                            ) as unknown;
                            await accept.mutateAsync({
                              candidateId: candidate.id,
                              expectedVersion: candidate.version,
                              editedPayload,
                              targetMode: ["requirement", "decision"].includes(
                                candidate.candidateType
                              )
                                ? "confirm"
                                : undefined,
                              phaseId: phaseByCandidate[candidate.id],
                            });
                            setEditingId(null);
                            await refresh();
                          } catch (error) {
                            setLocalError(
                              error instanceof Error
                                ? error.message
                                : "修改内容格式不正确"
                            );
                          }
                        }}
                      >
                        修改后确认
                      </Button>
                    )}
                    {candidate.duplicateOfId && (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={busy}
                        onClick={async () => {
                          await accept.mutateAsync({
                            candidateId: candidate.id,
                            expectedVersion: candidate.version,
                            existingEntityId: candidate.duplicateOfId!,
                          });
                          await refresh();
                        }}
                      >
                        关联到已有记录
                      </Button>
                    )}
                    <Button
                      size="sm"
                      variant="ghost"
                      className="text-red-600"
                      disabled={busy}
                      onClick={async () => {
                        const reason = window.prompt("请填写拒绝原因");
                        if (!reason?.trim()) return;
                        await reject.mutateAsync({
                          candidateId: candidate.id,
                          expectedVersion: candidate.version,
                          reason,
                        });
                        await refresh();
                      }}
                    >
                      <X />
                      拒绝
                    </Button>
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}
      {(localError || accept.error || reject.error || inbox.error) && (
        <p className="text-sm text-red-600">
          {localError ||
            accept.error?.message ||
            reject.error?.message ||
            inbox.error?.message}
        </p>
      )}
    </div>
  );
}
