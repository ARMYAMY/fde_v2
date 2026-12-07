import { useState } from "react";
import { TRPCClientError } from "@trpc/client";
import { trpc } from "@/providers/trpc";

type TitleNotice = { title: string; message: string };
type SavedTitle = { id: number; title: string; duplicateCodes: string[] };

function duplicateMessage(codes: string[]) {
  return "本项目已有同名需求：" + codes.join("、");
}

export function useRequirementTitles(projectId: number) {
  const { client } = trpc.useUtils();
  const [notices, setNotices] = useState<Record<number, TitleNotice | undefined>>({});

  function lookup(title: string, excludeRequirementId?: number) {
    return client.requirement.duplicateTitleCodes.query({ projectId, title, excludeRequirementId });
  }

  function remember(id: number, title: string, codes: string[]) {
    setNotices(previous => {
      if (!codes.length && !previous[id]) return previous;
      return {
        ...previous,
        [id]: codes.length ? { title: title.trim(), message: duplicateMessage(codes) } : undefined,
      };
    });
  }

  async function checkUnchanged(id: number, title: string) {
    remember(id, title, await lookup(title, id));
  }

  async function save<T extends SavedTitle>(
    title: string,
    write: () => Promise<T>,
    excludeRequirementId?: number
  ) {
    try {
      const saved = await write();
      remember(saved.id, saved.title, saved.duplicateCodes);
      return saved;
    } catch (error) {
      if (!(error instanceof TRPCClientError) || error.data?.code !== "CONFLICT") throw error;
      // The write failed. A fresh advisory read may add context, but never replay the write.
      const codes = await lookup(title, excludeRequirementId).catch(() => []);
      const detail = codes.length ? "。" + duplicateMessage(codes) : "";
      throw new Error("本次未保存。" + error.message + detail, { cause: error });
    }
  }

  return { notices, checkUnchanged, save };
}

export type RequirementTitles = ReturnType<typeof useRequirementTitles>;
