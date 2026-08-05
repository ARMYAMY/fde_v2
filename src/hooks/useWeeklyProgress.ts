import { trpc } from '@/providers/trpc';

export function useWeeklyProgress(weekStart?: string) {
  const utils = trpc.useUtils();

  const listByWeek = trpc.weeklyProgress.listByWeek.useQuery(
    { weekStart: weekStart || '' },
    { enabled: !!weekStart }
  );

  const getByWeek = (customerId: number, ws: string) =>
    trpc.weeklyProgress.getByWeek.useQuery(
      { customerId, weekStart: ws },
      { enabled: !!customerId && !!ws }
    );

  const upsert = trpc.weeklyProgress.upsert.useMutation({
    onSuccess: () => {
      utils.weeklyProgress.listByWeek.invalidate();
      utils.weeklyProgress.getByWeek.invalidate();
    },
  });

  const deleteProgress = trpc.weeklyProgress.delete.useMutation({
    onSuccess: () => {
      utils.weeklyProgress.listByWeek.invalidate();
      utils.weeklyProgress.getByWeek.invalidate();
    },
  });

  return { listByWeek, getByWeek, upsert, deleteProgress };
}
