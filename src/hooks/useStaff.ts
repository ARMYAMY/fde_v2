import { trpc } from '@/providers/trpc';

export function useStaff(filters?: { role?: string; status?: string; search?: string }) {
  const utils = trpc.useUtils();

  const list = trpc.staff.list.useQuery(filters ? filters : undefined);

  const getById = (id: number) =>
    trpc.staff.getById.useQuery({ id }, { enabled: !!id });

  const create = trpc.staff.create.useMutation({
    onSuccess: () => {
      utils.staff.list.invalidate();
    },
  });

  const update = trpc.staff.update.useMutation({
    onSuccess: () => {
      utils.staff.list.invalidate();
      utils.staff.getById.invalidate();
    },
  });

  const deleteStaff = trpc.staff.delete.useMutation({
    onSuccess: () => {
      utils.staff.list.invalidate();
    },
  });

  return { list, getById, create, update, deleteStaff };
}

export function useStaffProjects(staffId?: number) {
  const utils = trpc.useUtils();

  const listByStaff = trpc.staffProject.listByStaff.useQuery(
    { staffId: staffId || 0 },
    { enabled: !!staffId }
  );

  const assign = trpc.staffProject.assign.useMutation({
    onSuccess: () => {
      utils.staffProject.listByStaff.invalidate();
      utils.staff.getById.invalidate();
      utils.staff.list.invalidate();
    },
  });

  const update = trpc.staffProject.update.useMutation({
    onSuccess: () => {
      utils.staffProject.listByStaff.invalidate();
      utils.staff.getById.invalidate();
    },
  });

  const remove = trpc.staffProject.remove.useMutation({
    onSuccess: () => {
      utils.staffProject.listByStaff.invalidate();
      utils.staff.getById.invalidate();
      utils.staff.list.invalidate();
    },
  });

  return { listByStaff, assign, update, remove };
}
