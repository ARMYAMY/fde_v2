import { Check, ArrowLeft } from "lucide-react";
import { Link } from "react-router";

export function IntakeHeader({ step, back, saved, hint, sample, onBack }: {
  sample?: boolean; onBack?: () => void;
  step: number; back: { path: string; label: string }; saved: boolean; hint: string;
}) {
  return <div className="kp-intro">
    <header className="kp-head">
      <h1>知识包生成</h1>
      <nav aria-label="知识包生成步骤">
        {["录入资料", "预览与核对", "完成"].map((label, index) =>
          <span key={label} data-passed={index < step} aria-current={index === step ? "step" : undefined}>
            <b>{index < step ? <Check size={14}/> : index + 1}</b>{label}
          </span>)}
      </nav>
      <span className="kp-status">{saved && <Check size={15}/>}
        {sample ? "样例预览" : step === 2 ? "已确认" : saved ? "本地草稿" : "草稿未保存"}</span>
    </header>
    <div className="kp-back">{onBack ? <button type="button" onClick={onBack}><ArrowLeft size={14}/>{back.label}</button> : <Link to={back.path} replace><ArrowLeft size={14}/>{back.label}</Link>}<p>{hint}</p></div>
  </div>;
}
