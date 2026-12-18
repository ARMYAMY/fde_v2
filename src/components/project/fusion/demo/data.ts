import type { RouterOutputs } from "@/providers/trpc";
import { browserProjectId, browserSampleEnabled } from "./enabled";
import { readProjectLocal } from "../localState";

export type BrowserData = {
  detail: RouterOutputs["project"]["get"];
  plan: RouterOutputs["projectPlan"]["list"];
  requirements: RouterOutputs["requirement"]["list"];
  risks: RouterOutputs["projectRisk"]["list"];
  riskPeople?: Record<number, number[]>;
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
