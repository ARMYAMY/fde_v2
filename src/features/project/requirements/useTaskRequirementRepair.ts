import { useEffect, useRef, useState } from "react";
import { trpc, type RouterOutputs } from "@/providers/trpc";

type Task = RouterOutputs["projectPlan"]["list"]["unassignedTasks"][number];

export function useTaskRequirementRepair(task: Task, canRepair: boolean) {
  const cardRef = useRef<HTMLElement>(null);
  const [visible, setVisible] = useState(false);
  const obvious =
    task.requirements.length !== 1 || task.requirements[0].status === "rejected";
  const checkHidden = canRepair && !obvious;

  // The list omits deleted and foreign links. Only check apparently single
  // links on visible manager cards. Never infer a repair from a failed read.
  useEffect(() => {
    const card = cardRef.current;
    if (!card || !checkHidden) return;
    const observer = new IntersectionObserver(([entry]) => {
      setVisible(entry.isIntersecting);
    });
    observer.observe(card);
    return () => observer.disconnect();
  }, [checkHidden]);

  const { data, refetch } = trpc.projectPlan.taskRequirementState.useQuery(
    { taskId: task.id },
    { enabled: checkHidden && visible, retry: 1 }
  );
  // Editing another field refreshes the list without remounting this card.
  // Never reuse an earlier task version to decide whether to expose repair.
  const outdated = data != null && data.taskVersion < task.version;
  useEffect(() => {
    if (checkHidden && visible && outdated) void refetch({ cancelRefetch: false });
  }, [checkHidden, visible, outdated, refetch]);

  const needsRepair =
    obvious ||
    (checkHidden && data?.valid === false && data.taskVersion === task.version);
  return { cardRef, needsRepair };
}
