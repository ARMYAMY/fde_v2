import { TRPCError } from "@trpc/server";
import { randomUUID } from "node:crypto";
import { exportModules, exportProjectFilename, type ProjectExportExecution } from "../../../contracts/projectExport";
import { libraryFileLimit } from "../../../contracts/libraryUpload";
import { architectureLimits } from "../../../contracts/projectArchitecture";
import type { ProjectActor } from "../../../domain/project/access";
import { createZipPaths } from "../../../domain/project/exportZipPaths";
import { recordZipAudit } from "../../../db/repositories/project/exportZipAudit";
import { acquireZipSlot, prepareZip, streamZip, type PackageEntry } from "../../core/project/projectZip";
import { isLibraryOriginalKey } from "../../core/project/cleanLibraryOriginal";
import { projectFileRoot } from "../../core/project/projectFileRoot";
import { requireExportInventory } from "./exportInventory";
import { buildProjectSections, renderProjectMarkdown } from "./exportMarkdown";
import { assertAiAudience, assertProjectMemoryAiEnabled } from "../../services/featureFlags";
import { getExportHistoryBody } from "./exportAiHistory";
import { architectureImage } from "./architecture";
import { readRiskImage } from "./riskImages";
import { downloadLibraryOriginal } from "./libraryDownload";

function invalidFile(): never {
  throw new TRPCError({ code: "CONFLICT", message: "原件信息不完整或已变化，请核对资料后重新导出" });
}

function buildEntries(
  inventory: ReturnType<typeof requireExportInventory>,
  input: ProjectExportExecution,
  actor: ProjectActor,
  refreshActor: () => Promise<ProjectActor>
) {
  const { projectId, selected } = input;
  const paths = createZipPaths();
  const imagePaths = new Map<string, string>();
  const assets: PackageEntry[] = [];
  if (selected.includes("library")) {
    for (const source of inventory.sources) {
      const { storageKey, fileSize, fileSha256 } = source;
      if (!storageKey) continue; // Notes and legacy records are described by the Markdown chapter.
      if (!inventory.canReadRaw)
        throw new TRPCError({ code: "FORBIDDEN", message: "没有资料原件下载权限" });
      if (source.projectId !== projectId || !isLibraryOriginalKey(storageKey) ||
          !storageKey.startsWith(projectId + "/") || !fileSize || fileSize > libraryFileLimit) invalidFile();
      const original = source.originalFileName || storageKey;
      if (!/\.[a-z0-9]+$/i.test(original)) invalidFile();
      assets.push({
        path: paths.library(source.title, original, source.materialStage),
        size: fileSize,
        async read() {
          const file = await downloadLibraryOriginal(source.id, projectFileRoot(), refreshActor,
            { projectId, storageKey, fileSize, fileSha256 });
          return file.bytes;
        },
      });
    }
  }
  if (input.images && selected.includes("overview")) {
    for (const picture of inventory.architecture) {
      if (picture.projectId !== projectId || !picture.storageKey.startsWith("architecture/" + projectId + "/") ||
          picture.size <= 0 || picture.size > architectureLimits.fileBytes) invalidFile();
      const path = paths.architecture(picture.name);
      imagePaths.set("architecture:" + picture.key, path);
      assets.push({ path, size: picture.size, async read() {
        return (await architectureImage(await refreshActor(), projectId, picture.key)).bytes;
      } });
    }
  }
  if (input.images && selected.includes("risks")) {
    for (const picture of inventory.riskImages) {
      if (picture.projectId !== projectId || !picture.storageKey.startsWith("risk-images/" + projectId + "/") ||
          picture.size <= 0 || picture.size > architectureLimits.fileBytes) invalidFile();
      const path = paths.risk(picture.name);
      imagePaths.set("risk:" + picture.riskId + ":" + picture.key, path);
      assets.push({ path, size: picture.size, async read() {
        const scope = { projectId, riskId: picture.riskId, key: picture.key };
        return (await readRiskImage(await refreshActor(), scope)).bytes;
      } });
    }
  }
  const historyBody = input.history ? getExportHistoryBody(actor, input) : undefined;
  const sections = buildProjectSections(inventory, input, { imagePaths, historyBody });
  const docs: PackageEntry[] = [];
  function document(path: string, content: string) {
    docs.push({ path, size: Buffer.byteLength(content), read: async () => Buffer.from(content) });
  }
  document("项目汇总.md", renderProjectMarkdown(sections));
  for (const section of sections) {
    if (section.key === "basic") continue;
    const path = section.key === "history" ? "07_AI整理历史.md"
      : exportModules.find(([id]) => id === section.key)?.[2];
    if (!path) invalidFile();
    document(path, section.body);
  }
  return [...docs, ...assets];
}

export async function exportProjectZip(
  input: ProjectExportExecution,
  actor: ProjectActor,
  session: () => Promise<ProjectActor | null>,
  signal: AbortSignal
) {
  const requestId = randomUUID();
  const release = await acquireZipSlot(actor.id, signal);
  async function refreshActor() {
    signal.throwIfAborted();
    const current = await session();
    if (!current || current.id !== actor.id)
      throw new TRPCError({ code: "UNAUTHORIZED", message: "登录状态已变化，请重新登录" });
    return current;
  }
  async function verify() {
    const current = await refreshActor();
    requireExportInventory(current, input);
    if (input.history) {
      assertProjectMemoryAiEnabled();
      assertAiAudience(current);
    }
  }
  function finish(outcome: "sent" | "cancelled" | "failed") {
    release();
    try {
      recordZipAudit(actor.id, input.projectId, requestId, outcome);
    } catch {
      console.error("project_zip_audit_failed", { requestId, outcome });
    }
  }
  let archive: Awaited<ReturnType<typeof prepareZip>> | undefined;
  try {
    const current = await refreshActor();
    const inventory = requireExportInventory(current, input);
    recordZipAudit(actor.id, input.projectId, requestId, "started");
    const entries = buildEntries(inventory, input, current, refreshActor);
    archive = await prepareZip(entries, signal);
    await verify();
    recordZipAudit(actor.id, input.projectId, requestId, "prepared", { files: entries.length, bytes: archive.size });
    return {
      name: exportProjectFilename(inventory.project, "zip"),
      size: archive.size,
      stream: streamZip(archive, signal, verify, finish),
    };
  } catch (error) {
    try {
      await archive?.file.close();
    } finally {
      finish(signal.aborted ? "cancelled" : "failed");
    }
    throw error;
  }
}
