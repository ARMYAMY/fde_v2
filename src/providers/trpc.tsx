import { createTRPCReact } from "@trpc/react-query";
import { httpBatchLink } from "@trpc/client";
import { QueryClient } from "@tanstack/react-query";
import superjson from "superjson";
import type { AppRouter } from "../../api/router";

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
    httpBatchLink({
      url: "/api/trpc",
      transformer: superjson,
      headers() {
        const token = localStorage.getItem("ai_fde_token");
        return token ? { Authorization: `Bearer ${token}` } : {};
      },
      // Add a custom fetch that handles network errors gracefully
      // and force re-login when the token has expired (401)
      fetch(input, init) {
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
            handle401();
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
                if (unauthorized) handle401();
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

