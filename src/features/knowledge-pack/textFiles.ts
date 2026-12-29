import mammoth from 'mammoth';
import { MAX_VISIT_MATERIAL_LENGTH } from '@contracts/visitMaterials';

export interface TextFileEntry {
  id: string;
  name: string;
  size: number;
  status: 'reading' | 'ready' | 'invalid';
  text: string;
  error?: string;
  excluded?: boolean;
  originalFile?: File;
  fileStorageId?: string;
}

export function textFileInput(files: TextFileEntry[]) {
  const textInput = files.filter(file => file.status === 'ready' && !file.excluded).map(file => file.text).join('\n\n');
  const tooLong = textInput.length > MAX_VISIT_MATERIAL_LENGTH;
  return {
    textFiles: files,
    textInput,
    textFileName: files.length === 1 && !files[0].excluded && files[0].status === 'ready' ? files[0].name : null,
    textFileStatus: files.some(file => file.status === 'reading') ? 'reading' as const
      : files.some(file => file.status === 'invalid') || tooLong ? 'invalid' as const : null,
    error: files.find(file => file.status === 'invalid')?.error
      || (tooLong ? '合并正文超过长度限制，请移除部分文件。' : ''),
  };
}

export function validateTextFile(file: File): void {
  if (!['.txt', '.md', '.doc', '.docx'].some(ext => file.name.toLowerCase().endsWith(ext))) {
    throw new Error('不支持的文件格式。请上传 txt, md, doc, docx 格式的文件。');
  }
  if (file.size > 5 * 1024 * 1024) throw new Error('文件大小超过 5MB 限制。');
}

/** 复用原文字入口的格式、大小、UTF-8 和正文校验，不上传原文件。 */
export async function readTextFile(file: File): Promise<string> {
  validateTextFile(file);
  let text: string;
  try {
    const arrayBuffer = await file.arrayBuffer();
    text = /\.docx?$/i.test(file.name)
      ? (await mammoth.extractRawText({ arrayBuffer })).value
      : new TextDecoder('utf-8', { fatal: true }).decode(arrayBuffer);
  } catch {
    throw new Error('文件无法读取，请重新选择文件或粘贴正文。');
  }
  if (!text.trim() || text.includes('\0') || text.length > MAX_VISIT_MATERIAL_LENGTH) {
    throw new Error('文件没有可保存的正文，或正文超过长度限制。');
  }
  return text;
}
