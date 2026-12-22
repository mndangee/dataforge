import { folderForTran, transactionKey } from "../../libs/projects/mock-selection";
import { historyRequestPath, type MockFailure } from "../../types/proxy-request";
import type { ApiIdentity } from "../../libs/projects/api-identity";
import type http from "node:http";
import { classifyRequest, denyRequest, listenLocal, readRequestBody, type LocalListener } from "./local-http";
import net from "node:net";
import { promises as fs } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";

import { ipcMain } from "electron";
import { handle } from "./trusted-ipc";
import { readFolderRequestBody, readRequestKeys } from "./request-tran-id";
import type { AppProxyConfig, MockProfileType } from "@/types";

import { applyFallbackSpawnFromConfig, getFallbackSpawnStatus, stopFallbackSpawn, type FallbackSpawnStatus } from "./fallback-spawn";
import { getUpstreamSpawnStatus, type UpstreamSpawnStatus } from "./upstream-spawn";
import {
  applyInterceptGatewayFromConfig,
  clearRecentProxyRequests,
  getInterceptGatewayStatus,
  getRecentProxyRequests,
  trackDirectMockRequest,
  MOCK_API_SOURCE_HEADER,
  type InterceptGatewayStatus,
} from "./intercept-gateway";
import { tryParseApiResponseExportBundle } from "@/libs/datadummy/api";
import { hasActiveProxyTakeover } from "./proxy-port-takeover";
import {
  getMockDataRevision,
  isInterceptGatewayMockPortCollision,
  isInterceptGatewayMockUpstreamCollision,
  readMockProjectCatalog,
  readAppProxyConfigDisk,
  readResponsesStoreFromDisk,
  responseTypeForHistory,
  type ApiResponseRowDisk as StoreRow,
  type ResponseStoreFile,
  type MockProjectFiles,
} from "./project-fs";

let activeServer: LocalListener | null = null;
let activePort: number | null = null;
let lastError: string | undefined;
let applyQueue: Promise<void> = Promise.resolve();

type MockRuntimeSnapshot = {
  config: AppProxyConfig;
  projects: MockProjectFiles[];
};

// 프로젝트 화면이 처음 뜰 때 몰리는 요청은 같은 스냅샷을 공유합니다.
// 응답 편집 직후에도 빠르게 최신 값으로 바뀌도록 유효 시간은 짧게 유지합니다.
const MOCK_RUNTIME_CACHE_MS = 500;
type MockRuntimeCache = {
  revision: number;
  ready?: { expiresAt: number; value: MockRuntimeSnapshot };
  loading?: Promise<MockRuntimeSnapshot>;
};

let runtimeSnapshotCache: MockRuntimeCache | null = null;
let responseStores = new WeakMap<ResponseStoreFile, ReturnType<typeof readResponsesStoreFromDisk>>();

function loadResponseStore(file: ResponseStoreFile): ReturnType<typeof readResponsesStoreFromDisk> {
  const cache = responseStores;
  const cached = cache.get(file);
  if (cached) return cached;
  const loading = readResponsesStoreFromDisk(file).then((store) => {
    if (!file.keys) cache.delete(file);
    return store;
  });
  cache.set(file, loading);
  return loading;
}

function clearMockRuntimeSnapshot(): void {
  runtimeSnapshotCache = null;
  responseStores = new WeakMap();
}

async function getMockRuntimeSnapshot(): Promise<MockRuntimeSnapshot> {
  const revision = getMockDataRevision();
  if (runtimeSnapshotCache?.revision !== revision) runtimeSnapshotCache = { revision };
  // 저장 전에 시작한 디스크 읽기는 해당 요청의 캐시에만 결과를 남긴다.
  const cache = runtimeSnapshotCache;
  if (cache.ready && cache.ready.expiresAt > Date.now()) return cache.ready.value;
  if (cache.loading) return cache.loading;

  cache.loading = (async () => {
    const [config, projects] = await Promise.all([readAppProxyConfigDisk(), readMockProjectCatalog()]);
    const value = { config, projects };
    cache.ready = { expiresAt: Date.now() + MOCK_RUNTIME_CACHE_MS, value };
    return value;
  })().finally(() => {
    cache.loading = undefined;
  });
  return cache.loading;
}

export function getMockProxyStatus(): {
  listening: boolean;
  port: number | null;
  lastError?: string;
  interceptGateway: InterceptGatewayStatus;
  upstreamSpawn: UpstreamSpawnStatus;
  fallbackSpawn: FallbackSpawnStatus;
} {
  return {
    listening: Boolean(activeServer?.listening),
    port: activePort,
    interceptGateway: getInterceptGatewayStatus(),
    upstreamSpawn: getUpstreamSpawnStatus(),
    fallbackSpawn: getFallbackSpawnStatus(),
    ...(lastError ? { lastError } : {}),
  };
}

export function registerMockProxyIpc(): void {
  ipcMain.removeHandler("mock-proxy:status");
  ipcMain.removeHandler("mock-proxy:diagnostics");
  ipcMain.removeHandler("mock-proxy:recentRequests");
  ipcMain.removeHandler("mock-proxy:clearRecentRequests");
  handle("mock-proxy:status", () => getMockProxyStatus());
  handle("mock-proxy:diagnostics", () => getMockProxyDiagnostics());
  handle("mock-proxy:recentRequests", () => getRecentProxyRequests());
  handle("mock-proxy:clearRecentRequests", async () => {
    await clearRecentProxyRequests();
    return { ok: true };
  });
}

export type ProxyDiagnosticState = "healthy" | "checking" | "error" | "inactive";
export type ProxyDiagnosticStep = {
  state: ProxyDiagnosticState;
  title: string;
  detail: string;
  port?: number;
  solution?: string;
};

function canConnectTcp(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host: "127.0.0.1", port });
    let settled = false;
    const finish = (connected: boolean): void => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(connected);
    };
    socket.setTimeout(700);
    socket.once("connect", () => finish(true));
    socket.once("timeout", () => finish(false));
    socket.once("error", () => finish(false));
  });
}

export async function getMockProxyDiagnostics(): Promise<{
  overall: ProxyDiagnosticState;
  summary: string;
  steps: {
    requestConnection: ProxyDiagnosticStep;
    dummyServer: ProxyDiagnosticStep;
    projectServer: ProxyDiagnosticStep;
    autoRestore: ProxyDiagnosticStep;
  };
}> {
  const config = await readAppProxyConfigDisk();
  const status = getMockProxyStatus();
  const gateway = config.interceptGateway;
  const enabled = Boolean(gateway?.enabled && config.proxyServer.enabled);
  const upstreamPort = gateway?.upstreamPort ?? config.proxyServer.upstreamServerPort ?? 7778;
  const upstreamReachable = enabled ? await canConnectTcp(upstreamPort) : false;
  const upstreamError = status.upstreamSpawn.lastError || status.fallbackSpawn.lastError;
  const upstreamManaged = Boolean(gateway?.autoStartUpstream || config.proxyServer.upstreamAutoStart);
  const upstreamProcessRunning = status.upstreamSpawn.running || status.fallbackSpawn.running;

  const requestConnection: ProxyDiagnosticStep = !enabled
    ? { state: "inactive", title: "클라이언트 요청", detail: "아직 연결을 시작하지 않았습니다.", port: gateway?.clientPort }
    : status.interceptGateway.listening
      ? { state: "healthy", title: "클라이언트 요청", detail: "클라이언트 요청을 DummyBridge가 받고 있습니다.", port: status.interceptGateway.port ?? gateway?.clientPort }
      : { state: "error", title: "클라이언트 요청", detail: "현재 서버 포트에서 요청을 받을 수 없습니다.", port: gateway?.clientPort, solution: "해당 포트를 사용하는 프로그램을 확인한 뒤 다시 연결해 주세요." };
  const dummyServer: ProxyDiagnosticStep = !enabled
    ? { state: "inactive", title: "더미 응답", detail: "연결을 시작하면 자동으로 준비됩니다.", port: config.proxyServer.port }
    : status.listening
      ? { state: "healthy", title: "더미 응답", detail: "저장된 응답을 사용할 준비가 됐습니다.", port: status.port ?? config.proxyServer.port }
      : { state: "error", title: "더미 응답", detail: "DummyBridge 내부 서버를 시작하지 못했습니다.", port: config.proxyServer.port, solution: "추가 설정에서 DummyBridge 내부 포트를 변경해 보세요." };
  const projectServer: ProxyDiagnosticStep = !enabled
    ? { state: "inactive", title: "실제 서버", detail: "연결을 시작하면 서버 상태를 확인합니다.", port: upstreamPort }
    : upstreamReachable
      ? { state: "healthy", title: "실제 서버", detail: "더미가 없는 요청을 실제 서버로 전달할 수 있습니다.", port: upstreamPort }
    : upstreamManaged && upstreamError
        ? { state: "error", title: "실제 서버", detail: "실제 서버를 실행하지 못했습니다.", port: upstreamPort, solution: upstreamError }
        : upstreamManaged && upstreamProcessRunning
          ? { state: "checking", title: "실제 서버", detail: "서버가 응답할 때까지 확인하고 있습니다.", port: upstreamPort, solution: "계속 연결되지 않으면 서버 코드 폴더와 실행 방법을 확인해 주세요." }
          : upstreamManaged
            ? { state: "error", title: "실제 서버", detail: "서버 이동 포트에 연결할 수 없습니다.", port: upstreamPort, solution: "서버 코드 폴더와 감지된 실행 방법을 확인해 주세요." }
            : { state: "inactive", title: "실제 서버", detail: "실제 서버는 연결되지 않았습니다. 저장된 더미 응답만 사용할 수 있습니다.", port: upstreamPort, solution: `실제 서버 응답도 필요하면 실제 서버를 ${upstreamPort} 포트로 실행해 주세요.` };
  const autoRestore: ProxyDiagnosticStep = hasActiveProxyTakeover()
    ? { state: "healthy", title: "원래 서버 복구", detail: "연결을 끊거나 앱을 종료하면 원래 포트로 복구합니다.", port: gateway?.clientPort }
    : { state: "inactive", title: "원래 서버 복구", detail: "DummyBridge가 종료한 기존 서버가 없습니다.", port: gateway?.clientPort };

  const required = upstreamManaged ? [requestConnection, dummyServer, projectServer] : [requestConnection, dummyServer];
  const overall: ProxyDiagnosticState = required.some((step) => step.state === "error")
    ? "error"
    : required.some((step) => step.state === "checking")
      ? "checking"
      : required.every((step) => step.state === "healthy")
        ? "healthy"
        : "inactive";
  const summary = overall === "healthy"
    ? upstreamReachable
      ? "저장된 응답이 있으면 더미를 사용하고, 없으면 실제 서버로 전달합니다."
      : "저장된 더미 응답만 사용할 수 있습니다. 저장되지 않은 요청은 실제 서버로 전달할 수 없습니다."
    : overall === "checking"
      ? "실제 서버 연결을 확인하고 있습니다."
      : overall === "error"
        ? "연결에 확인이 필요한 항목이 있습니다."
        : "더미 응답이 아직 연결되지 않았습니다.";
  return { overall, summary, steps: { requestConnection, dummyServer, projectServer, autoRestore } };
}

export async function stopMockProxyServer(): Promise<void> {
  clearMockRuntimeSnapshot();
  stopFallbackSpawn();
  const s = activeServer;
  activeServer = null;
  activePort = null;
  await s?.close();
}

function corsHeaders(origin: string | undefined): Record<string, string> {
  return {
    Vary: "Origin",
    "X-Content-Type-Options": "nosniff",
    "Access-Control-Allow-Methods": "GET,POST,PUT,PATCH,DELETE,OPTIONS",
    "Access-Control-Allow-Headers": "Origin, X-Requested-With, Content-Type, Accept, Authorization, Cache-Control, X-DIRECT-CLIENT-ID, Header, X-Tran-Id, TranId, X-Mock-Key",
    ...(origin ? { "Access-Control-Allow-Origin": origin } : {}),
  };
}

function parseMockApiPath(pathname: string): string | null {
  const segments = pathname.split("/").filter(Boolean);
  if (segments.length < 2) return null;
  if (segments[0] !== "mock" && segments[0] !== "api") return null;
  try {
    return decodeURIComponent(segments.slice(1).join("/"));
  } catch {
    return null;
  }
}

const MAX_MOCK_LATENCY_MS = 300_000;

function pickMockLatencyMs(map: Record<string, number>, key: string): number | null {
  const ks = key.trim();
  if (!ks) return null;
  const v = map[ks];
  if (typeof v !== "number" || !Number.isFinite(v)) return null;
  return Math.max(0, Math.min(MAX_MOCK_LATENCY_MS, Math.floor(v)));
}

/** API 상세에 저장한 지연(ms) — 요청 lookup 키·tran·API 이름·별칭 모두 시도 */
function resolveMockLatencyMs(cfg: AppProxyConfig, lookupKey: string, projects: MockProjectFiles[]): number {
  const map = cfg.mockApiLatencyMs;
  if (!map || !Object.keys(map).length) return 0;
  const direct = pickMockLatencyMs(map, lookupKey);
  if (direct != null && direct > 0) return direct;

  const keysToTry = new Set<string>();
  const pathVariants = expandMockPathKeys(lookupKey, cfg.mockTranAliases);
  for (const pv of pathVariants) keysToTry.add(pv);

  for (const pv of pathVariants) {
    const norm = normalizeMockLookupKey(pv);
    for (const project of projects) {
      for (const row of project.apis) {
        const t = row.tran.trim();
        const n = row.name.trim();
        if (!n && !t) continue;
        if (t === pv || n === pv || normalizeMockLookupKey(t) === norm || normalizeMockLookupKey(n) === norm) {
          if (n) keysToTry.add(n);
          if (t) keysToTry.add(t);
        }
      }
    }
  }

  for (const k of keysToTry) {
    if (k === lookupKey) continue;
    const v = pickMockLatencyMs(map, k);
    if (v != null && v > 0) return v;
  }

  const aliases = cfg.mockTranAliases ?? {};
  const mappedName = aliases[lookupKey];
  if (mappedName) {
    const p = pickMockLatencyMs(map, mappedName);
    if (p != null && p > 0) return p;
  }
  for (const [tranKey, apiName] of Object.entries(aliases)) {
    if (apiName === lookupKey) {
      const q = pickMockLatencyMs(map, tranKey);
      if (q != null && q > 0) return q;
    }
  }
  return direct ?? 0;
}

function sleepMs(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function shouldTryDirectFallback(method: string, pathname: string): boolean {
  const m = method.toUpperCase();
  if (m !== "GET" && m !== "POST" && m !== "PUT" && m !== "PATCH") return false;
  if (pathname === "/api" || pathname.startsWith("/api/")) return true;
  return /^\/vd\/data\/[a-zA-Z0-9_.-]+\.do\/?$/i.test(pathname);
}

async function resolveMockLookupKey(
  profile: MockProfileType,
  req: http.IncomingMessage,
  url: URL | null,
  searchParams: URLSearchParams,
  rawBody: string,
): Promise<{ lookupKey: string | null; tranId?: string }> {
  const pathname = url?.pathname ?? "/";
  const apiName = parseMockApiPath(pathname)?.trim() || null;
  if (profile === "legacy-tran-envelope") {
    if (!shouldTryDirectFallback(req.method ?? "GET", pathname)) return { lookupKey: apiName };
    const { tranId } = await readRequestKeys(req.headers, url, rawBody);
    return { lookupKey: tranId ?? apiName, tranId };
  }

  const headerKey = req.headers["x-mock-key"];
  const explicitKey = apiName || (typeof headerKey === "string" && headerKey.trim()) || searchParams.get("mockKey")?.trim() || searchParams.get("key")?.trim();
  if (explicitKey) return { lookupKey: explicitKey };
  const { tranId, mockKey } = await readRequestKeys(req.headers, url, rawBody, profile);
  if (mockKey) return { lookupKey: mockKey };
  return { lookupKey: tranId || searchParams.get("tranId")?.trim() || null, tranId };
}

function toEnvelopeBodyValue(data: unknown): unknown {
  if (data === null || data === undefined) return "";
  return data;
}

function wrapEnvelopeResponse(tranId: string, data: unknown): string {
  if (data != null && typeof data === "object" && !Array.isArray(data) && "responseMessage" in data) {
    const rm = data as { responseMessage?: { body?: unknown } };
    const innerBody = rm.responseMessage?.body;
    if (innerBody !== undefined && innerBody !== null && typeof innerBody === "object") {
      const fixed = {
        ...(data as Record<string, unknown>),
        responseMessage: {
          ...(rm.responseMessage as object),
          body: toEnvelopeBodyValue(innerBody),
        },
      };
      return JSON.stringify(fixed);
    }
    return JSON.stringify(data);
  }
  return JSON.stringify({
    responseMessage: {
      header: { tranId },
      body: toEnvelopeBodyValue(data),
    },
  });
}

function normalizeConfigurationForMock(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    const bundle = tryParseApiResponseExportBundle(parsed);
    if (bundle) return bundle.configuration.trim() || null;
  } catch {
    /* plain JSON string */
  }
  return trimmed;
}

function queryConditionCount(row: StoreRow): number {
  if (!row.queryParams || typeof row.queryParams !== "object" || Array.isArray(row.queryParams)) return 0;
  return Object.entries(row.queryParams).filter(([key, value]) => key.trim() && typeof value === "string").length;
}

type ResponseConditions = {
  query: URLSearchParams;
  page: URLSearchParams;
  body: Record<string, unknown>;
};

function rowMatchesQuery(row: StoreRow, conditions: ResponseConditions): boolean {
  if (!row.queryParams || typeof row.queryParams !== "object" || Array.isArray(row.queryParams)) return false;
  const entries = Object.entries(row.queryParams).filter(([key, value]) => key.trim() && typeof value === "string");
  return (
    entries.length > 0 &&
    entries.every(([rawKey, value]) => {
      const key = rawKey.trim();
      if (row.folderCondition && conditions.page.has(key)) return conditions.page.getAll(key).includes(value);
      if (conditions.query.has(key)) return conditions.query.getAll(key).includes(value);
      if (!row.folderCondition || !Object.hasOwn(conditions.body, key)) return false;
      const field = conditions.body[key];
      return (typeof field === "string" || typeof field === "number" || typeof field === "boolean") && String(field) === value;
    })
  );
}

function mergePageQueryParams(request: URLSearchParams, page: URLSearchParams): URLSearchParams {
  const merged = new URLSearchParams(request);
  for (const [key, value] of page) {
    if (!request.has(key)) merged.append(key, value);
  }
  return merged;
}

/** 원본 폴더 이름으로 상품을 고른 뒤 같은 가져오기의 공통 루트만 다음 후보로 사용한다. */
function projectSearchGroups(projects: MockProjectFiles[], page: URL | null, conditions: ResponseConditions, savedFolder: string | undefined): MockProjectFiles[][] {
  const folderKey = (project: MockProjectFiles): string => (project.manifest.importRoute?.directory.split("/").pop() || project.manifest.name).trim().toLowerCase();
  const path =
    page?.pathname
      .replace(/\/index\.html?$/i, "/")
      .split("/")
      .filter(Boolean)
      .pop() ?? "";
  let segment = path;
  try {
    segment = decodeURIComponent(path);
  } catch {
    // 잘못 인코딩된 경로도 원문으로 비교한다.
  }
  const pageProduct = conditions.page.get("product")?.trim() || conditions.query.get("product")?.trim();
  const matchesPath = segment && projects.some((project) => folderKey(project) === segment.toLowerCase());
  const bodyProduct = typeof conditions.body.__divisionName === "string" ? conditions.body.__divisionName.trim() : "";
  const product = pageProduct || (matchesPath ? segment : bodyProduct || (!segment.includes(".") ? segment : ""));
  if (!product) return [projects];

  const matches = projects.filter((project) => folderKey(project) === product.toLowerCase());
  const collections = new Set(matches.flatMap(({ manifest }) => (manifest.importRoute ? [manifest.importRoute.collection] : [])));
  if (!collections.size && matches.length) return [matches];
  if (!projects.some(({ manifest }) => manifest.importRoute)) return [projects];

  const common = projects.filter(({ manifest }) => manifest.importRoute?.directory === "" && (!collections.size || collections.has(manifest.importRoute.collection)));
  const groups = [matches, common.filter((project) => !matches.includes(project))];
  // 이전 버전에서 사용자가 이 트랜에 직접 지정한 폴더는 상품을 찾지 못했을 때만 사용한다.
  if (!matches.length && savedFolder) {
    groups.push(projects.filter((project) => !project.manifest.importRoute && basename(project.root) === savedFolder));
  }
  return groups.filter((group) => group.length > 0);
}

type PickedConfiguration = {
  configuration: string;
  label?: string;
  value?: string;
  editorType: string;
  matchedFolderKey?: string;
  fallbackFolderKeys?: string[];
};
type ProjectConfiguration = PickedConfiguration & { apiName: string; tranId?: string; apiSource: ApiIdentity | null };

function pickProjectConfiguration(
  project: MockProjectFiles,
  store: Record<string, StoreRow[]>,
  key: string,
  config: AppProxyConfig,
  legacyValue: string | undefined,
  conditions: ResponseConditions,
  activeOnly: boolean,
  failures: Set<MockFailure>,
): ProjectConfiguration | null {
  const normalized = normalizeMockLookupKey(key);
  const storeKey = Object.hasOwn(store, key) ? key : Object.keys(store).find((name) => normalizeMockLookupKey(name) === normalized);
  if (!storeKey) return null;

  const exact = project.apis.find((row) => row.name === storeKey);
  const matches = exact ? [exact] : project.apis.filter((row) => normalizeMockLookupKey(row.name) === normalized || normalizeMockLookupKey(row.tran) === normalized);
  const endpoint = matches.length === 1 ? matches[0] : undefined;
  const apiSource = project.manifest && endpoint ? { projectId: project.manifest.id, apiId: endpoint.id } : null;
  const scoped = apiSource ? config.mockResponseValuesByApi?.[apiSource.projectId]?.[apiSource.apiId] : undefined;
  const value = scoped === undefined ? legacyValue : scoped;
  if (activeOnly && !value) return null;
  const rows = store[storeKey];
  const picked = pickConfiguration(rows, activeOnly ? value : undefined, conditions, activeOnly);
  if (!picked && !activeOnly) {
    if (!rows?.length) failures.add("no-response");
    else if (rows.some((row) => rowMatchesQuery(row, conditions) || (!row.folderVariant && !queryConditionCount(row)))) failures.add("invalid-json");
    else if (rows.some((row) => queryConditionCount(row))) failures.add("conditions");
    else failures.add("variant-only");
  }
  if (!picked) return null;
  const selected = picked.editorType !== "default" && picked.value ? rows.find((row) => row.value === picked.value) : undefined;
  const editorType = selected ? responseTypeForHistory(project.manifest, selected) : picked.editorType;
  return { ...picked, editorType, apiName: endpoint?.name ?? storeKey, tranId: endpoint?.tran.trim(), apiSource };
}

function selectedFolderForLookup(config: AppProxyConfig, projects: MockProjectFiles[], lookupKey: string): string | undefined {
  const selections = config.mockTranFolderSelections;
  if (!selections || !Object.keys(selections).length) return undefined;
  const direct = folderForTran(selections, lookupKey);
  if (direct) return direct;
  const keys = expandMockPathKeys(lookupKey, config.mockTranAliases);
  const normalized = new Set([...keys].map(transactionKey));
  const transactions = new Set<string>();
  for (const project of projects) {
    for (const api of project.apis) {
      if (normalized.has(transactionKey(api.name)) || normalized.has(transactionKey(api.tran))) transactions.add(transactionKey(api.tran || api.name));
    }
  }
  // API 이름이나 별칭으로 호출해도 같은 트랜의 선택을 따른다.
  if (transactions.size === 1) {
    const [tran] = transactions;
    const selected = folderForTran(selections, tran);
    if (selected) return selected;
  }
  for (const key of keys) {
    const selected = folderForTran(selections, key);
    if (selected) return selected;
  }
  return undefined;
}

function pickConfiguration(rows: StoreRow[] | undefined, responseValue: string | null | undefined, conditions: ResponseConditions, activeOnly = false): PickedConfiguration | null {
  if (!rows?.length) return null;

  const activeRow = responseValue ? rows.find((row) => (row.value ?? "").trim() === responseValue) : undefined;
  // 사용자가 조건 없는 응답을 명시적으로 선택했다면 URL 쿼리보다 우선한다.
  if (activeRow && queryConditionCount(activeRow) === 0) {
    const configuration = normalizeConfigurationForMock(activeRow.configuration);
    if (configuration) {
      return {
        configuration,
        label: activeRow.label,
        value: activeRow.value,
        editorType: activeRow.editorType,
      };
    }
    if (activeOnly) return null;
  }

  const matched = rows
    .map((row, index) => ({ row, index }))
    .filter(({ row }) => rowMatchesQuery(row, conditions))
    .sort((a, b) => {
      if (activeRow) {
        if (a.row === activeRow) return -1;
        if (b.row === activeRow) return 1;
      }
      return queryConditionCount(b.row) - queryConditionCount(a.row) || a.index - b.index;
    });
  for (const { row } of matched) {
    const configuration = normalizeConfigurationForMock(row.configuration);
    if (configuration) {
      const matchedFolderKey = row.folderCondition ? Object.keys(row.queryParams ?? {})[0] : undefined;
      return { configuration, label: row.label, value: row.value, editorType: row.editorType, matchedFolderKey };
    }
  }

  // 파일의 로컬 분류와 자동 선택을 분리한다. 트랜 폴더의 변형 파일은 직접 선택할 때만 사용한다.
  const fallbackRows = rows.filter((row) => queryConditionCount(row) === 0 && !row.folderVariant);
  if (fallbackRows.length === 0) return null;
  if (responseValue) {
    const byValue = fallbackRows.find((r) => (r.value ?? "").trim() === responseValue);
    const fromValue = byValue ? normalizeConfigurationForMock(byValue.configuration) : null;
    if (fromValue && byValue) return { configuration: fromValue, label: byValue.label, value: byValue.value, editorType: byValue.editorType };
    if (activeOnly) return null;
  }
  const def = fallbackRows.find((r) => r.editorType === "default");
  const fallback = def ?? fallbackRows[0];
  if (!fallback) return null;
  const configuration = normalizeConfigurationForMock(fallback.configuration);
  if (!configuration) return null;
  const fallbackFolderKeys = rows.flatMap((row) => row.folderCondition ? Object.keys(row.queryParams ?? {}) : []);
  return { configuration, label: fallback.label, value: fallback.value, editorType: fallback.editorType, fallbackFolderKeys };
}

/** `tran`·스토어 키(`name`)·URL 조각 비교용 */
function normalizeMockLookupKey(s: string): string {
  return s
    .trim()
    .replace(/\u00a0/g, " ")
    .replace(/\s+/g, " ")
    .toUpperCase();
}

/** 스토어·sample 조회용: 요청 트랜 + 별칭으로 시도할 키 목록 */
function expandMockPathKeys(pathKey: string, tranAliases?: Record<string, string>): Set<string> {
  const trimmed = pathKey.trim();
  const pathVariants = new Set<string>();
  if (!trimmed) return pathVariants;

  pathVariants.add(trimmed);
  if (tranAliases && Object.keys(tranAliases).length > 0) {
    const direct = tranAliases[trimmed];
    if (direct?.trim()) pathVariants.add(direct.trim());
    const norm = normalizeMockLookupKey(trimmed);
    for (const [from, to] of Object.entries(tranAliases)) {
      if (!to.trim()) continue;
      if (from.trim() === trimmed || normalizeMockLookupKey(from) === norm) pathVariants.add(to.trim());
    }
  }

  const withDoStripped = new Set<string>();
  for (const pv of pathVariants) {
    withDoStripped.add(pv);
    if (pv.toLowerCase().endsWith(".do")) withDoStripped.add(pv.slice(0, -3).trim());
  }
  return withDoStripped;
}

/**
 * URL 경로 키(예: DEMO.API0001, fetchSampleData, DEMO.API0001.do)에 맞는
 * `responses-store.json`의 `byApiName` 키를 찾아 설정 응답 JSON을 반환.
 * metadata 동기화 후 스토어 키가 영문키만 있어도, 트랜 ID로 호출되면 index에서 매핑한다.
 */
async function findProjectResponse(
  project: MockProjectFiles,
  pathKey: string,
  config: AppProxyConfig,
  conditions: ResponseConditions,
  failures: Set<MockFailure>,
): Promise<ProjectConfiguration | null> {
  const variants = expandMockPathKeys(pathKey, config.mockTranAliases);
  const normalized = new Set([...variants].map(normalizeMockLookupKey));
  const keys = new Set(variants);
  let registered = false;
  for (const row of project.apis) {
    const tran = row.tran.trim();
    const name = row.name.trim();
    if (normalized.has(normalizeMockLookupKey(tran)) || normalized.has(normalizeMockLookupKey(name))) {
      registered = true;
      if (name) keys.add(name);
      if (tran) keys.add(tran);
    }
  }
  if (registered) failures.add("no-response");
  const knownKeys = project.file.keys;
  if (knownKeys && ![...keys].some((key) => knownKeys.has(transactionKey(key)))) return null;
  const { byApiName } = await loadResponseStore(project.file);
  if (registered && !project.file.keys) failures.add("store-unavailable");
  const legacyValue = [...keys].map((key) => config.mockActiveApiResponses?.[key]?.responseValue).find(Boolean);
  const hasSelections = legacyValue || (project.manifest && config.mockResponseValuesByApi?.[project.manifest.id]);
  for (const activeOnly of hasSelections ? [true, false] : [false]) {
    for (const key of keys) {
      const picked = pickProjectConfiguration(project, byApiName, key, config, legacyValue, conditions, activeOnly, failures);
      if (picked) return picked;
    }
  }
  return null;
}

// 병렬 탐색 완료 순서와 무관하게, 실제 조회가 가장 많이 진행된 단계의 원인을 알려 준다.
function explainMiss(
  failures: Set<MockFailure>,
  projects: MockProjectFiles[],
  groups: MockProjectFiles[][],
  keys: Set<string>,
): MockFailure {
  if (!projects.length) return "no-folders";
  const priority: MockFailure[] = ["invalid-json", "conditions", "variant-only", "store-unavailable", "no-response"];
  const failure = priority.find((code) => failures.has(code));
  if (failure) return failure;
  const searched = new Set(groups.flat());
  if (searched.size < projects.length) {
    const normalized = new Set([...keys].map(normalizeMockLookupKey));
    const other = projects.some((project) => !searched.has(project) && project.apis.some((api) =>
      normalized.has(normalizeMockLookupKey(api.tran)) || normalized.has(normalizeMockLookupKey(api.name)),
    ));
    if (other) return "folder-mismatch";
  }
  return "unknown-tran";
}

function expandUserConfigPath(raw: string): string {
  const t = raw.trim();
  if (t.startsWith("~/")) return join(homedir(), t.slice(2));
  return t;
}

/** metadata dummy/sample/{tran}.json 전용 — 경로 조작 방지 */
function isSafeResponseBasename(name: string): boolean {
  if (!name || name.length > 160) return false;
  if (name.includes("..") || name.includes("/") || name.includes("\\")) return false;
  return /^[A-Za-z0-9._-]+$/.test(name);
}

function normalizeTransactionId(apiName: string): string {
  let t = apiName.trim();
  if (t.endsWith(".do")) t = t.slice(0, -3);
  return t;
}

async function readProjectFallbackDummyRaw(responseDirectory: string | null | undefined, apiName: string): Promise<string | null> {
  const dir = responseDirectory?.trim();
  if (!dir) return null;
  const abs = expandUserConfigPath(dir);
  const tran = normalizeTransactionId(apiName);
  if (!isSafeResponseBasename(tran)) return null;
  const fp = join(abs, `${tran}.json`);
  try {
    const stat = await fs.stat(fp);
    if (!stat.isFile()) return null;
    return await fs.readFile(fp, "utf-8");
  } catch {
    return null;
  }
}

async function handleMockRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
  const access = classifyRequest(req);
  if (access === "denied") return denyRequest(req, res);
  const snapshot = await getMockRuntimeSnapshot();
  const diskCfg = snapshot.config;
  const origin = req.headers.origin;
  const allProjects = access === "linked"
    ? snapshot.projects.filter((project) => project.manifest.linkedClients?.some((client) => client.allowedOrigins.includes(origin!)))
    : snapshot.projects;
  if (access === "linked" && !allProjects.length) return denyRequest(req, res);
  const record = trackDirectMockRequest(req, res);
  const cors = corsHeaders(origin);
  const body = await readRequestBody(req, res);
  if (body === null) {
    record?.({ result: "error", mockFailure: "too-large" });
    return;
  }

  const url = URL.parse(req.url ?? "/", "http://127.0.0.1");
  const page = req.headers.referer ? URL.parse(req.headers.referer) : null;
  const pageParams = page?.searchParams ?? new URLSearchParams();
  const searchParams = mergePageQueryParams(url?.searchParams ?? new URLSearchParams(), pageParams);

  if (req.method === "OPTIONS") {
    res.writeHead(204, cors);
    res.end();
    return;
  }

  const method = req.method ?? "GET";
  const rawBody = body.toString("utf8");
  const methodOk = ["GET", "POST", "PUT", "PATCH", "DELETE"].includes(method);
  const profile = diskCfg.mockProfile ?? "legacy-tran-envelope";
  const { lookupKey, tranId } = await resolveMockLookupKey(profile, req, url, searchParams, rawBody);
  record?.({ result: "error", tranId, mockFailure: "internal" });
  if (!lookupKey || !methodOk) {
    record?.({ result: "error", tranId, mockFailure: "missing-key" });
    res.setHeader("X-DummyBridge-Mock-Failure", "missing-key");
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8", ...cors });
    res.end("not found");
    return;
  }

  const tranAliases = diskCfg.mockTranAliases;

  const savedFolder = selectedFolderForLookup(diskCfg, allProjects, lookupKey);
  const preferredName = savedFolder ?? diskCfg.proxyServer.servingFolderName;
  const conditions: ResponseConditions = {
    query: searchParams,
    page: pageParams,
    body: readFolderRequestBody(rawBody, req.headers["content-type"]),
  };
  let pickedConfig: ProjectConfiguration | null = null;
  const failures = new Set<MockFailure>();
  const groups = projectSearchGroups(allProjects, page, conditions, savedFolder);
  for (const group of groups) {
    const preferred = preferredName
      ? (group.find((project) => basename(project.root) === preferredName) ??
        group.find((project) => normalizeMockLookupKey(basename(project.root)) === normalizeMockLookupKey(preferredName)))
      : undefined;
    if (preferred) {
      pickedConfig = await findProjectResponse(preferred, lookupKey, diskCfg, conditions, failures);
      if (pickedConfig) break;
    }

    // 트랜에 고른 폴더에서 조건에 맞는 응답이 없으면 기존 외부 응답/실제 서버로 전달한다.
    const selectedApiExists =
      savedFolder &&
      preferred &&
      [...expandMockPathKeys(lookupKey, tranAliases)].some((variant) => {
        const key = transactionKey(variant);
        return preferred.apis.some((api) => key === transactionKey(api.tran) || key === transactionKey(api.name));
      });
    if (selectedApiExists) continue;
    const matches = await Promise.all(
      group
        .filter((project) => project !== preferred)
        .map(async (project) => {
          const config = await findProjectResponse(project, lookupKey, diskCfg, conditions, failures);
          return config ? { project, config } : null;
        }),
    );
    const candidates = matches.filter((match) => match !== null);
    if (candidates.length === 1) {
      pickedConfig = candidates[0].config;
      break;
    } else if (candidates.length > 1) {
      const folders = candidates.map(({ project }) => ({
        folderName: basename(project.root),
        name: project.manifest?.name || basename(project.root),
      }));
      record?.({ result: "error", tranId, mockFailure: "multiple-folders", selectionRequired: true, candidateFolders: folders, apiName: candidates[0].config.apiName || lookupKey });
      res.writeHead(404, {
        "Content-Type": "text/plain; charset=utf-8",
        "X-DummyBridge-Mock-Failure": "multiple-folders",
        "X-DummyBridge-Selection-Required": "1",
        "X-DummyBridge-Candidate-Folders": encodeURIComponent(JSON.stringify(folders)),
        "X-DummyBridge-Api-Name": encodeURIComponent(candidates[0].config.apiName || lookupKey),
        ...cors,
      });
      res.end("multiple dummy folders contain this transaction");
      return;
    }
  }
  // 상품의 자동 기본값보다 같은 가져오기 루트의 일치하는 조건 파일을 우선한다.
  // 수동 선택과 상품 조건이 이미 일치한 경우에는 이 경로를 타지 않는다.
  if (pickedConfig?.fallbackFolderKeys && groups.length > 1) {
    const route = groups[0].find((project) => project.manifest.id === pickedConfig?.apiSource?.projectId)?.manifest.importRoute;
    const common = route?.directory && groups[1].find(({ manifest }) => manifest.importRoute?.directory === "" && manifest.importRoute.collection === route.collection);
    if (common) {
      const matched = await findProjectResponse(common, lookupKey, diskCfg, conditions, failures);
      const keys = pickedConfig.fallbackFolderKeys;
      if (matched?.matchedFolderKey && (!keys.length || keys.includes(matched.matchedFolderKey))) pickedConfig = matched;
    }
  }
  let rawConfig: string | null = pickedConfig?.configuration ?? null;

  if (rawConfig == null && access === "local") {
    const fallbackPath = diskCfg.proxyServer.fallbackResponseDirectory;
    for (const key of expandMockPathKeys(lookupKey, tranAliases)) {
      const fromProjectFallback = await readProjectFallbackDummyRaw(fallbackPath, key);
      if (fromProjectFallback != null) {
        rawConfig = fromProjectFallback;
        break;
      }
    }
  }

  if (rawConfig == null) {
    const mockFailure = explainMiss(failures, allProjects, groups, expandMockPathKeys(lookupKey, tranAliases));
    record?.({ result: "error", tranId, mockFailure });
    res.setHeader("X-DummyBridge-Mock-Failure", mockFailure);
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8", ...cors });
    res.end("no mock response for api");
    return;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawConfig) as unknown;
  } catch {
    record?.({ result: "error", tranId, mockFailure: "invalid-json" });
    res.setHeader("X-DummyBridge-Mock-Failure", "invalid-json");
    res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8", ...cors });
    res.end("invalid configuration json");
    return;
  }

  const latencyMs = resolveMockLatencyMs(diskCfg, lookupKey, allProjects);
  if (latencyMs > 0) await sleepMs(latencyMs);

  const selectionHeaders = pickedConfig
    ? {
        [MOCK_API_SOURCE_HEADER]: encodeURIComponent(JSON.stringify(pickedConfig.apiSource)),
        "X-DummyBridge-Response-Label": encodeURIComponent(pickedConfig.label || pickedConfig.editorType),
        "X-DummyBridge-Response-Value": encodeURIComponent(pickedConfig.value || ""),
        "X-DummyBridge-Api-Name": encodeURIComponent(pickedConfig.apiName || lookupKey),
        "X-DummyBridge-Editor-Type": pickedConfig.editorType,
      }
    : {
        [MOCK_API_SOURCE_HEADER]: "null",
        "X-DummyBridge-Response-Label": "Default",
        "X-DummyBridge-Api-Name": encodeURIComponent(lookupKey),
        "X-DummyBridge-Editor-Type": "default",
      };

  record?.({
    result: "mock",
    tranId: tranId ?? pickedConfig?.tranId,
    apiName: pickedConfig?.apiName || lookupKey,
    apiSource: pickedConfig?.apiSource ?? null,
    responseValue: pickedConfig?.value,
    responseLabel: pickedConfig?.label || pickedConfig?.editorType || "Default",
    editorType: pickedConfig?.editorType === "test" || pickedConfig?.editorType === "error" ? pickedConfig.editorType : "default",
  });
  if (historyRequestPath(req.method, req.url)) {
    res.setHeader("X-DummyBridge-Tran-Id", encodeURIComponent(tranId ?? pickedConfig?.tranId ?? ""));
  }
  if (profile === "legacy-tran-envelope" && tranId) {
    res.writeHead(200, { "Content-Type": "application/json; charset=utf-8", ...cors, ...selectionHeaders });
    res.end(wrapEnvelopeResponse(tranId, parsed));
    return;
  }

  res.writeHead(200, { "Content-Type": "application/json; charset=utf-8", ...cors, ...selectionHeaders });
  res.end(JSON.stringify(parsed));
}

async function applyMockProxyFromConfigNow(): Promise<void> {
  clearMockRuntimeSnapshot();
  lastError = undefined;
  await stopMockProxyServer();
  const config = await readAppProxyConfigDisk();
  if (isInterceptGatewayMockPortCollision(config)) {
    lastError =
      "모의 서버 포트와 게이트웨이 수신(클라이언트 URL) 포트가 같습니다. 수신 포트에는 게이트웨이만, 모의 조회는 4780 등 다른 포트에 두세요.";
  } else if (config.interceptGateway?.enabled && config.proxyServer.enabled && isInterceptGatewayMockUpstreamCollision(config)) {
    lastError =
      "모의 서버 포트와 게이트웨이 업스트림 포트가 같습니다. 두 역할은 서로 다른 포트여야 합니다.";
  } else if (config.proxyServer.enabled) {
    const port = config.proxyServer.port;

    const serve: http.RequestListener = (req, res) => {
      void handleMockRequest(req, res).catch((err: unknown) => {
        lastError = err instanceof Error ? err.message : String(err);
        if (res.headersSent) {
          res.destroy();
          return;
        }
        res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("mock proxy request failed");
      });
    };

    try {
      activeServer = await listenLocal(port, serve);
      activePort = port;
    } catch (err: unknown) {
      const e = err as NodeJS.ErrnoException;
      lastError = e?.message ?? String(err);
    }
  }

  await applyInterceptGatewayFromConfig();
  await applyFallbackSpawnFromConfig(Boolean(activeServer?.listening));
}

/** 설정 저장이 연속으로 발생해도 서버 stop/listen 작업이 서로 겹치지 않도록 직렬화합니다. */
export function applyMockProxyFromConfig(): Promise<void> {
  const next = applyQueue.then(applyMockProxyFromConfigNow, applyMockProxyFromConfigNow);
  applyQueue = next.catch(() => {});
  return next;
}
