import { useRef, useState } from "react";
import { trpc } from "@/providers/trpc";
import type { RecycleChange } from "../../../../contracts/projectLibraryRecycle";
import { createBusinessId } from "@/lib/businessId";

type Request = RecycleChange;
type Target = Omit<Request, "action" | "operationId">;
type Pending = { request: Request; name: string };

function isRejected(error: unknown) {
  const code = (error as { data?: { code?: string } } | null)?.data?.code;
  return !!code && ["BAD_REQUEST", "FORBIDDEN", "UNAUTHORIZED", "NOT_FOUND", "CONFLICT", "PRECONDITION_FAILED"].includes(code);
}

// Keep the exact confirmed input. A later recycle/restore by another member
// can make an item look identical, so list membership is not an acknowledgment.
export function useLibraryRecycle(refresh: () => Promise<void>) {
  const utils = trpc.useUtils();
  const pendingRef = useRef<Pending | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);

  function remember(value: Pending | null) {
    pendingRef.current = value;
    setPending(value);
  }

  async function send(confirmed: Pending) {
    const submit = () => utils.client.libraryRecycle.change.mutate(confirmed.request);
    try {
      try {
        await submit();
      } catch (error) {
        if (isRejected(error)) throw error;
        await submit();
      }
    } catch (error) {
      if (isRejected(error)) {
        remember(null);
        await refresh();
        throw error;
      }
      throw new Error("暂时无法确认结果，请核对原操作。");
    }
    remember(null);
    await refresh();
  }

  return {
    pending,
    async change(target: Target, name: string, action: Request["action"]) {
      if (pendingRef.current) throw new Error("请先核对上一项操作的结果");
      const confirmed = { name, request: { ...target, action, operationId: createBusinessId() } };
      remember(confirmed);
      await send(confirmed);
    },
    async retry() {
      if (pendingRef.current) await send(pendingRef.current);
    },
  };
}
