import { z } from "zod";
import { containsRepositorySecret, repositoryAddress } from "../domain/project/libraryRepositories";

const text = (max: number) => z.string().trim().max(max).refine(s => !containsRepositorySecret(s), "请移除凭据");
export const repositoryProject = z.object({ projectId: z.number().int().positive() });
export const repositoryOperation = repositoryProject.extend({ operationId: z.string().uuid() });
export const saveLibraryRepository = repositoryOperation.extend({
  id: z.string().regex(/^(link:[0-9a-f-]{36}|github:[1-9][0-9]*)$/).nullable(),
  expectedVersion: z.number().int().nonnegative(),
  name: text(80).refine(Boolean, "请填写仓库名称"),
  url: text(500).refine(s => repositoryAddress(s) !== null, "请填写不含凭据的 HTTP/HTTPS 地址").transform(s => repositoryAddress(s)!),
  branch: text(200).refine(Boolean, "请填写分支"),
  maintainerId: z.number().int().positive().nullable(),
  description: text(280),
});
export type RepositoryInput = z.infer<typeof saveLibraryRepository>;
