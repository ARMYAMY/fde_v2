/**
 * 最小 SMTP 客户端（不引入 nodemailer 等依赖）。
 *
 * 支持：隐式 TLS（465）、STARTTLS（587/25）、AUTH PLAIN / AUTH LOGIN、多行应答、
 * 超时与失败清理。凭据只在内存中使用，不写日志、不进入错误信息。
 */
import { connect as netConnect, type Socket } from "node:net";
import { connect as tlsConnect, type TLSSocket } from "node:tls";

export type SmtpOptions = {
  host: string;
  port: number;
  secure: boolean;
  requireTls: boolean;
  user: string;
  password: string;
  timeoutMs?: number;
};

export class SmtpError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SmtpError";
  }
}

type Reply = { code: number; lines: string[]; text: string };

class Reader {
  private buffer = "";
  private pending: Array<{ resolve: (reply: Reply) => void; reject: (error: Error) => void }> = [];
  private error: Error | null = null;

  private socket: Socket | TLSSocket;
  private label: string;

  constructor(socket: Socket | TLSSocket, label: string) {
    this.socket = socket;
    this.label = label;
    socket.on("data", chunk => {
      this.buffer += chunk.toString("utf8");
      this.drain();
    });
    socket.on("error", error => {
      this.error = new SmtpError(`${this.label}连接中断：${error.message}`);
      this.failAll();
    });
    socket.on("close", () => {
      if (!this.error) this.error = new SmtpError(`${this.label}连接已关闭`);
      this.failAll();
    });
  }

  private failAll() {
    const error = this.error ?? new SmtpError(`${this.label}读取失败`);
    while (this.pending.length) this.pending.shift()!.reject(error);
  }

  private tryParse(): Reply | null {
    const lines = this.buffer.split(/\r?\n/);
    if (lines.length < 2) return null;
    const collected: string[] = [];
    for (let index = 0; index < lines.length - 1; index += 1) {
      const line = lines[index];
      const match = /^(\d{3})([ -])/.exec(line);
      if (!match) return null;
      collected.push(line);
      if (match[2] === " ") {
        this.buffer = lines.slice(index + 1).join("\r\n");
        return { code: Number(match[1]), lines: collected, text: collected.join("\n") };
      }
    }
    return null;
  }

  private drain() {
    while (this.pending.length) {
      const reply = this.tryParse();
      if (!reply) return;
      this.pending.shift()!.resolve(reply);
    }
  }

  read(): Promise<Reply> {
    if (this.error) return Promise.reject(this.error);
    const parsed = this.tryParse();
    if (parsed) return Promise.resolve(parsed);
    return new Promise<Reply>((resolve, reject) => {
      this.pending.push({ resolve, reject });
    });
  }

  detach() {
    this.socket.removeAllListeners("data");
    this.socket.removeAllListeners("error");
    this.socket.removeAllListeners("close");
    this.error = null;
    this.buffer = "";
    this.failAll();
  }
}

export type SmtpSession = {
  capability: (name: string) => string | null;
  send: (options: { from: string; to: string[]; message: string }) => Promise<void>;
  close: () => Promise<void>;
};

function hostName(): string {
  return "fde-quote.local";
}

function encodeAuthCredentials(user: string, password: string, mechanism: "plain" | "login"): string[] {
  if (mechanism === "plain") {
    return [`AUTH PLAIN ${Buffer.from(`\u0000${user}\u0000${password}`, "utf8").toString("base64")}`];
  }
  return [`AUTH LOGIN`, Buffer.from(user, "utf8").toString("base64"), Buffer.from(password, "utf8").toString("base64")];
}

/** 连接并完成 EHLO/STARTTLS/AUTH；回调执行完自动 QUIT 并释放连接。 */
export async function withSmtpSession<T>(options: SmtpOptions, run: (session: SmtpSession) => Promise<T>): Promise<T> {
  const timeout = options.timeoutMs ?? 15_000;
  if (!options.host) throw new SmtpError("未配置 SMTP 服务器地址");
  if (options.secure && options.port === 0) throw new SmtpError("端口未配置");

  let socket: Socket | TLSSocket;
  try {
    socket = options.secure
      ? tlsConnect({ host: options.host, port: options.port, servername: options.host, rejectUnauthorized: true })
      : netConnect({ host: options.host, port: options.port });
  } catch (error) {
    throw new SmtpError(`无法连接邮件服务器：${(error as Error).message}`);
  }

  let reader = new Reader(socket, "SMTP ");
  socket.setTimeout(timeout);

  const capabilities = new Map<string, string>();
  let currentReader: Reader = reader;
  let currentSocket: Socket | TLSSocket = socket;

  const read = () => currentReader.read();

  const command = async (line: string, expect: number[] = [250]) => {
    currentSocket.write(`${line}\r\n`);
    const reply = await read();
    if (!expect.includes(reply.code)) {
      throw new SmtpError(`SMTP 命令被拒绝（${reply.code}）：${reply.lines.join(" ")}`);
    }
    return reply;
  };

  const ehlo = async () => {
    capabilities.clear();
    const reply = await command(`EHLO ${hostName()}`, [250]);
    for (const line of reply.lines) {
      const [, verb, value] = line.split(/[ -]/, 3);
      if (verb) capabilities.set(verb.toUpperCase(), value ?? "");
      const authLine = /\bAUTH\s+([A-Z0-9 ]+)/i.exec(line);
      if (authLine) capabilities.set("AUTH", authLine[1].trim().toUpperCase());
    }
    return reply;
  };

  try {
    const greeting = await read();
    if (greeting.code !== 220) throw new SmtpError(`邮件服务器未就绪（${greeting.code}）`);
    await ehlo();

    if (!options.secure && options.requireTls) {
      if (!capabilities.has("STARTTLS")) throw new SmtpError("邮件服务器不支持 STARTTLS，已按安全要求阻止发送");
      await command("STARTTLS", [220]);
      currentReader.detach();
      const upgraded = tlsConnect({ socket: currentSocket as Socket, servername: options.host, rejectUnauthorized: true });
      currentSocket.removeAllListeners("error");
      currentSocket = upgraded;
      currentReader = new Reader(upgraded, "SMTP(TLS) ");
      reader = currentReader;
      upgraded.setTimeout(timeout);
      await ehlo();
    }

    if (options.user && options.password) {
      const auth = capabilities.get("AUTH") ?? "";
      const mechanisms = auth.toUpperCase();
      if (mechanisms.includes("PLAIN")) {
        const [line] = encodeAuthCredentials(options.user, options.password, "plain");
        await command(line, [235]);
      } else if (mechanisms.includes("LOGIN")) {
        const [start, userLine, passLine] = encodeAuthCredentials(options.user, options.password, "login");
        await command(start, [334]);
        await command(userLine, [334]);
        await command(passLine, [235]);
      } else {
        throw new SmtpError("邮件服务器未声明支持的认证方式，已阻止发送");
      }
    }

    const session: SmtpSession = {
      capability: name => capabilities.get(name.toUpperCase()) ?? null,
      async send({ from, to, message }) {
        await command(`MAIL FROM:<${from}>`, [250]);
        for (const recipient of to) {
          await command(`RCPT TO:<${recipient}>`, [250, 251]);
        }
        await command("DATA", [354]);
        const normalized = message.replace(/\r?\n/g, "\r\n");
        const stuffed = normalized
          .split("\r\n")
          .map(line => (line.startsWith(".") ? `.${line}` : line))
          .join("\r\n");
        currentSocket.write(`${stuffed}\r\n.\r\n`);
        const reply = await read();
        if (reply.code !== 250) throw new SmtpError(`邮件投递失败（${reply.code}）：${reply.lines.join(" ")}`);
      },
      async close() {
        try {
          await command("QUIT", [221]);
        } catch {
          // 关闭阶段的异常不影响已投递结果。
        }
      },
    };

    const result = await run(session);
    await session.close().catch(() => undefined);
    currentSocket.destroy();
    return result;
  } catch (error) {
    currentSocket.destroy();
    if (error instanceof SmtpError) throw error;
    throw new SmtpError(`邮件服务异常：${(error as Error).message}`);
  } finally {
    void reader;
  }
}
