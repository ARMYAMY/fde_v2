import { createTRPCReact } from "@trpc/react-query";
import { browserProjectLink } from "@/components/project/fusion/demo/transport";
import { browserSampleEnabled } from "@/components/project/fusion/demo/enabled";
import { httpBatchLink, type TRPCLink } from "@trpc/client";
import type { inferRouterOutputs } from "@trpc/server";
import { QueryClient } from "@tanstack/react-query";
import superjson from "superjson";
import type { AppRouter } from "../../api/router";

export type RouterOutputs = inferRouterOutputs<AppRouter>;
export type AppTRPCLink = TRPCLink<AppRouter>;

export const trpc = createTRPCReact<AppRouter>();

// Check if we're in a static deployment environment (no backend)
// Only treat as static if we can't reach the API
const isStaticDeployment = typeof window !== "undefined" && 
  window.location.hostname !== "localhost" &&
  window.location.port === "80";

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: isStaticDeployment ? false : 3,
      refetchOnWindowFocus: true,
      refetchOnReconnect: true,
      staleTime: 30 * 1000, // 30 seconds
      // Don't throw errors to error boundaries
      throwOnError: false,
    },
    mutations: {
      retry: false,
    },
  },
});

export const trpcClient = trpc.createClient({
  links: [
    ...(browserSampleEnabled ? [browserProjectLink] : []),
    httpBatchLink({
      url: "/api/trpc",
      transformer: superjson,
      // 登录态走 HttpOnly Cookie；不再从 localStorage 读取长期 token。
      headers() {
        return {};
      },
      // Add a custom fetch that handles network errors gracefully
      // and force re-login when the token has expired (401)
      fetch(input, init) {
        const requestUrl = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
        // 登录/注册失败本身也是 401，不能触发“会话过期”重载，否则用户看不到失败原因。
        const authAttempt = /\/api\/trpc\/auth\.(?:login|register)/.test(requestUrl);
        return globalThis.fetch(input, {
          ...(init ?? {}),
          credentials: "include",
        }).then((res) => {
          // tRPC batch 响应整体可能是 200，需要检查响应体里的 UNAUTHORIZED
          const handle401 = () => {
            localStorage.removeItem("ai_fde_token");
            localStorage.removeItem("ai_fde_user");
            window.location.hash = "#/login";
            window.location.reload();
          };
          if (res.status === 401) {
            if (!authAttempt) handle401();
            return res;
          }
          if (res.ok) {
            return res
              .clone()
              .json()
              .then((body: unknown) => {
                const arr = Array.isArray(body) ? body : [body];
                const unauthorized = arr.some(
                  (r: { error?: { data?: { code?: string } } } | null) => r?.error?.data?.code === "UNAUTHORIZED"
                );
                if (unauthorized && !authAttempt) handle401();
                return res;
              })
              .catch(() => res);
          }
          return res;
        }).catch((err) => {
          // Return a mock 503 response instead of throwing
          console.warn("tRPC backend unavailable:", err.message);
          return new Response(
            JSON.stringify({ error: { message: "Backend unavailable" } }),
            { status: 503, headers: { "content-type": "application/json" } }
          );
        });
      },
    }),
  ],
});
