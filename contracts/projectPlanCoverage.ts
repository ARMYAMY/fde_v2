export type PlanCoverageCandidate = {
  type?: string | null;
  candidateKey?: string | null;
  phaseCandidateKey?: string | null;
  phaseId?: number | null;
};

export type PlanCoverage = {
  coverage: "complete" | "incomplete";
  phaseCount: number;
  taskCount: number;
  tasksWithoutPhase: number;
  tasksWithUnknownPhaseKey: number;
  evidencePhaseCount: number;
  warnings: string[];
};

const TOP_LEVEL_NUMBERED_LINE =
  /^\s{0,3}(?:第[一二三四五六七八九十]+(?:阶段|章|节)\s*[：:、]?|[一二三四五六七八九十]+[、．)]\s*|\d{1,2}[、．)]\s*(?=[^\d\s])|\d{1,2}\.\s*(?=[^\d\s]))/;

/**
 * Counts top-level numbered sections such as "1. 需求调研" or "一、实施阶段".
 * Nested items such as "1.1 访谈" are deliberately excluded so a plan with
 * eighteen subtasks is not mistaken for eighteen phases.
 */
export function countNumberedTopLevelPhases(evidenceText: string) {
  if (!evidenceText.trim()) return 0;
  const lines = evidenceText.split(/\r?\n/);
  const unique = new Set<string>();
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || !TOP_LEVEL_NUMBERED_LINE.test(line)) continue;
    unique.add(trimmed.replace(/\s+/g, " "));
  }
  return unique.size;
}

/**
 * Checks whether the model output covers the plan it was asked to organize.
 * It never invents missing phases: callers only receive counts and warnings
 * that stay attached to the reviewed candidate payload.
 */
export function validatePlanCoverage(
  candidates: PlanCoverageCandidate[],
  evidenceText = ""
): PlanCoverage {
  const phaseKeys = new Set<string>();
  let phaseCount = 0;
  for (const candidate of candidates) {
    if (candidate.type !== "plan_phase") continue;
    phaseCount += 1;
    if (candidate.candidateKey) phaseKeys.add(candidate.candidateKey);
  }

  const tasks = candidates.filter(candidate => candidate.type === "action_item");
  let tasksWithoutPhase = 0;
  let tasksWithUnknownPhaseKey = 0;
  for (const task of tasks) {
    const key = task.phaseCandidateKey?.trim();
    if (!key) {
      if (task.phaseId == null) tasksWithoutPhase += 1;
      continue;
    }
    if (!phaseKeys.has(key)) tasksWithUnknownPhaseKey += 1;
  }

  const evidencePhaseCount = countNumberedTopLevelPhases(evidenceText);
  const warnings: string[] = [];
  if (tasksWithoutPhase > 0)
    warnings.push(`${tasksWithoutPhase} 条任务未关联阶段`);
  if (tasksWithUnknownPhaseKey > 0)
    warnings.push(
      `${tasksWithUnknownPhaseKey} 条任务指向不存在的阶段候选`
    );
  if (evidencePhaseCount > phaseCount)
    warnings.push(
      `阶段候选仅 ${phaseCount} 条，原文列出 ${evidencePhaseCount} 个一级阶段`
    );
  else if (tasksWithoutPhase + tasksWithUnknownPhaseKey > 0)
    warnings.push(`阶段候选仅 ${phaseCount} 条`);

  return {
    coverage: warnings.length ? "incomplete" : "complete",
    phaseCount,
    taskCount: tasks.length,
    tasksWithoutPhase,
    tasksWithUnknownPhaseKey,
    evidencePhaseCount,
    warnings,
  };
}
