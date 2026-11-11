import { useEffect } from "react";
import { trpc } from "@/providers/trpc";

export function useAiServiceStatus() {
  const query = trpc.aiSettings.status.useQuery(undefined, {
    retry: false,
    staleTime: 0,
    refetchInterval: 30_000,
    refetchOnMount: "always",
  });
  useEffect(() => {
    localStorage.removeItem("senseaudio_api_key");
  }, []);
  return { ...query, available: query.data?.state === "configured" };
}
