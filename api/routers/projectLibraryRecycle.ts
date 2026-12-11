import { recycleChange, recycleList } from "../../contracts/projectLibraryRecycle";
import { changeLibraryEntry, listRecycledEntries } from "../application/project/libraryRecycle";
import { createRouter, protectedQuery } from "../middleware";
import { assertProjectMemoryWriteEnabled, assertProjectSpaceEnabled } from "../services/featureFlags";
import { projectActor } from "../services/projectMemoryAccess";

export const libraryRecycleRouter = createRouter({
  list: protectedQuery.input(recycleList).query(({ctx,input}) => {
    assertProjectSpaceEnabled();
    return listRecycledEntries(projectActor(ctx.user),input);
  }),
  change: protectedQuery.input(recycleChange).mutation(({ctx,input}) => {
    assertProjectMemoryWriteEnabled();
    return changeLibraryEntry(projectActor(ctx.user),input);
  }),
});
