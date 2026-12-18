export function sameOrder(a: readonly number[], b: readonly number[]) {
  return a.length === b.length && a.every((id, index) => id === b[index]);
}

export function completeOrder(actual: readonly number[], proposed: readonly number[]) {
  const remaining = new Set(actual);
  return actual.length === proposed.length && proposed.every(id => remaining.delete(id));
}

// Remember membership instances, not just tasks: moving out and back creates a new link.
export function orderedTasks(links: readonly { linkId: number; taskId: number }[], saved: readonly number[]) {
  const remaining = new Map(links.map(link => [link.linkId, link.taskId]));
  const ids: number[] = [];
  for (const linkId of saved) {
    const id = remaining.get(linkId);
    if (id !== undefined) {
      ids.push(id);
      remaining.delete(linkId);
    }
  }
  return ids.concat([...remaining.values()].sort((a, b) => a - b));
}

// The gap is measured in the original list, before extracting the source.
export function moveTask(ids: number[], source: number, gap: number) {
  const from = ids.indexOf(source);
  if (from < 0 || gap < 0 || gap > ids.length || gap === from || gap === from + 1) return ids;
  const result = ids.slice();
  result.splice(from, 1);
  result.splice(gap > from ? gap - 1 : gap, 0, source);
  return result;
}
