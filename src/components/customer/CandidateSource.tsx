import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { TRPCClientError } from "@trpc/client";
import { FileText } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogTrigger } from "@/components/ui/dialog";
import { locateVisitAnalysisCitation } from "../../../domain/customer/visitAnalysisHistory";
import {
  QuoteDialogContent,
  QuoteDialogHeader,
} from "@/components/quote/QuoteDialog";

export type CandidateSourceCitation = {
  materialVersion: number;
  quote: string;
  // 原文字符串的 UTF-16 偏移，起点包含，终点不包含。
  start: number;
  end: number;
  anonymized?: true;
};

type MaterialSource = {
  version: number;
  fileName: string | null;
  content: string;
};

type SourceResult =
  | { status: "ready"; material: MaterialSource }
  | { status: "forbidden" | "not-found" | "error" };

// 调用方将读取函数绑定到当前拜访和授权上下文。
type SourceReader = (materialVersion: number) => Promise<MaterialSource>;

export function CandidateSource({
  citation,
  readSource,
}: {
  citation?: CandidateSourceCitation | null;
  readSource: SourceReader;
}) {
  if (!citation) {
    return <p className="text-xs text-zinc-500">此候选缺少可靠的原文定位依据。</p>;
  }

  if (citation.anonymized) {
    return <p className="text-xs text-zinc-500">该引文包含已匿名姓名，原文定位已隐藏。</p>;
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
  const { materialVersion, start, end, quote } = citation;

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
            key={JSON.stringify([materialVersion, start, end, quote])}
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
  const { materialVersion, quote, start, end } = citation;
  const [request, setRequest] = useState<{
    reader: SourceReader;
    result: SourceResult | null;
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
      let next: SourceResult;
      try {
        const material = await readSource(materialVersion);
        next = { status: "ready", material };
      } catch (error) {
        const code = error instanceof TRPCClientError ? error.data?.code : undefined;
        if (code === "FORBIDDEN") next = { status: "forbidden" };
        else if (code === "NOT_FOUND") next = { status: "not-found" };
        else next = { status: "error" };
      }
      if (active) setRequest({ reader: readSource, result: next });
    }

    void loadSource();
    return () => {
      active = false;
    };
  }, [materialVersion, readSource]);

  const result = request.result;
  const source =
    result?.status === "ready" && result.material.version === materialVersion
      ? result.material
      : null;
  const located = source ? locateVisitAnalysisCitation(source, quote) : null;
  const matchesQuote =
    Number.isSafeInteger(materialVersion) && materialVersion > 0 && quote.trim().length > 0 &&
    located !== null && located.start === start && located.end === end;

  useLayoutEffect(() => {
    const region = scroller.current;
    const mark = highlight.current;
    if (region && mark) {
      region.scrollTop = mark.offsetTop - region.clientHeight / 3;
    }
  }, [source]);

  let message = "正在读取材料原文…";
  if (result?.status === "error") {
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
          <span className="text-xs text-zinc-500">版本 {source.version}</span>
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
          {source.content.slice(0, start)}
          <mark ref={highlight} className="rounded-sm bg-amber-200 text-zinc-900">
            {source.content.slice(start, end)}
          </mark>
          {source.content.slice(end)}
        </div>
      )}
    </div>
  );
}
