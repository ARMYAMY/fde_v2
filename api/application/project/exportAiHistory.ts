import { TRPCError } from "@trpc/server";
import { readExportHistory } from "../../../db/repositories/project/exportAiHistory";
import { canEditProject, type ProjectActor } from "../../../domain/project/access";
import { historyBatch, historyReview } from "../../../domain/project/exportAiHistory";
import { assertAiAudience, assertProjectMemoryAiEnabled } from "../../services/featureFlags";

export function getExportHistoryBody(actor: ProjectActor, input: { projectId: number; history: boolean }): string {
  if (!input.history) return "";
  assertProjectMemoryAiEnabled();
  try {
    return readExportHistory(input.projectId, reader => {
      const current = reader.account(actor.id);
      if (current?.status !== "approved") throw new TRPCError({ code: "FORBIDDEN", message: "账号不可用" });
      assertAiAudience(current);
      const project = reader.project(current);
      if (!project) throw new TRPCError({ code: "NOT_FOUND", message: "项目不存在或无权访问" });
      if (!canEditProject(current, project, reader.member(current.id) ?? null))
        throw new TRPCError({ code: "FORBIDDEN", message: "没有导出项目整理历史的权限" });

      const batches = reader.batches();
      if (!batches.length) return "暂无记录";
      const sources = new Map(reader.sources().map(source => [source.id, source]));
      const grouped = new Map<number, string[]>();
      let before: number | undefined;
      for (;;) {
        const page = reader.page(before);
        if (!page.length) break;
        for (const row of page) {
          const source = sources.get(row.sourceId);
          if (!source) continue;
          // Never export a payload that claims a different source than the scoped row.
          if (row.payload?.sourceDocumentId != null && row.payload.sourceDocumentId !== source.id) continue;
          const items = grouped.get(row.runId) ?? [];
          items.push(historyReview(row, source));
          grouped.set(row.runId, items);
        }
        before = page[page.length - 1].id;
      }
      const sections: string[] = [];
      for (const batch of batches) {
        const items = grouped.get(batch.id);
        if (!items) continue;
        const visible = [...new Set(batch.sourceIds)].flatMap(id => {
          const source = sources.get(id);
          return source ? [source] : [];
        });
        sections.push(historyBatch(batch, visible), items.join("\n\n"));
      }
      return sections.join("\n\n") || "暂无记录";
    });
  } catch (error) {
    if (error instanceof TRPCError) throw error;
    throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "读取 AI 整理历史失败，请重试" });
  }
}
