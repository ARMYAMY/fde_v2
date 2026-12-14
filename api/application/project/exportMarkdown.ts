import {
  exportModules,
  type ProjectExportExecution,
  type Section,
} from "../../../contracts/projectExport";
import {
  markdownText,
  imageReference,
  requirementState,
} from "../../../domain/project/exportMarkdown";
import {
  libraryDisplayName,
  libraryStage,
} from "../../../domain/project/libraryMetadata";
import {
  containsRepositorySecret,
  repositoryAddress,
} from "../../../domain/project/libraryRepositories";
import type { requireExportInventory } from "./exportInventory";

type Inventory = ReturnType<typeof requireExportInventory>;
type Task = Inventory["tasks"][number];
type Options = {
  imagePaths?: ReadonlyMap<string, string>;
  historyBody?: string;
};
export interface ProjectSection {
  key: "basic" | Section | "history";
  title: string;
  body: string;
}

const empty = "暂无记录";
const field = (raw: string | null | undefined) =>
  raw ? markdownText(raw) : "—";
const list = (rows: string[]) =>
  rows.length ? rows.map(row => "- " + row).join("\n") : empty;
const block = (title: string, body: string) =>
  "### " + title + "\n\n" + (body || empty);
const join = (blocks: string[]) => blocks.join("\n\n") || empty;
const date = (value: Date | null) =>
  value?.toISOString().slice(0, 10) ?? "待定";
const labels = (map: Record<string, string>, key: string) =>
  Object.hasOwn(map, key) ? map[key] : field(key);
const taskStatus = (key: string) =>
  labels(
    {
      not_started: "未开始",
      in_progress: "进行中",
      blocked: "受阻",
      done: "已完成",
      cancelled: "已取消",
    },
    key
  );

function schedule(data: Inventory) {
  const byRequirement = new Map<number, Task[]>();
  const requirements = new Map(data.requirements.map(r => [r.id, r]));
  const unassigned: Task[] = [];
  for (const task of data.tasks) {
    const links = task.requirementIds.filter(id => requirements.has(id));
    if (!links.length) unassigned.push(task);
    for (const id of new Set(links)) {
      const group = byRequirement.get(id) ?? [];
      group.push(task);
      byRequirement.set(id, group);
    }
  }
  return { byRequirement, requirements, unassigned };
}

/** Only accepts the server inventory, never a client-provided record or local draft. */
export function buildProjectSections(
  data: Inventory,
  input: ProjectExportExecution,
  options: Options = {}
): ProjectSection[] {
  const { project, display } = data;
  if (project.id !== input.projectId || data.snapshot !== input.snapshot)
    throw Error("导出清单已变化，请重新确认");
  const names = new Map(
    [...data.members, ...display.people].map(m => [
      m.userId,
      m.displayName || m.username,
    ])
  );
  const person = (id: number | null) =>
    id == null ? "—" : field(names.get(id));
  const roster = (ids: number[]) => ids.map(person).join("、") || "—";
  const status =
    project.status === "active" && project.isBlocked === 1
      ? "受阻"
      : labels(
          {
            active: "进行中",
            on_hold: "暂停",
            completed: "已结项",
            archived: "已归档",
          },
          project.status
        );
  const sections: ProjectSection[] = [
    {
      key: "basic",
      title: project.name,
      body: list([
        "项目编号：" + field(project.code),
        "项目名称：" + field(project.name),
        "所属客户：" + field(display.customerName),
        "当前阶段：" + field(display.stageName),
        "项目状态：" + status,
        "项目负责人：" + person(project.ownerUserId),
      ]),
    },
  ];
  const path = (key: string) =>
    input.format === "zip" && input.images
      ? options.imagePaths?.get(key)
      : undefined;
  const plans = input.selected.some(
    key => key === "plan" || key === "requirements"
  )
    ? schedule(data)
    : undefined;
  const timing = (t: Task) =>
    field(t.plannedStartDate || "待定") +
    " 至 " +
    field(t.plannedEndDate || "待定");
  const task = (t: Task) =>
    [
      field(t.title) + " · " + taskStatus(t.status),
      "主负责人：" +
        person(t.ownerUserId) +
        " · 协作人员：" +
        roster(t.collaboratorIds),
      "受阻原因：" + field(t.blockerNote),
      "计划时间：" + timing(t),
      "备注：" + field(t.notes),
    ].join("\n  - ");
  const builders: Record<Section, () => string> = {
    overview() {
      const diagram = (section: "system" | "business") =>
        list(
          data.architecture
            .filter(img => img.section === section)
            .map(img =>
              imageReference(img.name, path("architecture:" + img.key))
            )
        );
      return join([
        block("项目背景", field(project.background)),
        block("项目目标", field(project.objective)),
        block("项目范围", field(project.scope)),
        block("完成标准", field(project.acceptance)),
        block("关键事项", list(data.keyItems.map(item => field(item.text)))),
        block(
          "项目成员",
          list(
            data.members.map(
              m =>
                person(m.userId) +
                (m.userId === project.ownerUserId ? "（项目负责人）" : "")
            )
          )
        ),
        block("总体系统架构图", diagram("system")),
        block("核心业务流程图", diagram("business")),
        block(
          "技术栈选型",
          list(
            data.stack.map(row =>
              [row.item, row.selection, row.version, row.purpose]
                .map(field)
                .join(" · ")
            )
          )
        ),
      ]);
    },
    plan() {
      const { byRequirement, requirements } = plans!;
      const lines = data.phases.map(phase => {
        const rows = phase.requirementIds.map(id => {
          const r = requirements.get(id);
          if (!r) throw Error("阶段关联需求已变化");
          return { r, state: requirementState(byRequirement.get(id) ?? []) };
        });
        const done = rows.filter(row => row.state === "已完成").length;
        const percent = rows.length
          ? Math.round((100 * done) / rows.length)
          : 0;
        return block(
          field(phase.stage) + " · " + percent + "%",
          list(
            rows.map(
              ({ r, state }) =>
                field(r.code) + " " + field(r.title) + " · " + state
            )
          )
        );
      });
      if (project.startAt || project.dueAt)
        lines.unshift(
          "项目计划：" + date(project.startAt) + " 至 " + date(project.dueAt)
        );
      lines.push(
        block(
          "任务安排",
          list(data.tasks.map(t => field(t.title) + " · " + timing(t)))
        )
      );
      return join(lines);
    },
    requirements() {
      const { byRequirement, unassigned } = plans!;
      const lines = data.requirements.map(r => {
        const tasks = byRequirement.get(r.id) ?? [];
        return block(
          field(r.code) + " " + field(r.title),
          field(r.stage) +
            " · " +
            requirementState(tasks) +
            "\n\n" +
            list(tasks.map(task))
        );
      });
      if (unassigned.length)
        lines.push(block("未关联需求的任务", list(unassigned.map(task))));
      return join(lines);
    },
    risks() {
      const images = new Map<number, string[]>();
      for (const img of data.riskImages) {
        const group = images.get(img.riskId) ?? [];
        group.push(
          imageReference(img.name, path("risk:" + img.riskId + ":" + img.key))
        );
        images.set(img.riskId, group);
      }
      return join(
        data.risks.map(r =>
          block(
            field(r.description),
            list([
              "风险程度：" +
                labels(
                  { high: "高风险", medium: "中风险", low: "低风险" },
                  r.likelihood
                ),
              "主负责人：" + person(r.ownerUserId),
              "协作人员：" + roster(r.collaboratorIds),
              "状态：" +
                labels(
                  { open: "待处理", mitigating: "跟进中", closed: "已关闭" },
                  r.status
                ),
              "应对措施：" + field(r.mitigation),
              "关联图片：" + (images.get(r.id)?.join("、") || "—"),
            ])
          )
        )
      );
    },
    library() {
      return list(
        data.sources.map(s => {
          const name = libraryDisplayName(s.title, s.originalFileName);
          const ext = s.originalFileName?.match(/\.([a-z0-9]+)$/i)?.[1];
          const original = s.storageKey
            ? data.canReadRaw
              ? "已登记原件"
              : "原件受限"
            : s.originalFileName ||
                s.fileSize != null ||
                s.fileSha256 ||
                s.sourceType === "file" ||
                s.sourceType === "upload"
              ? "缺少原件"
              : "纯文本记录";
          return [
            field(name),
            field(libraryStage(s.materialStage)),
            "格式：" + field(ext?.toUpperCase() || s.mimeType),
            "上传人：" + person(s.createdBy),
            "上传时间：" + (s.createdAt?.toISOString() ?? "—"),
            "大小：" + (s.fileSize == null ? "—" : s.fileSize + " B"),
            original,
          ].join(" · ");
        })
      );
    },
    repositories() {
      return list(
        data.repositories.map(r => {
          if (
            !repositoryAddress(r.url) ||
            [r.name, r.description, r.branch].some(containsRepositorySecret)
          )
            throw Error("仓库资料无法安全导出");
          return [
            field(r.name),
            field(r.url),
            "分支：" + field(r.branch),
            "维护人：" + field(r.maintainer),
            "说明：" + field(r.description),
          ].join(" · ");
        })
      );
    },
  };
  for (const [key, title] of exportModules) {
    if (input.selected.includes(key))
      sections.push({ key, title, body: builders[key]() });
  }
  if (input.history) {
    if (!options.historyBody?.trim()) throw Error("未能读取整理历史");
    sections.push({
      key: "history",
      title: "AI整理历史",
      body: options.historyBody,
    });
  }
  return sections;
}

export function renderProjectMarkdown(
  sections: readonly ProjectSection[]
): string {
  const [basic, ...selected] = sections;
  if (basic?.key !== "basic") throw Error("缺少项目基本信息");
  return (
    [
      "# " + markdownText(basic.title),
      "## 项目基本信息",
      basic.body,
      ...selected.flatMap(s => ["## " + s.title, s.body]),
    ].join("\n\n") + "\n"
  );
}
