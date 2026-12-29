import type http from "node:http";
import { classifyRequest, denyRequest, listenLocal, readRequestBody, type LocalListener } from "./local-http";
import { request as httpRequest } from "node:http";
import { promises as fs } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { finished } from "node:stream";

import { app } from "electron";
import { readFolderRequestBody, readRequestKeys, requestPageId } from "./request-tran-id";
import { notifyRequestHistoryChanged } from "./trusted-ipc";
import { isApiIdentity, type ApiIdentity } from "../../libs/projects/api-identity";
import { historyFolderPath, historyRequestPath, isMockFailure, type ProxyRequestRecord, type RequestHistoryUpdates } from "../../types/proxy-request";

import { applyUpstreamSpawnFromConfig, stopUpstreamSpawn } from "./upstream-spawn";
import {
  isInterceptGatewayClientEqualsUpstream,
  isInterceptGatewayMockPortCollision,
  isInterceptGatewayMockUpstreamCollision,
  readAppProxyConfigDisk,
  repairLegacyRequestTypes,
} from "./project-fs";

let gatewayServer: LocalListener | null = null;
let gatewayListenPort: number | null = null;
let gatewayLastError: string | undefined;

export type InterceptGatewayStatus = { listening: boolean; port: number | null; lastError?: string };
export const MOCK_API_SOURCE_HEADER = "x-dummybridge-api-source";

// 게이트웨이에서 내부 서버로 넘긴 요청은 최종 응답이 끝난 시점에 한 번만 기록한다.
const internalRequestMarker = randomUUID();
const recentRequests: ProxyRequestRecord[] = [];
const HISTORY_VERSION = 2;
const RECENT_REQUEST_LIMIT = 1_000;
const RECENT_REQUEST_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
let requestSequence = 0;
type HistoryPage = { key?: string; pageId?: string; product?: string; group: string };
let currentPage: HistoryPage | undefined;
let historyFilePath: string | null = null;
let historyWriteQueue: Promise<void> = Promise.resolve();
let historyWriteTimer: ReturnType<typeof setTimeout> | undefined;
let historyWritePending = false;

function isProxyRequestRecord(value: unknown): value is ProxyRequestRecord {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const row = value as Partial<ProxyRequestRecord>;
  return typeof row.id === "string"
    && typeof row.timestamp === "string"
    && typeof row.method === "string"
    && typeof row.path === "string"
    && (row.result === "mock" || row.result === "upstream" || row.result === "error")
    && typeof row.statusCode === "number"
    && typeof row.durationMs === "number";
}

function pruneRecentRequests(requests: ProxyRequestRecord[], now = Date.now()): ProxyRequestRecord[] {
  const oldestAllowed = now - RECENT_REQUEST_RETENTION_MS;
  return requests
    .filter((request) => {
      const timestamp = new Date(request.timestamp).getTime();
      return Number.isFinite(timestamp) && timestamp >= oldestAllowed;
    })
    .sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime())
    .slice(0, RECENT_REQUEST_LIMIT);
}

// 새 요청은 완료 순으로 앞에 추가되므로 정렬은 파일 복원 시에만 필요하다.
function trimHistory(now: number): void {
  if (recentRequests.length > RECENT_REQUEST_LIMIT) recentRequests.length = RECENT_REQUEST_LIMIT;
  const cutoff = now - RECENT_REQUEST_RETENTION_MS;
  while (recentRequests.length && Date.parse(recentRequests[recentRequests.length - 1].timestamp) < cutoff) recentRequests.pop();
}

// 연속 호출은 한 번에 저장하되 요청이 계속 들어와도 저장이 무한정 미뤄지지 않게 한다.
function queueRecentRequestHistoryWrite(): void {
  if (!historyFilePath || historyWriteTimer) return;
  historyWriteTimer = setTimeout(writePendingHistory, 200);
}

function writePendingHistory(): void {
  if (!historyWriteTimer || !historyFilePath) return;
  clearTimeout(historyWriteTimer);
  historyWriteTimer = undefined;
  if (historyWritePending) return;
  historyWritePending = true;
  const filePath = historyFilePath;
  historyWriteQueue = historyWriteQueue
    .then(async () => {
      historyWritePending = false;
      const snapshot = JSON.stringify({ version: HISTORY_VERSION, requests: recentRequests });
      const temporaryPath = filePath + "." + randomUUID();
      try {
        await fs.writeFile(temporaryPath, snapshot, { flag: "wx", mode: 0o600 });
        await fs.rename(temporaryPath, filePath);
      } finally {
        await fs.rm(temporaryPath, { force: true });
      }
    })
    .catch((error: unknown) => {
      console.error("[recent-requests] failed to save request history:", error);
    });
}

export async function initializeProxyRequestHistory(): Promise<void> {
  historyFilePath = join(app.getPath("userData"), "recent-proxy-requests.json");
  try {
    const raw = await fs.readFile(historyFilePath, "utf8");
    const parsed = JSON.parse(raw) as { version?: unknown; requests?: unknown };
    if (!Array.isArray(parsed.requests)) return;
    const valid = parsed.requests.filter(isProxyRequestRecord);
    const sanitized = valid.map((row) => ({
      ...row,
      path: URL.parse(row.path, "http://localhost")?.pathname ?? "/",
      pageGroup: typeof row.pageGroup === "string" && /^[0-9a-f-]{36}$/i.test(row.pageGroup) ? row.pageGroup : undefined,
      folderPath: typeof row.folderPath === "string" ? historyFolderPath({ name: row.folderPath }) : undefined,
      mockFailure: isMockFailure(row.mockFailure) ? row.mockFailure : undefined,
    }));
    // 초기 테스트 빌드에서 남긴 본문 필드는 다음 기록 저장 시 제외한다.
    for (const row of sanitized) {
      if ("divisionName" in row) delete row.divisionName;
    }
    const restored = pruneRecentRequests(sanitized);
    const upgrade = parsed.version === 1;
    if (upgrade) await repairLegacyRequestTypes(restored).catch((error) => console.warn("[recent-requests] type repair skipped", error));
    recentRequests.splice(0, recentRequests.length, ...restored);
    notifyRequestHistoryChanged();
    if (upgrade || restored.length !== parsed.requests.length || valid.some((row, i) => row.path !== sanitized[i].path || "divisionName" in row)) {
      queueRecentRequestHistoryWrite();
      await flushProxyRequestHistory();
    }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code;
    if (code !== "ENOENT") console.error("[recent-requests] failed to load request history:", error);
  }
}

export async function flushProxyRequestHistory(): Promise<void> {
  writePendingHistory();
  await historyWriteQueue;
}

// 새로고침은 Referer가 바뀌지 않아도 브라우저가 최상위 문서를 다시 요청한다.
// 이미지, iframe, 프리로드 및 fetch로 받은 HTML은 화면 전환으로 보지 않는다.
function isDocumentNavigation(req: http.IncomingMessage): boolean {
  if (req.method !== "GET" || classifyRequest(req) !== "local") return false;
  const dest = req.headers["sec-fetch-dest"];
  const mode = req.headers["sec-fetch-mode"];
  if (dest || mode) {
    if (dest !== "document" || mode !== "navigate") return false;
  } else if (!req.headers.accept?.startsWith("text/html") || req.headers["x-requested-with"]) {
    // 일부 웹뷰에는 Sec-Fetch-* 헤더가 없다. 최상위 HTML 요청만 보완한다.
    return false;
  }
  return ![req.headers["sec-purpose"], req.headers.purpose].some((value) => /prefetch|prerender/i.test(String(value)));
}

// 화면을 식별할 수 없는 요청도 현재 문서에 묶는다. 주소와 쿼리 값은 저장하지 않는다.
function getPageGroup(referer: string | undefined): HistoryPage {
  const page = referer && URL.parse(referer);
  let key: string | undefined;
  if (page && ["http:", "https:"].includes(page.protocol)) {
    const path = page.pathname.replace(/\/index\.html?$/i, "/").replace(/\/$/, "");
    key = JSON.stringify([page.origin, path, ...["state", "product", "pageId", "screenId", "route", "view"].map((name) => page.searchParams.get(name) || "")]);
  }
  if (!currentPage || (key && currentPage.key && key !== currentPage.key)) {
    currentPage = { key, group: randomUUID() };
  } else if (key && !currentPage.key) {
    currentPage.key = key;
  }
  return currentPage;
}

type RequestOutcome = Omit<ProxyRequestRecord, "id" | "timestamp" | "pageGroup" | "method" | "path" | "durationMs" | "statusCode">;
type SetRequestOutcome = (outcome: RequestOutcome) => void;

type RequestTracker = { setOutcome: SetRequestOutcome; readPage?: (body: Buffer) => void };

function trackRequest(req: http.IncomingMessage, res: http.ServerResponse): RequestTracker {
  const method = req.method ?? "GET";
  const path = historyRequestPath(method, req.url);
  if (!path) {
    if (isDocumentNavigation(req)) currentPage = undefined;
    return { setOutcome: () => undefined };
  }
  const startedAt = performance.now();
  let page = getPageGroup(req.headers.referer);
  let outcome: RequestOutcome = { result: "error" };

  const stopTracking = finished(res, { readable: false }, (error) => {
    stopTracking();
    const durationMs = Math.round(performance.now() - startedAt);
    const timestamp = new Date();
    requestSequence += 1;
    recentRequests.unshift({
      ...outcome,
      pageGroup: page.group,
      id: `${timestamp.getTime()}-${requestSequence}`,
      timestamp: timestamp.toISOString(),
      method,
      path,
      // 헤더를 보내기 전에 클라이언트가 연결을 닫으면 기록에만 499를 사용한다.
      statusCode: res.headersSent ? res.statusCode : 499,
      durationMs,
      ...(error ? { result: "error", error: outcome.error ?? "응답을 모두 보내기 전에 연결이 끊겼습니다." } : {}),
    });
    trimHistory(timestamp.getTime());
    queueRecentRequestHistoryWrite();
    notifyRequestHistoryChanged();
  });
  return {
    setOutcome(next) {
      outcome = next;
    },
    readPage(body) {
      // 본문 수신 중 새 문서가 열린 경우 이전 요청이 현재 화면을 덮어쓰지 않도록 한다.
      if (page !== currentPage) return;
      const pageId = requestPageId(req.headers, body);
      // 페이지 주소와 화면 ID가 모두 비는 요청에서만 상품 전환을 보조 신호로 사용한다.
      const division =
        !pageId && !req.headers.referer && body.includes("__divisionName") ? readFolderRequestBody(body.toString(), req.headers["content-type"]).__divisionName : undefined;
      const product = typeof division === "string" ? division.trim() : undefined;
      if ((pageId && page.pageId && pageId !== page.pageId) || (product && page.product && product !== page.product)) {
        page = { key: page.key, group: randomUUID() };
        currentPage = page;
      }
      if (pageId) page.pageId = pageId;
      if (product) page.product = product;
    },
  };
}

export function trackDirectMockRequest(req: http.IncomingMessage, res: http.ServerResponse): RequestTracker | undefined {
  if (!historyRequestPath(req.method, req.url)) return;
  if (req.headers["x-dummybridge-internal"] === internalRequestMarker) {
    // 내부 전달일 때만 게이트웨이에 경로를 넘긴다. 직접 호출한 클라이언트에는 노출하지 않는다.
    return {
      setOutcome({ folderPath }) {
        if (folderPath) res.setHeader("X-DummyBridge-History-Folder", encodeURIComponent(folderPath));
      },
    };
  }
  return trackRequest(req, res);
}

export function getRequestHistoryUpdates(latestId?: string): RequestHistoryUpdates {
  const before = recentRequests.length;
  trimHistory(Date.now());
  if (before !== recentRequests.length) queueRecentRequestHistoryWrite();
  // 이전 기준이 만료되었거나 기록을 지운 경우 전체를 다시 보낸다.
  const index = latestId ? recentRequests.findIndex((entry) => entry.id === latestId) : -1;
  return { total: recentRequests.length, requests: recentRequests.slice(0, index < 0 ? undefined : index) };
}

export async function clearRecentProxyRequests(): Promise<void> {
  currentPage = undefined;
  recentRequests.splice(0, recentRequests.length);
  queueRecentRequestHistoryWrite();
  notifyRequestHistoryChanged();
  await flushProxyRequestHistory();
}

export function getInterceptGatewayStatus(): InterceptGatewayStatus {
  return {
    listening: Boolean(gatewayServer?.listening),
    port: gatewayListenPort,
    ...(gatewayLastError ? { lastError: gatewayLastError } : {}),
  };
}

export async function stopInterceptGatewayServer(): Promise<void> {
  const s = gatewayServer;
  gatewayServer = null;
  gatewayListenPort = null;
  stopUpstreamSpawn();
  await s?.close();
}

type MockServerResponse = {
  statusCode: number;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
};

/** 원 요청을 모의 서버에 그대로 전달해 mock profile별 키 추출과 응답 포맷을 한곳에서 처리합니다. */
function fetchMockResponse(
  clientReq: http.IncomingMessage,
  body: Buffer,
  mockPort: number,
): Promise<MockServerResponse | null> {
  const headers = { ...clientReq.headers } as Record<string, string | string[] | undefined>;
  headers.host = `127.0.0.1:${mockPort}`;
  headers["x-dummybridge-internal"] = internalRequestMarker;
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        hostname: "127.0.0.1",
        port: mockPort,
        path: clientReq.url ?? "/",
        method: clientReq.method,
        headers,
      },
      (pres) => {
        const chunks: Buffer[] = [];
        pres.on("data", (c) => chunks.push(Buffer.from(c)));
        pres.once("error", reject);
        pres.on("end", () => {
          resolve({
            statusCode: pres.statusCode ?? 502,
            headers: pres.headers,
            body: Buffer.concat(chunks),
          });
        });
      },
    );
    req.on("error", () => resolve(null));
    if (body.length > 0) req.write(body);
    req.end();
  });
}

function shouldTryMock(req: http.IncomingMessage): boolean {
  const method = req.method ?? "GET";
  if (method !== "GET") return ["OPTIONS", "POST", "PUT", "PATCH", "DELETE"].includes(method);

  // GET 본문은 조회 키로 쓰지 않는다. 두 응답 형식 모두에서 키가 없는 정적 파일은 바로 전달한다.
  const url = URL.parse(req.url ?? "/", "http://127.0.0.1");
  if (!url || /^\/+(?:api|mock)(?:\/|$)/.test(url.pathname) || /\.do\/?$/i.test(url.pathname)) return true;
  if (["x-mock-key", "x-tran-id", "tranid", "header"].some((key) => req.headers[key] !== undefined)) return true;
  const referer = req.headers.referer ? URL.parse(req.headers.referer) : null;
  return ["mockKey", "key", "tranId"].some((key) => url.searchParams.has(key) || referer?.searchParams.has(key));
}

function forwardToUpstream(
  clientReq: http.IncomingMessage,
  clientRes: http.ServerResponse,
  body: Buffer,
  upstreamPort: number,
  setOutcome: SetRequestOutcome,
  details: Omit<RequestOutcome, "result">,
): void {
  const headers = { ...clientReq.headers } as Record<string, string | string[] | undefined>;
  headers.host = `127.0.0.1:${upstreamPort}`;
  // 업스트림이 dummy.server.js(7777)이고, 거기서 다시 DummyBridge 게이트웨이로 요청을 전달하는 경우
  // 무한 루프를 막기 위해 "업스트림에서는 다시 전달하지 말라"는 힌트를 준다.
  headers["x-dataforge-bypass"] = "1";

  setOutcome({ result: "upstream", ...details });
  const p = httpRequest(
    {
      hostname: "127.0.0.1",
      port: upstreamPort,
      path: clientReq.url ?? "/",
      method: clientReq.method,
      headers,
    },
    (pres) => {
      pres.once("error", () => clientRes.destroy());
      clientRes.writeHead(pres.statusCode ?? 502, pres.headers);
      pres.pipe(clientRes);
    },
  );
  clientRes.once("close", () => {
    if (!clientRes.writableFinished) p.destroy();
  });
  p.on("error", (err) => {
    if (clientRes.destroyed) return;
    setOutcome({ result: "error", error: err.message, ...details });
    if (clientRes.headersSent) {
      clientRes.destroy();
      return;
    }
    clientRes.writeHead(502, { "Content-Type": "text/plain; charset=utf-8" });
    clientRes.end(err.message);
  });
  if (body.length > 0) p.write(body);
  p.end();
}

function takeMockHeader(headers: http.IncomingHttpHeaders, key: string): string | undefined {
  const raw = headers[key];
  delete headers[key];
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (value === undefined) return undefined;
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function takeMockMetadata(headers: http.IncomingHttpHeaders, suffix: string): string | undefined {
  const current = takeMockHeader(headers, `x-dummybridge-${suffix}`);
  const legacy = takeMockHeader(headers, `x-dataforge-${suffix}`);
  return current ?? legacy;
}

async function handleInterceptClient(
  clientReq: http.IncomingMessage,
  clientRes: http.ServerResponse,
  mockEnabled: boolean,
  mockPort: number,
  upstreamPort: number,
  { setOutcome, readPage }: RequestTracker,
): Promise<void> {
  const access = classifyRequest(clientReq);
  if (access === "denied" || (access === "linked" && !mockEnabled)) {
    setOutcome({ result: "error", mockFailure: access === "denied" ? "denied" : "disabled" });
    return denyRequest(clientReq, clientRes);
  }
  const body = await readRequestBody(clientReq, clientRes);
  if (body === null) {
    setOutcome({ result: "error", mockFailure: "too-large" });
    return;
  }
  readPage?.(body);
  const mock = mockEnabled && shouldTryMock(clientReq) ? await fetchMockResponse(clientReq, body, mockPort) : null;
  const responseHeaders = { ...mock?.headers };
  const folderPath = takeMockMetadata(responseHeaders, "history-folder");
  const failure = takeMockMetadata(responseHeaders, "mock-failure");
  const mockFailure = isMockFailure(failure) ? failure
    : !mockEnabled ? "disabled"
    : !mock ? "mock-unavailable"
    : mock.statusCode === 403 ? "denied"
    : mock.statusCode === 413 ? "too-large"
    : mock.statusCode >= 400 ? "internal"
    : undefined;
  if (access === "linked" && (!mock || mock.statusCode === 404 || mock.statusCode === 403)) {
    setOutcome({ result: "error", mockFailure });
    return denyRequest(clientReq, clientRes);
  }
  let tranId = takeMockMetadata(responseHeaders, "tran-id");
  if (tranId === undefined && historyRequestPath(clientReq.method, clientReq.url)) {
    const url = URL.parse(clientReq.url ?? "/", "http://127.0.0.1");
    tranId = (await readRequestKeys(clientReq.headers, url, body)).tranId;
  }
  if (clientRes.destroyed) return;
  const details = { tranId, mockFailure, folderPath };
  let selection: { apiName?: string; candidateFolders: Array<{ folderName: string; name: string }> } | undefined;

  if (mock) {
    if (mock.statusCode === 404 && takeMockMetadata(responseHeaders, "selection-required") === "1") {
      const folders = takeMockMetadata(responseHeaders, "candidate-folders");
      const apiName = takeMockMetadata(responseHeaders, "api-name");
      try {
        const parsed: unknown = JSON.parse(folders ?? "[]");
        const candidateFolders = Array.isArray(parsed)
          ? parsed.flatMap((item) => {
              if (!item || typeof item !== "object") return [];
              const row = item as { folderName?: unknown; name?: unknown };
              const folderName = typeof row.folderName === "string" ? row.folderName.trim() : "";
              const name = typeof row.name === "string" ? row.name.trim() : folderName;
              return folderName ? [{ folderName, name: name || folderName }] : [];
            })
          : [];
        if (candidateFolders.length > 1) selection = { candidateFolders, ...(apiName ? { apiName } : {}) };
      } catch {
        // 손상된 선택 정보는 일반적인 더미 미일치 요청으로 처리한다.
      }
    }
    // 404는 저장된 mock이 없다는 뜻이므로 업스트림으로 넘기고, 그 외 결과는 그대로 반환합니다.
    if (mock.statusCode !== 404) {
      const responseLabel = takeMockMetadata(responseHeaders, "response-label");
      const responseValue = takeMockMetadata(responseHeaders, "response-value");
      const apiName = takeMockMetadata(responseHeaders, "api-name");
      const rawType = takeMockMetadata(responseHeaders, "editor-type");
      const editorType = rawType === "test" || rawType === "error" ? rawType : "default";
      const sourceHeader = takeMockHeader(responseHeaders, MOCK_API_SOURCE_HEADER);
      let apiSource: ApiIdentity | null | undefined;
      if (sourceHeader !== undefined) {
        apiSource = null;
        try {
          const source: unknown = JSON.parse(sourceHeader);
          if (isApiIdentity(source)) apiSource = source;
        } catch {
          // 연결할 원본을 확인할 수 없는 기록도 보관한다.
        }
      }
      setOutcome({
        result: mockFailure ? "error" : "mock",
        ...details,
        ...(responseLabel ? { responseLabel } : {}),
        ...(apiName ? { apiName } : {}),
        ...(responseValue ? { responseValue } : {}),
        ...(apiSource !== undefined ? { apiSource } : {}),
        editorType: mockFailure ? undefined : editorType,
      });
      clientRes.writeHead(mock.statusCode, responseHeaders);
      clientRes.end(mock.body);
      return;
    }
  }

  forwardToUpstream(clientReq, clientRes, body, upstreamPort, setOutcome, {
    ...details,
    ...(selection ? { selectionRequired: true, candidateFolders: selection.candidateFolders, apiName: selection.apiName } : {}),
  });
}

export async function applyInterceptGatewayFromConfig(): Promise<void> {
  gatewayLastError = undefined;
  await stopInterceptGatewayServer();

  const config = await readAppProxyConfigDisk();
  const ig = config.interceptGateway;
  if (!ig?.enabled) return;

  if (isInterceptGatewayMockPortCollision(config)) {
    gatewayLastError =
      "모의 서버 포트와 게이트웨이 수신(클라이언트 URL) 포트가 같습니다. 모의 전용 포트는 4780 등 별도로 두세요.";
    return;
  }
  if (isInterceptGatewayClientEqualsUpstream(config)) {
    gatewayLastError =
      "클라이언트 URL 포트와 업스트림 포트가 같습니다. 클라이언트가 호출하는 포트와 실제 서버 포트는 서로 달라야 합니다. 단일 포트만 쓰는 구조는 이 연결 방식과 맞지 않습니다.";
    return;
  }
  if (isInterceptGatewayMockUpstreamCollision(config)) {
    gatewayLastError =
      "모의 서버 포트와 업스트림 포트가 같습니다. 게이트웨이 실패 시 넘길 백엔드와 DummyBridge 모의 조회 서버는 서로 다른 포트여야 합니다.";
    return;
  }

  const clientPort = Math.min(65535, Math.max(1, Math.floor(ig.clientPort)));
  const upstreamPort = Math.min(65535, Math.max(1, Math.floor(ig.upstreamPort)));
  const mockPort = config.proxyServer.port;
  const mockEnabled = Boolean(config.proxyServer.enabled);

  const serve: http.RequestListener = (req, res) => {
    const tracker = trackRequest(req, res);
    void handleInterceptClient(req, res, mockEnabled, mockPort, upstreamPort, tracker).catch((err: unknown) => {
      if (res.destroyed) return;
      gatewayLastError = err instanceof Error ? err.message : String(err);
      tracker.setOutcome({ result: "error", mockFailure: "internal", error: gatewayLastError });
      if (res.headersSent) {
        res.destroy();
        return;
      }
      res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("gateway request failed");
    });
  };

  await listenLocal(clientPort, serve)
    .then((server) => {
      gatewayServer = server;
      gatewayListenPort = clientPort;
      void applyUpstreamSpawnFromConfig();
    })
    .catch((err: NodeJS.ErrnoException) => {
      if (err?.code === "EADDRINUSE") {
        gatewayLastError = `포트 ${clientPort}가 이미 사용 중입니다(EADDRINUSE). 게이트웨이는 클라이언트가 고정으로 호출하는 URL의 포트(${clientPort})에서 listen 해야 하므로, 그 포트를 쓰던 프로세스를 먼저 종료한 뒤 다시 시도하세요. 실제 API는 업스트림 포트 ${upstreamPort}에서만 떠 있어야 합니다.`;
      } else {
        gatewayLastError = err?.message ?? String(err);
      }
    });
}

/** @deprecated */
export const getLegacyGatewayStatus = getInterceptGatewayStatus;
export type LegacyGatewayStatus = InterceptGatewayStatus;
export async function stopLegacyGatewayServer(): Promise<void> {
  await stopInterceptGatewayServer();
}
export async function applyLegacyGatewayFromConfig(): Promise<void> {
  await applyInterceptGatewayFromConfig();
}
