import type { TRPCLink } from "@trpc/client";
import { TRPCClientError } from "@trpc/client";
import { observable } from "@trpc/server/observable";
import type { AppRouter } from "../../../../../api/router";
import { isBrowserProject } from "./enabled";

// Only operations explicitly addressed to the local fixture are intercepted.
// In particular, never infer a mutation's project from the current URL.
export const browserProjectLink: TRPCLink<AppRouter> =
  () =>
  ({ op, next }) => {
    const input = (op.input ?? {}) as Record<string, unknown>;
    if (
      !isBrowserProject(Number(input.projectId ?? op.context.fusionProjectId))
    )
      return next(op);
    return observable(observer => {
      let cancelled = false;
      import("./operations")
        .then(({ runBrowserOperation }) => {
          if (cancelled || op.signal?.aborted) return;
          const data = runBrowserOperation(
            op.path,
            input,
            op.type === "mutation"
          );
          observer.next({ result: { data } });
          observer.complete();
        })
        .catch(error => {
          if (!cancelled) observer.error(TRPCClientError.from(error));
        });
      return () => {
        cancelled = true;
      };
    });
  };
