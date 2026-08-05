import { trpc } from '@/providers/trpc';

export function useStages() {
  const utils = trpc.useUtils();
  const list = trpc.stage.list.useQuery();
  const funnelStats = trpc.stage.funnelStats.useQuery();

  const create = trpc.stage.create.useMutation({
    onSuccess: () => {
      utils.stage.list.invalidate();
      utils.stage.funnelStats.invalidate();
    },
  });

  const update = trpc.stage.update.useMutation({
    onSuccess: () => {
      utils.stage.list.invalidate();
      utils.stage.funnelStats.invalidate();
    },
  });

  const reorder = trpc.stage.reorder.useMutation({
    onSuccess: () => {
      utils.stage.list.invalidate();
      utils.stage.funnelStats.invalidate();
    },
  });

  const deleteStage = trpc.stage.delete.useMutation({
    onSuccess: () => {
      utils.stage.list.invalidate();
      utils.stage.funnelStats.invalidate();
    },
  });

  return { list, funnelStats, create, update, reorder, deleteStage };
}
