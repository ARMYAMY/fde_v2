import { useEffect, useRef, useState } from "react";
import { UserRound } from "lucide-react";

const event = "fde-profile-avatar";
const key = (id: number) => "fde.profile.avatar.v1." + id;
function read(id: number) {
  try {
    const value = localStorage.getItem(key(id));
    return value?.startsWith("data:image/png;base64,") ? value : "";
  } catch { return ""; }
}

export function CurrentAvatar({ id }: { id: number }) {
  const [, update] = useState(0);
  useEffect(() => {
    const refresh = () => update(n => n + 1);
    window.addEventListener(event, refresh);
    window.addEventListener("storage", refresh);
    return () => {
      window.removeEventListener(event, refresh);
      window.removeEventListener("storage", refresh);
    };
  }, []);
  const url = read(id);
  return url ? <img alt="" src={url} className="size-8 rounded-full" /> : <UserRound className="size-4" />;
}

async function square(file: File) {
  if (!["image/jpeg", "image/png", "image/webp"].includes(file.type) || file.size > 5 * 1024 * 1024)
    throw new Error("请选择不超过 5 MB 的 JPG、PNG 或 WebP 图片。");
  const bitmap = await createImageBitmap(file);
  try {
    const side = Math.min(bitmap.width, bitmap.height);
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 160;
    const ctx = canvas.getContext("2d");
    if (!side || !ctx) throw new Error("图片无法处理");
    ctx.drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side, 0, 0, 160, 160);
    return canvas.toDataURL("image/png");
  } finally { bitmap.close(); }
}

export function ProfileAvatar({ id, name }: { id: number; name: string }) {
  const input = useRef<HTMLInputElement>(null);
  const [saved, setSaved] = useState(() => read(id));
  const [draft, setDraft] = useState(saved);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  async function select(file: File) {
    setMessage("");
    setBusy(true);
    try { setDraft(await square(file)); }
    catch { setMessage("图片无法读取。请选择不超过 5 MB 的 JPG、PNG 或 WebP 图片。"); }
    finally { setBusy(false); }
  }
  function save() {
    try {
      if (draft) localStorage.setItem(key(id), draft);
      else localStorage.removeItem(key(id));
      setSaved(draft);
      window.dispatchEvent(new Event(event));
      setMessage(draft ? "头像已保存" : "已恢复默认头像");
    } catch { setMessage("保存失败，请检查浏览器存储空间或隐私设置。"); }
  }
  return <div className="flex min-w-0 flex-col items-center gap-3 text-center text-sm">
    <div className="grid size-20 place-items-center overflow-hidden rounded-full bg-red-50 text-2xl text-red-700">
      {draft ? <img src={draft} alt="头像预览" /> : Array.from(name)[0]}
    </div>
    <input type="file" className="hidden" ref={input} aria-label="选择个人头像" accept="image/jpeg,image/png,image/webp"
      onChange={e => { const file = e.target.files?.[0]; e.target.value = ""; if (file) void select(file); }} />
    <div className="flex flex-wrap justify-center gap-3">
      <button type="button" className="rounded-lg border px-3 py-1.5 hover:bg-zinc-50" disabled={busy} onClick={() => input.current?.click()}>更换头像</button>
      <button type="button" className="text-zinc-600 disabled:opacity-50" disabled={busy || !draft}
        onClick={() => { setDraft(""); setMessage(""); }}>恢复默认</button>
    </div>
    <p className="text-xs text-zinc-500">仅保存在当前浏览器。支持 JPG、PNG、WebP，最大 5 MB，居中裁切。</p>
    <button type="button" className="rounded-lg border px-3 py-1.5 hover:border-red-300 disabled:opacity-50"
      disabled={busy || saved === draft} onClick={save}>保存头像</button>
    {message && <p role="status" className="text-xs">{message}</p>}
  </div>;
}
