import { z } from "zod";

const kind = z.enum(["file", "repository"]);
const projectId = z.number().int().positive();
export const recycleList = z.object({
  projectId, kind: kind.optional(), search: z.string().trim().max(500).optional(),
});
export const recycleIdentity = z.object({
  projectId, kind, id: z.string().min(1).max(64),
});
export const recycleChange = recycleIdentity.extend({
  expectedVersion: z.number().int().nonnegative(),
  action: z.enum(["recycle", "restore"]),
  operationId: z.string().uuid(),
}).refine(validLibraryIdentity, {message: "回收对象编号无效", path: ["id"]});

export function validLibraryIdentity({kind, id}: z.infer<typeof recycleIdentity>) {
  const numericId = (value: string) => /^[1-9]\d*$/.test(value) && Number.isSafeInteger(Number(value));
  if (kind === "file") return numericId(id);
  if (id.startsWith("github:")) return numericId(id.slice(7));
  return /^link:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id);
}

export type RecycleList = z.infer<typeof recycleList>;
export type RecycleChange = z.infer<typeof recycleChange>;
export type RecycleResult = Pick<RecycleChange, "id" | "kind" | "action"> & {version: number};
export type RecycledEntry = Pick<RecycleResult, "id" | "kind" | "version"> & {
  name: string; deletedAt: string; deletedBy: number; deletedByName: string;
};
