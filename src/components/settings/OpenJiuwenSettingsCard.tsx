import { useState } from "react";
import { Bot, Key, Loader2, ShieldCheck, Sparkles } from "lucide-react";
import type { OpenJiuwenChecks, OpenJiuwenStatus } from "@contracts/openjiuwen";
import { trpc } from "@/providers/trpc";
import { useConfirm } from "@/components/common/AppConfirm";
import { Card, CardContent } from "@/components/ui/card";

type Props = { isAdmin: boolean };

const inputClass =
  "w-full px-4 py-2.5 rounded-lg border border-[#e5e5e0] bg-white text-sm focus:outline-none focus:ring-2 focus:ring-[#3b82f6] focus:border-transparent disabled:opacity-60";
const buttonPrimary =
  "inline-flex items-center gap-1.5 rounded-lg bg-[#3b82f6] px-4 py-2 text-sm font-medium text-white hover:bg-[#2563eb] disabled:cursor-not-allowed disabled:opacity-50";
const buttonOutline =
  "inline-flex items-center gap-1.5 rounded-lg border border-[#e5e5e0] bg-white px-4 py-2 text-sm font-medium text-[#374151] hover:bg-[#f9fafb] disabled:cursor-not-allowed disabled:opacity-50";
const buttonDanger =
  "inline-flex items-center gap-1.5 rounded-lg border border-red-200 bg-white px-4 py-2 text-sm font-medium text-red-700 hover:bg-red-50 disabled:cursor-not-allowed disabled:opacity-50";

/**
 * 管理页第三张卡片：AI 中台（openJiuwen）配置区块。
 * 库配置优先、.env 兜底；secret 只存密文、页面永不回显；
 * 测试连接（token 必过、agent ping 允许失败）后保存；停用即降级商汤。
 */
export function OpenJiuwenSettingsCard({ isAdmin }: Props) {
  const utils = trpc.useUtils();
  const confirmDialog = useConfirm();
  const status = trpc.aiSettings.openjiuwenStatus.useQuery(undefined, { enabled: isAdmin, retry: false });

  const [authBase, setAuthBase] = useState("");
  const [realm, setRealm] = useState("");
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [gateway, setGateway] = useState("");
  const [workspaceId, setWorkspaceId] = useState("");
  const [agentShortCode, setAgentShortCode] = useState("");
  const [contractShortCode, setContractShortCode] = useState("");
  const [checks, setChecks] = useState<OpenJiuwenChecks | null>(null);
  const [message, setMessage] = useState("");
  const [messageTone, setMessageTone] = useState<"ok" | "error">("ok");

  const notify = (tone: "ok" | "error", text: string) => { setMessageTone(tone); setMessage(text); };
  const onError = (error: { message: string }) => notify("error", error.message);

  const test = trpc.aiSettings.openjiuwenTest.useMutation({
    onError,
    onSuccess(data) { setChecks(data); notify("ok", "检测完成，尚未保存。"); },
  });
  const save = trpc.aiSettings.openjiuwenSave.useMutation({
    onError,
    onSuccess(data) {
      utils.aiSettings.openjiuwenStatus.setData(undefined, data);
      setClientSecret("");
      notify("ok", "AI 中台配置已保存，三个入口即时切换到库配置。");
    },
  });
  const disable = trpc.aiSettings.openjiuwenDisable.useMutation({
    onError,
    onSuccess(data) {
      utils.aiSettings.openjiuwenStatus.setData(undefined, data);
      notify("ok", "AI 中台已停用，所有入口自动降级商汤/规则。");
    },
  });

  if (!isAdmin) return null;

  const data: OpenJiuwenStatus | undefined = status.data;
  const busy = test.isPending || save.isPending || disable.isPending;
  const state = data?.state ?? "unconfigured";
  const source = data?.source ?? "none";
  const effectiveVersion = data?.version ?? 0;
  const shownChecks = checks ?? data?.checks ?? null;

  const stateBadge =
    state === "enabled"
      ? { className: "bg-green-50 border-green-200 text-green-800", text: source === "database" ? "已启用（配置来自数据库）" : "已启用（回退环境变量）" }
      : state === "disabled"
        ? { className: "bg-orange-50 border-orange-200 text-orange-800", text: source === "env" ? "已停用（当前走环境变量）" : "已停用" }
        : state === "error"
          ? { className: "bg-red-50 border-red-200 text-red-800", text: "配置读取异常" }
          : { className: "bg-zinc-50 border-zinc-200 text-zinc-600", text: "未配置（回退环境变量）" };

  const draft = {
    authBase: authBase.trim(), realm: realm.trim(), clientId: clientId.trim(),
    clientSecret: clientSecret.trim(), gateway: gateway.trim(),
    workspaceId: workspaceId.trim(), agentShortCode: agentShortCode.trim(),
  };
  const requiredFilled = Object.values(draft).every(value => value.length > 0);

  const handleTest = () => {
    if (!requiredFilled) { notify("error", "请先填齐认证地址、Realm、Client ID、Secret、网关、工作空间与智能体渠道。"); return; }
    setChecks(null); setMessage("");
    test.mutate(draft);
  };

  const handleSave = () => {
    if (!draft.authBase || !draft.gateway || !draft.realm || !draft.clientId || !draft.workspaceId || !draft.agentShortCode) {
      notify("error", "还有必填项为空，无法保存。");
      return;
    }
    if (!clientSecret.trim() && !(data?.hasSecret)) {
      notify("error", "首次保存需要填写 Client Secret（之后留空表示保持现有）。");
      return;
    }
    setMessage("");
    save.mutate({
      ...draft,
      clientSecret: clientSecret.trim() || undefined,
      contractShortCode: contractShortCode.trim() || "",
      expectedVersion: effectiveVersion,
    });
  };

  const handleDisable = async () => {
    const confirmed = await confirmDialog({
      title: "停用 openJiuwen 中台？",
      description: "停用后所有中台调用立即降级商汤/规则；配置保留，可再次启用。",
      confirmLabel: "确认停用",
      tone: "danger",
    });
    if (!confirmed) return;
    setMessage("");
    disable.mutate({ expectedVersion: effectiveVersion });
  };

  return (
    <Card>
      <CardContent className="p-6 space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <span className="flex size-9 items-center justify-center rounded-lg bg-blue-50 text-blue-600 ring-1 ring-blue-100">
              <Bot className="size-4.5" aria-hidden />
            </span>
            <div>
              <h3 className="text-sm font-semibold text-[#1a2332]">AI 中台（openJiuwen 智能体平台）</h3>
              <p className="text-xs text-[#6b7280]">报价建议、保毛利 note、合同条款审查的智能体通道；调用失败自动降级商汤/规则</p>
            </div>
          </div>
          <span className={`rounded-full border px-3 py-1 text-xs font-medium ${stateBadge.className}`}>{stateBadge.text}</span>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1.5">
            <label htmlFor="oj-auth-base" className="block text-sm font-medium text-[#374151]">认证地址（Keycloak）</label>
            <input id="oj-auth-base" type="text" value={authBase} onChange={e => setAuthBase(e.target.value.trim())} disabled={busy}
              placeholder="http://172.16.1.17:18083" className={inputClass} />
          </div>
          <div className="space-y-1.5">
            <label htmlFor="oj-gateway" className="block text-sm font-medium text-[#374151]">网关地址</label>
            <input id="oj-gateway" type="text" value={gateway} onChange={e => setGateway(e.target.value.trim())} disabled={busy}
              placeholder="http://172.16.1.17:18080" className={inputClass} />
          </div>
          <div className="space-y-1.5">
            <label htmlFor="oj-realm" className="block text-sm font-medium text-[#374151]">Realm</label>
            <input id="oj-realm" type="text" value={realm} onChange={e => setRealm(e.target.value.trim())} disabled={busy}
              placeholder="jiuwen-test" className={inputClass} />
          </div>
          <div className="space-y-1.5">
            <label htmlFor="oj-client-id" className="block text-sm font-medium text-[#374151]">Client ID（服务账号）</label>
            <input id="oj-client-id" type="text" value={clientId} onChange={e => setClientId(e.target.value.trim())} disabled={busy}
              placeholder="fde-integration" className={inputClass} />
          </div>
          <div className="space-y-1.5">
            <label htmlFor="oj-secret" className="block text-sm font-medium text-[#374151]">Client Secret</label>
            <div className="relative">
              <Key className="absolute left-3 top-1/2 size-4 -translate-y-1/2 text-[#9ca3af]" aria-hidden />
              <input id="oj-secret" type="password" value={clientSecret} onChange={e => setClientSecret(e.target.value)} disabled={busy} autoComplete="new-password"
                placeholder={data?.hasSecret ? "已配置；留空保持现有，输入新值即更换" : "请输入服务账号 Secret"}
                className={`${inputClass} pl-10`} />
            </div>
            <p className="text-xs text-[#6b7280]">密文存储（与商汤 Key 同一主密钥）；页面与接口永不回显明文。</p>
          </div>
          <div className="space-y-1.5">
            <label htmlFor="oj-workspace" className="block text-sm font-medium text-[#374151]">工作空间 ID</label>
            <input id="oj-workspace" type="text" value={workspaceId} onChange={e => setWorkspaceId(e.target.value.trim())} disabled={busy}
              placeholder="7cc1b890588049ef8bd48fbb9ef7ac51" className={inputClass} />
          </div>
          <div className="space-y-1.5">
            <label htmlFor="oj-agent" className="block text-sm font-medium text-[#374151]">默认智能体渠道（报价）</label>
            <input id="oj-agent" type="text" value={agentShortCode} onChange={e => setAgentShortCode(e.target.value.trim())} disabled={busy}
              placeholder="Xq2J3QLR" className={inputClass} />
          </div>
          <div className="space-y-1.5">
            <label htmlFor="oj-contract" className="block text-sm font-medium text-[#374151]">合同审查渠道（可选）</label>
            <input id="oj-contract" type="text" value={contractShortCode} onChange={e => setContractShortCode(e.target.value.trim())} disabled={busy}
              placeholder="留空 = 复用默认渠道" className={inputClass} />
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button type="button" onClick={handleTest} disabled={busy || !requiredFilled} className={buttonOutline}>
            {test.isPending ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <Sparkles className="size-4" aria-hidden />}
            测试连接
          </button>
          <button type="button" onClick={handleSave} disabled={busy} className={buttonPrimary}>
            {save.isPending ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <ShieldCheck className="size-4" aria-hidden />}
            保存配置
          </button>
          {state === "enabled" && (
            <button type="button" onClick={handleDisable} disabled={busy} className={buttonDanger}>
              {disable.isPending ? <Loader2 className="size-4 animate-spin" aria-hidden /> : null}
              停用
            </button>
          )}
        </div>

        {shownChecks && (
          <div className="rounded-lg border border-[#f0f0ec] bg-[#fafaf8] px-3 py-2 text-xs text-[#374151]">
            <p className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <span>token {shownChecks.tokenOk ? `✓ ${shownChecks.tokenLatencyMs ?? "?"}ms` : `✗ ${shownChecks.tokenError ?? "失败"}`}</span>
              <span>agent {shownChecks.agentOk ? `✓ ${shownChecks.agentLatencyMs ?? "?"}ms` : `✗ ${shownChecks.agentError ?? "失败"}`}</span>
              {shownChecks.toolCount != null && <span>工具 {shownChecks.toolCount} 个</span>}
            </p>
            {shownChecks.checkedNote && <p className="mt-1 text-[#6b7280]">{shownChecks.checkedNote}</p>}
          </div>
        )}

        {message && (
          <p role={messageTone === "ok" ? "status" : "alert"} className={messageTone === "ok" ? "text-sm text-[#374151]" : "text-sm text-red-700"}>
            {message}
          </p>
        )}

        {data?.checkedAt && <p className="text-xs text-[#6b7280]">上次检测：{new Date(data.checkedAt).toLocaleString()}</p>}

        <div className="border-t border-[#f0f0ec] pt-3">
          <p className="text-xs text-[#6b7280]">
            库配置优先，`.env` 的 OPENJIUWEN_* 作为兜底；停用或未配置时三个入口自动降级商汤/规则，页面无感。
            中台调用审计（调用量/降级率/耗时）已落库，可经 openjiuwen.recentCalls / callStats 查询。
          </p>
        </div>
      </CardContent>
    </Card>
  );
}
