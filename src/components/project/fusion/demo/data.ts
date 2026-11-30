import type { inferRouterOutputs } from "@trpc/server";
import type { AppRouter } from "../../../../../api/router";
import { browserProjectId, browserSampleEnabled } from "./enabled";
import { readProjectLocal } from "../localState";

type Output = inferRouterOutputs<AppRouter>;
export type BrowserData = {
  detail: Output["project"]["get"];
  plan: Output["projectPlan"]["list"];
  requirements: Output["requirement"]["list"];
  risks: Output["projectRisk"]["list"];
};

// Project API timestamps cross the browser storage boundary as ISO strings.
export function readBrowserData(
  userId: number,
  seed?: {
    local: object;
    detail: object;
    plan: object;
    requirements: unknown[];
    risks: unknown[];
  }
): BrowserData {
  if (!browserSampleEnabled || !userId) throw Error("请先登录本地预览账号");
  let data = readProjectLocal<BrowserData | null>(
    userId,
    browserProjectId,
    "browserData",
    null
  );
  if (!data) {
    if (!seed) throw Error("请先打开样例项目");
    const key = "fde:project-ui:v1:" + userId + ":" + browserProjectId;
    const { local, ...initial } = seed;
    data = structuredClone(initial) as unknown as BrowserData;
    const existing = JSON.parse(localStorage.getItem(key) || "{}");
    localStorage.setItem(
      key,
      JSON.stringify({ ...local, ...existing, browserData: data })
    );
  }
  return data;
}
