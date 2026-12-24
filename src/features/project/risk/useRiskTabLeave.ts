import { createContext, useContext, useLayoutEffect, useRef, useState } from "react";

type FinishEdit = () => boolean | Promise<boolean>;
export const RiskTabEditors = createContext<Set<FinishEdit> | null>(null);

// The controlled tabs can unmount the risk list on mouse down, before a click.
export function useRiskTabLeave(active: boolean) {
  const [editors] = useState(() => new Set<FinishEdit>());
  const attempt = useRef(0);
  useLayoutEffect(() => () => { attempt.current++; }, [active]);

  async function leave(proceed: () => void) {
    const current = ++attempt.current;
    if (active && editors.size) {
      const initial = new Set(editors);
      const results = await Promise.all([...initial].map(finish => finish()));
      // A newer destination, unmount or newly opened draft supersedes this attempt.
      if (current !== attempt.current || !results.every(Boolean)) return;
      for (const editor of editors) if (!initial.has(editor)) return;
    }
    proceed();
  }
  return { editors, leave };
}

export function useRiskEditorLeave(editing: boolean, finish: FinishEdit) {
  const editors = useContext(RiskTabEditors);
  const latest = useRef(finish);
  useLayoutEffect(() => { latest.current = finish; });
  useLayoutEffect(() => {
    if (!editing || !editors) return;
    const finishSession = () => latest.current();
    editors.add(finishSession);
    return () => { editors.delete(finishSession); };
  }, [editing, editors]);
}
