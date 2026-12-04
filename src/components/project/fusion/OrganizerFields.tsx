import { targetLabel, targetModule, type ManualTarget } from "./OrganizerData";
import { hasRecord, isSampleTarget } from "./OrganizerSampleRecords";
import { stages, statuses } from "./PlanModel";
import { materialStages } from "./LibraryData";
import {
  isImage,
  isStage,
  needsEntity,
  type Targets,
} from "./OrganizerTargets";
export function ManualFields({
  value,
  onChange,
  targets,
}: {
  value: Record<string, unknown>;
  onChange: (value: Record<string, unknown>) => void;
  targets: Targets;
}) {
  const target = value.target as ManualTarget;
  const entity = targets.choices[target].find(c => c.id === value.entityId);
  const ids = Array.isArray(value.memberIds)
    ? (value.memberIds as number[])
    : [];
  const box = "w-full rounded-md border bg-white px-3 py-2 text-sm";
  return (
    <>
      <label className="grid gap-1 text-sm">
        写入位置
        <select
          className={box}
          value={target}
          onChange={e =>
            onChange({
              ...value,
              target: e.target.value,
              entityId: "",
              memberIds: [],
              stage: "产品定位",
            })
          }
        >
          {Object.entries(targetLabel)
            .filter(
              ([k]) => targets.sample || !isSampleTarget(k as ManualTarget)
            )
            .map(([key, label]) => (
              <option key={key} value={key}>
                {targetModule[key as ManualTarget]} · {label}
              </option>
            ))}
        </select>
      </label>
      {target === "stackRow" && !targets.sample && (
        <p className="text-sm text-zinc-600">
          此处的整理结果保存在本机。要与项目成员共享，请在「技术架构 → 编辑技术栈」中保存。
        </p>
      )}
      {(hasRecord(target) ||
        ["keyItem", "stackRow", "repoRecord"].includes(target)) && (
        <>
          <label className="grid gap-1 text-sm">
            操作
            <select
              className={box}
              value={String(value.recordMode ?? "add")}
              onChange={e =>
                onChange({ ...value, recordMode: e.target.value, entityId: "" })
              }
            >
              <option value="add">新增</option>
              <option value="edit">修改</option>
            </select>
          </label>
          {value.recordMode === "edit" && (
            <label className="grid gap-1 text-sm">
              修改对象
              <select
                className={box}
                value={String(value.entityId ?? "")}
                onChange={e => {
                  const item = targets.choices[target].find(
                    r => r.id === e.target.value
                  );
                  onChange({
                    ...value,
                    entityId: e.target.value,
                    content: item?.name ?? value.content,
                    ...item?.fields,
                  });
                }}
              >
                <option value="">请选择</option>
                {targets.choices[target].map(r => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
              </select>
            </label>
          )}
        </>
      )}
      {target === "profile" && (
        <label className="grid gap-1 text-sm">
          项目状态
          <select
            className={box}
            value={String(value.projectStatus ?? "进行中")}
            onChange={e =>
              onChange({ ...value, projectStatus: e.target.value })
            }
          >
            {["受阻", "进行中", "已结项"].map(s => (
              <option key={s}>{s}</option>
            ))}
          </select>
        </label>
      )}
      {(target === "requirementRecord" || target === "profile") && (
        <label className="grid gap-1 text-sm">
          所属阶段
          <select
            className={box}
            value={String(value.stage ?? stages[0])}
            onChange={e => onChange({ ...value, stage: e.target.value })}
          >
            {stages.map(s => (
              <option key={s}>{s}</option>
            ))}
          </select>
        </label>
      )}
      {target === "taskRecord" && (
        <fieldset className="rounded border p-3 text-sm">
          <legend>关联需求</legend>
          <div className="grid gap-2 sm:grid-cols-2">
            {[
              ...targets.choices.requirementRecord.map(r => ({
                id: "id:" + r.id,
                name: r.name,
              })),
              ...targets.draftItems
                .filter(r => r.target === "requirementRecord")
                .map(r => ({ id: "new:" + r.id, name: "本批 · " + r.content })),
            ].map(r => (
              <label key={r.id} className="flex gap-2">
                <input
                  type="radio"
                  name="manual-task-parent"
                  checked={r.id === value.relation}
                  onChange={() => onChange({ ...value, relation: r.id })}
                />
                {r.name}
              </label>
            ))}
          </div>
        </fieldset>
      )}
      {(target === "taskRecord" || target === "riskRecord") && (
        <label className="grid gap-1 text-sm">
          主负责人
          <select
            className={box}
            value={Number(value.ownerId) || 0}
            onChange={e =>
              onChange({
                ...value,
                ownerId: Number(e.target.value) || undefined,
                memberIds: ids.filter(id => id !== Number(e.target.value)),
              })
            }
          >
            <option value={0}>项目负责人</option>
            {targets.members.map(m => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </select>
        </label>
      )}
      {(target === "taskRecord" || target === "riskRecord") && (
        <>
          <fieldset className="grid gap-1 text-sm">
            <legend>协作人</legend>
            <div className="flex flex-wrap gap-3">
              {targets.members
                .filter(m => m.id !== Number(value.ownerId))
                .map(m => (
                  <label key={m.id} className="flex items-center gap-1">
                    <input
                      type="checkbox"
                      checked={ids.includes(m.id)}
                      onChange={e =>
                        onChange({
                          ...value,
                          memberIds: e.target.checked
                            ? [...ids, m.id]
                            : ids.filter(id => id !== m.id),
                        })
                      }
                    />
                    {m.name}
                  </label>
                ))}
            </div>
          </fieldset>
          <label className="grid gap-1 text-sm">
            {target === "taskRecord" ? "任务状态" : "处理状态"}
            <select
              aria-label={target === "taskRecord" ? "任务状态" : "处理状态"}
              className={box}
              value={String(
                target === "taskRecord"
                  ? (value.taskStatus ?? "not_started")
                  : (value.riskStatus ?? "open")
              )}
              onChange={e =>
                onChange({
                  ...value,
                  [target === "taskRecord" ? "taskStatus" : "riskStatus"]:
                    e.target.value,
                })
              }
            >
              {Object.entries(
                target === "taskRecord"
                  ? statuses
                  : { open: "待处理", mitigating: "跟进中", closed: "已关闭" }
              ).map(([v, l]) => (
                <option key={v} value={v}>
                  {l}
                </option>
              ))}
            </select>
          </label>
        </>
      )}
      {target === "taskRecord" && (
        <>
          <div className="grid gap-2 sm:grid-cols-2">
            {(
              [
                ["startDate", "计划开始日期"],
                ["endDate", "计划结束日期"],
              ] as const
            ).map(([key, label]) => (
              <label className="grid gap-1 text-sm" key={key}>
                {label}
                <input
                  className={box}
                  type="date"
                  value={String(value[key] ?? "")}
                  onChange={e => onChange({ ...value, [key]: e.target.value })}
                />
              </label>
            ))}
          </div>
          {value.taskStatus === "blocked" && (
            <label className="grid gap-1 text-sm">
              受阻原因
              <textarea
                className={box}
                value={String(value.blocker ?? "")}
                onChange={e => onChange({ ...value, blocker: e.target.value })}
              />
            </label>
          )}
          <label className="grid gap-1 text-sm">
            备注（写入任务）
            <textarea
              className={box}
              value={String(value.taskNotes ?? "")}
              onChange={e => onChange({ ...value, taskNotes: e.target.value })}
            />
          </label>
        </>
      )}
      {target === "riskRecord" && (
        <>
          <label className="grid gap-1 text-sm">
            程度
            <select
              className={box}
              value={String(value.riskLevel ?? "medium")}
              onChange={e => onChange({ ...value, riskLevel: e.target.value })}
            >
              <option value="high">高风险</option>
              <option value="medium">中风险</option>
              <option value="low">低风险</option>
            </select>
          </label>
          <label className="grid gap-1 text-sm">
            应对
            <textarea
              className={box}
              value={String(value.mitigation ?? "")}
              onChange={e => onChange({ ...value, mitigation: e.target.value })}
            />
          </label>
        </>
      )}
      {target === "materialRecord" && (
        <>
          <label className="grid gap-1 text-sm">
            资料文件
            <select
              className={box}
              value={String(value.imageId ?? "")}
              onChange={e =>
                onChange({
                  ...value,
                  imageId: e.target.value,
                  content:
                    targets.draftUploads.find(f => f.id === e.target.value)
                      ?.name || "",
                })
              }
            >
              <option value="">请选择本次上传的文件</option>
              {targets.draftUploads.map(f => (
                <option key={f.id} value={f.id}>
                  {f.name}
                </option>
              ))}
            </select>
          </label>
          <label className="grid gap-1 text-sm">
            所属阶段
            <select
              className={box}
              value={String(value.stage ?? "其他")}
              onChange={e => onChange({ ...value, stage: e.target.value })}
            >
              {materialStages.map(stage => (
                <option key={stage}>{stage}</option>
              ))}
            </select>
          </label>
        </>
      )}
      {needsEntity(target) && (
        <>
          <label className="grid gap-1 text-sm">
            选择{targetLabel[target].slice(0, 2)}
            <select
              value={String(value.entityId ?? "")}
              className={box}
              onChange={e =>
                onChange({ ...value, entityId: e.target.value, memberIds: [] })
              }
            >
              <option value="">请选择</option>
              {targets.choices[target].map(c => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </label>
          {isStage(target) ? (
            <label className="grid gap-1 text-sm">
              所属阶段
              <select
                className={box}
                aria-label="所属阶段"
                value={String(value.stage ?? "")}
                onChange={e => onChange({ ...value, stage: e.target.value })}
              >
                <option value="">请选择阶段</option>
                {(target === "fileStage" ? materialStages : stages).map(s => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            target !== "riskImage" && (
              <fieldset className="flex flex-wrap gap-3 text-sm">
                <legend>协作成员</legend>
                {targets.members
                  .filter(m => m.id !== entity?.owner)
                  .map(m => (
                    <label key={m.id}>
                      <input
                        type="checkbox"
                        className="mr-1 accent-red-600"
                        checked={ids.includes(m.id)}
                        onChange={e =>
                          onChange({
                            ...value,
                            memberIds: e.target.checked
                              ? [...ids, m.id]
                              : ids.filter(id => id !== m.id),
                          })
                        }
                      />
                      {m.name}
                    </label>
                  ))}
              </fieldset>
            )
          )}
        </>
      )}
      {isImage(target) && (
        <label className="grid gap-1 text-sm">
          资料图片
          <select
            aria-label="资料图片"
            className={box}
            value={String(value.imageId ?? "")}
            onChange={e => onChange({ ...value, imageId: e.target.value })}
          >
            <option value="">请选择本批上传的图片</option>
            {targets.images.map(f => (
              <option key={f.id} value={f.id}>
                {f.name}
              </option>
            ))}
          </select>
        </label>
      )}
      {(target === "stackRow"
        ? [
            ["name", "技术项"],
            ["selection", "选型"],
            ["version", "版本"],
            ["purpose", "用途"],
          ]
        : target === "repoRecord"
          ? [
              ["name", "仓库名称"],
              ["url", "仓库地址"],
              ["branch", "默认分支"],
              ["maintainer", "维护成员"],
              ["repoDescription", "仓库用途"],
            ]
          : []
      ).map(([k, label]) => (
        <label key={k} className="grid gap-1 text-sm">
          {label}
          <input
            aria-label={label}
            className={box}
            value={String(value[k] ?? "")}
            onChange={e => onChange({ ...value, [k]: e.target.value })}
          />
        </label>
      ))}
    </>
  );
}
