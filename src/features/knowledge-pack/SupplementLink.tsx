import { Link } from "react-router";
import { trpc } from "@/providers/trpc";
import { ChevronRight } from "lucide-react";

export function SupplementLink({ groupId }: { groupId: number }) {
  const directory = trpc.customerGroup.directory.useQuery(undefined, { retry: false });
  const visits = directory.data?.find(g => g.id === groupId)?.visits;
  if (!visits?.length) return null;
  return <details className="kp-history">
    <summary>补录已有拜访（{visits.length}）</summary>
    <p>进入原拜访补录，本页草稿保留。不会为补录新增拜访。</p>
    {visits.map(v => <Link key={v.id} to={"/process-recording?" + new URLSearchParams({
      customerGroupId: String(groupId), visitId: String(v.id), action: "append",
    })}>
      <span>{v.visitAt ? new Date(v.visitAt).toLocaleDateString("zh-CN") : "未填写时间"} · {v.visitPurpose || v.meetingContext || "第 " + (v.visitNumber ?? "—") + " 次拜访"}</span>
      <ChevronRight size={14}/>
    </Link>)}
  </details>;
}
