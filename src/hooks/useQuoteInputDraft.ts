import { useEffect, useState } from "react";
import { useAuth } from "./useAuth";
/** Small editable inputs only; files/tokens are never put in this store. */
export function useQuoteInputDraft<T>(scope: string, initial: T, valid: (value: unknown) => boolean = value => typeof value === typeof initial) {
  const { user } = useAuth();
  const key = `fde:quote-input:v1:${user?.id}:${window.location.hash.split("?")[0]}:${scope}`;
  const [value, setValue] = useState<T>(() => {
    try {
      const saved = JSON.parse(sessionStorage.getItem(key) || "null") as { at: number; value: unknown } | null;
      if (saved && Date.now() - saved.at < 7 * 86400_000 && valid(saved.value)) return saved.value as T;
    } catch { /* Invalid storage must not prevent editing. */ }
    return initial;
  });
  useEffect(() => { try { if (user?.id) sessionStorage.setItem(key, JSON.stringify({ at: Date.now(), value })); } catch { /* Server task input is an independent recovery path. */ } }, [key, user?.id, value]);
  return [value, setValue] as const;
}
