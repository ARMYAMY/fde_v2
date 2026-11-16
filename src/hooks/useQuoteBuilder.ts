import { useCallback, useMemo, useReducer } from "react";
import { copiedBuilderItemId, type BuilderItem } from "@contracts/builder";

export const UNDO_STACK_LIMIT = 20;
export type BuilderSnapshot = { items: BuilderItem[]; discountPct: number; label: string };
export type BuilderState = { items: BuilderItem[]; discountPct: number; undoStack: BuilderSnapshot[] };

type Change =
  | { type: "commit"; next: { items?: BuilderItem[]; discountPct?: number } }
  | { type: "update"; id: string; patch: Partial<BuilderItem> }
  | { type: "add"; items: BuilderItem[] }
  | { type: "remove"; id: string }
  | { type: "duplicate"; id: string }
  | { type: "move"; id: string; direction: -1 | 1 };
export type BuilderAction =
  | (Change & { label: string })
  | { type: "undo" }
  | { type: "reset"; items: BuilderItem[]; discountPct: number };

const copyItems = (items: BuilderItem[]) => items.map(item => ({ ...item }));
export function createBuilderState(items: BuilderItem[] = [], discountPct = 100): BuilderState {
  return { items: copyItems(items), discountPct, undoStack: [] };
}

/** 所有变更都从 reducer 的当前状态计算；撤销与快照不包含 React 状态副作用。 */
export function quoteBuilderReducer(state: BuilderState, action: BuilderAction): BuilderState {
  if (action.type === "reset") return createBuilderState(action.items, action.discountPct);
  if (action.type === "undo") {
    const previous = state.undoStack.at(-1);
    return previous ? { items: copyItems(previous.items), discountPct: previous.discountPct, undoStack: state.undoStack.slice(0, -1) } : state;
  }
  let items = state.items;
  let discountPct = state.discountPct;
  switch (action.type) {
    case "commit":
      items = action.next.items ?? items;
      discountPct = action.next.discountPct ?? discountPct;
      break;
    case "update":
      if (!items.some(item => item.id === action.id)) return state;
      items = items.map(item => item.id === action.id ? { ...item, ...action.patch } : item);
      break;
    case "add":
      if (!action.items.length) return state;
      items = [...items, ...action.items];
      break;
    case "remove":
      if (!items.some(item => item.id === action.id)) return state;
      items = items.filter(item => item.id !== action.id);
      break;
    case "duplicate": {
      const index = items.findIndex(item => item.id === action.id);
      if (index < 0) return state;
      const copy = { ...items[index], id: copiedBuilderItemId(action.id, items) };
      items = [...items.slice(0, index + 1), copy, ...items.slice(index + 1)];
      break;
    }
    case "move": {
      const index = items.findIndex(item => item.id === action.id);
      const target = index + action.direction;
      if (index < 0 || target < 0 || target >= items.length) return state;
      items = [...items];
      const [moved] = items.splice(index, 1);
      items.splice(target, 0, moved);
      break;
    }
  }
  if (items === state.items && discountPct === state.discountPct) return state;
  return {
    items: copyItems(items), discountPct,
    undoStack: [...state.undoStack.slice(-(UNDO_STACK_LIMIT - 1)), { items: copyItems(state.items), discountPct: state.discountPct, label: action.label }],
  };
}

/** initialItems 只在挂载时恢复；切换修订时由调用方改变组件 key。 */
export function useQuoteBuilder(initialItems: BuilderItem[] = [], initialDiscount = 100) {
  const [state, dispatch] = useReducer(quoteBuilderReducer, { items: initialItems, discountPct: initialDiscount }, input => createBuilderState(input.items, input.discountPct));
  const commit = useCallback((label: string, next: { items?: BuilderItem[]; discountPct?: number }) => dispatch({ type: "commit", label, next }), []);
  const undo = useCallback(() => dispatch({ type: "undo" }), []);
  const reset = useCallback((items: BuilderItem[], discountPct: number) => dispatch({ type: "reset", items, discountPct }), []);
  const updateItem = useCallback((id: string, patch: Partial<BuilderItem>, label = `编辑 ${id}`) => dispatch({ type: "update", id, patch, label }), []);
  const addItem = useCallback((item: BuilderItem, label = "新增条目") => dispatch({ type: "add", items: [item], label }), []);
  const addItems = useCallback((items: BuilderItem[], label = "批量新增条目") => dispatch({ type: "add", items, label }), []);
  const removeItem = useCallback((id: string, label = "删除条目") => dispatch({ type: "remove", id, label }), []);
  const duplicateItem = useCallback((id: string, label = "复制条目") => dispatch({ type: "duplicate", id, label }), []);
  const moveItem = useCallback((id: string, direction: -1 | 1, label = "移动条目") => dispatch({ type: "move", id, direction, label }), []);
  const setDiscount = useCallback((discountPct: number, label = "调整整单应付比例") => dispatch({ type: "commit", next: { discountPct }, label }), []);
  const applyPlan = useCallback((items: BuilderItem[], discountPct: number, label: string) => dispatch({ type: "commit", next: { items, discountPct }, label }), []);
  return useMemo(() => ({
    items: state.items, discountPct: state.discountPct,
    canUndo: state.undoStack.length > 0, undoCount: state.undoStack.length, undoLabel: state.undoStack.at(-1)?.label ?? "",
    commit, undo, reset, updateItem, addItem, addItems, removeItem, duplicateItem, moveItem, setDiscount, applyPlan,
  }), [state, commit, undo, reset, updateItem, addItem, addItems, removeItem, duplicateItem, moveItem, setDiscount, applyPlan]);
}
