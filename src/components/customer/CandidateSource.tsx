import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { FileText } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogTrigger } from "@/components/ui/dialog";
import {
  QuoteDialogContent,
  QuoteDialogHeader,
} from "@/components/quote/QuoteDialog";

export type CandidateSourceCitation = {
  materialVersionId: number;
  quote: string;
  // 原文字符串的 UTF-16 偏移，起点包含，终点不包含。
  startOffset: number;
  endOffset: number;
};

type MaterialSource = {
  status: "ready";
  materialVersionId: number;
  fileName: string | null;
  versionLabel: string;
  text: string;
};

export type CandidateSourceReadResult =
  | MaterialSource
  | { status: "forbidden" | "not-found" };

// 调用方将读取函数绑定到当前拜访和授权上下文。
type SourceReader = (materialVersionId: number) => Promise<CandidateSourceReadResult>;

export function CandidateSource({
  citation,
  readSource,
}: {
  citation?: CandidateSourceCitation | null;
  readSource: SourceReader;
}) {
  if (!citation) {
    return <p className="text-xs text-zinc-500">此候选未记录原文引文。</p>;
  }

  return <CandidateSourceDialog citation={citation} readSource={readSource} />;
}

function CandidateSourceDialog({
  citation,
  readSource,
}: {
  citation: CandidateSourceCitation;
  readSource: SourceReader;
}) {
  const [open, setOpen] = useState(false);
  const { materialVersionId, startOffset, endOffset, quote } = citation;

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button type="button" variant="link" size="sm" className="px-0 text-xs">
          <FileText aria-hidden="true" /> 查看原文
        </Button>
      </DialogTrigger>
      <QuoteDialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-2xl">
        <QuoteDialogHeader
          icon={FileText}
          title="候选原文"
          description="查看生成此候选时引用的材料。"
          className="pr-8 text-left"
        />
        {open && (
          <CandidateSourceBody
            key={JSON.stringify([materialVersionId, startOffset, endOffset, quote])}
            citation={citation}
            readSource={readSource}
          />
        )}
      </QuoteDialogContent>
    </Dialog>
  );
}

function CandidateSourceBody({
  citation,
  readSource,
}: {
  citation: CandidateSourceCitation;
  readSource: SourceReader;
}) {
  const { materialVersionId, quote, startOffset, endOffset } = citation;
  const [request, setRequest] = useState<{
    reader: SourceReader;
    result: CandidateSourceReadResult | "error" | null;
  }>({ reader: readSource, result: null });
  const scroller = useRef<HTMLDivElement>(null);
  const highlight = useRef<HTMLElement>(null);

  // 如果读取上下文变化，立即清除上一次授权读取的正文。
  if (request.reader !== readSource) {
    setRequest({ reader: readSource, result: null });
  }

  useEffect(() => {
    let active = true;

    async function loadSource() {
      let next: CandidateSourceReadResult | "error";
      try {
        next = await readSource(materialVersionId);
      } catch {
        next = "error";
      }
      if (active) setRequest({ reader: readSource, result: next });
    }

    void loadSource();
    return () => {
      active = false;
    };
  }, [materialVersionId, readSource]);

  const result = request.result;
  const source =
    result && result !== "error" && result.status === "ready" &&
    result.materialVersionId === materialVersionId
      ? result
      : null;
  const matchesQuote =
    source !== null && quote.trim().length > 0 &&
    Number.isInteger(startOffset) && Number.isInteger(endOffset) &&
    startOffset >= 0 && endOffset > startOffset && endOffset <= source.text.length &&
    source.text.slice(startOffset, endOffset) === quote;

  useLayoutEffect(() => {
    const region = scroller.current;
    const mark = highlight.current;
    if (region && mark) {
      region.scrollTop = mark.offsetTop - region.clientHeight / 3;
    }
  }, [source]);

  let message = "正在读取材料原文…";
  if (result === "error") {
    message = "暂时无法读取原文，请关闭后重试。";
  } else if (result?.status === "forbidden") {
    message = "你没有权限查看此材料的原文。";
  } else if (result && !source) {
    message = "此引文对应的材料版本不可用。";
  } else if (source) {
    message = matchesQuote ? "已定位到引文。" : "无法在此材料版本中定位引文。";
  }

  return (
    <div className="min-w-0 space-y-2">
      {source && (
        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1 text-sm text-zinc-900">
          <span className="min-w-0 font-medium [overflow-wrap:anywhere]">
            {source.fileName || "拜访材料"}
          </span>
          <span className="text-xs text-zinc-500 [overflow-wrap:anywhere]">{source.versionLabel}</span>
        </div>
      )}
      <p role="status" className="text-xs text-zinc-600">{message}</p>
      {source && matchesQuote && (
        <div
          ref={scroller}
          role="region"
          aria-label="材料原文"
          tabIndex={0}
          className="relative max-h-[min(55dvh,30rem)] overflow-y-auto overscroll-contain whitespace-pre-wrap rounded-lg border border-zinc-200 bg-zinc-50 p-3 text-sm leading-relaxed text-zinc-800 [overflow-wrap:anywhere] focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary"
        >
          {source.text.slice(0, startOffset)}
          <mark ref={highlight} className="rounded-sm bg-amber-200 text-zinc-900">
            {source.text.slice(startOffset, endOffset)}
          </mark>
          {source.text.slice(endOffset)}
        </div>
      )}
    </div>
  );
}
