import { useState, type FormEvent } from "react";
import { useNavigate } from "react-router";
import { Search } from "lucide-react";
import type { AccessTarget } from "@contracts/accessSearch";
import { trpc } from "@/providers/trpc";
import { useNotify } from "@/components/common/AppNotifications";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";

export function AccessApplication({ projectId }: { projectId?: number }) {
  const navigate = useNavigate();
  const notify = useNotify();
  const utils = trpc.useUtils();
  const fixed = projectId !== undefined;
  const [kind, setKind] = useState<"customer" | "project">(fixed ? "project" : "customer");
  const [text, setText] = useState("");
  const [keyword, setKeyword] = useState("");
  const [pages, setPages] = useState<number[]>([]);
  const [choice, setChoice] = useState<AccessTarget>();
  const [reason, setReason] = useState("");
  const search = trpc.accessRequest.searchTargets.useQuery(
    { objectType: kind, keyword, cursor: pages.at(-1), limit: 10 },
    { enabled: !!keyword, retry: false, staleTime: 0 },
  );
  const submit = trpc.accessRequest.submit.useMutation();
  const results = (search.data?.items ?? []).filter(row => !fixed || row.id === projectId);
  const next = search.data?.nextCursor;
  function reset() {
    setChoice(undefined);
    setKeyword("");
    setPages([]);
    setReason("");
    submit.reset();
  }
  function find(event: FormEvent) {
    event.preventDefault();
    if (!text.trim()) return;
    if (text.trim() === keyword && !pages.length) void search.refetch();
    setKeyword(text.trim());
    setPages([]);
  }
  async function apply(event: FormEvent) {
    event.preventDefault();
    if (!choice || submit.isPending || !reason.trim()) return;
    const fields = { objectId: choice.id, reason: reason.trim() };
    try {
      const result = await submit.mutateAsync(choice.objectType === "project"
        ? { ...fields, objectType: "project", code: choice.code }
        : { ...fields, objectType: "customer" });
      if (result.status === "already_readable") {
        notify.info("你已有查看权限，无需申请");
        reset();
        return;
      }
      notify.success(result.created ? "申请已提交" : "已有待审批申请，已保留首次理由");
      void utils.accessRequest.inbox.invalidate();
      navigate("/access?view=mine", { replace: true });
    } catch {
      // Keep the reason for safe retries after a connection failure.
    }
  }

  return <section className="space-y-4 rounded-xl border bg-white p-4 shadow-sm sm:p-6">
    <h2 className="font-semibold">申请只读访问</h2>
    {choice ? <form className="space-y-4" onSubmit={apply}>
      <p className="break-all text-sm">{choice.objectType === "project" ? choice.code : "客户 #" + choice.id} · {choice.name}</p>
      <Textarea aria-label="申请理由" placeholder="请说明需要查阅的内容和用途" value={reason} maxLength={500}
        disabled={submit.isPending} onChange={event => setReason(event.target.value)} />
      {submit.error && <p role="alert" className="text-sm text-red-600">
        {submit.error.data?.code === "NOT_FOUND" ? "该对象暂不可申请，请重新查询。" : "提交未确认，可查看我的申请或重试。"}
      </p>}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" disabled={submit.isPending} onClick={reset}>重新选择</Button>
        <Button type="submit" disabled={!reason.trim() || submit.isPending}>{submit.isPending ? "正在提交…" : "提交申请"}</Button>
      </div>
    </form> : <>
      {!fixed && <div className="flex gap-2">
        {(["customer", "project"] as const).map(type => <Button type="button" key={type} size="sm"
          aria-pressed={kind === type} variant={kind === type ? "default" : "outline"}
          onClick={() => { reset(); setText(""); setKind(type); }}>{type === "customer" ? "客户" : "项目"}</Button>)}
      </div>}
      <form onSubmit={find} className="flex gap-2">
        <Input aria-label="申请对象" className="min-w-0" placeholder={kind === "customer" ? "客户名称或编号" : "请输入完整项目编号"}
          maxLength={200} value={text} onChange={event => { setText(event.target.value); reset(); }} />
        <Button type="submit" disabled={!text.trim() || search.isFetching}><Search className="size-4" />查询</Button>
      </form>
      {kind === "project" && <p className="text-xs text-zinc-500">仅凭完整编号查询。保密项目还需有效保密资格。</p>}
      {keyword && (search.isFetching ? <p role="status">正在查询…</p> : search.isError
        ? <p role="alert">查询失败，<Button variant="link" onClick={() => void search.refetch()}>重试</Button></p>
        : !results.length ? <p role="status">未找到可申请的对象</p>
        : <ul className="divide-y">{results.map(row => <li key={row.id} className="flex items-center justify-between gap-2 py-3 text-sm">
          <span className="break-all">{row.objectType === "project" ? row.code : "#" + row.id} · {row.name}</span>
          <Button size="sm" variant="outline" disabled={!row.canApply} onClick={() => setChoice(row)}>
            {row.canApply ? "选择" : "已可查看"}
          </Button>
        </li>)}</ul>)}
      {keyword && !fixed && (pages.length > 0 || next != null) && <div className="flex justify-end gap-2">
        <Button variant="outline" disabled={!pages.length} onClick={() => setPages(pages.slice(0,-1))}>上一页</Button>
        <Button variant="outline" disabled={next == null} onClick={() => next && setPages([...pages,next])}>下一页</Button>
      </div>}
    </>}
  </section>;
}
