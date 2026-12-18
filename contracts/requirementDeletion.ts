export type RequirementDeletionPreview = {
  title: string;
  taskCount: number;
  confirmation: string;
  blockedTasks: { code: string; title: string }[];
};
