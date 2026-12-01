import { useEffect, useRef, useState } from "react";
import type { SetStateAction } from "react";
import { TRPCClientError } from "@trpc/client";
import { Plus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/common/AppConfirm";
import { useNotify } from "@/components/common/AppNotifications";
import { trpc } from "@/providers/trpc";
import type { RouterOutputs } from "@/providers/trpc";
import { EditableText } from "./EditableText";
import type { OverviewExtras } from "./OverviewData";
import { useProjectLocal } from "./localState";
import { isBrowserProject } from "./demo/enabled";

type Item = RouterOutputs["project"]["listKeyItems"][number];
const emptyPending: { key: string | null } = { key: null };
const uncertain = (error: unknown) =>
  !(error instanceof TRPCClientError && error.data?.code);

function SharedCard({
  item,
  index,
  canEdit,
  onChanged,
}: {
  item: Item;
  index: number;
  canEdit: boolean;
  onChanged: (row: Item) => void;
}) {
  const utils = trpc.useUtils();
  const notify = useNotify();
  const confirm = useConfirm();
  const update = trpc.project.updateKeyItem.useMutation();
  const remove = trpc.project.deleteKeyItem.useMutation();
  const editVersion = useRef(item.version);
  const pendingEdit = useRef<{
    text: string;
    version: number;
    operationId: string;
  } | null>(null);
  const pendingDelete = useRef<{ version: number; operationId: string } | null>(
    null
  );
  const deleting = useRef(false);
  const [busy, setBusy] = useState(false);
  return (
    <article className="fo-key-card">
      <span className="text-sm leading-6 text-zinc-400">{index + 1}.</span>
      <div className="min-w-0 flex-1">
        <EditableText
          label={"关键事项 " + (index + 1)}
          value={item.text}
          compact
          limit={200}
          editable={canEdit && !busy}
          onEditStart={() => {
            editVersion.current = item.version;
            pendingEdit.current = null;
          }}
          onSave={async text => {
            const version = editVersion.current;
            if (
              !pendingEdit.current ||
              pendingEdit.current.text !== text ||
              pendingEdit.current.version !== version
            )
              pendingEdit.current = {
                text,
                version,
                operationId: crypto.randomUUID(),
              };
            const input = {
              projectId: item.projectId,
              key: item.key,
              text,
              expectedVersion: version,
              operationId: pendingEdit.current.operationId,
            };
            let result: Item;
            try {
              result = await update.mutateAsync(input);
            } catch (error) {
              if (!uncertain(error)) throw error;
              const actual = await utils.client.project.getKeyItem
                .query({ projectId: item.projectId, key: item.key })
                .catch(() => null);
              if (
                !actual ||
                actual.deletedAt ||
                actual.lastOperation !== input.operationId ||
                actual.version !== version + 1
              )
                throw error;
              result = actual;
            }
            pendingEdit.current = null;
            onChanged(result);
          }}
        />
      </div>
      {canEdit && (
        <button
          aria-label={"删除关键事项 " + (index + 1)}
          disabled={busy || update.isPending}
          className="text-zinc-400 hover:text-red-600 disabled:opacity-40"
          onClick={async () => {
            if (deleting.current) return;
            deleting.current = true;
            try {
              if (
                !(await confirm({
                  title: "删除这条关键事项？",
                  details: (
                    <p className="break-words text-base leading-6">
                      {item.text}
                    </p>
                  ),
                  confirmLabel: "删除",
                  tone: "danger",
                }))
              )
                return;
              setBusy(true);
              if (
                !pendingDelete.current ||
                pendingDelete.current.version !== item.version
              )
                pendingDelete.current = {
                  version: item.version,
                  operationId: crypto.randomUUID(),
                };
              const input = {
                projectId: item.projectId,
                key: item.key,
                expectedVersion: item.version,
                operationId: pendingDelete.current.operationId,
              };
              let result: Item;
              try {
                result = await remove.mutateAsync(input);
              } catch (error) {
                if (!uncertain(error)) throw error;
                const actual = await utils.client.project.getKeyItem
                  .query({ projectId: item.projectId, key: item.key })
                  .catch(() => null);
                if (!actual?.deletedAt) throw error;
                result = actual;
              }
              onChanged(result);
              notify.success("已删除");
            } catch (error) {
              notify.error(
                uncertain(error) ? "删除结果未确认" : "删除失败",
                uncertain(error)
                  ? "请恢复连接后重试，将核对同一条事项，原卡片暂时保留。"
                  : error instanceof Error
                    ? error.message
                    : "请重试，原卡片已保留"
              );
            } finally {
              deleting.current = false;
              setBusy(false);
            }
          }}
        >
          <X className="size-4" />
        </button>
      )}
    </article>
  );
}

export function OverviewKeyItems({
  projectId,
  canEdit,
  model,
  save,
}: {
  projectId: number;
  canEdit: boolean;
  model: OverviewExtras;
  save: (next: SetStateAction<OverviewExtras>) => void;
}) {
  const mock = isBrowserProject(projectId);
  const utils = trpc.useUtils();
  const query = trpc.project.listKeyItems.useQuery(
    { projectId },
    {
      enabled: !mock,
      retry: false,
      refetchOnWindowFocus: false,
      refetchOnReconnect: false,
    }
  );
  const create = trpc.project.createKeyItem.useMutation();
  const confirm = useConfirm();
  const notify = useNotify();
  const [pending, setPending] = useProjectLocal(
    projectId,
    "pendingKeyItemCreate",
    emptyPending
  );
  useEffect(() => {
    if (
      !mock &&
      pending.key &&
      query.data?.some(item => item.key === pending.key)
    )
      setPending(emptyPending);
  }, [mock, pending.key, query.data, setPending]);
  const adding = useRef(false);
  const [busy, setBusy] = useState(false);
  function changed(row: Item) {
    utils.project.listKeyItems.setData({ projectId }, previous => {
      const rows = (previous ?? []).filter(i => i.key !== row.key);
      if (!row.deletedAt) rows.push(row);
      return rows.sort(
        (a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id - b.id
      );
    });
    void utils.project.getOverview.invalidate({ projectId });
    void utils.project.get.invalidate({ projectId });
    void utils.project.list.invalidate();
  }
  async function add() {
    if (adding.current || !canEdit) return;
    if (mock) {
      save(prev => ({
        ...prev,
        keyItems: [
          ...prev.keyItems,
          { id: crypto.randomUUID(), text: "新关键事项" },
        ],
      }));
      return;
    }
    adding.current = true;
    setBusy(true);
    try {
      const key = pending.key ?? crypto.randomUUID();
      // Persist the identity before sending. Refresh/retry uses the same creation.
      setPending({ key });
      let row: Item;
      try {
        row = await create.mutateAsync({ projectId, key, text: "新关键事项" });
      } catch (error) {
        if (!uncertain(error)) throw error;
        const actual = await utils.client.project.getKeyItem
          .query({ projectId, key })
          .catch(() => null);
        if (!actual) throw error;
        row = actual;
      }
      changed(row);
      setPending(emptyPending);
      notify.success(row.deletedAt ? "该事项已被删除，未重复新增" : "已保存");
    } catch (error) {
      notify.error(
        "新增未完成",
        error instanceof Error ? error.message : "请重试"
      );
    } finally {
      adding.current = false;
      setBusy(false);
    }
  }
  return (
    <>
      <div className="mb-3 flex items-center justify-between">
        <h2 className="font-semibold">关键事项</h2>
        {canEdit && (
          <Button
            variant="outline"
            size="sm"
            disabled={
              busy ||
              (!mock && (query.isError || query.isLoading || !!pending.key))
            }
            onClick={() => void add()}
          >
            <Plus />
            添加关键事项
          </Button>
        )}
      </div>
      <div
        className="fo-key-list"
        role="region"
        aria-label="关键事项卡片"
        tabIndex={0}
      >
        {!mock && query.isLoading && (
          <p role="status" className="text-sm text-zinc-500">
            正在加载关键事项…
          </p>
        )}
        {!mock && query.isError && (
          <p role="alert" className="text-sm text-red-600">
            {query.error.message}
            <button
              className="ml-2 underline"
              onClick={() => void query.refetch()}
            >
              重试读取
            </button>
          </p>
        )}
        {!mock &&
          query.data?.map((item, i) => (
            <SharedCard
              key={item.key}
              item={item}
              index={i}
              canEdit={canEdit}
              onChanged={changed}
            />
          ))}
        {!mock &&
          pending.key &&
          !query.data?.some(item => item.key === pending.key) && (
            <article className="fo-key-card">
              <span className="text-sm leading-6 text-zinc-400">
                {(query.data?.length ?? 0) + 1}.
              </span>
              <div className="min-w-0 flex-1 text-sm">
                新关键事项
                <span className="ml-2 text-zinc-500">
                  {busy ? "正在保存…" : "新增结果尚未确认"}
                </span>
              </div>
              {canEdit && (
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={busy}
                  onClick={() => void add()}
                >
                  重试新增
                </Button>
              )}
            </article>
          )}
        {mock &&
          model.keyItems.map((item, i) => (
            <article key={item.id} className="fo-key-card">
              <span className="text-sm leading-6 text-zinc-400">{i + 1}.</span>
              <div className="min-w-0 flex-1">
                <EditableText
                  label={"关键事项 " + (i + 1)}
                  value={item.text}
                  compact
                  limit={200}
                  editable={canEdit}
                  onSave={text =>
                    save(prev => ({
                      ...prev,
                      keyItems: prev.keyItems.map(r =>
                        r.id === item.id ? { ...r, text } : r
                      ),
                    }))
                  }
                />
              </div>
              {canEdit && (
                <button
                  aria-label={"删除关键事项 " + (i + 1)}
                  className="text-zinc-400 hover:text-red-600"
                  onClick={async () => {
                    if (
                      await confirm({
                        title: "删除这条关键事项？",
                        details: (
                          <p className="break-words text-base leading-6">
                            {item.text}
                          </p>
                        ),
                        confirmLabel: "删除",
                        tone: "danger",
                      })
                    )
                      save(prev => ({
                        ...prev,
                        keyItems: prev.keyItems.filter(r => r.id !== item.id),
                      }));
                  }}
                >
                  <X className="size-4" />
                </button>
              )}
            </article>
          ))}
        {(mock
          ? !model.keyItems.length
          : query.isSuccess && !query.data.length && !pending.key) && (
          <p className="text-sm text-zinc-400">暂无关键事项</p>
        )}
        {!mock && model.keyItems.length > 0 && (
          <details className="mt-3 text-sm text-zinc-500">
            <summary className="cursor-pointer">
              本机旧关键事项（未同步）
            </summary>
            <p className="my-2">仅供人工核对和复制，不会自动写入共享事项。</p>
            <ol className="space-y-2">
              {model.keyItems.map((item, i) => (
                <li className="whitespace-pre-wrap break-words" key={item.id}>
                  {i + 1}. {item.text}
                </li>
              ))}
            </ol>
          </details>
        )}
      </div>
    </>
  );
}
