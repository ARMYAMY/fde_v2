import { useState } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { TRPCProvider } from "@/providers/trpc-provider";
import { IntakeWorkspace } from "@/features/knowledge-pack/IntakeWorkspace";
import type { IntakeState } from "@/features/knowledge-pack/KnowledgeIntake";
import { useTextFiles } from "@/features/knowledge-pack/useTextFiles";

// Component fixture only. The existing /process-recording tests exercise the live integration.
const initial: IntakeState = {
  mode: "audio", customerName: "", customerGroupId: null, customerIndustry: "",
  visitAt: "", visitNumber: 1, participants: "", visitPurpose: "",
  textInput: "", textFileName: null, textFiles: [], textFileStatus: null,
  file: null, transcript: null, error: "",
};

export function Fixture() {
  const [state, setState] = useState(initial);
  const update = (patch: Partial<IntakeState>) => setState(prev => ({...prev,...patch}));
  const textFiles = useTextFiles(initial, input => update({ ...input, mode: "text" }));
  function unexpectedWrite() { throw Error("The sample must not send a model or write request"); }
  return <IntakeWorkspace state={state} update={update} maxTime="2030-01-01T00:00"
    draftSaved={false} hint="独立组件验收 · 合成资料" back={{path:"/customers",label:"返回客户总览"}}
    saving={false} hasTeamAi={false} canProcess={false} processDisabledReason="仅预览样例"
    switchMode={mode => update({mode})} chooseMaterials={textFiles.append} textFiles={textFiles}
    handleTranscribe={unexpectedWrite} handleProcess={unexpectedWrite} handleSaveMaterials={unexpectedWrite}/>;
}

createRoot(document.getElementById("fixture")!).render(
  <MemoryRouter><TRPCProvider><Fixture/></TRPCProvider></MemoryRouter>
);
