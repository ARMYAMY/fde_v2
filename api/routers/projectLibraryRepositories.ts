import { createRouter, protectedQuery } from "../middleware";
import { projectActor } from "../services/projectMemoryAccess";
import { assertProjectMemoryWriteEnabled } from "../services/featureFlags";
import { repositoryOperation, repositoryProject, saveLibraryRepository } from "../../contracts/projectLibraryRepositories";
import { findRepositoryOperation, listRepositories, maintainRepository } from "../application/project/libraryRepositories";

export const libraryRepositoriesRouter = createRouter({
  list: protectedQuery.input(repositoryProject).query(({ctx,input}) => listRepositories(projectActor(ctx.user),input.projectId)),
  save: protectedQuery.input(saveLibraryRepository).mutation(({ctx,input}) => {
    assertProjectMemoryWriteEnabled();
    return maintainRepository(projectActor(ctx.user),input);
  }),
  verify: protectedQuery.input(repositoryOperation).query(({ctx,input}) => findRepositoryOperation(projectActor(ctx.user),input.projectId,input.operationId)),
});
