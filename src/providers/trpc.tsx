import { createTRPCReact } from "@trpc/react-query";
import { httpBatchLink } from "@trpc/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import superjson from "superjson";
import type { AppRouter } from "../../api/router";
import type { ReactNode } from "react";

export const trpc = createTRPCReact<AppRouter>();

// Check if we're in a static deployment environment (no backend)
// Only treat as static if we can't reach the API
const isStaticDeployment = typeof window !== "undefined" && 
  window.location.hostname !== "localhost" &&
  window.location.port === "80";

const queryClient = new QueryClient({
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

const trpcClient = trpc.createClient({
  links: [
    httpBatchLink({
      url: "/api/trpc",
      transformer: superjson,
      headers() {
        const token = localStorage.getItem("ai_fde_token");
        return token ? { Authorization: `Bearer ${token}` } : {};
      },
      // Add a custom fetch that handles network errors gracefully
      fetch(input, init) {
        return globalThis.fetch(input, {
          ...(init ?? {}),
          credentials: "include",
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

export function TRPCProvider({ children }: { children: ReactNode }) {
  return (
    <trpc.Provider client={trpcClient} queryClient={queryClient}>
      <QueryClientProvider client={queryClient}>
        {children}
      </QueryClientProvider>
    </trpc.Provider>
  );
}
