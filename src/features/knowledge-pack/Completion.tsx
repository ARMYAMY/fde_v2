import { Check, ChevronRight, RotateCcw } from "lucide-react";
import { Link } from "react-router";

type Props = {
  customerCount: number;
  projectCount: number;
  archiveCount?:number;
  slug?: string | null;
  projectId?: number | null;
  preview?: boolean;
  onContinue?: () => void;
  onReset: () => void;
};

export function Completion({ customerCount, projectCount, archiveCount, slug, projectId, preview, onContinue, onReset }: Props) {
  return <section className="kp-sheet kp-done">
    <span><Check size={34}/></span>
    <h2 role="status">{preview ? "样例预览完成，已选" : "已采纳"} {customerCount + projectCount} 项变化</h2>
    <p>{[customerCount && "客户 " + customerCount + " 项", projectCount && "项目 " + projectCount + " 项"]
      .filter(Boolean).join(" · ")}{preview && " · 仅供演示，未写入业务数据"}</p>
    {!!archiveCount && <p>其中 {archiveCount} 项已同步到客户累计档案</p>}
    <div>
      {!preview && slug && <Link to={"/customers/" + encodeURIComponent(slug)}>查看客户<ChevronRight size={16}/></Link>}
      {!preview && projectId != null && <Link to={"/projects/" + projectId}>查看项目<ChevronRight size={16}/></Link>}
      {onContinue && <button type="button" onClick={onContinue}>{preview ? "返回样例核对" : "继续核对余项"}</button>}
      <button type="button" onClick={onReset}><RotateCcw size={15}/>{preview ? "退出样例" : "重新录入"}</button>
    </div>
  </section>;
}
