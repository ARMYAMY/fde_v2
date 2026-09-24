import { trpc } from '@/providers/trpc';

export function useMilestones(customerId?: number, customerGroupId?: number | null) {
  const utils = trpc.useUtils();

  const listByCustomer = trpc.milestone.listByCustomer.useQuery(
    customerGroupId ? { customerGroupId } : { customerId: customerId || 0 },
    { enabled: !!customerId }
  );

  const create = trpc.milestone.create.useMutation({
    onSuccess: () => {
      utils.milestone.listByCustomer.invalidate();
    },
  });

  const update = trpc.milestone.update.useMutation({
    onSuccess: () => {
      utils.milestone.listByCustomer.invalidate();
    },
  });

  const toggleStatus = trpc.milestone.toggleStatus.useMutation({
    onSuccess: () => {
      utils.milestone.listByCustomer.invalidate();
    },
  });

  const deleteMilestone = trpc.milestone.delete.useMutation({
    onSuccess: () => {
      utils.milestone.listByCustomer.invalidate();
    },
  });

  const importTemplate = trpc.milestone.importTemplate.useMutation({
    onSuccess: () => {
      utils.milestone.listByCustomer.invalidate();
      utils.actionItem.myStats.invalidate();
      utils.actionItem.listMyTasks.invalidate();
    },
  });

  return { listByCustomer, create, update, toggleStatus, deleteMilestone, importTemplate };
}
