import { readBrowserData } from "./data";
import { demoPeople } from "./people";
import { browserProjectId } from "./enabled";
import { mutateProjectLocalBatch, readProjectLocal } from "../localState";
import { emptyPlanning, projectSchedule } from "../PlanModel";

export function saveBrowserMembers(
  userId: number,
  selected: number[],
  version: number
) {
  const state = readBrowserData(userId);
  const { detail } = state;
  if (detail.project.version !== version)
    throw Error("成员已发生变化，请重新打开成员选择");
  if (!selected.includes(detail.project.ownerUserId))
    throw Error("项目负责人必须保留在项目成员中");
  const planning = readProjectLocal(
    userId,
    browserProjectId,
    "planning",
    emptyPlanning
  );
  const { tasks } = projectSchedule(state.requirements, state.plan, planning);
  const occupied = detail.members.filter(
    m =>
      !selected.includes(m.userId) &&
      tasks.some(
        t =>
          t.ownerUserId === m.userId ||
          t.collaborators?.some(person => person.userId === m.userId)
      )
  );
  if (occupied.length)
    throw Error(
      occupied.map(m => m.displayName || m.username).join("、") +
        "仍有项目任务，请先调整任务分工"
    );
  let nextId = Math.max(0, ...detail.members.map(m => m.id)) + 1;
  detail.members = selected.map(uid => {
    const existing = detail.members.find(m => m.userId === uid);
    if (existing) return existing;
    const account = demoPeople.find(a => a.id === uid);
    if (!account) throw Error("部分待添加账号不可用，请重新选择");
    return {
      ...detail.members[0],
      id: nextId++,
      userId: uid,
      username: account.username,
      displayName: account.displayName,
      role: "fde",
      joinedAt: new Date(),
    };
  });
  detail.project.version++;
  detail.project.updatedAt = new Date();
  mutateProjectLocalBatch(userId, browserProjectId, { browserData: state });
}
