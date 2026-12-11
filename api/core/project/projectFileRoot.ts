import path from "node:path";
import { env } from "../../lib/env";

export function projectFileRoot() {
  return path.resolve(
    env.projectFileRoot ||
      (env.isProduction
        ? "/root/fde-app-dev/project-files"
        : path.join(process.cwd(), "project-files"))
  );
}
