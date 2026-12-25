import { StagedInput } from "./StagedInput";
import { useRef, useState } from "react";
import { Files, FileText, Type, Upload, FileAudio, Mic, X, CheckCircle, Save, ChevronRight } from "lucide-react";
import { Input } from "@/components/ui/input";
import { CustomerIdentityFields } from "@/features/customer/CustomerIdentityFields";
import type { TranscriptionResult } from "@/lib/senseaudio";
import { trpc } from "@/providers/trpc";
import { ProjectPicker, type Workspace } from "./ProjectReview";
import { SupplementLink } from "./SupplementLink";
import type { TextFileEntry } from "./textFiles";
import type { useTextFiles } from "./useTextFiles";
import "./workspace.css";

export type IntakeState = {
  mode: "audio" | "text";
  customerGroupId: number | null;
  customerName: string;
  customerIndustry: string;
  visitAt: string;
  visitPurpose: string;
  visitNumber: number;
  participants: string;
  workspace?: Workspace;
  file: File | null;
  transcript: TranscriptionResult | null;
  textInput: string;
  textFiles: TextFileEntry[];
  textFileName: string | null;
  textFileStatus: "reading" | "invalid" | null;
  error: string;
};

interface IntakeProps {
  state: IntakeState;
  update: (patch: Partial<IntakeState>) => void;
  maxTime: string;
  saving: boolean;
  hasTeamAi: boolean;
  canProcess: boolean;
  processDisabledReason: string;
  switchMode: (mode: IntakeState["mode"]) => void;
  chooseMaterials: (files: File[]) => void;
  textFiles: ReturnType<typeof useTextFiles>;
  handleTranscribe: () => void;
  removeAudio?: () => void;
  handleProcess: () => void;
  handleSaveMaterials: () => void;
  onEditFiles?:(active:boolean)=>void;
  previewSample: () => void;
}

function ProjectCustomer({ groupId, disabled, onChange }: {
  groupId: number | null;
  disabled: boolean;
  onChange: (patch: Pick<IntakeState, "customerGroupId" | "customerName">) => void;
}) {
  const directory = trpc.customerGroup.directory.useQuery(undefined, { retry: false });
  return <label>关联客户
    <select disabled={disabled} value={groupId ?? ""} onChange={e => {
      const group = directory.data?.find(row => row.id === Number(e.target.value));
      onChange({ customerGroupId: group?.id ?? null, customerName: group?.name ?? "" });
    }}>
      <option value="">请选择已有客户</option>
      {directory.data?.map(group => <option key={group.id} value={group.id}>{group.name}</option>)}
    </select>
    {directory.isError && <span role="alert">客户目录加载失败，请刷新重试。</span>}
  </label>;
}

const processCtaClass = 'w-full inline-flex items-center justify-center gap-2 px-5 py-3 rounded-lg bg-[#ed1c24] text-white text-sm font-medium transition-colors hover:bg-[#d00018] disabled:cursor-not-allowed disabled:bg-zinc-100 disabled:text-zinc-500 disabled:opacity-100';
const formSelectClass = 'h-9 w-full rounded-md border border-[#e4e4e7] bg-white px-3 text-sm text-[#18181b] shadow-xs focus:outline-none focus:ring-2 focus:ring-[#ed1c24]';

export function KnowledgeIntake({
  state, update, maxTime, saving, onEditFiles, hasTeamAi, canProcess, processDisabledReason,
  switchMode, chooseMaterials, textFiles, handleTranscribe, handleProcess, handleSaveMaterials, previewSample, removeAudio,
}: IntakeProps) {
  const [staging,setStaging]=useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [tab, setTab] = useState<"files" | "notes">(state.textInput && !state.textFiles.length && state.mode === "text" ? "notes" : "files");
  const notes = tab === "notes";
  const hasFiles = state.textFiles.length > 0;
  const hasAudio = Boolean(state.file || state.transcript);
  const combined = hasFiles || hasAudio;
  const sample = !state.workspace?.materials && !!state.workspace?.demo && !combined && !state.textInput.trim() && !state.workspace.supplement && !notes;
  function choose(files: File[]) {
    if (!files.length || saving) return;
    if (state.textInput.trim() && !combined) {
      update({ error: "为防止覆盖已填写的正文，请先将文字转为补充材料。" });
      return;
    }
    chooseMaterials(files);
  }
  function toggleTab(next: "files" | "notes") {
    if (saving) return;
    setTab(next);
    if (!combined && !state.textInput && next === "notes" && state.mode !== "text") switchMode("text");
  }
  const fileInputRef = useRef<HTMLInputElement>(null);
  const workspace = state.workspace ?? {};
  const patchWorkspace = (patch: Workspace) => update({ workspace: { ...workspace, ...patch } });
  const onlyProject = workspace.scope === "project";
  const projectMode = onlyProject || workspace.scope === "both";
  const handleTextDrop = (event: React.DragEvent) => {
    event.preventDefault();
    setDragOver(false);
    choose(Array.from(event.dataTransfer.files));
  };
  return (
    <fieldset disabled={saving} className="kp-split min-w-0">
      <fieldset disabled={staging} className="kp-sheet kp-meta min-w-0">
        <h2>{onlyProject ? "项目与本次资料" : projectMode ? "客户、项目与本次拜访" : "客户与本次拜访"}</h2>
        <div className={onlyProject ? "kp-single" : "kp-pair kp-identity"}>
          {onlyProject ? <ProjectCustomer groupId={state.customerGroupId} disabled={saving} onChange={patch => update({
            ...patch, workspace: { ...workspace, target: undefined, projectName: "" },
          })}/> : <CustomerIdentityFields value={state} disabled={saving} onChange={patch => update({
              ...patch, ...(patch.customerGroupId !== undefined && patch.customerGroupId !== state.customerGroupId
                ? { workspace: { ...workspace, target: undefined, projectName: "" } } : {}),
            })} />}
        </div>
        {projectMode && <ProjectPicker groupId={state.customerGroupId} value={workspace} update={patchWorkspace} disabled={saving}/>}
        {!onlyProject && <label>第几次拜访
          <select
                disabled={saving}
                value={state.visitNumber}
                onChange={e => update({ visitNumber: parseInt(e.target.value) || 1 })}
                className={formSelectClass}
              >
                {[1,2,3,4,5,6,7,8,9,10].map(n => (
                  <option key={n} value={n}>第 {n} 次拜访</option>
                ))}
              </select>
        </label>}
        {!onlyProject && state.customerGroupId && <SupplementLink groupId={state.customerGroupId}/>}
        <label>{onlyProject ? "资料时间" : "实际拜访时间"}
          <Input type="datetime-local" disabled={saving} value={state.visitAt} max={maxTime}
            onChange={e => update({ visitAt: e.target.value })}/>
        </label>
        <div className="kp-pair">
          <label>{onlyProject ? "本次主题" : "拜访目的"}（可选）
            <Input disabled={saving} value={state.visitPurpose} onChange={e => update({ visitPurpose: e.target.value })}
              placeholder={onlyProject ? "如：项目复盘" : "如：技术交流"}/>
          </label>
          <label>参会角色（可选）
            <Input disabled={saving} value={state.participants} onChange={e => update({ participants: e.target.value })}
              placeholder="如：客户 CTO"/>
          </label>
        </div>
      </fieldset>
      <section className="kp-sheet kp-material" aria-label={onlyProject ? "添加项目资料" : "添加拜访资料"}>
        <div><h2>{onlyProject ? "添加项目资料" : "添加拜访资料"}</h2>
          <p>文档和补充文字可组合使用。录音也从「文档」上传。</p></div>
        {projectMode && !combined && !state.textInput && !workspace.supplement && !sample && removeAudio &&
          <StagedInput value={workspace.materials} editing={active=>{setStaging(active);onEditFiles?.(active);}} change={(materials,originalNames,canArchive)=>patchWorkspace({materials,originalNames,canArchive})}/>}
        {!staging && !workspace.materials && <><div role="group" aria-label="资料类型" className="kp-tabs">
          <button type="button" aria-pressed={!notes} disabled={saving}
            onClick={() => toggleTab("files")}>
            <Files size={16}/>文档{combined && <small>{hasAudio ? 1 : state.textFiles.filter(f => !f.excluded).length}</small>}
          </button>
          <button type="button" aria-pressed={notes} disabled={saving}
            aria-label={removeAudio ? "文字 · 上传转写文字" : undefined}
            onClick={() => toggleTab("notes")}>
            <Type size={16}/>文字
            {(combined ? workspace.supplement : state.textInput)?.trim() && <small>已填</small>}
          </button>
        </div>
        <input ref={fileInputRef} type="file" multiple aria-label="上传文档及录音" disabled={saving}
          accept=".txt,.md,.doc,.docx,.wav,.mp3,.ogg,.flac,.aac,.m4a,.mp4,.webm,audio/*,video/mp4"
          onChange={e => {
            const files = Array.from(e.target.files ?? []);
            e.target.value = "";
            choose(files);
          }} className="hidden"/>
        {!notes && <>
          {!combined && state.textInput.trim() && <button type="button" className="kp-link"
            onClick={() => {
              textFiles.clear();
              update({ textInput: "", workspace: { ...workspace, supplement: [state.textInput, workspace.supplement].filter(Boolean).join("\n\n") }, error: "" });
            }}>将已填文字转为补充材料</button>}
          {!state.transcript && <div className="kp-drop" data-drag={dragOver}
            onDrop={handleTextDrop} onDragOver={e => { e.preventDefault(); setDragOver(true); }}
            onDragLeave={() => setDragOver(false)}
            onClick={e => { if (!(e.target as Element).closest("button")) fileInputRef.current?.click(); }}>
            <Upload size={26}/>
            <strong>拖入文档或录音，或选择文件</strong>
            <p>TXT、MD、DOCX 等文字文件（每份 5 MB）或单份录音（MP3、WAV、M4A 等，10 MB）</p>
            <div><button type="button" onClick={() => fileInputRef.current?.click()}>选择文件</button>
              {!combined && !state.textInput && !workspace.supplement && <button type="button" className="kp-ghost" onClick={() => patchWorkspace({ demo: !workspace.demo })}>
                {workspace.demo ? "移除样例" : "加载内置样例"}
              </button>}
            </div>
          </div>}
          {sample && <div className="kp-example">
            <strong>内置样例 · 仅供预览，不写入业务数据</strong>
            <details open><summary>试点沟通纪要.txt</summary>示例企业希望减少重复录入，首批试点先覆盖订单审核。</details>
            <details><summary>验收要点.md</summary>项目目标为逐条复核，验收时要求记录每项修改的来源。</details>
          </div>}
        </>}
        {state.mode === "audio" && !notes && <>
            {/* File info */}
            {state.file && !state.transcript && (
              <div className="flex items-center gap-3 p-3 bg-[#fafafa] rounded-lg border border-[#f4f4f5]">
                <FileAudio className="w-5 h-5 text-[#ed1c24]" />
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-medium text-[#18181b] truncate">{state.file.name}</p>
                  <p className="text-xs text-[#71717a]">{(state.file.size / 1024 / 1024).toFixed(2)} MB</p>
                </div>
                <button aria-label="移除音频" type="button"
                  onClick={e => {
                    e.stopPropagation();
                    if (removeAudio) removeAudio();
                    else update({ file: null });
                  }}
                  className="p-1 rounded hover:bg-black/5 text-[#a1a1aa]"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            )}

            {/* Transcribe button */}
            {state.file && !state.transcript && (
              <button
                onClick={handleTranscribe}
                disabled={!state.customerName.trim() || !hasTeamAi}
                className="w-full inline-flex items-center justify-center gap-2 px-5 py-3 bg-[#ed1c24] text-white text-sm font-medium rounded-lg hover:bg-[#d00018] transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <Mic className="w-4 h-4" />
                开始语音转写
              </button>
            )}

            {/* Transcript preview */}
            {state.transcript && (
              <div className="space-y-4">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-semibold text-[#18181b] flex items-center gap-2">
                    <CheckCircle className="w-4 h-4 text-green-500" />
                    转写完成
                  </h3>
                  <span className="text-xs text-[#71717a]">
                    时长：{(state.transcript.duration / 1000).toFixed(1)}s
                    {state.transcript.segments && ` · ${state.transcript.segments.length} 片段`}
                  </span>
                </div>
                <div className="p-4 bg-[#fafafa] rounded-lg border border-[#f4f4f5] max-h-64 overflow-y-auto">
                  <p className="text-sm text-[#3f3f46] leading-relaxed whitespace-pre-wrap">
                    {state.transcript.text}
                  </p>
                </div>
                {state.transcript.segments && state.transcript.segments.length > 0 && (
                  <details className="text-sm">
                    <summary className="cursor-pointer text-[#ed1c24] hover:underline text-xs">
                      查看分段详情 ({state.transcript.segments.length} 段)
                    </summary>
                    <div className="mt-3 space-y-2 max-h-48 overflow-y-auto">
                      {state.transcript.segments.map((seg, i) => (
                        <div key={i} className="p-2 bg-[#fafafa] rounded border border-[#f4f4f5] text-xs">
                          <div className="flex items-center gap-2 text-[#a1a1aa] mb-1">
                            <span>{(seg.start / 1000).toFixed(1)}s</span>
                            {seg.speaker && <span className="px-1.5 py-0.5 bg-red-50 text-red-600 rounded">{seg.speaker}</span>}
                          </div>
                          <p className="text-[#3f3f46]">{seg.text}</p>
                        </div>
                      ))}
                    </div>
                  </details>
                )}
              </div>
            )}

          {state.transcript && <button className="kp-link" type="button" onClick={() => {
            const text = state.transcript?.text ?? "";
            textFiles.clear(text);
            setTab("notes");
            update({ mode: "text", textInput: text, file: null, transcript: null, error: "" });
          }}>转为可编辑文字</button>}
        </>}
        {state.mode === "text" && <>
            {notes && <div className="kp-upload-more">
              <button type="button" disabled={saving} onClick={() => fileInputRef.current?.click()}>
                <Upload size={15}/>上传文字文件
              </button>
              <span>支持多选或追加，每份不超过 5 MB</span>
            </div>}
            {state.textFiles.length > 0 && (
              <ul aria-label="已选文字文件" aria-live="polite" className="space-y-2">
                {state.textFiles.map(file => (
                  <li key={file.id} className="flex min-w-0 items-center gap-3 rounded-lg border border-zinc-100 bg-zinc-50 p-3">
                    <FileText aria-hidden="true" className="h-5 w-5 shrink-0 text-[#ed1c24]" />
                    <div className="min-w-0 flex-1">
                      <p className="break-all text-sm font-medium text-zinc-900">{file.name}</p>
                      <p className="text-xs text-zinc-500">{file.status === 'reading' ? '正在读取…' : file.status === 'invalid' ? file.error : '已读取'}</p>
                    </div>
                    {file.status === "ready" && <label className="kp-use">
                      <input type="checkbox" aria-label={"使用材料 " + file.name} checked={!file.excluded}
                        disabled={saving} onChange={() => textFiles.toggle(file.id)}/>使用
                    </label>}
                    {file.status==="invalid" && <button type="button" aria-label={"重新读取 "+file.name}
                      onClick={()=>void textFiles.retry(file.id)}>重试</button>}
                    <button type="button" aria-label={`移除 ${file.name}`} disabled={saving}
                      onClick={() => textFiles.remove(file.id)}
                      className="flex h-12 w-12 shrink-0 items-center justify-center rounded text-zinc-500 hover:bg-black/5 focus-visible:outline-2 focus-visible:outline-[#ed1c24]">
                      <X aria-hidden="true" className="h-4 w-4" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {hasFiles && <p>按清单顺序合并勾选的正文，原文件不会分别保存。</p>}

            {/* Text input area */}
            {notes && !combined && <div
              onDrop={handleTextDrop}
              onDragOver={e => { e.preventDefault(); setDragOver(true); }}
              onDragLeave={() => setDragOver(false)}
              className={`relative border rounded-lg transition-all ${
                dragOver ? 'border-[#ed1c24] bg-red-50/50' : 'border-[#e4e4e7]'
              }`}
            >
              <textarea
                value={state.textInput}
                aria-label="拜访原文"
                disabled={saving}
                onChange={e => {
                  textFiles.clear(e.target.value);
                  update({ textInput: e.target.value, file: null, textFileName: null, textFileStatus: null, textFiles: [], error: '' });
                }}
                placeholder="请粘贴或拖拽上传录音转写文字内容...&#10;&#10;建议保留：&#10;- 说话人标识（如：发言人1、发言人2）&#10;- 时间戳&#10;- 原始对话内容&#10;&#10;AI 会基于此内容生成完整的客户知识包。"
                className="kp-notes"
              />
              {state.textInput && (
                <div className="absolute bottom-3 right-3 text-xs text-[#a1a1aa]">
                  {state.textInput.length} 字符
                </div>
              )}
            </div>}
            {hasFiles && <details className="kp-original"><summary>查看已选正文 · {state.textInput.length} 字</summary>
              <p className="whitespace-pre-wrap">{state.textInput || "尚未勾选文字材料"}</p>
            </details>}
        </>}
        {((notes && combined) || (!combined && workspace.supplement)) && <label>补充文字
          <textarea rows={2} aria-label="补充文字" disabled={saving} placeholder="与选中的材料一起整理"
            value={workspace.supplement ?? ""} onChange={e => patchWorkspace({ supplement: e.target.value })}/>
        </label>}
        </>}
        <div className="kp-prompt">
          <label>补充说明（可选）
            <textarea rows={2} aria-label="补充说明" aria-describedby="kp-prompt-help" maxLength={1000}
              placeholder="如：重点整理本次新增需求，报价部分稍后再讨论。"
              disabled={saving} value={workspace.instruction ?? ""}
              onChange={e => patchWorkspace({ instruction: e.target.value })}/>
          </label>
          <p id="kp-prompt-help">写下你希望 AI 重点分析或暂时忽略的内容，仅用于本轮分析。</p>
        </div>
        <div className="kp-foot">
          {!sample && state.mode === "text" && !projectMode && <button type="button"
            onClick={handleSaveMaterials} disabled={saving || state.textFileStatus === "reading"}>
            <Save size={15}/>{saving ? "保存中…" : "先保存资料"}
          </button>}
          {state.textFileStatus === "reading" && <p role="status">正在读取文件…</p>}
          {!sample && (!canProcess || !hasTeamAi) && processDisabledReason && (
            <p data-testid="process-cta-reason">{processDisabledReason}</p>
          )}
          <button onClick={sample ? previewSample : handleProcess} className={processCtaClass}
            disabled={saving || staging || (!sample && (!canProcess || !hasTeamAi || state.textFileStatus !== null))}>
            {sample ? "预览样例" : "下一步：预览与核对"}<ChevronRight size={16}/>
          </button>
        </div>
      </section>
    </fieldset>
  );
}
