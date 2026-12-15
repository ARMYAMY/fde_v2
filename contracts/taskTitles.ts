export type TaskTitleMatch = {
  id: number;
  code: string;
  title: string;
  version: number;
  requirements: Array<{ id: number; code: string; title: string }>;
};
export type TaskTitleCheck = {
  matches: TaskTitleMatch[];
  confirmation: string;
};
