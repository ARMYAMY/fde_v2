import { useState, type ComponentProps } from "react";
import { IntakeHeader } from "./IntakeHeader";
import { KnowledgeIntake } from "./KnowledgeIntake";
import { ScopePicker } from "./ProjectReview";
import { SampleReview } from "./SampleReview";

type Props = Omit<ComponentProps<typeof KnowledgeIntake>, "previewSample"> & {
  back: { path: string; label: string };
  draftSaved: boolean;
  hint: string;
};

/** Controlled intake for the shared recording page. Sample state never mutates real review results. */
export function IntakeWorkspace({ back, draftSaved, hint, ...props }: Props) {
  const [editingFiles,setEditingFiles]=useState(false);
  const [sample, setSample] = useState(false);
  const { state, saving, update } = props;
  const value = state.workspace ?? {};
  return <div className="kp-workspace">
    {sample ? <SampleReview scope={value.scope ?? "customer"} close={() => setSample(false)}/> : <>
      <IntakeHeader step={0} back={back} saved={draftSaved} hint={hint}/>
      <ScopePicker value={value} disabled={saving || editingFiles} update={patch => update({workspace: {...value, ...patch}})}/>
      {state.error && <div role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">{state.error}</div>}
      <KnowledgeIntake {...props} onEditFiles={setEditingFiles} previewSample={() => setSample(true)}/>
    </>}
  </div>;
}
