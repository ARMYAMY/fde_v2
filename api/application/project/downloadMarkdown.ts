import {
  exportProjectFilename,
  type ProjectExportExecution,
} from "../../../contracts/projectExport";
import type { ProjectActor } from "../../../domain/project/access";
import { requireExportInventory } from "./exportInventory";
import { getExportHistoryBody } from "./exportAiHistory";
import { buildProjectSections, renderProjectMarkdown } from "./exportMarkdown";

export function prepareMarkdown(
  actor: ProjectActor,
  input: ProjectExportExecution
) {
  const inventory = requireExportInventory(actor, input);
  const historyBody = input.history
    ? getExportHistoryBody(actor, input)
    : undefined;
  const sections = buildProjectSections(inventory, input, { historyBody });
  return {
    name: exportProjectFilename(inventory.project, "md"),
    content: renderProjectMarkdown(sections),
  };
}
