import { useCallback, useEffect, useState } from "react";

export type QuoteTabKey = "schedule" | "confirm" | "advice" | "pricing";
export const QUOTE_TAB_LABELS: Record<QuoteTabKey, string> = {
  schedule: "工期测算",
  confirm: "估算说明",
  advice: "报价建议",
  pricing: "价格核算",
};
const QUOTE_TAB_KEYS = Object.keys(QUOTE_TAB_LABELS) as QuoteTabKey[];

/** 报价估算/明细下方区块的 Tab 状态：默认键、URL query（tab=schedule…）、浏览器历史都由本 hook 统一管理。 */
export function useTabPanel(defaultKey: QuoteTabKey, paramId: string) {
  const [tab, setTab] = useState<QuoteTabKey>(defaultKey);

  // HashRouter 下 query 挂在 hash 内（#/quotes/builder?tab=schedule），
  // 直接读 location.hash，避免 react-router 把 search 拼到 hash 外破坏路由。
  const readParam = useCallback(() => {
    const hash = window.location.hash.startsWith("#") ? window.location.hash.slice(1) : window.location.hash;
    const queryIndex = hash.indexOf("?");
    const params = queryIndex >= 0 ? new URLSearchParams(hash.slice(queryIndex + 1)) : null;
    const raw = params?.get(paramId) ?? params?.get("tab") ?? null;
    return raw && (QUOTE_TAB_KEYS as string[]).includes(raw) ? (raw as QuoteTabKey) : defaultKey;
  }, [paramId, defaultKey]);

  const applyTab = useCallback((next: QuoteTabKey, replace = false) => {
    setTab(next);
    const url = new URL(window.location.href);
    const hash = url.hash.startsWith("#") ? url.hash.slice(1) : url.hash;
    const [path, existingQuery = ""] = hash.split("?");
    const params = new URLSearchParams(existingQuery);
    params.delete("tab"); // 兼容短参数：统一写长名，避免两个参数并存
    params.set(paramId, next);
    const nextHash = `${path}?${params.toString()}`;
    // replace 保持历史干净；hashchange 不会被触发（只改 query），无需 popstate 处理
    if (replace) window.history.replaceState(null, "", `#${nextHash}`);
    else window.history.pushState(null, "", `#${nextHash}`);
  }, [paramId]);

  // 挂载与前进/后退：从 hash query 同步；无参时用默认键。
  useEffect(() => {
    setTab(readParam());
    const sync = () => setTab(readParam());
    window.addEventListener("popstate", sync);
    window.addEventListener("hashchange", sync);
    return () => {
      window.removeEventListener("popstate", sync);
      window.removeEventListener("hashchange", sync);
    };
  }, [readParam]);

  const select = useCallback((next: QuoteTabKey) => applyTab(next), [applyTab]);

  // 键盘 ←/→ 在 Tab 键之间移动（roving focus 由 button 自身 Tab 键完成）
  const onKeyDown = useCallback((event: React.KeyboardEvent<HTMLElement>, index: number, buttons: Array<HTMLElement | null>) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const delta = event.key === "ArrowLeft" ? -1 : 1;
    const nextIndex = (index + delta + buttons.length) % buttons.length;
    const target = buttons[nextIndex];
    if (target) {
      target.focus();
      target.click();
    }
  }, []);

  return { tab, select, applyTab, onKeyDown };
}
