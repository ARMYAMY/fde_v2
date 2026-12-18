import { useEffect, useRef, useState } from "react";
import { trpc } from "@/providers/trpc";
import { Button } from "@/components/ui/button";
import type { TaskTitleCheck } from "@contracts/taskTitles";
import { normalizeProjectTitle } from "../../../../domain/project/requirementTitles";

export class TaskTitleCancelled extends Error {}

export function useTaskTitles(projectId: number) {
  const { client } = trpc.useUtils();
  const mounted = useRef(true);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<TaskTitleCheck | null>(null);
  const resolver = useRef<((approved: boolean) => void) | null>(null);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      resolver.current?.(false);
    };
  }, []);
  function settle(approved: boolean) {
    const resolve = resolver.current;
    resolver.current = null;
    setNotice(null);
    resolve?.(approved);
  }
  async function approve(title: string, excludeTaskId?: number) {
    if (
      excludeTaskId === undefined &&
      normalizeProjectTitle(title) === "新任务"
    )
      return undefined;
    setBusy(true);
    try {
      const result = await client.projectPlan.checkTaskTitle.query({
        projectId,
        title,
        excludeTaskId,
      });
      if (!mounted.current) throw new TaskTitleCancelled();
      if (!result.matches.length) return undefined;
      resolver.current?.(false);
      const accepted = new Promise<boolean>(resolve => {
        resolver.current = resolve;
      });
      setNotice(result);
      if (!(await accepted)) throw new TaskTitleCancelled();
      return result.confirmation;
    } finally {
      if (mounted.current) setBusy(false);
    }
  }
  const confirmation = notice && (
    <div
      role="group"
      aria-label="同名任务确认"
      className="col-span-full min-w-0 space-y-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm"
    >
      <p className="font-medium text-zinc-900">
        本项目已有同名任务，仍要保存吗？
      </p>
      <div className="max-h-48 space-y-2 overflow-y-auto break-words text-xs text-zinc-600">
        {notice.matches.map(task => (
          <div key={task.id}>
            <p>
              {task.code} · {task.title}
            </p>
            <p>
              所属需求：
              {task.requirements
                .map(req => `${req.code} ${req.title}`)
                .join("、") || "未关联有效需求"}
            </p>
          </div>
        ))}
      </div>
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={() => settle(false)}
        >
          继续修改
        </Button>
        <Button type="button" size="sm" onClick={() => settle(true)}>
          仍然保存
        </Button>
      </div>
    </div>
  );
  return { approve, confirmation, busy, awaitingConfirmation: !!notice };
}
