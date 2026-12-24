import { expect, it } from "vitest";
import { completeOrder, moveTask, orderedTasks, sameOrder } from "../../domain/project/taskOrder";

it("inserts before, between and after cards without changing the original", () => {
  const ids = [1, 2, 3, 4];
  expect(moveTask(ids, 4, 0)).toEqual([4, 1, 2, 3]);
  expect(moveTask(ids, 1, 3)).toEqual([2, 3, 1, 4]);
  expect(moveTask(ids, 1, 4)).toEqual([2, 3, 4, 1]);
  for (const gap of [-1, 1, 2, 5]) expect(moveTask(ids, 2, gap)).toBe(ids);
  expect(moveTask(ids, 7, 2)).toBe(ids);
  expect(ids).toEqual([1, 2, 3, 4]);
});

it("retains surviving links and appends new membership instances by task id", () => {
  const rows = [{ taskId: 3, linkId: 5 }, { taskId: 1, linkId: 8 }, { taskId: 2, linkId: 4 }];
  expect(orderedTasks(rows, [])).toEqual([1, 2, 3]);
  expect(orderedTasks(rows, [1, 5, 4, 6])).toEqual([3, 2, 1]);
  expect(completeOrder([1, 2], [2, 1])).toBe(true);
  expect(sameOrder([1, 2], [2, 1])).toBe(false);
  for (const bad of [[1, 1], [2], [1, 3], [1, 2, 3]]) expect(completeOrder([1, 2], bad)).toBe(false);
});
