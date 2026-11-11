import { assertCurrentSession, endSession, session, sessionFetch } from '@/lib/browserSession';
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
      async fetch(input, init) {
        const response = await sessionFetch(input, { ...init, credentials: 'include' });
        if (session().token && response.ok) {
          const data = await response.clone().json().catch(() => null);
          const entries = Array.isArray(data) ? data : [data];
          if (entries.some(entry => (entry?.error?.json ?? entry?.error)?.data?.code === 'UNAUTHORIZED')) {
            await endSession();
          }
        }
        await assertCurrentSession();
        return response;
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
