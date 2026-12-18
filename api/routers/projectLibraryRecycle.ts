import { cleanupRetry, purgePreview, purgeScope, purgeSubmit } from "../../contracts/projectLibraryPurge";
import { listPendingLibraryPurges, previewLibraryPurge, purgeLibraryEntry, retryLibraryCleanup } from "../application/project/libraryPurge";
import { recycleChange, recycleList } from "../../contracts/projectLibraryRecycle";
import { changeLibraryEntry, listRecycledEntries } from "../application/project/libraryRecycle";
import { createRouter, protectedQuery } from "../middleware";
import { assertProjectMemoryWriteEnabled, assertProjectSpaceEnabled } from "../services/featureFlags";
import { projectActor } from "../services/projectMemoryAccess";

export const libraryRecycleRouter = createRouter({
  purgePreview: protectedQuery.input(purgePreview).query(({ctx,input}) => {
    assertProjectMemoryWriteEnabled();
    return previewLibraryPurge(projectActor(ctx.user),input);
  }),
  purge: protectedQuery.input(purgeSubmit).mutation(({ctx,input}) => {
    assertProjectMemoryWriteEnabled();
    return purgeLibraryEntry(projectActor(ctx.user),input);
  }),
  purgePending: protectedQuery.input(purgeScope).query(({ctx,input}) => {
    assertProjectSpaceEnabled();
    return listPendingLibraryPurges(projectActor(ctx.user),input);
  }),
  retryCleanup: protectedQuery.input(cleanupRetry).mutation(({ctx,input}) => {
    assertProjectMemoryWriteEnabled();
    return retryLibraryCleanup(projectActor(ctx.user),input);
  }),
  list: protectedQuery.input(recycleList).query(({ctx,input}) => {
    assertProjectSpaceEnabled();
    return listRecycledEntries(projectActor(ctx.user),input);
  }),
  change: protectedQuery.input(recycleChange).mutation(({ctx,input}) => {
    assertProjectMemoryWriteEnabled();
    return changeLibraryEntry(projectActor(ctx.user),input);
  }),
});
