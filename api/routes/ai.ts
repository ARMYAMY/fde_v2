import { Hono } from "hono";
import { stream } from "hono/streaming";
import { chatRequestSchema } from "@contracts/aiService";
import { getSessionUserFromRequest, type SessionUser } from "../context";
import { AiServiceError } from "../services/aiResources";
import { openAiCall } from "../services/aiFallback";
import { aiTimeout, providerJson, thinkingParams } from "../services/aiProvider";

export const aiRoutes = new Hono<{ Variables: { user: SessionUser } }>();
aiRoutes.use("*", async (c, next) => {
  const user = await getSessionUserFromRequest(c.req.raw);
  if (!user)
    return c.json({ error: { message: "请先登录并完成账号验证" } }, 401);
  c.set("user", user);
  return next();
});
aiRoutes.onError((error, c) => {
  const status = error instanceof AiServiceError ? error.status : 400;
  // 让浏览器/网关知道繁忙或上游暂时不可用是可重试的，而不是页面错误。
  if (status === 429 || status === 503)
    c.header("Retry-After", status === 429 ? "5" : "30");
  return c.json(
    {
      error: {
        message:
          error instanceof AiServiceError
            ? error.message
            : "AI请求无效，请检查资料后重试",
      },
    },
    status as 400
  );
});

function chatContent(data: Record<string, unknown>) {
  const choices = data.choices as
    { finish_reason?: string; message?: { content?: unknown } }[] | undefined;
  if (
    data.error ||
    choices?.[0]?.finish_reason === "length" ||
    typeof choices?.[0]?.message?.content !== "string" ||
    !choices[0].message.content.trim()
  )
    throw new AiServiceError(
      "provider",
      "AI输出未完整完成，请缩小资料范围或重试"
    );
  return choices[0].message.content;
}

aiRoutes.post("/chat", async c => {
  // These uses have the same approved-account policy as existing knowledge-pack
  // and weekly-report APIs. Project AI has its own resource-checked endpoints.
  const parsed = chatRequestSchema.safeParse(await c.req.json());
  if (!parsed.success)
    throw new AiServiceError("provider", "AI请求用途或参数不支持", 400);
  const user = c.get("user");
  const input = parsed.data;
  // 首选连接/首选模型发起失败时按链路切兜底；拿到响应（含 SSE）后不再切换。
  const opened = await openAiCall(
    input.purpose,
    {
      signal: c.req.raw.signal,
      timeoutMs: aiTimeout("AI_CHAT_TOTAL_TIMEOUT_MS", 30 * 60_000),
      userId: user.id,
    },
    (config, call) =>
      call.fetch(
        "/v1/chat/completions",
        JSON.stringify({
          model: config.model,
          messages: input.messages,
          temperature: input.temperature ?? 0.3,
          max_tokens:
            input.max_tokens ??
            (input.purpose === "weekly_section" ? 8192 : 32768),
          stream: input.stream ?? true,
          ...thinkingParams(config),
        })
      )
  );
  const { call, response } = opened;
  let handedOff = false;
  try {
    if (
      !(response.headers.get("content-type") || "").includes(
        "text/event-stream"
      )
    ) {
      const data = await providerJson(response);
      const content = chatContent(data);
      call.finish("success", data.usage);
      return c.json({ choices: [{ message: { content } }], usage: data.usage });
    }
    c.header("Content-Type", "text/event-stream; charset=utf-8");
    c.header("Cache-Control", "no-cache, no-transform");
    c.header("X-Accel-Buffering", "no");
    handedOff = true;
    return stream(c, async output => {
      output.onAbort(() => call.abort());
      const reader = response.body!.getReader(),
        decoder = new TextDecoder();
      let buffer = "",
        completed = false,
        hasContent = false,
        size = 0,
        usage: unknown;
      let idle: ReturnType<typeof setTimeout>;
      const rearm = () => {
        clearTimeout(idle);
        idle = setTimeout(
          call.abort,
          aiTimeout("AI_CHAT_IDLE_TIMEOUT_MS", 20 * 60_000)
        );
      };
      rearm();
      try {
        while (!completed) {
          const { value, done } = await reader.read();
          if (done) break;
          rearm();
          size += value.length;
          if (size > 8 * 1024 * 1024) throw Error("response too large");
          buffer += decoder.decode(value, { stream: true });
          // Parse lines, not network chunks: UTF-8 and JSON may span chunks.
          const lines = buffer.split("\n");
          buffer = lines.pop() || "";
          for (const line of lines) {
            if (!line.trim().startsWith("data:")) continue;
            const payload = line.trim().slice(5).trim();
            if (payload === "[DONE]") {
              completed = true;
              break;
            }
            const data = JSON.parse(payload);
            if (data.error) throw Error("provider error");
            if (data.usage) usage = data.usage;
            const choice = data.choices?.[0];
            if (choice?.finish_reason && choice.finish_reason !== "stop")
              throw Error("incomplete generation");
            const delta = choice?.delta?.content ?? choice?.message?.content;
            if (typeof delta === "string" && delta) {
              hasContent = true;
              await output.write(
                `data: ${JSON.stringify({ choices: [{ delta: { content: delta } }] })}\n\n`
              );
            }
          }
        }
        if (!completed || !hasContent) throw Error("incomplete stream");
        await output.write("data: [DONE]\n\n");
        call.finish("success", usage);
      } catch {
        call.abort();
        if (!output.aborted)
          await output
            .write(
              `data: ${JSON.stringify({ error: { message: "AI生成中断或未完整完成，请重试" } })}\n\n`
            )
            .catch(() => undefined);
        call.finish(output.aborted ? "cancelled" : "failed");
      } finally {
        clearTimeout(idle!);
        call.abort();
        await reader.cancel().catch(() => undefined);
        reader.releaseLock();
      }
    });
  } finally {
    if (!handedOff) {
      call.abort();
      call.finish("failed");
    }
  }
});

const AUDIO_MAX_BYTES = 10 * 1024 * 1024;
/** multipart 边界/字段名/换行等固定开销，与文件本体分开计算。 */
const AUDIO_FORM_OVERHEAD = 64 * 1024;
/**
 * 只略超限的上传要先读完并丢弃再做 413，否则直接断开会让浏览器看到
 * ECONNRESET/网关错误，用户读不到“超过 10MB”的真实原因。
 * 超过此上限的异常请求不再等待。
 */
const AUDIO_DRAIN_MAX_BYTES = 32 * 1024 * 1024;
const audioTooLarge = () =>
  new AiServiceError(
    "provider",
    "录音文件超过 10MB 限制，请压缩或裁剪后重新上传",
    413
  );
const audioUnsupported = (message: string) =>
  new AiServiceError("provider", message, 415);

function audioSignature(bytes: Uint8Array) {
  const s = new TextDecoder("latin1").decode(bytes);
  return (
    (s.startsWith("RIFF") && s.slice(8, 12) === "WAVE") ||
    s.startsWith("ID3") ||
    s.startsWith("OggS") ||
    s.startsWith("fLaC") ||
    s.slice(4, 8) === "ftyp" ||
    (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0) ||
    [0x1a, 0x45, 0xdf, 0xa3].every((b, i) => bytes[i] === b)
  );
}
async function boundedAudioForm(request: Request, signal: AbortSignal) {
  if (!request.body) throw new AiServiceError("provider", "录音文件缺失", 400);
  const declared = Number(request.headers.get("content-length") || "");
  if (Number.isFinite(declared) && declared > AUDIO_DRAIN_MAX_BYTES)
    throw audioTooLarge();
  const reader = request.body.getReader(),
    chunks: Uint8Array[] = [];
  let size = 0,
    tooLarge = Number.isFinite(declared) && declared > AUDIO_MAX_BYTES + AUDIO_FORM_OVERHEAD;
  const stop = () => {
    void reader.cancel().catch(() => undefined);
  };
  signal.addEventListener("abort", stop, { once: true });
  try {
    while (!signal.aborted) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > AUDIO_DRAIN_MAX_BYTES) throw audioTooLarge();
      if (size > AUDIO_MAX_BYTES + AUDIO_FORM_OVERHEAD) {
        // 已确定超限，但继续读完（丢弃内容）才能稳定返回 413。
        tooLarge = true;
        continue;
      }
      chunks.push(value);
    }
    if (signal.aborted)
      throw new AiServiceError(
        "network",
        "录音上传已中止或超时，请检查网络后重试"
      );
    if (tooLarge) throw audioTooLarge();
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.length;
    }
    try {
      return await new Response(bytes, {
        headers: { "Content-Type": request.headers.get("Content-Type") || "" },
      }).formData();
    } catch {
      throw new AiServiceError(
        "provider",
        "录音上传内容不是有效的表单数据，请重新选择文件后重试",
        400
      );
    }
  } finally {
    signal.removeEventListener("abort", stop);
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}
aiRoutes.post("/transcribe", async c => {
  const user = c.get("user");
  // 先把录音上传解析并校验完，再进连接链路：兜底时只需换地址，不重复上传。
  const form = await boundedAudioForm(c.req.raw, c.req.raw.signal),
    file = form.get("file");
  let invalidField = false;
  form.forEach((_value, key) => {
    if (!["file", "language", "response_format"].includes(key))
      invalidField = true;
  });
  if (invalidField || form.getAll("file").length !== 1)
    throw new AiServiceError("provider", "录音请求参数不支持", 400);
  if (!(file instanceof File))
    throw new AiServiceError("provider", "请选择一个录音文件", 400);
  if (file.size === 0)
    throw audioUnsupported("录音文件为空，请重新导出后上传");
  if (file.size > AUDIO_MAX_BYTES) throw audioTooLarge();
  if (!/\.(wav|mp3|ogg|flac|aac|m4a|mp4|webm)$/i.test(file.name))
    throw audioUnsupported(
      "不支持的录音格式，请上传 wav、mp3、ogg、flac、aac、m4a、mp4 或 webm 文件"
    );
  if (!audioSignature(new Uint8Array(await file.slice(0, 64).arrayBuffer())))
    throw audioUnsupported(
      "录音文件内容与扩展名不匹配，请确认文件可正常播放后重新上传"
    );
  const format = form.get("response_format") || "verbose_json",
    language = form.get("language");
  if (
    !["json", "verbose_json"].includes(String(format)) ||
    (language && !/^[a-z-]{2,12}$/i.test(String(language)))
  )
    throw new AiServiceError("provider", "转写参数无效", 400);
  const opened = await openAiCall(
    "audio_transcription",
    {
      signal: c.req.raw.signal,
      timeoutMs: aiTimeout("AI_AUDIO_TOTAL_TIMEOUT_MS", 20 * 60_000),
      userId: user.id,
    },
    (config, call) => {
      // 每次尝试重建表单：兜底连接用自己的地址与录音模型。
      const outgoing = new FormData();
      outgoing.append("file", file);
      outgoing.append("model", config.audioModel);
      outgoing.append("response_format", String(format));
      if (language) outgoing.append("language", String(language));
      return call.fetch("/v1/audio/transcriptions", outgoing);
    }
  );
  const { call } = opened;
  try {
    const data = await providerJson(opened.response);
    if (data.error || typeof data.text !== "string")
      throw new AiServiceError("provider", "转写响应无效，请重试");
    call.finish("success", data.usage);
    return c.json({
      text: data.text,
      duration: data.duration,
      audio_info: data.audio_info,
      segments: data.segments,
      words: data.words,
    });
  } finally {
    call.abort();
    call.finish("failed");
  }
});
