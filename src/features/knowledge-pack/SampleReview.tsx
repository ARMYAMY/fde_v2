import { useState } from "react";
import { KnowledgePackReview } from "@/components/knowledge-pack/KnowledgePackReview";
import { Completion } from "./Completion";
import { ProjectReview, type Scope, type Workspace } from "./ProjectReview";
import { IntakeHeader } from "./IntakeHeader";
import { projectSuggestions } from "./projectSuggestions";

const source = "示例企业希望减少重复录入，首批试点先覆盖订单审核。\n项目目标为逐条复核，验收时要求记录每项修改的来源。";
const customer = {
  customer_summary: "首批试点覆盖订单审核，减少重复录入。",
  business_pain_points: [{ pain: "重复录入", evidence: { quote: "示例企业希望减少重复录入" } }],
};
const suggestions = {
  objective: { value: "支持逐条复核", quote: "项目目标为逐条复核" },
  acceptance: { value: "可追溯每项修改的来源", quote: "记录每项修改的来源" },
};

// Intentionally has no persistence callback. No sample value is passed back to the production draft.
export function SampleReview({ scope, close }: { scope: Scope; close: () => void }) {
  const [done, setDone] = useState(false);
  const [pack, setPack] = useState<object>(scope === "project" ? {} : customer);
  const [value, setValue] = useState<Workspace>(() => ({
    scope, projectName: "订单审核试点",
    ...projectSuggestions(scope === "customer" ? {} : suggestions, source),
  }));
  const customerCount = Object.keys(pack).filter(key => !value.omitted?.includes(key)).length;
  const projectCount = value.selected?.length ?? 0;
  const original = { ...(scope === "project" ? {} : customer), ...(scope === "customer" ? {} : {projectChanges: suggestions}) };
  return <>
    <IntakeHeader step={done ? 2 : 1} saved={false} sample onBack={close}
      back={{label:"返回录入",path:"/process-recording"}} hint="内置样例仅用于熟悉核对流程，不会调用模型或保存到客户与项目。"/>
    {done ? <Completion customerCount={customerCount} projectCount={projectCount} preview
      onContinue={() => setDone(false)} onReset={close}/> : <>
      <ProjectReview value={value} customer={pack} original={JSON.stringify(original)} source={source}
        disabled={false} update={patch => setValue(previous => ({ ...previous, ...patch }))}>
        <KnowledgePackReview value={pack} disabled={false} numberDrafts={{}} draftSaved={false} onChange={setPack}/>
      </ProjectReview>
      <div className="kp-actions">
        <button type="button" onClick={close}>退出样例</button>
        <button type="button" disabled={!customerCount && !projectCount} onClick={() => setDone(true)}>完成样例核对</button>
      </div>
    </>}
  </>;
}
