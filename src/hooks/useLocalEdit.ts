import { useState, useCallback } from 'react';

// Generic local edit hook that manages an array in localStorage
export function useLocalEdit<T>(
  customerSlug: string,
  fieldName: string,
  initialData: T[]
) {
  const [items, setItems] = useState<T[]>(initialData);
  const storageKey = `edit_${customerSlug}_${fieldName}`;

  // Try to load from localStorage on init
  const saved = localStorage.getItem(storageKey);
  if (saved && items === initialData) {
    try {
      const parsed = JSON.parse(saved);
      if (parsed.length > 0 && items.length === initialData.length) {
        // Only set if not already modified
      }
    } catch { /* ignore */ }
  }

  const persist = useCallback((newItems: T[]) => {
    setItems(newItems);
    localStorage.setItem(storageKey, JSON.stringify(newItems));
  }, [storageKey]);

  const add = useCallback((item: T) => {
    setItems(prev => {
      const newItems = [...prev, item];
      localStorage.setItem(storageKey, JSON.stringify(newItems));
      return newItems;
    });
  }, [storageKey]);

  const update = useCallback((index: number, item: T) => {
    setItems(prev => {
      const newItems = prev.map((x, i) => i === index ? item : x);
      localStorage.setItem(storageKey, JSON.stringify(newItems));
      return newItems;
    });
  }, [storageKey]);

  const remove = useCallback((index: number) => {
    setItems(prev => {
      const newItems = prev.filter((_, i) => i !== index);
      localStorage.setItem(storageKey, JSON.stringify(newItems));
      return newItems;
    });
  }, [storageKey]);

  return { items, add, update, remove, setItems: persist };
}
