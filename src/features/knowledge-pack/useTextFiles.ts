import { useEffect, useRef } from 'react';
import { createBusinessId } from '@/lib/businessId';
import { readTextFile, textFileInput, validateTextFile } from './textFiles';
import type { TextFileEntry } from './textFiles';
import { readDraftFile, storeDraftFile } from './draftArchive';

/** 选择时固定顺序；代次和条目身份共同隔离手改、移除及离页后的迟到读取。 */
export function useTextFiles(initial: { textFiles: TextFileEntry[]; textInput: string },
  onChange: (input: ReturnType<typeof textFileInput>) => void, userId?: number) {
  const files = useRef(initial.textFiles);
  const generation = useRef(0);
  const fallback = useRef(initial.textInput);

  const clear = (textInput = '') => {
    generation.current++;
    files.current = [];
    fallback.current = textInput;
  };
  useEffect(() => () => { generation.current++; }, []);

  const publish = (preserveInput = false) => {
    const input = textFileInput(files.current);
    if (preserveInput && !files.current.some(file => file.status === 'ready')) input.textInput = fallback.current;
    else fallback.current = input.textInput;
    onChange(input);
  };

  const replace = (next: TextFileEntry[], textInput: string) => {
    generation.current++;
    files.current = next;
    fallback.current = textInput;
  };

  const append = (selected: File[]) => {
    if (!selected.length) return;
    const request = generation.current;
    // 与原入口一致：重新选择可恢复上次失败；已读及仍在读取的文件继续保留。
    const added: TextFileEntry[] = selected.map(file => ({
      id: createBusinessId(), name: file.name, size: file.size, status: 'reading', text: '', originalFile: file, fileStorageId: userId === undefined ? undefined : createBusinessId(),
    }));
    files.current = [...files.current.filter(file => file.status !== 'invalid'), ...added];
    publish(true);
    selected.forEach(async (file, index) => {
      let result: Partial<TextFileEntry>;
      try {
        validateTextFile(file);
        if (userId !== undefined) await storeDraftFile(userId, file, added[index].fileStorageId);
        const text = await readTextFile(file);
        result = { text, status: 'ready' };
      } catch (error) {
        result = { status: 'invalid', error: error instanceof Error ? error.message : '文件无法读取。' };
      }
      if (request !== generation.current || !files.current.some(item => item.id === added[index].id)) return;
      files.current = files.current.map(item => item.id === added[index].id ? { ...item, ...result } : item);
      publish(true);
    });
  };

  const retry = async (id: string) => {
    const entry = files.current.find(file => file.id === id);
    if (!entry || entry.status !== 'invalid') return;
    const request = generation.current;
    files.current = files.current.map(file => file.id === id ? { ...file, status: 'reading', error: undefined } : file);
    publish(true);
    let result: Partial<TextFileEntry>;
    try {
      const file = entry.originalFile ?? (userId !== undefined && entry.fileStorageId
        ? await readDraftFile(userId, entry.fileStorageId) : null);
      if (!file) throw Error('原文件暂时无法读取，请重新选择原文件。');
      validateTextFile(file);
      const fileStorageId = userId === undefined ? undefined : await storeDraftFile(userId, file, entry.fileStorageId);
      result = { text: await readTextFile(file), originalFile: file, fileStorageId, status: 'ready', error: undefined };
    } catch (error) {
      result = { status: 'invalid', error: error instanceof Error ? error.message : '文件无法读取。' };
    }
    if (request !== generation.current || !files.current.some(file => file.id === id)) return;
    files.current = files.current.map(file => file.id === id ? { ...file, ...result } : file);
    publish(true);
  };

  const remove = (id: string) => {
    const removed = files.current.find(file => file.id === id);
    files.current = files.current.filter(file => file.id !== id);
    publish(removed?.status !== 'ready');
  };
  const toggle = (id: string) => {
    files.current = files.current.map(file => file.id === id && file.status === 'ready'
      ? { ...file, excluded: !file.excluded } : file);
    publish();
  };
  return { append, remove, clear, toggle, replace, retry };
}
