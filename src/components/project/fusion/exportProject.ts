import { isBrowserProject } from "./demo/enabled";
import { candidateKinds, contentText, type ReviewType } from "./OrganizerData";
import { trpcClient as api } from "@/providers/trpc";
import { createStoredZip, type ZipEntry } from "@/lib/xlsx/zipStore";
import { readProjectLocal } from "./localState";
import { emptyOverview, diagramSections } from "./OverviewData";
import { readArchitectureImage } from "./OverviewMedia";
import { architectureImageUrl } from "./useArchitecture";
import { readRiskImage, type RiskExtras } from "./RisksMedia";
import {
  emptyPlanning,
  statusText,
  projectSchedule,
  requirementStatus,
} from "./PlanModel";
import {
  readLibraryBlob,
  type FileExtras,
  type LocalFile,
  type RepositoryRecord,
} from "./LibraryData";
import { presentationValues, type Presentation } from "./catalog";

export const exportModules = [
  ["overview", "项目概览", "01_项目概览.md"],
  ["plan", "项目计划", "02_项目计划.md"],
  ["requirements", "需求与任务", "03_需求与任务.md"],
  ["risks", "项目风险", "04_项目风险.md"],
  ["library", "资料库", "05_资料库.md"],
  ["repositories", "代码仓库", "06_代码仓库.md"],
] as const;
export type Section = (typeof exportModules)[number][0];
type Options = {
  projectId: number;
  userId: number;
  selected: Section[];
  history: boolean;
  images: boolean;
  format: "md" | "zip";
  signal: AbortSignal;
};
function filename(text: string) {
  return (
    Array.from(text.normalize("NFC"), char =>
      char.charCodeAt(0) < 32 ? "_" : char
    )
      .join("")
      .replace(/[<>:"/\\|?*]/g, "_")
      .replace(/^\.+|[. ]+$/g, "")
      .trim()
      .slice(0, 120) || "资料"
  );
}
export function exportProjectFilename(
  project: { name: string; code: string },
  format: Options["format"]
) {
  return (
    filename([project.code, project.name, "项目资料"].join("-")) + "." + format
  );
}
export async function collectProjectExport({
  projectId,
  userId,
  selected,
  history,
  images,
  format,
  signal,
}: Options) {
  const call = { signal },
    input = { projectId };
  const [detail, flags, session] = await Promise.all([
    api.project.get.query(input, call),
    api.project.featureFlags.query(undefined, call),
    api.auth.me.query(undefined, call),
  ]);
  if (session.user?.id !== userId)
    throw Error("登录账号已切换，请重新打开项目");
  if (!detail.abilities.canEdit) throw Error("当前账号没有项目导出权限");
  const has = (section: Section) => selected.includes(section);
  const local = <T>(key: string, initial: T) =>
    readProjectLocal(userId, projectId, key, initial);
  const project = detail.project;
  const overview = local("overview", emptyOverview);
  const planLocal = local("planning", emptyPlanning);
  const sections = new Map<Section | "history", string[]>();
  const extras: ZipEntry[] = [];
  const member = (id: number | null | undefined) =>
    detail.members.find(m => m.userId === id);
  const name = (id: number | null | undefined) =>
    member(id)?.displayName || member(id)?.username || "—";
  async function attach(path: string, raw: Promise<Blob | undefined>) {
    signal.throwIfAborted();
    const blob = await raw;
    if (!blob) throw Error("找不到附件：" + path.split("/").pop());
    extras.push({ name: path, data: new Uint8Array(await blob.arrayBuffer()) });
    return path;
  }
  if (has("overview")) {
    const [keyItems, stack, architecture] = isBrowserProject(projectId)
      ? [overview.keyItems, overview.stack, overview.architecture] as const
      : await Promise.all([
          api.project.listKeyItems.query(input, call),
          api.project.getTechStack.query(input, call).then(table => table.rows),
          api.project.getArchitecture.query(input, call),
        ]);
    const lines = [
      ...[
        ["项目背景", project.background],
        ["项目目标", project.objective],
        ["项目范围", project.scope],
        ["完成标准", isBrowserProject(projectId) ? overview.acceptance : project.acceptance],
      ].map(([label, value]) => "### " + label + "\n" + (value || "—")),
      "### 关键事项",
      ...keyItems.map((v, i) => i + 1 + ". " + v.text),
      "### 项目成员",
      ...detail.members.map(
        m =>
          "- " +
          (m.displayName || m.username) +
          (m.userId === project.ownerUserId ? "（项目负责人）" : "")
      ),
    ];
    for (const [section, label] of diagramSections) {
      lines.push("### " + label);
      for (const img of architecture[section]) {
        const path = "架构图片/" + filename(img.id) + "_" + filename(img.name);
        if (format === "zip" && images)
          await attach(path, isBrowserProject(projectId) ? readArchitectureImage(userId, projectId, img.id) : (async () => {
            const response = await fetch(architectureImageUrl(projectId, img.id), { credentials: "include", signal });
            if (!response.ok) throw Error("架构图片无法读取：" + img.name);
            return response.blob();
          })());
        lines.push("- " + (format === "zip" && images ? path : img.name));
      }
    }
    lines.push(
      "### 技术栈选型",
      ...stack.map(
        row =>
          "- " +
          [row.item, row.selection, row.version, row.purpose]
            .filter(Boolean)
            .join(" · ")
      )
    );
    sections.set("overview", lines);
  }
  if (has("plan") || has("requirements")) {
    const [requirements, plan] = await Promise.all([
      api.requirement.list.query(input, call),
      flags.projectPlan ? api.projectPlan.list.query(input, call) : null,
    ]);
    const { tasks, groups, byRequirement } = projectSchedule(
      requirements,
      plan,
      planLocal
    );
    const taskLine = (t: (typeof tasks)[number]) =>
      "- " +
      t.title +
      " · " +
      statusText(t.status) +
      " · " +
      [t.ownerName, ...(t.collaborators ?? []).map(person => person.displayName || person.username)]
        .filter(Boolean)
        .join("、") +
      " · " +
      (t.plannedStartDate || "待定") +
      " — " +
      (t.plannedEndDate || "待定") +
      (t.notes ? "\n  备注：" + t.notes : "");
    if (has("requirements"))
      sections.set(
        "requirements",
        groups.flatMap(group =>
          group.rows.flatMap(r => {
            const children = byRequirement.get(r.id) ?? [];
            return [
              "### " + r.code + " " + r.title,
              group.stage + " · " + statusText(requirementStatus(children)),
              ...children.map(taskLine),
            ];
          })
        )
      );
    if (has("plan")) {
      const lines = groups.flatMap(group => [
        "### " + group.stage + " · " + group.percent + "%",
        ...group.rows.map(
          r =>
            "- " +
            r.title +
            " · " +
            statusText(requirementStatus(byRequirement.get(r.id) ?? []))
        ),
      ]);
      sections.set("plan", [...lines, "### 任务安排", ...tasks.map(taskLine)]);
    }
  }
  if (has("risks")) {
    const meta = local<RiskExtras>("riskExtras", {});
    const risks = await api.projectRisk.list.query(input, call);
    const people = await api.projectRisk.people.query(input, call);
    const lines: string[] = [];
    for (const risk of risks.filter(r => !isBrowserProject(projectId) || !meta[r.id]?.hidden)) {
      const roster = people.risks.find(row => row.riskId === risk.id);
      const level = { high: "高风险", medium: "中风险", low: "低风险" }[
        risk.likelihood
      ];
      lines.push(
        "### " + risk.description,
        [
          level,
          { open: "待处理", mitigating: "跟进中", closed: "已关闭" }[
            risk.status
          ],
          roster?.displayName || roster?.username || name(risk.ownerUserId),
          ...(roster?.collaborators ?? []).map(person => person.displayName || person.username),
        ].join(" · "),
        "应对：" + (risk.mitigation || "—")
      );
      if (!isBrowserProject(projectId)) {
        const root = `/api/project-risk-images/${projectId}/${risk.id}`;
        const response = await fetch(root, { credentials: "same-origin", signal });
        if (!response.ok) throw Error("无法读取服务端风险图片，请重试导出");
        const snapshot = await response.json() as { images: { key: string; name: string }[] };
        for (const image of snapshot.images) {
          const path = `风险图片/${risk.id}_${filename(image.key)}_${filename(image.name)}`;
          if (format === "zip" && images) await attach(path, (async () => {
            const file = await fetch(`${root}/images/${encodeURIComponent(image.key)}`, { credentials: "same-origin", signal });
            if (!file.ok) throw Error("无法读取风险图片：" + image.name);
            return file.blob();
          })());
          lines.push("- " + (format === "zip" && images ? path : image.name));
        }
      }
      for (const img of meta[risk.id]?.images || []) {
        const path =
          "风险图片/" +
          risk.id +
          "_" +
          filename(img.id) +
          "_" +
          filename(img.name);
        if (format === "zip" && images)
          await attach(path, readRiskImage(userId, projectId, risk.id, img.id));
        lines.push("- " + (format === "zip" && images ? path : img.name));
      }
    }
    sections.set("risks", lines);
  }
  if (has("library")) {
    const files = await api.projectMemory.listSources.query(
      { projectId, includeArchived: false },
      call
    );
    const meta = local<FileExtras>("libraryFiles", {});
    const active = (id: string) => !meta[id]?.deletedAt && !meta[id]?.purged;
    const lines: string[] = [];
    for (const file of files.items.filter(f => active(String(f.id)))) {
      const id = String(file.id),
        stage = meta[id]?.stage || "其他";
      lines.push("- " + file.title + " · " + stage);
      if (format !== "zip" || !files.canReadRaw) continue;
      const path =
        "资料/" +
        filename(stage) +
        "/" +
        id +
        "_" +
        filename(file.originalFileName || file.title);
      if (file.storageKey) {
        const res = await fetch("/api/project-files/" + id + "/download", {
          signal,
          credentials: "same-origin",
        });
        if (!res.ok) throw Error("无法读取原文件：" + file.title);
        await attach(path, res.blob());
      } else if (file.sourceType === "note" || file.contentText) {
        const original = await readLibraryBlob(userId, projectId, id);
        if (original || file.contentText)
          await attach(
            original || /\.(md|markdown|txt|csv)$/i.test(path)
              ? path
              : path + ".txt",
            Promise.resolve(original || new Blob([file.contentText || ""]))
          );
      }
    }
    if (files.canReadRaw)
      for (const file of local<LocalFile[]>("libraryLocalFiles", []).filter(f =>
        active(f.id)
      )) {
        const stage = meta[file.id]?.stage || "其他";
        lines.push("- " + file.name + " · " + stage);
        if (format === "zip") {
          const path =
            "资料/" +
            filename(stage) +
            "/" +
            filename(file.id) +
            "_" +
            filename(file.name);
          const original = await readLibraryBlob(userId, projectId, file.id);
          if (!original && file.previewContent !== undefined) {
            await attach(
              path + ".预览.txt",
              Promise.resolve(
                new Blob([file.previewContent], {
                  type: "text/plain;charset=utf-8",
                })
              )
            );
          } else {
            await attach(path, Promise.resolve(original));
          }
        }
      }
    sections.set("library", lines);
  }
  if (has("repositories")) {
    const records = local<RepositoryRecord[]>("libraryRepos", []);
    const remote = flags.projectGithubSync
      ? await api.githubIntegration.listRepositories.query(input, call)
      : [];
    const repos = [
      ...records.filter(r => !r.id.startsWith("github:")),
      ...remote
        .filter(r => r.status === "active")
        .map(r => {
          const saved = records.find(x => x.id === "github:" + r.id);
          return {
            ...saved,
            name: saved?.name || r.name,
            url: "https://github.com/" + r.owner + "/" + r.name,
            branch: r.defaultBranch,
          };
        }),
    ];
    sections.set(
      "repositories",
      repos
        .filter(r => !r.deletedAt && !r.purged)
        .map(
          r =>
            "- " +
            [r.name, r.url, r.branch, r.maintainer, r.description]
              .filter(Boolean)
              .join(" · ")
        )
    );
  }
  if (history) {
    const historyLines = (overview.reviews || []).flatMap(batch => [
      "### " + new Date(batch.time).toLocaleString("zh-CN"),
      "来源：" + batch.sources.join("、"),
      ...batch.items.map(
        item =>
          "- " +
          (item.accepted ? "已采用" : "未采用") +
          " · " +
          item.label +
          " · " +
          item.content +
          (item.note ? "\n  说明：" + item.note : "")
      ),
    ]);
    if (
      flags.projectAiOrganizerAvailable &&
      flags.projectMemoryWrite &&
      flags.projectDocumentParseAvailable
    ) {
      const captured = new Set((overview.reviews || []).map(r => r.id));
      let cursor: number | undefined;
      do {
        const page = await api.projectMemory.aiReviewQueue.query(
          { projectId, view: "processed", scope: "all", limit: 100, cursor },
          call
        );
        for (const item of page.items) {
          if (captured.has("server-" + item.aiRunId)) continue;
          const type = item.candidateType as ReviewType;
          historyLines.push(
            "- " +
              (item.status === "accepted" ? "已采用" : "未采用") +
              " · " +
              (candidateKinds[type]?.[1] || item.candidateType) +
              " · " +
              (candidateKinds[type]
                ? contentText(type, item.payloadJson)
                : item.sourceTitle)
          );
        }
        cursor = page.nextCursor ?? undefined;
      } while (cursor !== undefined);
    }
    sections.set("history", historyLines);
  }
  signal.throwIfAborted();
  const presentation = presentationValues(
    detail,
    local<Presentation>("presentation", {})
  );
  const heading =
    "# " +
    project.name +
    "\n\n" +
    project.code +
    " · " +
    presentation.stage +
    " · " +
    presentation.status;
  const docs = [
    ...exportModules,
    ["history", "AI整理历史", "07_AI整理历史.md"] as const,
  ].filter(([key]) => sections.has(key));
  const part = (key: Section | "history") =>
    sections.get(key)?.filter(Boolean).join("\n\n") || "暂无记录";
  const encoder = new TextEncoder();
  const zipEntries: ZipEntry[] = docs.map(([key, title, path]) => ({
    name: path,
    data: encoder.encode(
      "# " + title + "\n\n" + project.name + "\n\n" + part(key)
    ),
  }));
  const content =
    format === "md"
      ? new Blob(
          [
            [
              heading,
              ...docs.map(([key, title]) => "## " + title + "\n\n" + part(key)),
            ].join("\n\n"),
          ],
          { type: "text/markdown;charset=utf-8" }
        )
      : new Blob(
          [
            new Uint8Array(
              createStoredZip([
                {
                  name: "项目汇总.md",
                  data: encoder.encode(
                    heading + "\n\n" + docs.map(d => "- " + d[2]).join("\n")
                  ),
                },
                ...zipEntries,
                ...extras,
              ])
            ).buffer,
          ],
          { type: "application/zip" }
        );
  return {
    blob: content,
    name: exportProjectFilename(project, format),
  };
}
