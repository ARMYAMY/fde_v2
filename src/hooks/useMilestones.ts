import { trpc } from '@/providers/trpc';

export function useMilestones(customerId?: number) {
  const utils = trpc.useUtils();

  const listByCustomer = trpc.milestone.listByCustomer.useQuery(
    { customerId: customerId || 0 },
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

  return { listByCustomer, create, update, toggleStatus, deleteMilestone };
}
