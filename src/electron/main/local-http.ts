import http from "node:http";

const loopbackHosts = new Set(["localhost", "127.0.0.1", "[::1]"]);
export const MAX_REQUEST_BYTES = 10 * 1024 * 1024;

/** A configured external browser may read its folder's responses, but never the upstream server. */
export function classifyRequest(req: http.IncomingMessage): "local" | "linked" | "denied" {
  const host = req.headers.host?.toLowerCase();
  const port = req.socket.localPort;
  if (!port || !Array.from(loopbackHosts).some((name) => host === name + ":" + port || (port === 80 && host === name))) return "denied";
  const origin = req.headers.origin;
  if (origin === undefined) return req.headers["sec-fetch-site"] === "cross-site" ? "denied" : "local";
  const url = URL.parse(origin);
  if (!url || (url.protocol !== "http:" && url.protocol !== "https:") || url.origin !== origin) return "denied";
  return loopbackHosts.has(url.hostname) ? "local" : "linked";
}

export function denyRequest(req: http.IncomingMessage, res: http.ServerResponse, status = 403): void {
  res.shouldKeepAlive = false;
  res.writeHead(status, { "Content-Type": "text/plain; charset=utf-8", Vary: "Origin" });
  res.end(status === 413 ? "Request body too large" : "Forbidden");
  req.resume();
}

export async function readRequestBody(req: http.IncomingMessage, res: http.ServerResponse): Promise<Buffer | null> {
  if (Number(req.headers["content-length"]) > MAX_REQUEST_BYTES) {
    denyRequest(req, res, 413);
    return null;
  }
  if (!req.headers["transfer-encoding"] && !Number(req.headers["content-length"])) return Buffer.alloc(0);
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let length = 0;
    const onData = (chunk: Buffer): void => {
      length += chunk.length;
      if (length > MAX_REQUEST_BYTES) {
        req.off("data", onData);
        chunks.length = 0;
        denyRequest(req, res, 413);
        resolve(null);
      } else {
        chunks.push(chunk);
      }
    };
    req.on("data", onData);
    req.once("error", reject);
    req.once("end", () => {
      if (length <= MAX_REQUEST_BYTES) resolve(Buffer.concat(chunks, length));
    });
  });
}

export type LocalListener = { readonly listening: boolean; close: () => Promise<void> };

export async function listenLocal(port: number, handler: http.RequestListener): Promise<LocalListener> {
  const servers: http.Server[] = [];
  const close = async (): Promise<void> => {
    await Promise.all(servers.map((server) => new Promise<void>((done) => server.close(() => done()))));
  };
  try {
    for (const host of ["127.0.0.1", "::1"]) {
      const server = http.createServer({ requestTimeout: 30_000 }, handler);
      try {
        await new Promise<void>((resolve, reject) => {
          server.once("error", reject);
          server.listen(port, host, () => { server.off("error", reject); resolve(); });
        });
        servers.push(server);
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (host !== "::1" || (code !== "EAFNOSUPPORT" && code !== "EADDRNOTAVAIL")) throw error;
      }
    }
  } catch (error) {
    await close();
    throw error;
  }
  return { get listening() { return servers.every((server) => server.listening); }, close };
}
