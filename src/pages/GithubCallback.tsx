import { useEffect, useState, useRef } from "react";
import { useNavigate } from "react-router";
import { AlertCircle, CheckCircle2, Loader2, ArrowLeft } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";

type CallbackStatus = "processing" | "success" | "error";

export default function GithubCallback() {
  const navigate = useNavigate();
  const [status, setStatus] = useState<CallbackStatus>("processing");
  const [title, setTitle] = useState("正在完成 GitHub 授权登录...");
  const [description, setDescription] = useState("正在校验授权信息并同步账号状态，请稍候。");
  const processedRef = useRef(false);

  useEffect(() => {
    if (processedRef.current) return;
    processedRef.current = true;

    async function handleAuth() {
      // 兼容在 window.location.search 和 hash query string 上的参数
      const hash = window.location.hash || "";
      const hashQuery = hash.includes("?") ? hash.slice(hash.indexOf("?") + 1) : "";
      const searchParams = new URLSearchParams(window.location.search || hashQuery);

      const error = searchParams.get("error");
      const errorDesc = searchParams.get("error_description");
      const code = searchParams.get("code");
      const state = searchParams.get("state");

      // 1. 用户主动取消授权
      if (error) {
        setStatus("error");
        if (error === "access_denied") {
          setTitle("已取消 GitHub 授权");
          setDescription("您在 GitHub 授权页取消了授权操作，未完成登录。");
        } else {
          setTitle("GitHub 授权异常");
          setDescription(errorDesc || error || "第三方授权返回异常，请重试。");
        }
        return;
      }

      // 2. 检查必要参数（state 由服务端签发并在服务端校验，前端不再自行比对）
      if (!code || !state) {
        setStatus("error");
        setTitle("授权参数缺失");
        setDescription("回调地址中未检测到有效的 code 或 state 授权参数。");
        return;
      }

      // 3. 后端校验 state（单次消费）并换取 Token 与建档
      try {
        const response = await fetch("/api/auth/github/callback", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ code, state }),
        });

        const data = await response.json().catch(() => null);

        if (response.ok && data?.token && data?.user) {
          setStatus("success");
          setTitle("登录成功");
          setDescription(`欢迎回来，${data.user.username}！正在进入工作台...`);

          // 写入本地登录态
          localStorage.setItem("ai_fde_token", data.token);
          localStorage.setItem("ai_fde_user", JSON.stringify(data.user));

          // 延迟跳转以便让用户看到成功状态
          setTimeout(() => {
            navigate("/customers", { replace: true });
          }, 800);
          return;
        }

        setStatus("error");
        if (response.status === 401) {
          setTitle("授权已失效");
          setDescription(data?.message || "GitHub 授权码已过期或登录会话失效，请重新发起登录。");
        } else if (response.status === 403) {
          setTitle("等待管理员审批");
          setDescription(data?.message || "GitHub 账号已登记，等待管理员审批后即可登录。");
        } else if (response.status === 500) {
          setTitle("登录配置异常");
          setDescription(data?.message || "服务端登录配置异常，请联系管理员检查 GITHUB_REDIRECT_URI。");
        } else if (response.status === 504) {
          setTitle("连接超时");
          setDescription("连接 GitHub API 超时，请检查网络状况后稍后重试。");
        } else {
          setTitle("登录失败");
          setDescription(data?.message || data?.error || "未能完成 GitHub 授权登录，请重试。");
        }
      } catch {
        setStatus("error");
        setTitle("网络请求失败");
        setDescription("无法连接到本地登录服务，请确认本地后端服务已正常运行。");
      }
    }

    void handleAuth();
  }, [navigate]);

  return (
    <div
      className="min-h-screen flex items-center justify-center p-4"
      style={{
        background: "radial-gradient(circle at 12% 8%, rgba(220,38,38,0.05), transparent 30%), #f4f4f5",
      }}
    >
      <div className="w-full max-w-sm">
        {/* Header */}
        <div className="flex items-center justify-center gap-3 mb-8">
          <div
            className="relative flex-shrink-0"
            style={{
              width: 40,
              height: 40,
              borderRadius: 12,
              background: "#ed1c24",
            }}
          >
            <div
              className="absolute"
              style={{
                right: 8,
                bottom: 8,
                width: 10,
                height: 10,
                borderRadius: "50%",
                background: "#10b981",
                boxShadow: "0 0 0 3px rgba(255,255,255,0.8)",
              }}
            />
          </div>
          <div>
            <h1 className="text-lg font-bold text-zinc-900">AI FDE Intelligence</h1>
            <p className="text-xs text-zinc-500">客户培训作战台</p>
          </div>
        </div>

        <Card>
          <CardContent className="p-6 text-center">
            <div className="flex justify-center mb-4">
              {status === "processing" && (
                <span className="flex size-12 items-center justify-center rounded-full bg-red-50 text-red-600 ring-1 ring-red-100">
                  <Loader2 className="size-6 animate-spin text-red-600" aria-hidden />
                </span>
              )}
              {status === "success" && (
                <span className="flex size-12 items-center justify-center rounded-full bg-emerald-50 text-emerald-600 ring-1 ring-emerald-100">
                  <CheckCircle2 className="size-6 text-emerald-600" aria-hidden />
                </span>
              )}
              {status === "error" && (
                <span className="flex size-12 items-center justify-center rounded-full bg-red-50 text-red-600 ring-1 ring-red-100">
                  <AlertCircle className="size-6 text-red-600" aria-hidden />
                </span>
              )}
            </div>

            <h2 className="text-base font-semibold text-zinc-900">{title}</h2>
            <p className="mt-2 text-xs leading-5 text-zinc-500">{description}</p>

            {status === "error" && (
              <div className="mt-6">
                <button
                  type="button"
                  onClick={() => navigate("/login", { replace: true })}
                  className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-red-600 py-2.5 text-sm font-medium text-white shadow-xs transition-colors hover:bg-red-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-200"
                >
                  <ArrowLeft className="size-4" aria-hidden />
                  返回登录页
                </button>
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
