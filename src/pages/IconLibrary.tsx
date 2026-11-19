import { useEffect, useMemo, useRef, useState } from "react";
import { Copy, Download, ImageDown, Loader2, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useNotify } from "@/components/common/AppNotifications";
import { GameIcon } from "@/components/icons/GameIcon";
import { presetIconSvg } from "@/components/icons/presetIcons";
import { loadGameIconCatalog, normalizeIconSvg, type GameIconItem } from "@/components/icons/gameIconData";

const PAGE_SIZE = 120;

/** 图标库：game-icons.net 全量单色图标，按 currentColor 取色，可直接复制/下载。 */
export default function IconLibrary() {
  const notify = useNotify();
  const [catalog, setCatalog] = useState<GameIconItem[] | null>(null);
  const [loadError, setLoadError] = useState("");
  const [query, setQuery] = useState("");
  const [author, setAuthor] = useState("");
  const [color, setColor] = useState("#ed1c24");
  const [visible, setVisible] = useState(PAGE_SIZE);
  const [selected, setSelected] = useState<GameIconItem | null>(null);
  const sentinelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let cancelled = false;
    loadGameIconCatalog()
      .then(items => { if (!cancelled) setCatalog(items); })
      .catch((error: Error) => { if (!cancelled) setLoadError(error.message); });
    return () => { cancelled = true; };
  }, []);

  const authors = useMemo(() => {
    if (!catalog) return [];
    const counts = new Map<string, number>();
    for (const item of catalog) counts.set(item.a, (counts.get(item.a) ?? 0) + 1);
    return [...counts.entries()].sort((a, b) => b[1] - a[1]);
  }, [catalog]);

  const filtered = useMemo(() => {
    if (!catalog) return [];
    const keyword = query.trim().toLowerCase();
    return catalog.filter(item => {
      if (author && item.a !== author) return false;
      if (keyword && !item.n.toLowerCase().includes(keyword) && !item.a.toLowerCase().includes(keyword)) return false;
      return true;
    });
  }, [catalog, query, author]);


  useEffect(() => {
    const node = sentinelRef.current;
    if (!node) return;
    const observer = new IntersectionObserver(entries => {
      if (entries[0]?.isIntersecting) setVisible(count => count + PAGE_SIZE);
    }, { rootMargin: "400px" });
    observer.observe(node);
    return () => observer.disconnect();
  }, [filtered.length]);

  function fullSvg(item: GameIconItem) {
    return normalizeIconSvg(item.s).replace(/<svg([^>]*)>/,
      `<svg$1 style="color:${color}">`);
  }

  async function copyText(text: string, message: string) {
    try {
      await navigator.clipboard.writeText(text);
      notify.success(message);
    } catch {
      notify.error("复制失败", "浏览器未授予剪贴板权限");
    }
  }

  function downloadSvg(item: GameIconItem) {
    const blob = new Blob([fullSvg(item)], { type: "image/svg+xml" });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = `${item.n}.svg`;
    link.click();
    URL.revokeObjectURL(link.href);
    notify.success(`已下载 ${item.n}.svg`);
  }

  function downloadPng(item: GameIconItem) {
    const source = fullSvg(item);
    const dataUrl = `data:image/svg+xml;base64,${btoa(unescape(encodeURIComponent(source)))}`;
    const image = new Image();
    image.onload = () => {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 512;
      canvas.getContext("2d")?.drawImage(image, 0, 0, 512, 512);
      canvas.toBlob(blob => {
        if (!blob) return;
        const link = document.createElement("a");
        link.href = URL.createObjectURL(blob);
        link.download = `${item.n}.png`;
        link.click();
        URL.revokeObjectURL(link.href);
        notify.success(`已下载 ${item.n}.png`);
      });
    };
    image.src = dataUrl;
  }

  return (
    <div className="space-y-6">
      <header className="space-y-5">
        <div className="min-w-0">
          <span aria-hidden className="mb-3 block h-[2px] w-8 rounded-full bg-red-600" />
          <p className="text-[10px] font-medium uppercase tracking-[0.2em] text-zinc-500">FDE · ICON LIBRARY</p>
          <h1 className="mt-2 flex items-center gap-2.5 text-[26px] font-semibold leading-[1.15] tracking-[-0.025em] text-zinc-900 sm:text-[30px]">
            <span aria-hidden className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[#ed1c24]/10 text-[#ed1c24]"><GameIcon svg={presetIconSvg.iconLibrary} size={20} /></span>
            图标库
          </h1>
          <p className="mt-2.5 max-w-[62ch] text-sm leading-6 text-zinc-500">
            game-icons.net 全量单色图标（{catalog ? catalog.length : "…"} 个）。颜色由 currentColor 继承，可直接复制 SVG 或下载 PNG 用于界面、文档与原型。
          </p>
        </div>
      </header>

      <div className="rounded-xl border border-zinc-200 bg-white p-4 shadow-[0_1px_2px_rgba(24,24,27,0.04)]">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center">
          <div className="relative min-w-0 flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-zinc-400" />
            <input
              value={query}
              onChange={event => { setQuery(event.target.value); setVisible(PAGE_SIZE); }}
              placeholder="搜索图标名或作者，例如 sword / shield / fire"
              className="h-9 w-full rounded-lg border border-zinc-200 bg-white pl-9 pr-3 text-sm text-zinc-900 placeholder:text-zinc-400 focus:border-red-300 focus:outline-none focus:ring-2 focus:ring-red-100"
            />
          </div>
          <select
            value={author}
            onChange={event => { setAuthor(event.target.value); setVisible(PAGE_SIZE); }}
            className="h-9 rounded-lg border border-zinc-200 bg-white px-2.5 text-sm text-zinc-700 focus:border-red-300 focus:outline-none focus:ring-2 focus:ring-red-100 lg:max-w-[200px]"
          >
            <option value="">全部作者</option>
            {authors.map(([name, count]) => (
              <option key={name} value={name}>{name}（{count}）</option>
            ))}
          </select>
          <div className="flex items-center gap-2">
            <label className="inline-flex h-9 items-center gap-2 rounded-lg border border-zinc-200 bg-white px-2.5 text-xs text-zinc-500">
              颜色
              <input
                type="color"
                value={color}
                onChange={event => setColor(event.target.value)}
                aria-label="图标颜色"
                className="h-5 w-8 cursor-pointer rounded border-0 bg-transparent p-0"
              />
            </label>
            <span className="text-xs tabular-nums text-zinc-400">{filtered.length} / {catalog?.length ?? 0}</span>
          </div>
        </div>
      </div>

      {loadError ? (
        <div className="rounded-xl border border-red-100 bg-red-50 px-4 py-10 text-center text-sm text-red-700">{loadError}</div>
      ) : !catalog ? (
        <div className="flex items-center justify-center gap-2 rounded-xl border border-zinc-200 bg-white py-16 text-sm text-zinc-500">
          <Loader2 className="size-4 animate-spin" /> 正在加载图标库…
        </div>
      ) : filtered.length === 0 ? (
        <div className="rounded-xl border border-zinc-200 bg-white py-16 text-center text-sm text-zinc-500">没有匹配的图标，换个关键词试试</div>
      ) : (
        <>
          <div className="grid grid-cols-[repeat(auto-fill,minmax(96px,1fr))] gap-3">
            {filtered.slice(0, visible).map(item => (
              <button
                key={`${item.a}/${item.n}`}
                type="button"
                onClick={() => setSelected(item)}
                className="group flex flex-col items-center gap-2 rounded-xl border border-zinc-200 bg-white p-3 transition hover:-translate-y-0.5 hover:border-red-200 hover:shadow-[0_4px_12px_rgba(24,24,27,0.06)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-200"
                title={`${item.n} · ${item.a}`}
              >
                <span className="flex h-14 w-full items-center justify-center rounded-lg bg-zinc-50" style={{ color }}>
                  <GameIcon svg={item.s} size={32} />
                </span>
                <span className="w-full truncate text-center text-[11px] leading-4 text-zinc-600">{item.n}</span>
                <span className="w-full truncate text-center text-[10px] leading-4 text-zinc-400">{item.a}</span>
              </button>
            ))}
          </div>
          {visible < filtered.length && (
            <div ref={sentinelRef} className="flex justify-center py-4">
              <span className="inline-flex items-center gap-2 text-xs text-zinc-400"><Loader2 className="size-3.5 animate-spin" /> 加载更多…</span>
            </div>
          )}
        </>
      )}

      <p className="text-[11px] leading-5 text-zinc-400">
        数据来源 game-icons.net，作者见各图标署名，协议 CC BY 3.0（使用时保留署名）。组件用法：<code className="rounded bg-zinc-100 px-1 py-0.5 text-zinc-600">&lt;GameIcon svg=&#123;item.s&#125; size=&#123;20&#125; /&gt;</code>，颜色由外层 <code className="rounded bg-zinc-100 px-1 py-0.5 text-zinc-600">text-*</code> 或 <code className="rounded bg-zinc-100 px-1 py-0.5 text-zinc-600">style.color</code> 控制。
      </p>

      <Dialog open={selected !== null} onOpenChange={open => { if (!open) setSelected(null); }}>
        <DialogContent className="max-w-[min(92vw,480px)]">
          {selected && (
            <>
              <DialogHeader>
                <DialogTitle>{selected.n}</DialogTitle>
                <DialogDescription>作者 {selected.a} · CC BY 3.0</DialogDescription>
              </DialogHeader>
              <div className="flex justify-center rounded-xl bg-zinc-50 py-8" style={{ color }}>
                <GameIcon svg={selected.s} size={144} title={selected.n} />
              </div>
              <div className="flex flex-wrap justify-center gap-2">
                <Button size="sm" onClick={() => copyText(fullSvg(selected), "SVG 代码已复制")}>
                  <Copy /> 复制 SVG
                </Button>
                <Button size="sm" variant="outline" onClick={() => {
                  const match = fullSvg(selected).match(/<svg[^>]*>([\s\S]*)<\/svg>/);
                  copyText(match ? match[1] : fullSvg(selected), "innerHTML 已复制");
                }}>
                  <Copy /> 复制 innerHTML
                </Button>
                <Button size="sm" variant="outline" onClick={() => downloadSvg(selected)}>
                  <Download /> 下载 SVG
                </Button>
                <Button size="sm" variant="outline" onClick={() => downloadPng(selected)}>
                  <ImageDown /> 下载 PNG
                </Button>
              </div>
              <p className="break-all text-center text-[11px] leading-4 text-zinc-400">/game-icons/icons-data.json · {selected.a}/{selected.n}</p>
            </>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
