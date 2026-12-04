import { execFile } from "node:child_process";
import { createServer, type Server } from "node:http";
import type { AddressInfo, Socket } from "node:net";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";

const runNode = promisify(execFile);

async function listen(server: Server) {
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  return (server.address() as AddressInfo).port;
}

async function close(server: Server) {
  server.closeAllConnections();
  await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
}

describe("deployment proxy configuration", () => {
  it.each(["NO_PROXY", "no_proxy"] as const)("preserves %s and routes only its explicit host directly", async key => {
    let directRequests = 0;
    let proxyRequests = 0;
    const proxySockets = new Set<Socket>();
    const target = createServer((_request, response) => {
      directRequests++;
      response.end("direct");
    });
    const proxy = createServer((_request, response) => {
      proxyRequests++;
      response.end("proxy");
    });
    proxy.on("connection", socket => {
      proxySockets.add(socket);
      socket.once("close", () => proxySockets.delete(socket));
    });
    // Native fetch uses a CONNECT tunnel even for an HTTP destination.
    proxy.on("connect", (_request, socket) => {
      proxyRequests++;
      socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      socket.once("data", () => socket.end("HTTP/1.1 200 OK\r\nContent-Length: 5\r\nConnection: close\r\n\r\nproxy"));
    });
    try {
      const targetPort = await listen(target);
      const proxyPort = await listen(proxy);
      const childScript = `
        await import(${JSON.stringify(new URL("./env.ts", import.meta.url).href)});
        const direct = await fetch("http://127.0.0.1:${targetPort}/direct", { signal: AbortSignal.timeout(5000) });
        const proxied = await fetch("http://localhost:${targetPort}/proxied", { signal: AbortSignal.timeout(5000) });
        console.log(JSON.stringify({
          direct: await direct.text(), proxied: await proxied.text(),
          configured: process.env[${JSON.stringify(key)}]
        }));
      `;
      const { stdout } = await runNode(process.execPath, ["--input-type=module", "-e", childScript], {
        timeout: 12_000,
        maxBuffer: 8192,
        env: {
          PATH: process.env.PATH,
          SystemRoot: process.env.SystemRoot,
          NODE_ENV: "test",
          NODE_USE_ENV_PROXY: "1",
          DOTENV_CONFIG_PATH: process.env.DOTENV_CONFIG_PATH,
          DOTENV_CONFIG_QUIET: "true",
          HTTP_PROXY: `http://127.0.0.1:${proxyPort}`,
          HTTPS_PROXY: `http://127.0.0.1:${proxyPort}`,
          [key]: "127.0.0.1",
        },
      });
      expect(JSON.parse(stdout.trim())).toEqual({
        direct: "direct", proxied: "proxy", configured: "127.0.0.1",
      });
      expect(directRequests).toBe(1);
      expect(proxyRequests).toBe(1);
    } finally {
      for (const socket of proxySockets) socket.destroy();
      await Promise.all([close(proxy), close(target)]);
    }
  }, 15_000);
});
