import { useEffect, useState } from "react";
import { useSearchParams, Link } from "react-router";
import { Inbox, Plus, RefreshCw } from "lucide-react";
import type { InboxItem, InboxQuery } from "@contracts/accessInbox";
import { useAuth } from "@/hooks/useAuth";
import { trpc } from "@/providers/trpc";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { useNotify } from "@/components/common/AppNotifications";
import { useConfirm } from "@/components/common/AppConfirm";
import { AccessApplication } from "@/components/AccessApplication";

const tabs = { pending: "待我审批", mine: "我的申请", processed: "已处理", all: "全部申请" };
const statuses = { pending: "待审批", approved: "已同意", rejected: "已拒绝", cancelled: "已取消" };
type View = InboxQuery["view"];

function Decision({ item, refresh, note, setNote }: {
  item: InboxItem; refresh: () => void; note: string; setNote: (text: string) => void;
}) {
  const confirm = useConfirm();
  const notify = useNotify();
  const decide = trpc.accessRequest.decide.useMutation();
  const delegate = trpc.accessRequest.decideForOwner.useMutation();
  const busy = decide.isPending || delegate.isPending;
  const onBehalf = item.delegation ? "代 " + item.delegation.name + " " : "";
  const blocked = busy || (item.requiresReason && !note.trim());
  async function send(decision: "approved" | "rejected") {
    if (blocked) return;
    const label = decision === "approved" ? "同意" : "拒绝";
    if (!await confirm({
      title: onBehalf + label + "访问申请？",
      description: item.applicant + " · " + (item.name || "申请 #" + item.id),
      details: decision === "approved"
        ? item.objectType === "project" ? "授权查看本项目及关联报价和合同，不授予编辑权。" : "仅授权查看该客户主档，不包含关联项目。"
        : "拒绝后，申请人可以重新申请。",
      confirmLabel: "确认" + label,
    })) return;
    try {
      const payload = { requestId: item.id, decision, note: note.trim() };
      if (item.delegation) {
        await delegate.mutateAsync({ ...payload, expectedOwnerId: item.delegation.ownerId });
      } else {
        await decide.mutateAsync(payload);
      }
      setNote("");
      notify.success("已" + label + "访问申请");
    } catch (error) {
      notify.error("请核对当前处理状态", error instanceof Error ? error.message : "请刷新后重试");
    } finally {
      refresh();
    }
  }
  return <div className="mt-4 flex flex-col gap-3 border-t pt-4 sm:flex-row sm:items-end">
    <Textarea aria-label="处理意见" rows={2} maxLength={500} value={note} disabled={busy}
      className="min-h-16 flex-1" onChange={event => setNote(event.target.value)}
      placeholder={item.requiresReason ? "无负责人客户，请填写兜底处理原因（必填）" : "处理意见（选填）"} />
    <div className="flex justify-end gap-2">
      <Button variant="outline" disabled={blocked} onClick={() => void send("rejected")}>拒绝</Button>
      <Button disabled={blocked} onClick={() => void send("approved")}>{busy ? "处理中…" : "同意"}</Button>
    </div>
  </div>;
}

function InboxList({ view }: { view: View }) {
  // Keep drafts only for this mounted account/view. Errors can unmount a card.
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const noteProps = (key: string) => ({
    note: drafts[key] ?? "",
    setNote: (text: string) => setDrafts(previous => {
      const next = { ...previous };
      if (text) next[key] = text;
      else delete next[key];
      return next;
    }),
  });
  const [pages, setPages] = useState<number[]>([]);
  const utils = trpc.useUtils();
  const query = trpc.accessRequest.inbox.useQuery({ view, cursor: pages.at(-1), limit: 12 },
    { retry: false, staleTime: 0, refetchInterval: 60_000 });
  const liveBadge = query.data?.pendingCount;
  useEffect(() => {
    if (liveBadge != null && !query.isFetching && !query.isError) {
      utils.accessRequest.pendingCount.setData(undefined, { pendingCount: liveBadge });
    }
  }, [liveBadge, query.isFetching, query.isError, utils]);
  const refresh = () => {
    setPages([]);
    void utils.accessRequest.inbox.invalidate();
    void utils.accessRequest.pendingCount.invalidate();
  };
  if (query.isLoading) return <p role="status">正在读取申请…</p>;
  if (query.isError || !query.data) return <div role="alert">暂时无法读取申请。<Button variant="link" onClick={() => void query.refetch()} disabled={query.isFetching}>重试</Button></div>;
  const { items, total, pendingCount, nextCursor } = query.data;
  return <section aria-label={tabs[view]} className="space-y-3">
    <div className="flex items-center justify-between text-sm text-zinc-500">
      <span>共 {total} 条 · 待我审批 {pendingCount} 条</span>
      <Button size="sm" variant="ghost" onClick={refresh} disabled={query.isFetching}><RefreshCw className="size-4" />刷新</Button>
    </div>
    {!items.length && <div role="status" className="rounded-xl border bg-white py-14 text-center text-sm text-zinc-500">
      <Inbox className="mx-auto mb-2 size-6" />{pages.length ? "本页已无记录" : view === "pending" ? "暂无待审批的申请" : "暂无记录"}
    </div>}
    {items.map(item => <article key={item.id} className="min-w-0 space-y-2 rounded-xl border bg-white p-4 shadow-sm sm:p-5">
      <div className="flex items-start justify-between gap-4">
        <h2 className="break-all font-semibold">{item.name || "对象暂不可见"}</h2>
        <span className="shrink-0 rounded-full bg-zinc-100 px-2.5 py-1 text-xs">{statuses[item.status]}</span>
      </div>
      <p className="break-all text-xs text-zinc-500">{item.objectType === "customer" ? "客户" : "项目"} · 申请 #{item.id} · {item.applicant} · {new Date(item.createdAt * 1000).toLocaleString("zh-CN")}</p>
      <p className="whitespace-pre-wrap break-all text-sm">{item.reason}</p>
      {item.processedAt && <p className="break-all text-sm text-zinc-600">处理人 {item.processor}{item.representedOwner && "（代 " + item.representedOwner + " 审批）"} · {new Date(item.processedAt * 1000).toLocaleString("zh-CN")}{item.note && " · " + item.note}</p>}
      {item.delegation && <p className="text-sm text-amber-800">将代 {item.delegation.name} 审批，记录会保留你的姓名。</p>}
      {item.canDecide && <Decision key={item.delegation?.ownerId ?? "direct"} item={item} refresh={refresh}
        {...noteProps(item.id + "-" + (item.delegation?.ownerId ?? (item.requiresReason ? "fallback" : "direct")))} />}
    </article>)}
    {(pages.length > 0 || nextCursor !== null) && <div className="flex justify-end gap-2">
      <Button variant="outline" disabled={!pages.length} onClick={() => setPages(pages.slice(0,-1))}>上一页</Button>
      <Button variant="outline" disabled={nextCursor === null} onClick={() => nextCursor && setPages([...pages,nextCursor])}>下一页</Button>
    </div>}
  </section>;
}

export default function AccessCenter() {
  const [params] = useSearchParams();
  const { user, isAdmin } = useAuth();
  const raw = params.get("view");
  const view = raw === "new" || raw === "processed" || raw === "mine" || (isAdmin && raw === "all") ? raw : "pending";
  const project = params.get("project");
  return <div className="mx-auto max-w-3xl space-y-5">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h1 className="border-l-4 border-primary pl-3 text-xl font-semibold">信息中心</h1>
      {view !== "new" && <Button asChild size="sm"><Link to="/access?view=new"><Plus className="size-4" />申请访问</Link></Button>}
    </div>
    <nav aria-label="访问申请分类" className="flex flex-wrap gap-x-4 gap-y-2 border-b">
      {(Object.keys(tabs) as View[]).filter(tab => tab !== "all" || isAdmin).map(tab => <Link key={tab} to={"/access?view=" + tab}
        aria-current={view === tab ? "page" : undefined}
        className={"border-b-2 px-1 pb-3 text-sm " + (view === tab ? "border-primary font-semibold text-primary" : "border-transparent text-zinc-500")}>
        {tabs[tab]}
      </Link>)}
    </nav>
    {view === "new" ? <AccessApplication key={project} projectId={project === null ? undefined : Number(project)} />
      : <InboxList key={user?.id + "-" + view} view={view} />}
  </div>;
}
