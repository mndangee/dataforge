import { responseConditionSignature, type ResponseCondition } from "../../libs/projects/response-condition";
import { applyMockSelectionChange, coerceResponseValues, forgetMockApi, forgetMockFolder, transactionKey } from "../../libs/projects/mock-selection";
import { finishLegacyMigrationAfterReset, migrateBrowserFoldersOnce, rememberFolderDeletion, type BrowserFolderCheckpoint } from "./legacy-user-data";
import { isApiIdentity, legacyApiId } from "../../libs/projects/api-identity";
import { createHash, randomUUID } from "crypto";
import type { Dirent } from "fs";
import { promises as fs } from "fs";
import { tmpdir } from "os";
import JSON5 from "json5";
import { basename, dirname, join, relative, sep } from "path";

import { checkEntry, checkProjectLayout, copyImportTree, importJournal, isSafeProjectFolderName, parseImportJournal, type ApiImportJournal } from "./project-paths";
import { handle } from "./trusted-ipc";
import { createFolderJson, folderJson, MAX_IMPORT_JSON_BYTES, saveFolderJson, SourceError, validFolderJsonPath, type FolderJson } from "./folder-json";
import { app, BrowserWindow, dialog, ipcMain } from "electron";

import type { FolderDeleteResult, FolderDeleteTarget } from "../../types/folder-deletion";
import type { ProxyRequestRecord } from "../../types/proxy-request";
import type { AppProxyConfig, AppProxyInterceptGatewayConfig, LinkedClientEntry, MockProfileType, Project } from "@/types";
import {
  buildTransactionMetadataLookup,
  findMetadataForApi,
  normalizeTranIdKey,
  parseApiMetadataEntries,
  type ApiMetadataEntry,
} from "@/libs/api-metadata/interfaceMetadata";

export const PROJECT_MANIFEST_VERSION = 1;

export const DEFAULT_PROXY_SERVER_PORT = 4780;
export const DEFAULT_UPSTREAM_SERVER_PORT = 7778;

export const APP_PROXY_CONFIG_VERSION = 2;

/** 디스크 v1: legacyGateway, v2: interceptGateway */
export const APP_PROXY_CONFIG_VERSION_LEGACY = 1;

async function detectServerCommandInDirectory(workdir: string): Promise<
  { ok: true; command: string; script: string; packageManager: string } | { ok: false; error: string }
> {
  const dummyServerPath = join(workdir, "dummy.server.js");
  try {
    if ((await fs.stat(dummyServerPath)).isFile()) {
      return { ok: true, command: "{{node}} dummy.server.js -port {{port}}", script: "dummy.server.js", packageManager: "node" };
    }
  } catch {
    // package.json 방식도 확인한다.
  }

  let parsed: { scripts?: Record<string, unknown> };
  try {
    parsed = JSON.parse(await fs.readFile(join(workdir, "package.json"), "utf-8")) as { scripts?: Record<string, unknown> };
  } catch {
    return { ok: false, error: "package.json 또는 dummy.server.js를 찾을 수 없습니다." };
  }
  const scripts = parsed.scripts && typeof parsed.scripts === "object" ? parsed.scripts : {};
  const script = ["dev", "start", "serve"].find((name) => typeof scripts[name] === "string" && String(scripts[name]).trim());
  if (!script) return { ok: false, error: "package.json에 dev, start 또는 serve 실행 스크립트가 없습니다." };

  const exists = async (name: string): Promise<boolean> => fs.stat(join(workdir, name)).then(() => true).catch(() => false);
  const packageManager = await exists("pnpm-lock.yaml")
    ? "pnpm"
    : await exists("yarn.lock")
      ? "yarn"
      : await exists("bun.lockb") || await exists("bun.lock")
        ? "bun"
        : "npm";
  const scriptBody = String(scripts[script]).toLowerCase();
  const base = packageManager === "yarn" ? `yarn ${script}` : `${packageManager} run ${script}`;
  let portArgs = "";
  if (/\bvite\b|\bnuxt\b/.test(scriptBody)) portArgs = packageManager === "yarn" ? " --port {{port}}" : " -- --port {{port}}";
  else if (/\bnext\b/.test(scriptBody)) portArgs = packageManager === "yarn" ? " -p {{port}}" : " -- -p {{port}}";
  return { ok: true, command: `${base}${portArgs}`, script, packageManager };
}

function coerceMockProfile(raw: unknown): MockProfileType {
  return raw === "generic-json" ? "generic-json" : "legacy-tran-envelope";
}

export function coerceMockTranAliases(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const ks = String(k).trim();
    const vs = typeof v === "string" ? v.trim() : "";
    if (ks && vs) out[ks] = vs;
  }
  return out;
}

function coerceMockTranFolderSelections(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Record<string, string> = {};
  for (const [tran, folder] of Object.entries(raw as Record<string, unknown>)) {
    const key = tran.trim();
    const value = typeof folder === "string" ? folder.trim() : "";
    if (key && value && isSafeProjectFolderName(value)) out[key] = value;
  }
  return out;
}

const MAX_MOCK_API_LATENCY_MS = 300_000;

export function coerceMockApiLatencyMs(raw: unknown): Record<string, number> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const ks = String(k).trim();
    if (!ks || typeof v !== "number" || !Number.isFinite(v)) continue;
    out[ks] = Math.max(0, Math.min(MAX_MOCK_API_LATENCY_MS, Math.floor(v)));
  }
  return out;
}

export function coerceMockActiveApiResponses(raw: unknown): Record<string, import("@/types").MockActiveApiResponseRef> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Record<string, import("@/types").MockActiveApiResponseRef> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const ks = String(k).trim();
    if (!ks || !v || typeof v !== "object" || Array.isArray(v)) continue;
    const o = v as Record<string, unknown>;
    const responseValue = typeof o.responseValue === "string" ? o.responseValue.trim() : "";
    if (!responseValue) continue;
    const ed = String(o.editorType ?? "default").toLowerCase();
    const editorType: "default" | "test" | "error" = ed === "test" ? "test" : ed === "error" ? "error" : "default";
    out[ks] = { responseValue, editorType };
  }
  return out;
}

export function isInterceptGatewayMockPortCollision(config: AppProxyConfig): boolean {
  const ig = config.interceptGateway;
  if (!config.proxyServer.enabled || !ig?.enabled) return false;
  const client = Math.min(65535, Math.max(1, Math.floor(ig.clientPort)));
  return config.proxyServer.port === client;
}

/** 게이트웨이 수신 포트와 업스트림이 같으면 요청이 자기 자신 또는 잘못된 대상으로 전달됨 */
export function isInterceptGatewayClientEqualsUpstream(config: AppProxyConfig): boolean {
  const ig = config.interceptGateway;
  if (!ig?.enabled) return false;
  const c = Math.min(65535, Math.max(1, Math.floor(ig.clientPort)));
  const u = Math.min(65535, Math.max(1, Math.floor(ig.upstreamPort)));
  return c === u;
}

/** 모의 서버와 업스트림이 같은 포트면 두 프로세스를 동시에 둘 수 없음 */
export function isInterceptGatewayMockUpstreamCollision(config: AppProxyConfig): boolean {
  const ig = config.interceptGateway;
  if (!ig?.enabled || !config.proxyServer.enabled) return false;
  const u = Math.min(65535, Math.max(1, Math.floor(ig.upstreamPort)));
  return config.proxyServer.port === u;
}

/** @deprecated 이름 호환 */
export const isLegacyGatewayMockPortCollision = isInterceptGatewayMockPortCollision;

export interface ProjectManifest {
  version: number;
  id: string;
  name: string;
  description: string;
  createdAt: string;
  updatedAt: string;
  isFavorite: boolean;
  folderName: string;
  linkedClients?: LinkedClientEntry[];
  apiMetadataSources?: string[];
  importRoute?: Project["importRoute"];
}

function slugify(name: string): string {
  const s = name
    .toLowerCase()
    .trim()
    .replace(/\s+/g, "-")
    .replace(/[^a-z0-9-]/g, "")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  return s.slice(0, 80) || "project";
}

export function getProjectsRoot(): string {
  return join(app.getPath("userData"), "DummyBridge-projects");
}

async function readProjectDirectories<T>(load: (root: string) => Promise<T | null>): Promise<T[]> {
  const root = getProjectsRoot();
  let entries: Dirent[];
  try {
    entries = await fs.readdir(root, { withFileTypes: true });
  } catch {
    return [];
  }
  const roots = entries
    .filter((entry) => entry.isDirectory() && isSafeProjectFolderName(entry.name))
    .map((entry) => join(root, entry.name))
    .sort((a, b) => a.localeCompare(b));
  const projects: T[] = [];
  for (let start = 0; start < roots.length; start += 32) {
    const batch = await Promise.all(roots.slice(start, start + 32).map(load));
    for (const project of batch) if (project !== null) projects.push(project);
  }
  return projects;
}

async function listDiskProjects(): Promise<ProjectManifest[]> {
  return readProjectDirectories(readManifest);
}

async function ensureProjectsRoot(): Promise<void> {
  await fs.mkdir(getProjectsRoot(), { recursive: true });
  await checkEntry(getProjectsRoot(), "directory");
}

async function uniqueFolderName(base: string, slug: string): Promise<string> {
  const name = slug.slice(0, 80) || "project";
  let attempt = name;
  let n = 2;
  for (;;) {
    try {
      await fs.lstat(join(base, attempt));
      attempt = `${name}-${n++}`;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      return attempt;
    }
  }
}

async function findProjectDirWithManifest(root: string): Promise<string | null> {
  if (await readProjectManifestFile(root).catch(() => null)) return root;
  const entries = await fs.readdir(root, { withFileTypes: true });
  for (const ent of entries) {
    if (!ent.isDirectory()) continue;
    const sub = join(root, ent.name);
    if (await readProjectManifestFile(sub).catch(() => null)) return sub;
  }
  return null;
}

async function pickImportSourcePath(): Promise<string | null> {
  const selected = await dialog.showOpenDialog({
    title: "가져올 더미 데이터 폴더 선택",
    buttonLabel: "폴더 선택",
    properties: ["openDirectory"],
  });
  return selected.canceled ? null : (selected.filePaths[0] ?? null);
}

function coerceLinkedClients(raw: unknown): LinkedClientEntry[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: LinkedClientEntry[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const o = item as Record<string, unknown>;
    const id = typeof o.id === "string" ? o.id.trim() : "";
    const label = typeof o.label === "string" ? o.label.trim() : "";
    if (!id || !label) continue;
    const allowedOrigins = Array.isArray(o.allowedOrigins)
      ? o.allowedOrigins.filter((x): x is string => typeof x === "string").map((s) => s.trim()).filter(Boolean)
      : [];
    const notesRaw = typeof o.notes === "string" ? o.notes.trim() : "";
    out.push({
      id,
      label,
      allowedOrigins,
      ...(notesRaw ? { notes: notesRaw } : {}),
    });
  }
  return out.length ? out : undefined;
}

export async function readManifest(projectRoot: string): Promise<ProjectManifest | null> {
  try {
    await recoverInterruptedApiImport(projectRoot);
    return await readProjectManifestFile(projectRoot);
  } catch {
    return null;
  }
}

async function readProjectManifestFile(projectRoot: string): Promise<ProjectManifest | null> {
  await checkEntry(join(projectRoot, "project.json"), "file");
  const raw = await fs.readFile(join(projectRoot, "project.json"), "utf-8");
  return manifestFromJsonFilePayload(JSON.parse(raw));
}

/** 폴더의 project.json 또는 단일 JSON 파일 본문 검증·정규화 */
function manifestFromJsonFilePayload(data: unknown): ProjectManifest | null {
  if (!data || typeof data !== "object") return null;
  const d = data as Record<string, unknown>;
  if (d.version !== PROJECT_MANIFEST_VERSION) return null;
  if (typeof d.id !== "string" || typeof d.name !== "string") return null;
  const description = typeof d.description === "string" ? d.description : "";
  const createdAt = typeof d.createdAt === "string" ? d.createdAt : new Date().toISOString();
  const updatedAt = typeof d.updatedAt === "string" ? d.updatedAt : new Date().toISOString();
  const isFavorite = Boolean(d.isFavorite);
  const folderNameRaw = typeof d.folderName === "string" ? d.folderName.trim() : "";
  const folderName = folderNameRaw || slugify(d.name) || "project";
  const linkedClients = coerceLinkedClients(d.linkedClients);
  const apiMetadataSources = Array.isArray(d.apiMetadataSources)
    ? [...new Set(d.apiMetadataSources.filter((value): value is string => typeof value === "string").map((value) => value.trim()).filter(Boolean))]
    : [];
  const route = d.importRoute as Partial<NonNullable<ProjectManifest["importRoute"]>> | null;
  const base: ProjectManifest = {
    ...(route && typeof route.collection === "string" && route.collection && typeof route.directory === "string"
      ? { importRoute: { collection: route.collection, directory: route.directory, rootName: typeof route.rootName === "string" ? route.rootName : undefined } }
      : {}),
    version: PROJECT_MANIFEST_VERSION,
    id: d.id,
    name: d.name,
    description,
    createdAt,
    updatedAt,
    isFavorite,
    folderName,
  };
  return {
    ...base,
    ...(linkedClients?.length ? { linkedClients } : {}),
    ...(apiMetadataSources.length ? { apiMetadataSources } : {}),
  };
}

function getAppProxyConfigPath(): string {
  return join(app.getPath("userData"), "proxy-app-config.json");
}

/** 비정상 종료 복구 시 다음 시작에서 요청 연결이 다시 자동 점유하지 않도록 런타임 설정만 끈다. */
export async function disableProxyConfigAfterCrashRecovery(): Promise<void> {
  await mergeAppProxyConfigDisk({
    proxyServer: { enabled: false },
    interceptGateway: { enabled: false },
  });
}

function defaultInterceptGateway(): AppProxyInterceptGatewayConfig {
  return {
    enabled: false,
    clientPort: 7777,
    upstreamPort: 7778,
    autoStartUpstream: false,
    upstreamWorkdir: null,
  };
}

function migrateLegacyGatewayRawToIntercept(g: Record<string, unknown>): AppProxyInterceptGatewayConfig {
  const lp = typeof g.listenPort === "number" && Number.isFinite(g.listenPort) ? Math.floor(g.listenPort) : 7777;
  const bp = typeof g.backendPort === "number" && Number.isFinite(g.backendPort) ? Math.floor(g.backendPort) : 7778;
  let upstreamWorkdir: string | null = null;
  if ("dummyServerDirectory" in g) {
    if (g.dummyServerDirectory === null || g.dummyServerDirectory === "") upstreamWorkdir = null;
    else if (typeof g.dummyServerDirectory === "string") {
      const t = g.dummyServerDirectory.trim();
      upstreamWorkdir = t || null;
    }
  }
  return {
    enabled: Boolean(g.enabled),
    clientPort: Math.min(65535, Math.max(1, lp)),
    upstreamPort: Math.min(65535, Math.max(1, bp)),
    autoStartUpstream: Boolean(g.autoStartDummy),
    upstreamWorkdir,
  };
}

function parseInterceptGatewayFromDisk(o: Record<string, unknown>): AppProxyInterceptGatewayConfig {
  const igRaw = o.interceptGateway;
  if (igRaw != null && typeof igRaw === "object" && !Array.isArray(igRaw)) {
    const g = igRaw as Record<string, unknown>;
    const cp =
      typeof g.clientPort === "number" && Number.isFinite(g.clientPort)
        ? Math.floor(g.clientPort)
        : typeof g.listenPort === "number" && Number.isFinite(g.listenPort)
          ? Math.floor(g.listenPort)
          : 7777;
    const up =
      typeof g.upstreamPort === "number" && Number.isFinite(g.upstreamPort)
        ? Math.floor(g.upstreamPort)
        : typeof g.backendPort === "number" && Number.isFinite(g.backendPort)
          ? Math.floor(g.backendPort)
          : 7778;
    let upstreamWorkdir: string | null = null;
    if ("upstreamWorkdir" in g) {
      if (g.upstreamWorkdir === null || g.upstreamWorkdir === "") upstreamWorkdir = null;
      else if (typeof g.upstreamWorkdir === "string") {
        const t = g.upstreamWorkdir.trim();
        upstreamWorkdir = t || null;
      }
    } else if ("dummyServerDirectory" in g) {
      if (g.dummyServerDirectory === null || g.dummyServerDirectory === "") upstreamWorkdir = null;
      else if (typeof g.dummyServerDirectory === "string") {
        const t = g.dummyServerDirectory.trim();
        upstreamWorkdir = t || null;
      }
    }
    const auto =
      typeof g.autoStartUpstream === "boolean" ? g.autoStartUpstream : typeof g.autoStartDummy === "boolean" ? g.autoStartDummy : false;
    return {
      enabled: Boolean(g.enabled),
      clientPort: Math.min(65535, Math.max(1, cp)),
      upstreamPort: Math.min(65535, Math.max(1, up)),
      autoStartUpstream: Boolean(auto),
      upstreamWorkdir,
    };
  }
  const cgRaw = o.legacyGateway;
  if (cgRaw != null && typeof cgRaw === "object" && !Array.isArray(cgRaw)) {
    return migrateLegacyGatewayRawToIntercept(cgRaw as Record<string, unknown>);
  }
  return defaultInterceptGateway();
}

function defaultAppProxyConfig(): AppProxyConfig {
  return {
    version: APP_PROXY_CONFIG_VERSION,
    proxyServer: {
      port: DEFAULT_PROXY_SERVER_PORT,
      enabled: false,
      servingFolderName: null,
      fallbackResponseDirectory: null,
      upstreamAutoStart: false,
      upstreamServerWorkdir: null,
      upstreamServerPort: DEFAULT_UPSTREAM_SERVER_PORT,
      upstreamServerCommand: null,
      upstreamNodePath: null,
      legacyUpstreamAutoStart: false,
      legacyUpstreamServerWorkdir: null,
      legacyUpstreamServerPort: DEFAULT_UPSTREAM_SERVER_PORT,
    },
    interceptGateway: defaultInterceptGateway(),
    mockProfile: "legacy-tran-envelope",
    mockTranAliases: {},
    mockApiLatencyMs: {},
    mockActiveApiResponses: {},
    mockResponseValuesByApi: {},
    mockTranFolderSelections: {},
  };
}

export async function readAppProxyConfigDisk(): Promise<AppProxyConfig> {
  try {
    const raw = await fs.readFile(getAppProxyConfigPath(), "utf-8");
    const data = JSON.parse(raw) as unknown;
    if (!data || typeof data !== "object") return defaultAppProxyConfig();
    const o = data as Record<string, unknown>;
    if (o.version !== APP_PROXY_CONFIG_VERSION && o.version !== APP_PROXY_CONFIG_VERSION_LEGACY) {
      return defaultAppProxyConfig();
    }
    const ps = o.proxyServer;
    if (!ps || typeof ps !== "object") return defaultAppProxyConfig();
    const p = ps as Record<string, unknown>;
    const port = typeof p.port === "number" && Number.isFinite(p.port) ? Math.floor(p.port) : DEFAULT_PROXY_SERVER_PORT;
    const enabled = Boolean(p.enabled);
    const clamped = Math.min(65535, Math.max(1, port));
    let servingFolderName: string | null = null;
    if ("servingFolderName" in p) {
      if (p.servingFolderName === null || p.servingFolderName === "") servingFolderName = null;
      else if (typeof p.servingFolderName === "string") {
        const t = p.servingFolderName.trim();
        servingFolderName = isSafeProjectFolderName(t) ? t : null;
      }
    }
    let fallbackResponseDirectory: string | null = null;
    if ("fallbackResponseDirectory" in p) {
      if (p.fallbackResponseDirectory === null || p.fallbackResponseDirectory === "") fallbackResponseDirectory = null;
      else if (typeof p.fallbackResponseDirectory === "string") {
        const t = p.fallbackResponseDirectory.trim();
        fallbackResponseDirectory = t || null;
      }
    }
    const legacyUpstreamAutoStart = Boolean(p.legacyUpstreamAutoStart);
    let legacyUpstreamServerWorkdir: string | null = null;
    if ("legacyUpstreamServerWorkdir" in p) {
      if (p.legacyUpstreamServerWorkdir === null || p.legacyUpstreamServerWorkdir === "") legacyUpstreamServerWorkdir = null;
      else if (typeof p.legacyUpstreamServerWorkdir === "string") {
        const t = p.legacyUpstreamServerWorkdir.trim();
        legacyUpstreamServerWorkdir = t || null;
      }
    }
    let legacyUpstreamServerPort = DEFAULT_UPSTREAM_SERVER_PORT;
    if (typeof p.legacyUpstreamServerPort === "number" && Number.isFinite(p.legacyUpstreamServerPort)) {
      legacyUpstreamServerPort = Math.min(65535, Math.max(1, Math.floor(p.legacyUpstreamServerPort)));
    }
    const upstreamAutoStart = typeof p.upstreamAutoStart === "boolean" ? p.upstreamAutoStart : legacyUpstreamAutoStart;
    let upstreamServerWorkdir: string | null = null;
    if ("upstreamServerWorkdir" in p) {
      if (p.upstreamServerWorkdir === null || p.upstreamServerWorkdir === "") upstreamServerWorkdir = null;
      else if (typeof p.upstreamServerWorkdir === "string") {
        const t = p.upstreamServerWorkdir.trim();
        upstreamServerWorkdir = t || null;
      }
    } else {
      upstreamServerWorkdir = legacyUpstreamServerWorkdir;
    }
    let upstreamServerPort = legacyUpstreamServerPort;
    if (typeof p.upstreamServerPort === "number" && Number.isFinite(p.upstreamServerPort)) {
      upstreamServerPort = Math.min(65535, Math.max(1, Math.floor(p.upstreamServerPort)));
    }
    let upstreamServerCommand: string | null = null;
    if ("upstreamServerCommand" in p) {
      if (p.upstreamServerCommand === null || p.upstreamServerCommand === "") upstreamServerCommand = null;
      else if (typeof p.upstreamServerCommand === "string") {
        const t = p.upstreamServerCommand.trim();
        upstreamServerCommand = t || null;
      }
    }
    let upstreamNodePath: string | null = null;
    if ("upstreamNodePath" in p) {
      if (p.upstreamNodePath === null || p.upstreamNodePath === "") upstreamNodePath = null;
      else if (typeof p.upstreamNodePath === "string") {
        const t = p.upstreamNodePath.trim();
        upstreamNodePath = t || null;
      }
    }
    const interceptGateway = parseInterceptGatewayFromDisk(o);

    const mockTranAliases = coerceMockTranAliases(o.mockTranAliases);
    const mockProfile = coerceMockProfile(o.mockProfile);
    const mockApiLatencyMs = coerceMockApiLatencyMs(o.mockApiLatencyMs);
    const mockActiveApiResponses = coerceMockActiveApiResponses(o.mockActiveApiResponses);
    const mockTranFolderSelections = coerceMockTranFolderSelections(o.mockTranFolderSelections);

    return {
      version: o.version === APP_PROXY_CONFIG_VERSION_LEGACY ? APP_PROXY_CONFIG_VERSION : Math.floor(Number(o.version)),
      proxyServer: {
        port: clamped,
        enabled,
        servingFolderName,
        fallbackResponseDirectory,
        upstreamAutoStart,
        upstreamServerWorkdir,
        upstreamServerPort,
        upstreamServerCommand,
        upstreamNodePath,
        legacyUpstreamAutoStart,
        legacyUpstreamServerWorkdir,
        legacyUpstreamServerPort,
      },
      interceptGateway,
      mockProfile,
      mockTranAliases,
      mockApiLatencyMs,
      mockActiveApiResponses,
      mockResponseValuesByApi: coerceResponseValues(o.mockResponseValuesByApi),
      mockTranFolderSelections,
    };
  } catch {
    return defaultAppProxyConfig();
  }
}

let mockDataRevision = 0;

export function getMockDataRevision(): number {
  return mockDataRevision;
}

async function writeJsonAtomically(path: string, data: unknown): Promise<void> {
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    await fs.writeFile(temporary, JSON.stringify(data, null, 2), "utf8");
    await fs.rename(temporary, path);
  } finally {
    await fs.rm(temporary, { force: true });
  }
}

let configWrites: Promise<void> = Promise.resolve();

function updateAppProxyConfigDisk(update: (current: AppProxyConfig) => AppProxyConfig): Promise<AppProxyConfig> {
  const write = configWrites.then(async () => {
    const current = await readAppProxyConfigDisk();
    const next = update(current);
    await writeJsonAtomically(getAppProxyConfigPath(), next);
    if (current.proxyServer.upstreamServerWorkdir !== next.proxyServer.upstreamServerWorkdir || JSON.stringify(current.mockTranAliases) !== JSON.stringify(next.mockTranAliases)) {
      historyNameCache = undefined;
    }
    mockDataRevision += 1;
    return next;
  });
  configWrites = write.then(
    () => undefined,
    () => undefined,
  );
  return write;
}

function mergeAppProxyConfigDisk(partial: unknown): Promise<AppProxyConfig> {
  return updateAppProxyConfigDisk((current) => mergeAppProxyConfig(current, partial));
}

const RESPONSE_SETTING_KEYS = new Set(["mockSelection", "mockActiveApiResponses", "mockTranFolderSelections", "mockApiLatencyMs", "mockProfile", "mockTranAliases"]);

function isResponseSettingsUpdate(partial: unknown): boolean {
  if (!partial || typeof partial !== "object") return false;
  const entries = Object.entries(partial);
  if (entries.length === 0) return false;
  return entries.every(([key, value]) => {
    if (key !== "proxyServer") return RESPONSE_SETTING_KEYS.has(key);
    if (!value || typeof value !== "object") return false;
    const fields = Object.keys(value);
    return fields.length > 0 && fields.every((field) => field === "servingFolderName" || field === "fallbackResponseDirectory");
  });
}

function mergeAppProxyConfig(cur: AppProxyConfig, partial: unknown): AppProxyConfig {
  const o = partial != null && typeof partial === "object" ? (partial as Record<string, unknown>) : {};
  const psIn = o.proxyServer;
  let port = cur.proxyServer.port;
  let enabled = cur.proxyServer.enabled;
  let servingFolderName = cur.proxyServer.servingFolderName ?? null;
  let fallbackResponseDirectory = cur.proxyServer.fallbackResponseDirectory ?? null;
  let legacyUpstreamAutoStart = Boolean(cur.proxyServer.legacyUpstreamAutoStart);
  let legacyUpstreamServerWorkdir = cur.proxyServer.legacyUpstreamServerWorkdir ?? null;
  let legacyUpstreamServerPort =
    typeof cur.proxyServer.legacyUpstreamServerPort === "number" && Number.isFinite(cur.proxyServer.legacyUpstreamServerPort)
      ? Math.min(65535, Math.max(1, Math.floor(cur.proxyServer.legacyUpstreamServerPort)))
      : DEFAULT_UPSTREAM_SERVER_PORT;
  let upstreamAutoStart = typeof cur.proxyServer.upstreamAutoStart === "boolean" ? cur.proxyServer.upstreamAutoStart : legacyUpstreamAutoStart;
  let upstreamServerWorkdir = cur.proxyServer.upstreamServerWorkdir ?? legacyUpstreamServerWorkdir;
  let upstreamServerPort =
    typeof cur.proxyServer.upstreamServerPort === "number" && Number.isFinite(cur.proxyServer.upstreamServerPort)
      ? Math.min(65535, Math.max(1, Math.floor(cur.proxyServer.upstreamServerPort)))
      : legacyUpstreamServerPort;
  let upstreamServerCommand = cur.proxyServer.upstreamServerCommand ?? null;
  let upstreamNodePath = cur.proxyServer.upstreamNodePath ?? null;
  if (psIn && typeof psIn === "object") {
    const p = psIn as Record<string, unknown>;
    if (typeof p.port === "number" && Number.isFinite(p.port)) {
      port = Math.min(65535, Math.max(1, Math.floor(p.port)));
    }
    if (typeof p.enabled === "boolean") enabled = p.enabled;
    if ("servingFolderName" in p) {
      if (p.servingFolderName === null || p.servingFolderName === "") servingFolderName = null;
      else if (typeof p.servingFolderName === "string") {
        const t = p.servingFolderName.trim();
        servingFolderName = t && isSafeProjectFolderName(t) ? t : null;
      }
    }
    if ("fallbackResponseDirectory" in p) {
      if (p.fallbackResponseDirectory === null || p.fallbackResponseDirectory === "") fallbackResponseDirectory = null;
      else if (typeof p.fallbackResponseDirectory === "string") {
        const t = p.fallbackResponseDirectory.trim();
        fallbackResponseDirectory = t || null;
      }
    }
    if (typeof p.legacyUpstreamAutoStart === "boolean") legacyUpstreamAutoStart = p.legacyUpstreamAutoStart;
    if ("legacyUpstreamServerWorkdir" in p) {
      if (p.legacyUpstreamServerWorkdir === null || p.legacyUpstreamServerWorkdir === "") legacyUpstreamServerWorkdir = null;
      else if (typeof p.legacyUpstreamServerWorkdir === "string") {
        const t = p.legacyUpstreamServerWorkdir.trim();
        legacyUpstreamServerWorkdir = t || null;
      }
    }
    if (typeof p.legacyUpstreamServerPort === "number" && Number.isFinite(p.legacyUpstreamServerPort)) {
      legacyUpstreamServerPort = Math.min(65535, Math.max(1, Math.floor(p.legacyUpstreamServerPort)));
    }
    if (typeof p.upstreamAutoStart === "boolean") upstreamAutoStart = p.upstreamAutoStart;
    if ("upstreamServerWorkdir" in p) {
      if (p.upstreamServerWorkdir === null || p.upstreamServerWorkdir === "") upstreamServerWorkdir = null;
      else if (typeof p.upstreamServerWorkdir === "string") {
        const t = p.upstreamServerWorkdir.trim();
        upstreamServerWorkdir = t || null;
      }
    }
    if (typeof p.upstreamServerPort === "number" && Number.isFinite(p.upstreamServerPort)) {
      upstreamServerPort = Math.min(65535, Math.max(1, Math.floor(p.upstreamServerPort)));
    }
    if ("upstreamServerCommand" in p) {
      if (p.upstreamServerCommand === null || p.upstreamServerCommand === "") upstreamServerCommand = null;
      else if (typeof p.upstreamServerCommand === "string") {
        const t = p.upstreamServerCommand.trim();
        upstreamServerCommand = t || null;
      }
    }
    if ("upstreamNodePath" in p) {
      if (p.upstreamNodePath === null || p.upstreamNodePath === "") upstreamNodePath = null;
      else if (typeof p.upstreamNodePath === "string") {
        const t = p.upstreamNodePath.trim();
        upstreamNodePath = t || null;
      }
    }
  }

  let interceptGateway: AppProxyInterceptGatewayConfig = {
    ...defaultInterceptGateway(),
    ...(cur.interceptGateway ?? {}),
  };
  const igIn = o.interceptGateway ?? o.legacyGateway;
  if (igIn && typeof igIn === "object") {
    const g = igIn as Record<string, unknown>;
    if (typeof g.enabled === "boolean") interceptGateway = { ...interceptGateway, enabled: g.enabled };
    if (typeof g.clientPort === "number" && Number.isFinite(g.clientPort)) {
      interceptGateway = { ...interceptGateway, clientPort: Math.min(65535, Math.max(1, Math.floor(g.clientPort))) };
    } else if (typeof g.listenPort === "number" && Number.isFinite(g.listenPort)) {
      interceptGateway = { ...interceptGateway, clientPort: Math.min(65535, Math.max(1, Math.floor(g.listenPort))) };
    }
    if (typeof g.upstreamPort === "number" && Number.isFinite(g.upstreamPort)) {
      interceptGateway = { ...interceptGateway, upstreamPort: Math.min(65535, Math.max(1, Math.floor(g.upstreamPort))) };
    } else if (typeof g.backendPort === "number" && Number.isFinite(g.backendPort)) {
      interceptGateway = { ...interceptGateway, upstreamPort: Math.min(65535, Math.max(1, Math.floor(g.backendPort))) };
    }
    if (typeof g.autoStartUpstream === "boolean") interceptGateway = { ...interceptGateway, autoStartUpstream: g.autoStartUpstream };
    else if (typeof g.autoStartDummy === "boolean") interceptGateway = { ...interceptGateway, autoStartUpstream: g.autoStartDummy };
    if ("upstreamWorkdir" in g) {
      if (g.upstreamWorkdir === null || g.upstreamWorkdir === "") {
        interceptGateway = { ...interceptGateway, upstreamWorkdir: null };
      } else if (typeof g.upstreamWorkdir === "string") {
        const t = g.upstreamWorkdir.trim();
        interceptGateway = { ...interceptGateway, upstreamWorkdir: t || null };
      }
    } else if ("dummyServerDirectory" in g) {
      if (g.dummyServerDirectory === null || g.dummyServerDirectory === "") {
        interceptGateway = { ...interceptGateway, upstreamWorkdir: null };
      } else if (typeof g.dummyServerDirectory === "string") {
        const t = g.dummyServerDirectory.trim();
        interceptGateway = { ...interceptGateway, upstreamWorkdir: t || null };
      }
    }
  }

  let mockTranAliases = coerceMockTranAliases(cur.mockTranAliases);
  let mockProfile = coerceMockProfile(cur.mockProfile);
  if ("mockProfile" in o) {
    mockProfile = coerceMockProfile(o.mockProfile);
  }
  if ("mockTranAliases" in o) {
    mockTranAliases = coerceMockTranAliases(o.mockTranAliases);
  }

  let mockApiLatencyMs = coerceMockApiLatencyMs(cur.mockApiLatencyMs);
  if ("mockApiLatencyMs" in o) {
    mockApiLatencyMs = coerceMockApiLatencyMs(o.mockApiLatencyMs);
  }

  let mockActiveApiResponses = coerceMockActiveApiResponses(cur.mockActiveApiResponses);
  if ("mockActiveApiResponses" in o) {
    mockActiveApiResponses = coerceMockActiveApiResponses(o.mockActiveApiResponses);
  }

  let mockTranFolderSelections = coerceMockTranFolderSelections(cur.mockTranFolderSelections);
  if ("mockTranFolderSelections" in o) {
    mockTranFolderSelections = coerceMockTranFolderSelections(o.mockTranFolderSelections);
  }

  const next: AppProxyConfig = {
    version: APP_PROXY_CONFIG_VERSION,
    proxyServer: {
      port,
      enabled,
      servingFolderName,
      fallbackResponseDirectory,
      upstreamAutoStart,
      upstreamServerWorkdir,
      upstreamServerPort,
      upstreamServerCommand,
      upstreamNodePath,
      legacyUpstreamAutoStart,
      legacyUpstreamServerWorkdir,
      legacyUpstreamServerPort,
    },
    interceptGateway,
    mockProfile,
    mockTranAliases,
    mockApiLatencyMs,
    mockActiveApiResponses,
    mockResponseValuesByApi: cur.mockResponseValuesByApi,
    mockTranFolderSelections,
  };
  if (o.mockSelection !== undefined) applyMockSelectionChange(next, o.mockSelection);
  return next;
}

async function hasProjectWithDisplayName(root: string, displayName: string): Promise<boolean> {
  const target = displayName.trim();
  if (!target) return false;
  const entries = await fs.readdir(root, { withFileTypes: true });
  for (const ent of entries) {
    if (!ent.isDirectory()) continue;
    const m = await readManifest(join(root, ent.name));
    if (m && m.name.trim() === target) return true;
  }
  return false;
}

async function uniqueProjectDisplayName(root: string, requestedName: string): Promise<string> {
  const base = requestedName.trim() || "imported-project";
  if (!(await hasProjectWithDisplayName(root, base))) return base;
  let suffix = 2;
  while (await hasProjectWithDisplayName(root, `${base}-${suffix}`)) suffix += 1;
  return `${base}-${suffix}`;
}

/** `apis/index.json` 한 행 */
export interface StoredApiEntry {
  id: string;
  method: string;
  /** 트랜 이름 (구버전 파일은 `path` 필드 — 읽을 때만 호환) */
  tran: string;
  description: string;
  /** API 이름 (예: DEMO.API0001) */
  name: string;
  createdAt: string;
  updatedAt: string;
}

const HTTP_METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE"]);

function coerceStoredApiMethod(raw: unknown): string {
  const s = String(raw ?? "")
    .trim()
    .toUpperCase();
  return HTTP_METHODS.has(s) ? s : "POST";
}

function pickFirstNonEmptyString(o: Record<string, unknown>, keys: string[]): string {
  for (const k of keys) {
    const v = o[k];
    if (typeof v === "string" && v.trim()) return v.trim();
  }
  return "";
}

/** 가져온/외부 `apis/index.json` 호환 — id·method 누락·tranId·key 등 별칭 */
function normalizeApisIndexItem(item: unknown): StoredApiEntry | null {
  if (!item || typeof item !== "object") return null;
  const o = item as Record<string, unknown>;
  const method = coerceStoredApiMethod(o.method);
  const tran = pickFirstNonEmptyString(o, ["tran", "path", "tranId", "transactionId"]);
  const descRaw = o.description ?? o.desc;
  const description = typeof descRaw === "string" ? descRaw : "";
  let name = pickFirstNonEmptyString(o, ["name", "apiName", "key", "apiKey"]);
  if (!name) {
    if (tran) name = tran;
    else name = method;
  }
  if (!name.trim()) return null;
  if (!isSafeProjectFolderName(name)) return null;
  const id = typeof o.id === "string" && o.id.trim() ? o.id.trim() : legacyApiId(method, tran, name);

  const createdAt =
    typeof o.createdAt === "string" && o.createdAt.trim() ? o.createdAt.trim() : new Date().toISOString();
  const updatedAt =
    typeof o.updatedAt === "string" && o.updatedAt.trim() ? o.updatedAt.trim() : createdAt;
  return { id, method, tran, description, name, createdAt, updatedAt };
}

async function pathMtimeMs(fp: string): Promise<number> {
  try {
    return (await fs.stat(fp)).mtimeMs;
  } catch {
    return 0;
  }
}

async function maxPathMtimeIso(paths: string[], fallbackIso: string): Promise<string> {
  let max = 0;
  for (const p of paths) {
    const ms = await pathMtimeMs(p);
    if (ms > max) max = ms;
  }
  return max > 0 ? new Date(max).toISOString() : fallbackIso;
}

async function readApiIndexFile(projectRoot: string): Promise<StoredApiEntry[] | null> {
  const fp = join(projectRoot, "apis", "index.json");
  try {
    const raw = await fs.readFile(fp, "utf-8");
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return null;
    const out: StoredApiEntry[] = [];
    for (const item of parsed) {
      const row = normalizeApisIndexItem(item);
      if (row) out.push(row);
    }
    return out;
  } catch {
    return null;
  }
}

export async function readApisIndex(projectRoot: string): Promise<StoredApiEntry[]> {
  return (await readApiIndexFile(projectRoot)) ?? [];
}

// ID가 없는 호출은 기존 가져오기·마이그레이션 경로에서 사용한다.
async function resolveResponseTarget(root: string, projectId: string, apiName: string, target: unknown): Promise<StoredApiEntry | undefined | null> {
  if (target === undefined) return undefined;
  if (!isApiIdentity(target) || target.projectId !== projectId) return null;
  return (await readApisIndex(root)).find((row) => row.id === target.apiId && row.name === apiName) ?? null;
}

async function writeApisIndex(projectRoot: string, items: StoredApiEntry[]): Promise<void> {
  const fp = join(projectRoot, "apis", "index.json");
  await fs.mkdir(join(projectRoot, "apis"), { recursive: true });
  await fs.writeFile(fp, serializeApisIndex(items), "utf-8");
  mockDataRevision += 1;
}

function serializeApisIndex(items: StoredApiEntry[]): string {
  const sanitized = items.map((row) => ({
    id: row.id,
    method: row.method,
    tran: row.tran,
    description: row.description,
    name: row.name,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }));
  return JSON.stringify(sanitized, null, 2);
}

const API_RESPONSES_STORE_VERSION = 1;

export type ApiResponseRowDisk = ResponseCondition & {
  id: string;
  value: string;
  label: string;
  description: string;
  editorType: "default" | "test" | "error";
  configuration: string;
  folderVariant?: boolean;
  folderFile?: FolderJson | null;
  source?: { type: "server-dump" | "json-file"; id: string; fileName: string; contentHash?: string };
  createdAt: string;
  updatedAt: string;
};

function coerceResponseQueryParams(raw: unknown): Record<string, string> | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    const k = key.trim();
    if (!k || typeof value !== "string") continue;
    out[k] = value;
  }
  return Object.keys(out).length ? out : undefined;
}

type ApiResponsesStoreFile = {
  version: number;
  byApiName: Record<string, ApiResponseRowDisk[]>;
};

export type ResponseStoreFile = {
  root: string;
  stamp: string;
  keys?: ReadonlySet<string>;
};

// 이전 폴더에는 API 목록에 없는 응답 키도 있다. 실제 파일을 읽어 확인한 키만 사용한다.
const responseFiles = new Map<string, ResponseStoreFile>();

async function fileStamp(path: string): Promise<string> {
  const stat = await fs.stat(path, { bigint: true });
  return `${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`;
}

async function describeResponseStore(root: string): Promise<ResponseStoreFile> {
  try {
    const stamp = await fileStamp(join(root, "apis", "responses-store.json"));
    const cached = responseFiles.get(root);
    if (cached?.stamp === stamp) return cached;
    const file: ResponseStoreFile = { root, stamp };
    responseFiles.set(root, file);
    return file;
  } catch (error) {
    responseFiles.delete(root);
    return { root, stamp: "", keys: (error as NodeJS.ErrnoException).code === "ENOENT" ? new Set() : undefined };
  }
}

export type MockProjectFiles = {
  root: string;
  manifest: ProjectManifest;
  apis: StoredApiEntry[];
  file: ResponseStoreFile;
};

const projectIndexes = new WeakMap<ResponseStoreFile, { manifestStamp: string; indexStamp: string; project: MockProjectFiles }>();

export async function readMockProjectCatalog(): Promise<MockProjectFiles[]> {
  const projects = await readProjectDirectories<MockProjectFiles>(async (root) => {
    // 가져오기 중 남은 파일이 있으면 세 파일의 버전을 비교하기 전에 복구한다.
    try {
      await recoverInterruptedApiImport(root);
    } catch {
      return null;
    }
    const [manifestStamp, indexStamp, file] = await Promise.all([
      fileStamp(join(root, "project.json")).catch(() => null),
      fileStamp(join(root, "apis", "index.json")).catch(() => null),
      describeResponseStore(root),
    ]);
    const cached = projectIndexes.get(file);
    if (cached && cached.manifestStamp === manifestStamp && cached.indexStamp === indexStamp) return cached.project;
    const [manifest, apis] = await Promise.all([readProjectManifestFile(root).catch(() => null), readApiIndexFile(root)]);
    if (!manifest) return null;
    const project = { root, manifest, apis: apis ?? [], file };
    if (manifestStamp && indexStamp && apis) projectIndexes.set(file, { manifestStamp, indexStamp, project });
    return project;
  });
  const roots = new Set(projects.map((project) => project.root));
  for (const root of responseFiles.keys()) if (!roots.has(root)) responseFiles.delete(root);
  return projects;
}

export async function readResponsesStoreFromDisk(file: ResponseStoreFile): Promise<ApiResponsesStoreFile> {
  return readApiResponsesStore(file.root, file);
}

async function readApiResponsesStore(projectRoot: string, file?: ResponseStoreFile): Promise<ApiResponsesStoreFile> {
  try {
    const raw = await fs.readFile(join(projectRoot, "apis", "responses-store.json"), "utf-8");
    const data = JSON.parse(raw) as Partial<ApiResponsesStoreFile> | null;
    if (data?.version === API_RESPONSES_STORE_VERSION && data.byApiName && typeof data.byApiName === "object" && !Array.isArray(data.byApiName)) {
      if (file) file.keys = new Set(Object.keys(data.byApiName).map(transactionKey));
      return { version: API_RESPONSES_STORE_VERSION, byApiName: data.byApiName };
    }
  } catch {
    // 파일이 아직 없거나 읽기에 실패하면 다음 조회에서 다시 확인한다.
  }
  if (file) file.keys = undefined;
  return { version: API_RESPONSES_STORE_VERSION, byApiName: {} };
}

async function writeApiResponsesStore(projectRoot: string, byApiName: Record<string, ApiResponseRowDisk[]>): Promise<void> {
  const fp = join(projectRoot, "apis", "responses-store.json");
  await fs.mkdir(join(projectRoot, "apis"), { recursive: true });
  const body: ApiResponsesStoreFile = { version: API_RESPONSES_STORE_VERSION, byApiName };
  await writeJsonAtomically(fp, body);
  responseFiles.delete(projectRoot);
  mockDataRevision += 1;
}

const activeApiImportTransactions = new Set<string>();
const pendingRecovery = new Map<string, Promise<void>>();

async function recoverInterruptedApiImport(projectRoot: string): Promise<void> {
  // Validate old managed folders as well as freshly imported ones before any reads or writes.
  await checkProjectLayout(getProjectsRoot(), projectRoot);
  if (activeApiImportTransactions.has(projectRoot)) return;
  let recovery = pendingRecovery.get(projectRoot);
  if (!recovery) {
    recovery = recoverJournal(projectRoot).finally(() => pendingRecovery.delete(projectRoot));
    pendingRecovery.set(projectRoot, recovery);
  }
  await recovery;
}

async function recoverJournal(projectRoot: string): Promise<void> {
  const markerPath = join(projectRoot, importJournal);
  try {
    await checkEntry(markerPath, "file");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  const marker = parseImportJournal(JSON.parse(await fs.readFile(markerPath, "utf-8")));
  if (!marker) throw new Error("가져오기 복구 기록을 확인할 수 없습니다.");
  const transactionDir = join(projectRoot, marker.directory);
  await checkEntry(transactionDir, "directory");
  await Promise.all(marker.files.filter((file) => file.existed).map((file) => checkEntry(join(transactionDir, file.backupName), "file")));
  for (const file of marker.files) {
    const target = join(projectRoot, file.relativePath);
    if (file.existed) {
      await fs.mkdir(dirname(target), { recursive: true });
      await fs.copyFile(join(transactionDir, file.backupName), target);
    } else {
      await fs.rm(target, { force: true });
    }
  }
  await fs.rm(markerPath);
  await fs.rm(transactionDir, { recursive: true, force: true });
}

async function commitApiImportTransaction(
  projectRoot: string,
  items: StoredApiEntry[] | null,
  byApiName: Record<string, ApiResponseRowDisk[]>,
  manifest: ProjectManifest,
  replaceSource?: () => Promise<void>,
): Promise<void> {
  await recoverInterruptedApiImport(projectRoot);
  await fs.mkdir(join(projectRoot, "apis"), { recursive: true });
  const directory = `.dataforge-api-import-${randomUUID()}`;
  const transactionDir = join(projectRoot, directory);
  await fs.mkdir(transactionDir, { mode: 0o700 });
  const payloads = [
    { relativePath: join("apis", "index.json"), backupName: "index.backup.json", nextName: "index.next.json", content: items ? serializeApisIndex(items) : null },
    {
      relativePath: join("apis", "responses-store.json"),
      backupName: "responses.backup.json",
      nextName: "responses.next.json",
      content: JSON.stringify({ version: API_RESPONSES_STORE_VERSION, byApiName } satisfies ApiResponsesStoreFile, null, 2),
    },
    { relativePath: "project.json", backupName: "project.backup.json", nextName: "project.next.json", content: JSON.stringify(manifest, null, 2) },
  ];
  const marker: ApiImportJournal = { directory, files: [] };
  activeApiImportTransactions.add(projectRoot);
  try {
    for (const payload of payloads) {
      const target = join(projectRoot, payload.relativePath);
      let existed = true;
      try {
        await fs.copyFile(target, join(transactionDir, payload.backupName));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        existed = false;
      }
      if (payload.content !== null) await fs.writeFile(join(transactionDir, payload.nextName), payload.content, "utf-8");
      marker.files.push({ relativePath: payload.relativePath, backupName: payload.backupName, existed });
    }
    await writeJsonAtomically(join(projectRoot, importJournal), marker);
    for (const payload of payloads) {
      const target = join(projectRoot, payload.relativePath);
      if (payload.content !== null) await fs.rename(join(transactionDir, payload.nextName), target);
    }
    // 원본 교체에 실패하면 아래 복구 절차에서 앱의 응답과 메타데이터도 함께 되돌린다.
    await replaceSource?.();
    await fs.rm(join(projectRoot, importJournal), { force: true });
    await fs.rm(transactionDir, { recursive: true, force: true }).catch(() => {});
    activeApiImportTransactions.delete(projectRoot);
    responseFiles.delete(projectRoot);
    mockDataRevision += 1;
  } catch (error) {
    activeApiImportTransactions.delete(projectRoot);
    await recoverInterruptedApiImport(projectRoot);
    await fs.rm(transactionDir, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
}

type LooseJsonImportErr = "duplicate-name" | "no-json-files";

type ImportSummary = {
  refresh?: { added: number; updated: number; unchanged: number };
  detectedFormat: "server-dump" | "grouped-json" | "plain-json";
  projectCount?: number;
  projectNames?: string[];
  apiCount: number;
  responseCount: number;
  skippedFileCount: number;
  defaultCount: number;
  testCount: number;
  errorCount: number;
  metadataMappedApiCount: number;
  metadataUnmappedApiCount: number;
  metadataUnmappedTrans: string[];
  validationIssues?: string[];
  fileResults?: ImportFileResult[];
};

type ImportFileResult = {
  change?: "updated" | "unchanged";
  fileName: string;
  status: "imported" | "skipped" | "failed";
  reason?: string;
};

type ApiJsonConflictPolicy = "overwrite" | "add" | "skip";

type PendingApiJsonImport = {
  folderName: string;
  filePaths: string[];
  createdAt: number;
};

const pendingApiJsonImports = new Map<string, PendingApiJsonImport>();
const activeApiJsonImportRequests = new Set<string>();

function hashJsonConfiguration(configuration: string): string {
  return createHash("sha256").update(configuration).digest("hex");
}

type ValidatedJsonFile =
  | { ok: true; raw: string; configuration: string }
  | { ok: false; issue: string };

// 일부 서버의 .json 파일에는 주석, 작은따옴표, 끝 쉼표가 있다. 파일을 실행하지 않고 데이터만 읽는다.
function parseImportJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return JSON5.parse(raw, (_key, value: unknown) => {
      if (typeof value === "number" && !Number.isFinite(value)) throw new Error("invalid-json-number");
      return value;
    });
  }
}

async function validateImportJsonFile(filePath: string, fileLabel = basename(filePath)): Promise<ValidatedJsonFile> {
  let stat;
  try {
    stat = await fs.stat(filePath);
  } catch {
    return { ok: false, issue: `${fileLabel}: 파일을 읽지 못했습니다.` };
  }
  if (!stat.isFile()) return { ok: false, issue: `${fileLabel}: 파일이 아닙니다.` };
  if (stat.size > MAX_IMPORT_JSON_BYTES) {
    return { ok: false, issue: `${fileLabel}: 파일이 10MB를 초과하여 가져오지 않았습니다.` };
  }
  let raw: string;
  try {
    raw = await fs.readFile(filePath, "utf-8");
  } catch {
    return { ok: false, issue: `${fileLabel}: 파일을 읽지 못했습니다.` };
  }
  if (!raw.trim()) return { ok: false, issue: `${fileLabel}: 내용이 비어 있습니다.` };
  try {
    const parsed = parseImportJson(raw);
    if (parsed === null || typeof parsed !== "object") {
      return { ok: false, issue: `${fileLabel}: JSON 객체 또는 객체 배열 형식으로 저장해 주세요.` };
    }
    if (Array.isArray(parsed) && parsed.some((item) => item === null || typeof item !== "object" || Array.isArray(item))) {
      return { ok: false, issue: `${fileLabel}: 최상위 배열에는 JSON 객체만 포함할 수 있습니다.` };
    }
    const configuration = JSON.stringify(parsed, null, 2);
    return { ok: true, raw, configuration };
  } catch {
    return { ok: false, issue: `${fileLabel}: JSON 형식이 올바르지 않습니다.` };
  }
}

type ServerDumpFileMeta = { tran: string; sourceId: string; label: string };

/** `DEMO_API0001_1710_설명.json` 같은 파일명을 공통 트랜 형식으로 정규화합니다. */
function parseServerDumpFileName(fileName: string): ServerDumpFileMeta | null {
  const stem = fileName.replace(/\.json$/i, "").normalize("NFC").trim();
  const match = /^([A-Z][A-Z0-9]*)[_.]+([A-Z][A-Z0-9]*)[_.]+(\d+)(?:_(.*))?$/i.exec(stem);
  if (!match?.[1] || !match[2] || !match[3]) return null;
  const label = (match[4] ?? "")
    .replace(/_+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return {
    tran: `${match[1].toUpperCase()}.${match[2].toUpperCase()}`,
    sourceId: match[3],
    label: label || `응답 ${match[3]}`,
  };
}

function detectServerDumpFiles(fileNames: string[]): Map<string, ServerDumpFileMeta> | null {
  if (fileNames.length === 0) return null;
  const parsed = new Map<string, ServerDumpFileMeta>();
  let matchingFiles = 0;
  for (const fileName of fileNames) {
    const meta = parseServerDumpFileName(fileName);
    if (meta) {
      parsed.set(fileName, meta);
      matchingFiles += 1;
    }
  }
  return matchingFiles / fileNames.length >= 0.7 ? parsed : null;
}

function serverDumpPriority(label: string): number {
  const normalized = label.normalize("NFC");
  if (/(error|fail|에러|오류|실패)/i.test(normalized)) return 3;
  if (/(test|temp|테스트|시험|임시)/i.test(normalized)) return 2;
  if (/(default|normal|success|기본|정상|성공)/i.test(normalized)) return 0;
  return 1;
}

/** 모든 파일은 로컬 응답이다. 기존의 자동 선택 우선순위만 유지한다. */
function orderServerDumpResponses(rows: ApiResponseRowDisk[]): ApiResponseRowDisk[] {
  const ordered = [...rows].sort((a, b) =>
    Number(a.source?.id) - Number(b.source?.id) || (a.source?.fileName ?? "").localeCompare(b.source?.fileName ?? ""),
  );
  if (ordered.length < 2) return ordered;
  const first = ordered.reduce((best, row) => (serverDumpPriority(row.label) < serverDumpPriority(best.label) ? row : best));
  return [first, ...ordered.filter((row) => row !== first)];
}

/** Default 응답이 하나뿐이면 API 설명을 응답 제목으로 사용해 목록에서 내용을 바로 알 수 있게 한다. */
function labelSingleDefaultResponse(rows: ApiResponseRowDisk[], apiDescription: string): ApiResponseRowDisk[] {
  const description = apiDescription.trim();
  if (!description || rows.length !== 1 || rows[0]?.editorType !== "default") return rows;
  return [{ ...rows[0], label: description }];
}

/** 한 디렉터리 바로 아래의 .json 파일명(project.json 제외), 정렬됨 */
async function listJsonFileNamesInDirectory(dir: string): Promise<string[]> {
  let entries: Dirent[];
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const names: string[] = [];
  for (const ent of entries) {
    if (!ent.isFile()) continue;
    const n = ent.name;
    if (!n.toLowerCase().endsWith(".json")) continue;
    if (n.toLowerCase() === "project.json") continue;
    names.push(n);
  }
  names.sort((a, b) => a.localeCompare(b));
  return names;
}

/** 선택 폴더 바로 아래 하위 폴더 중, 안에 .json 이 하나라도 있는 폴더만 (폴더명 = API 이름 후보) */
async function collectNestedFolderJsonImports(sourceDir: string): Promise<{ folderName: string; fileNames: string[] }[]> {
  let entries: Dirent[];
  try {
    entries = await fs.readdir(sourceDir, { withFileTypes: true });
  } catch {
    return [];
  }
  const out: { folderName: string; fileNames: string[] }[] = [];
  for (const ent of entries) {
    if (!ent.isDirectory()) continue;
    if (ent.name.startsWith(".")) continue;
    const sub = join(sourceDir, ent.name);
    const jsonNames = await listJsonFileNamesInDirectory(sub);
    if (jsonNames.length === 0) continue;
    out.push({ folderName: ent.name, fileNames: jsonNames });
  }
  out.sort((a, b) => a.folderName.localeCompare(b.folderName));
  return out;
}

type JsonImportFile = {
  absolutePath: string;
  fileName: string;
  displayPath: string;
  transaction?: string;
  condition?: { tran: string; key: string; value: string };
};

function jsonImportFile(directory: string, fileName: string, root = directory): JsonImportFile {
  const absolutePath = join(directory, fileName);
  return { absolutePath, fileName, displayPath: relative(root, absolutePath).split(sep).join("/") };
}

type JsonImportProjectGroup = {
  projectDirectory: string;
  relativePath: string;
  files: JsonImportFile[];
};

function isTransaction(name: string): boolean {
  return /^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$/i.test(name);
}

/** 트랜 디렉터리 바로 아래의 키/값.json만 요청 본문 조건으로 읽고 일반 하위 폴더는 별도로 유지한다. */
async function collectJsonImportProjectGroups(sourceDir: string, sourceName: string): Promise<JsonImportProjectGroup[]> {
  const groups = new Map<string, JsonImportProjectGroup>();

  async function visit(directory: string): Promise<void> {
    const entries = await fs.readdir(directory, { withFileTypes: true });
    const names = entries.filter((entry) => entry.isFile() && /\.json$/i.test(entry.name) && entry.name.toLowerCase() !== "project.json");
    const parent = dirname(directory);
    const folder = basename(directory);
    const tran = parent === sourceDir ? sourceName : basename(parent);
    const current = directory === sourceDir ? sourceName : folder;
    const isCondition = directory !== sourceDir && isTransaction(tran) && folder !== "lib";
    for (const { name } of names) {
      const file = jsonImportFile(directory, name, sourceDir);
      const stem = name.slice(0, -5);
      let owner = directory;
      if (isCondition) {
        owner = parent === sourceDir ? sourceDir : dirname(parent);
        file.condition = { tran, key: folder, value: stem };
      } else if (isTransaction(current)) {
        owner = directory === sourceDir ? directory : parent;
        file.transaction = current;
      } else if (directory !== sourceDir && names.length === 1 && stem.trim().toLowerCase() === folder.trim().toLowerCase()) {
        owner = parent;
      }
      const group = groups.get(owner) ?? { projectDirectory: owner, relativePath: relative(sourceDir, owner), files: [] };
      group.files.push(file);
      groups.set(owner, group);
    }
    for (const entry of entries) {
      if (entry.isDirectory() && !entry.name.startsWith(".") && entry.name !== "node_modules") await visit(join(directory, entry.name));
    }
  }

  await visit(sourceDir);
  for (const group of groups.values()) {
    // 트랜/트랜.json을 트랜.json보다 우선한다. 일반 폴더의 동명 파일은 기존 순서를 유지한다.
    const rank = (file: JsonImportFile): number => {
      if (file.condition) return 4;
      if (file.transaction) return isFolderVariant(file) ? 3 : 0;
      return dirname(file.absolutePath) === group.projectDirectory ? 1 : 2;
    };
    group.files.sort((a, b) => rank(a) - rank(b) || a.displayPath.localeCompare(b.displayPath));
  }
  return [...groups.values()].sort((a, b) => a.relativePath.localeCompare(b.relativePath));
}

function isFolderVariant(file: JsonImportFile): boolean {
  return !!file.transaction && normalizeTranIdKey(file.transaction) !== normalizeTranIdKey(file.fileName.slice(0, -5));
}

function splitFolderImportFiles(
  files: JsonImportFile[],
  detectDump: boolean,
): {
  branchTrans: Set<string>;
  serverDumpFiles: Map<string, ServerDumpFileMeta> | null;
  dumpInputs: JsonImportFile[];
  plainInputs: JsonImportFile[];
} {
  const branchTrans = new Set<string>();
  for (const file of files) {
    // 같은 폴더의 추가 로컬 응답을 별도 API로 만들지 않는다. 본문 조건의 값은 그대로 둔다.
    if (!file.transaction && !file.condition) {
      const additional = /^(.+)\.local-([2-9]|\d{2,})\.json$/i.exec(file.fileName);
      if (additional) file.transaction = additional[1];
    }
    const tran = file.condition?.tran ?? file.transaction;
    if (tran) branchTrans.add(normalizeTranIdKey(tran));
  }
  const routed = (file: JsonImportFile): boolean => Boolean(file.condition || file.transaction) || branchTrans.has(normalizeTranIdKey(file.fileName.slice(0, -5)));
  const dumpCandidates = detectDump ? files.filter((file) => !routed(file)) : [];
  const serverDumpFiles = detectServerDumpFiles(dumpCandidates.map((file) => file.fileName));
  return { branchTrans, serverDumpFiles, dumpInputs: serverDumpFiles ? dumpCandidates : [], plainInputs: serverDumpFiles ? files.filter(routed) : files };
}

const MAX_INTERFACE_SCAN_FILES_PER_DIR = 120;

/**
 * startDir(프로젝트/JSON가 있는 폴더)에서 시작해 상위로 올라가는 체인.
 * 스캔 순서는 **가까운 디렉터리 먼저**(프로젝트 루트의 Metadata·interfaces 파일 우선) — reverse 하지 않음.
 */
function ancestorDirsScanOrderForInterfaces(startDir: string, maxUp: number): string[] {
  const chain: string[] = [];
  let d = startDir.trim();
  if (!d) return [];
  for (let i = 0; i < maxUp; i++) {
    chain.push(d);
    const up = dirname(d);
    if (up === d) break;
    d = up;
  }
  return chain;
}

/**
 * 응답 JSON과 API 메타데이터가 서로 다른 상위 폴더에 있는 프로젝트도 탐색합니다.
 * 상위 디렉터리 체인만 쓰면 `common/core`가 빠지므로, 각 조상 `d`에 대해 `d/common/core`가 있으면 바로 다음에 스캔한다.
 */
async function expandMetadataSearchDirs(chain: string[]): Promise<string[]> {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of chain) {
    const d = raw.trim();
    if (!d) continue;
    if (!seen.has(d)) {
      seen.add(d);
      out.push(d);
    }
    const core = join(d, "common", "core");
    try {
      await checkEntry(join(d, "common"), "directory");
      const st = await fs.lstat(core);
      if (st.isDirectory() && !seen.has(core)) {
        seen.add(core);
        out.push(core);
      }
    } catch {
      /* no common/core */
    }
  }
  return out;
}

function inferInterfaceSourceScore(fileName: string, source: string): number {
  const low = fileName.toLowerCase();
  let score = 0;
  // 파일명 하드코딩 없이도 의미 있는 힌트만 가산.
  if (low.includes("interface")) score += 70;
  if (low.includes("module")) score += 20;
  if (low.includes("metadata")) score += 20;
  if (/\binterfaces\s*:\s*\{/.test(source)) score += 140;
  if (/\btranId\s*:/.test(source)) score += 40;
  if (/\bdesc\s*:/.test(source)) score += 20;
  return score;
}

/** 가져오기 루트·상위 폴더의 js/json/ts에서 interfaces 패턴 수집 (tranId 중복은 더 신뢰도 높은 소스 우선) */
type MetadataCandidate = { entry: ApiMetadataEntry; score: number };
type ImportMetadataCache = Map<string, MetadataCandidate[]>;

async function readMetadataCandidates(dir: string): Promise<MetadataCandidate[]> {
  const candidates: MetadataCandidate[] = [];
  let entries: Dirent[];
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const files = entries
    .filter((e) => e.isFile() && /\.(js|mjs|cjs|ts|json)$/i.test(e.name))
    .map((e) => e.name)
    .filter((n) => {
      const low = n.toLowerCase();
      return low !== "project.json" && low !== "package-lock.json" && low !== "package.json";
    })
    .sort((a, b) => a.localeCompare(b))
    .slice(0, MAX_INTERFACE_SCAN_FILES_PER_DIR);

  for (const name of files) {
    let text: string;
    try {
      const path = join(dir, name);
      const file = await fs.lstat(path);
      if (!file.isFile() || file.size > MAX_IMPORT_JSON_BYTES) continue;
      text = await fs.readFile(path, "utf-8");
    } catch {
      continue;
    }

    const parsed = parseApiMetadataEntries(text);
    if (parsed.length === 0) continue;
    const sourceScore = inferInterfaceSourceScore(name, text);
    for (const entry of parsed) candidates.push({ entry, score: sourceScore });
  }
  return candidates;
}

async function collectApiMetadataEntriesFromDirs(dirs: string[], cache?: ImportMetadataCache): Promise<ApiMetadataEntry[]> {
  const pickedByTran = new Map<string, MetadataCandidate & { order: number }>();
  let order = 0;
  for (const dir of new Set(dirs.filter(Boolean))) {
    if (basename(dir) === "node_modules") continue;
    const candidates = cache?.get(dir) ?? (await readMetadataCandidates(dir));
    cache?.set(dir, candidates);
    for (const candidate of candidates) {
      const key = normalizeTranIdKey(candidate.entry.tranId);
      if (!key) continue;
      const prev = pickedByTran.get(key);
      if (!prev || candidate.score > prev.score) pickedByTran.set(key, { ...candidate, order: order++ });
    }
  }
  return [...pickedByTran.values()].sort((a, b) => a.order - b.order).map((x) => x.entry);
}

// 히스토리를 열 때만 이름을 보완한다. API 처리 중에는 원본 폴더를 탐색하지 않는다.
type HistoryNamePair = [tranId: string, apiName: string];
let historyNameCache: Promise<HistoryNamePair[]> | undefined;

async function readHistoryApiNames(): Promise<HistoryNamePair[]> {
  const folders = await listDiskProjects();
  const ids = new Set(folders.map((folder) => folder.id));
  const sources = new Set(folders.flatMap((folder) => folder.apiMetadataSources ?? []));
  const roots = new Set<string>();
  try {
    const registry = JSON.parse(await fs.readFile(getImportSourceRegistryPath(), "utf8")) as ImportSourceRegistry;
    for (const [path, row] of Object.entries(registry.sources)) {
      if ((row.folderIds ?? [row.projectId]).some((id) => ids.has(id))) roots.add(row.root ?? path);
    }
  } catch {
    // 직접 만든 폴더에는 원본 경로가 없다.
  }
  const names: HistoryNamePair[] = [];
  const add = (entries: ApiMetadataEntry[]): void => {
    for (const { tranId, key } of entries) if (isValidApiKey(key)) names.push([tranId, key]);
  };
  for (const path of sources) {
    try {
      const file = await fs.lstat(path);
      if (file.isFile() && file.size <= MAX_IMPORT_JSON_BYTES) add(parseApiMetadataEntries(await fs.readFile(path, "utf8")));
    } catch {
      // 삭제되거나 이동한 API 정보 파일은 건너뛴다.
    }
  }
  const config = await readAppProxyConfigDisk();
  for (const entry of Object.entries(config.mockTranAliases ?? {})) names.push(entry);
  const workdir = config.proxyServer.upstreamServerWorkdir?.trim();
  if (workdir) roots.add(workdir);
  const cache: ImportMetadataCache = new Map();
  for (const root of roots) {
    const dirs = await expandMetadataSearchDirs(ancestorDirsScanOrderForInterfaces(root, 5));
    add(await collectApiMetadataEntriesFromDirs(dirs, cache));
  }
  return names;
}

function pickInterfaceForFileStem(entries: ApiMetadataEntry[], fallbackApiKey: string): ApiMetadataEntry | undefined {
  if (entries.length === 0) return undefined;
  const fn = normalizeTranIdKey(fallbackApiKey);
  if (fn) {
    const hit = entries.find((e) => normalizeTranIdKey(e.tranId) === fn);
    if (hit) return hit;
  }
  return entries[0];
}

function isValidApiKey(value: string): boolean {
  return Boolean(value) && value.length <= 200 && !value.includes("..") && !/[\\\\/]/.test(value);
}

/**
 * 1) 본문에 interfaces 패턴
 * 2) metadataLookup: 상위 폴더 등에서 모은 tranId → { key, desc } (파일명 stem이 tranId일 때)
 * 3) 파일명 stem + 기본 설명
 */
function inferImportedJsonApiMeta(
  raw: string,
  fallbackApiKey: string,
  fallbackDescription: string,
  metadataLookup?: Map<string, ApiMetadataEntry> | null,
): { apiKey: string; tran: string; description: string; metadataMatched: boolean } {
  const fromBody = parseApiMetadataEntries(raw);
  const bodyPick = pickInterfaceForFileStem(fromBody, fallbackApiKey);
  if (bodyPick) {
    const name = bodyPick.key.trim();
    const tran = bodyPick.tranId.trim() || fallbackApiKey.trim();
    const desc = bodyPick.desc.trim() || fallbackDescription;
    if (name && isValidApiKey(name)) {
      return { apiKey: name, tran, description: desc, metadataMatched: true };
    }
  }
  if (metadataLookup && metadataLookup.size > 0) {
    const metadata = findMetadataForApi(metadataLookup, { tran: fallbackApiKey, name: fallbackApiKey });
    if (metadata) {
      const name = metadata.key.trim();
      const tran = metadata.tranId.trim() || fallbackApiKey.trim();
      const desc = metadata.desc.trim() || fallbackDescription;
      if (name && isValidApiKey(name)) {
        return { apiKey: name, tran, description: desc, metadataMatched: true };
      }
    }
  }
  const fb = fallbackApiKey.trim();
  return {
    apiKey: fb,
    tran: fb,
    description: fallbackDescription,
    metadataMatched: false,
  };
}

/**
 * 이미 복사된 프로젝트 루트 기준: 루트·상위 폴더의 js/json/ts 에서 interfaces 를 읽어
 * apis/index 의 name·tran·description 및 responses-store 키를 맞춤 (가져오기 직후 보강).
 */
async function enrichProjectApisFromNearbyInterfaceFiles(projectRoot: string): Promise<void> {
  const manifest = await readManifest(projectRoot);
  if (!manifest) return;

  const dirs = await expandMetadataSearchDirs(ancestorDirsScanOrderForInterfaces(projectRoot, 6));
  const metadataLookup = buildTransactionMetadataLookup(await collectApiMetadataEntriesFromDirs(dirs));
  if (metadataLookup.size === 0) return;

  const items = await readApisIndex(projectRoot);
  if (items.length === 0) return;

  const store = await readApiResponsesStore(projectRoot);
  const nest = { ...store.byApiName };
  const now = new Date().toISOString();
  let updated = 0;

  for (let i = 0; i < items.length; i++) {
    const row = items[i]!;
    const metadata = findMetadataForApi(metadataLookup, row);
    if (!metadata) continue;

    const newName = metadata.key.trim();
    const newDesc = metadata.desc.trim() || row.description.trim();
    const newTran = metadata.tranId.trim() || row.tran.trim();
    const oldName = row.name.trim();

    if (row.name.trim() === newName && row.description.trim() === newDesc && row.tran.trim() === newTran) continue;

    if (items.some((x, j) => j !== i && x.name.trim() === newName)) continue;

    if (oldName !== newName && Object.prototype.hasOwnProperty.call(nest, oldName)) {
      const moved = nest[oldName];
      if (moved != null && moved.length > 0) {
        nest[newName] = [...moved, ...(nest[newName] ?? [])];
      }
      delete nest[oldName];
    }

    items[i] = {
      ...row,
      name: newName,
      tran: newTran,
      description: newDesc,
      updatedAt: now,
    };
    updated += 1;
  }

  if (updated > 0) {
    await writeApisIndex(projectRoot, items);
    await writeApiResponsesStore(projectRoot, nest);
    await fs.writeFile(join(projectRoot, "project.json"), JSON.stringify({ ...manifest, updatedAt: now }, null, 2), "utf-8");
  }
}

function uniqueResponseLabelForImport(list: ApiResponseRowDisk[], base: string): string {
  const want = base.trim() || "응답";
  if (!list.some((r) => r.label === want)) return want;
  let n = 2;
  while (list.some((r) => r.label === `${want}-${n}`)) n++;
  return `${want}-${n}`;
}

/** 다이얼로그에서 선택한 JSON 경로들 → API + 저장 응답 반영 */
async function importApisFromJsonPaths(
  projectRoot: string,
  filePaths: string[],
  conflictPolicy: ApiJsonConflictPolicy = "skip",
): Promise<{ imported: number; updated: number; skipped: number; errors: string[]; touchedApiNames: string[]; fileResults: ImportFileResult[] }> {
  const errors: string[] = [];
  const fileResults: ImportFileResult[] = [];
  const touchedApiNames: string[] = [];
  let imported = 0;
  let updated = 0;
  let skipped = 0;
  const manifest = await readManifest(projectRoot);
  if (!manifest) {
    return {
      imported,
      updated,
      skipped,
      errors: ["더미 폴더 정보를 찾지 못했습니다."],
      touchedApiNames,
      fileResults: filePaths.map((filePath) => ({ fileName: basename(filePath), status: "failed", reason: "더미 폴더 정보를 찾지 못했습니다." })),
    };
  }
  const items = await readApisIndex(projectRoot);
  const store = await readApiResponsesStore(projectRoot);
  const metadataLookupMemo = new Map<string, Map<string, ApiMetadataEntry>>();

  async function metadataLookupNearJsonFile(jsonPath: string): Promise<Map<string, ApiMetadataEntry>> {
    const dirs = await expandMetadataSearchDirs(ancestorDirsScanOrderForInterfaces(dirname(jsonPath), 5));
    const key = dirs.join("\0");
    const hit = metadataLookupMemo.get(key);
    if (hit) return hit;
    const entries = await collectApiMetadataEntriesFromDirs(dirs);
    const lookup = buildTransactionMetadataLookup(entries);
    metadataLookupMemo.set(key, lookup);
    return lookup;
  }

  for (const fp of filePaths) {
    const fileLabel = basename(fp);
    if (!fileLabel.toLowerCase().endsWith(".json")) {
      errors.push(`${fileLabel}: JSON 파일이 아닙니다.`);
      fileResults.push({ fileName: fileLabel, status: "failed", reason: "JSON 파일이 아닙니다." });
      continue;
    }
    const stemFromFile = fileLabel.replace(/\.json$/i, "").trim();
    if (!stemFromFile || !isValidApiKey(stemFromFile)) {
      errors.push(`${fileLabel}: API 이름으로 사용할 수 없습니다.`);
      fileResults.push({ fileName: fileLabel, status: "failed", reason: "API 이름으로 사용할 수 없습니다." });
      continue;
    }
    if (stemFromFile.toLowerCase() === "project") {
      errors.push(`${fileLabel}: 이 파일명은 사용할 수 없습니다.`);
      fileResults.push({ fileName: fileLabel, status: "failed", reason: "이 파일명은 사용할 수 없습니다." });
      continue;
    }

    const validated = await validateImportJsonFile(fp, fileLabel);
    if (!validated.ok) {
      errors.push(validated.issue);
      fileResults.push({ fileName: fileLabel, status: "failed", reason: validated.issue.replace(/^.*?:\s*/, "") });
      continue;
    }
    const { raw, configuration } = validated;

    const metadataLookup = await metadataLookupNearJsonFile(fp);
    const meta = inferImportedJsonApiMeta(raw, stemFromFile, `JSON 가져오기: ${fileLabel}`, metadataLookup);
    const apiKey = meta.apiKey;
    if (!apiKey || !isValidApiKey(apiKey)) {
      errors.push(`${fileLabel}: API 이름으로 사용할 수 없습니다.`);
      fileResults.push({ fileName: fileLabel, status: "failed", reason: "API 이름으로 사용할 수 없습니다." });
      continue;
    }
    if (apiKey.toLowerCase() === "project") {
      errors.push(`${fileLabel}: 이 파일명은 사용할 수 없습니다.`);
      fileResults.push({ fileName: fileLabel, status: "failed", reason: "이 파일명은 사용할 수 없습니다." });
      continue;
    }

    const existing = items.find((x) => x.name.trim() === apiKey);
    let createdApiEntry = false;

    if (!existing) {
      if (items.some((x) => x.method === "POST" && x.tran.trim() === meta.tran.trim())) {
        errors.push(`${fileLabel}: 같은 트랜(${meta.tran})의 API가 이미 있습니다.`);
        fileResults.push({ fileName: fileLabel, status: "failed", reason: `같은 트랜(${meta.tran})의 API가 이미 있습니다.` });
        continue;
      }
      const now = new Date().toISOString();
      const entry: StoredApiEntry = {
        id: randomUUID(),
        method: "POST",
        tran: meta.tran,
        description: meta.description,
        name: apiKey,
        createdAt: now,
        updatedAt: now,
      };
      items.push(entry);
      createdApiEntry = true;
    }

    const list = [...(store.byApiName[apiKey] ?? [])];
    const contentHash = hashJsonConfiguration(configuration);
    const sourceMatches: Array<{ apiName: string; index: number; row: ApiResponseRowDisk }> = [];
    for (const [storedApiName, rows] of Object.entries(store.byApiName)) {
      for (let index = 0; index < rows.length; index += 1) {
        const row = rows[index];
        if (row.source?.type === "json-file" && row.source.fileName === fileLabel) {
          sourceMatches.push({ apiName: storedApiName, index, row });
        }
      }
    }
    const exactMatch = sourceMatches.find(({ row }) =>
      (row.source?.contentHash ?? hashJsonConfiguration(row.configuration)) === contentHash,
    );
    const sourceMatch = [...sourceMatches].sort((a, b) => b.row.updatedAt.localeCompare(a.row.updatedAt))[0];
    if (sourceMatch) {
      if (exactMatch) {
        if (createdApiEntry) items.splice(items.findIndex((item) => item.name === apiKey), 1);
        skipped += 1;
        fileResults.push({ fileName: fileLabel, status: "skipped", reason: "기존 파일과 내용이 동일합니다." });
        continue;
      }
      if (conflictPolicy === "skip") {
        if (createdApiEntry) items.splice(items.findIndex((item) => item.name === apiKey), 1);
        skipped += 1;
        fileResults.push({ fileName: fileLabel, status: "skipped", reason: "같은 파일명의 기존 응답을 유지했습니다." });
        continue;
      }
      if (conflictPolicy === "overwrite") {
        if (createdApiEntry) items.splice(items.findIndex((item) => item.name === apiKey), 1);
        const sourceRows = [...(store.byApiName[sourceMatch.apiName] ?? [])];
        const now = new Date().toISOString();
        sourceRows[sourceMatch.index] = {
          ...sourceMatch.row,
          configuration,
          source: { type: "json-file", id: sourceMatch.row.source?.id ?? randomUUID(), fileName: fileLabel, contentHash },
          updatedAt: now,
        };
        store.byApiName[sourceMatch.apiName] = sourceRows;
        touchedApiNames.push(sourceMatch.apiName);
        updated += 1;
        fileResults.push({ fileName: fileLabel, status: "imported", reason: "내용이 변경되어 기존 응답을 업데이트했습니다." });
        continue;
      }
    }
    const label = list.length === 0 ? "default" : uniqueResponseLabelForImport(list, apiKey);
    const now = new Date().toISOString();
    const outValue = `saved-${randomUUID()}`;
    list.push({
      id: outValue,
      value: outValue,
      label,
      description: "",
      editorType: "default",
      configuration,
      source: { type: "json-file", id: randomUUID(), fileName: fileLabel, contentHash },
      createdAt: now,
      updatedAt: now,
    });
    store.byApiName[apiKey] = list;
    touchedApiNames.push(apiKey);
    imported++;
    fileResults.push({
      fileName: fileLabel,
      status: "imported",
      reason: sourceMatch ? "같은 파일명의 변경된 내용을 새 응답으로 추가했습니다." : "새 응답으로 가져왔습니다.",
    });
  }

  if (imported > 0 || updated > 0) {
    const now = new Date().toISOString();
    await commitApiImportTransaction(projectRoot, items, store.byApiName, { ...manifest, updatedAt: now });
  }

  return { imported, updated, skipped, errors, touchedApiNames, fileResults };
}

async function findChangedApiJsonImports(projectRoot: string, filePaths: string[]): Promise<string[]> {
  const store = await readApiResponsesStore(projectRoot);
  const importedByFileName = new Map<string, ApiResponseRowDisk[]>();
  for (const rows of Object.values(store.byApiName)) {
    for (const row of rows) {
      if (row.source?.type === "json-file") {
        importedByFileName.set(row.source.fileName, [...(importedByFileName.get(row.source.fileName) ?? []), row]);
      }
    }
  }
  const changed: string[] = [];
  for (const filePath of filePaths) {
    const fileName = basename(filePath);
    const existing = importedByFileName.get(fileName);
    if (!existing?.length) continue;
    const validated = await validateImportJsonFile(filePath, fileName);
    if (!validated.ok) continue;
    const nextHash = hashJsonConfiguration(validated.configuration);
    const hasExactContent = existing.some((row) =>
      (row.source?.contentHash ?? hashJsonConfiguration(row.configuration)) === nextHash,
    );
    if (!hasExactContent) changed.push(fileName);
  }
  return changed;
}

/**
 * project.json 없이 가져오기:
 * - 하위 폴더 안에 .json 이 있으면: 그 폴더 = API 하나, 폴더 안 각 json = 저장 응답 하나
 * - 루트의 .json 은 기존과 같이 API 하나당 파일 하나(이름 충돌 시 하위 폴더 API 우선)
 */
async function importLooseJsonFolderAsProject(
  sourceDir: string,
  options?: {
    projectDisplayName?: string;
    interfaceSearchRoots?: string[];
    files?: JsonImportFile[];
    importRoute?: ProjectManifest["importRoute"];
    advance?: () => void;
    metadataCache?: ImportMetadataCache;
    refresh?: RefreshFolder;
  },
): Promise<{ ok: true; project: ProjectManifest; summary: ImportSummary } | { ok: false; error: LooseJsonImportErr; validationIssues: string[]; fileResults: ImportFileResult[] }> {
  const nestedPlan = options?.files ? [] : await collectNestedFolderJsonImports(sourceDir);
  const rootFiles = options?.files ?? (await listJsonFileNamesInDirectory(sourceDir)).map((name) => jsonImportFile(sourceDir, name));
  const { branchTrans, serverDumpFiles, dumpInputs, plainInputs } = splitFolderImportFiles(rootFiles, nestedPlan.length === 0);

  const root = getProjectsRoot();
  const requestedTitle =
    (options?.projectDisplayName && options.projectDisplayName.trim()) ||
    basename(sourceDir).trim() ||
    "imported-project";
  const now = new Date().toISOString();
  const items: StoredApiEntry[] = [];
  const byApiName: Record<string, ApiResponseRowDisk[]> = Object.create(null);
  const usedApiKeys = new Set<string>();

  const configuredServerWorkdir = (await readAppProxyConfigDisk()).proxyServer.upstreamServerWorkdir?.trim() ?? "";
  const interfaceScanRoots = [
    ...ancestorDirsScanOrderForInterfaces(sourceDir, 5),
    ...(options?.interfaceSearchRoots ?? []).flatMap((root) => ancestorDirsScanOrderForInterfaces(root, 5)),
    ...(configuredServerWorkdir ? ancestorDirsScanOrderForInterfaces(configuredServerWorkdir, 5) : []),
  ];
  const interfaceScanDirs = await expandMetadataSearchDirs(interfaceScanRoots);
  const globalMetadataLookup = buildTransactionMetadataLookup(await collectApiMetadataEntriesFromDirs(interfaceScanDirs, options?.metadataCache));
  let skippedFileCount = 0;
  let importedResponseCount = 0;
  let metadataMappedApiCount = 0;
  const metadataUnmappedTrans: string[] = [];
  const validationIssues: string[] = [];
  const fileResults: ImportFileResult[] = [];

  for (const { folderName: subFolder, fileNames } of nestedPlan) {
    const folderStem = subFolder.trim();
    if (!folderStem || !isValidApiKey(folderStem)) continue;

    const responses: ApiResponseRowDisk[] = [];
    const sourcePaths: string[] = [];
    const validFileLabels: string[] = [];
    let folderMeta: { apiKey: string; tran: string; description: string; metadataMatched: boolean } | null = null;
    const sortedNames = [...fileNames].sort((a, b) => a.localeCompare(b));
    for (const fileName of trackFiles(sortedNames, options?.advance)) {
      const abs = join(sourceDir, subFolder, fileName);
      const validated = await validateImportJsonFile(abs, `${subFolder}/${fileName}`);
      if (!validated.ok) {
        validationIssues.push(validated.issue);
        fileResults.push({ fileName: `${subFolder}/${fileName}`, status: "failed", reason: validated.issue.replace(/^.*?:\s*/, "") });
        skippedFileCount += 1;
        continue;
      }
      const { raw, configuration } = validated;
      sourcePaths.push(abs);
      validFileLabels.push(`${subFolder}/${fileName}`);
      if (folderMeta == null) {
        folderMeta = inferImportedJsonApiMeta(
          raw,
          folderStem,
          `가져온 폴더 · 응답 ${sortedNames.length}개`,
          globalMetadataLookup,
        );
      }
      const val = `saved-${randomUUID()}`;
      const labelStem = fileName.replace(/\.json$/i, "").trim() || "default";
      const fileMs = await pathMtimeMs(abs);
      const fileMtimeIso = fileMs > 0 ? new Date(fileMs).toISOString() : now;
      responses.push({
        id: val,
        value: val,
        label: labelStem,
        description: `파일: ${fileName}`,
        folderFile: folderJson(`${subFolder}/${fileName}`, raw),
        editorType: "default",
        configuration,
        createdAt: fileMtimeIso,
        updatedAt: fileMtimeIso,
      });
    }

    if (responses.length === 0) continue;

    const meta =
      folderMeta ??
      inferImportedJsonApiMeta("", folderStem, `가져온 폴더 · 응답 ${responses.length}개`, globalMetadataLookup);
    const apiKey = meta.apiKey;
    if (!apiKey) {
      skippedFileCount += responses.length;
      for (const fileName of validFileLabels) fileResults.push({ fileName, status: "skipped", reason: "API 이름을 확인할 수 없습니다." });
      continue;
    }
    if (usedApiKeys.has(apiKey)) {
      skippedFileCount += responses.length;
      for (const fileName of validFileLabels) fileResults.push({ fileName, status: "skipped", reason: `같은 API(${apiKey})가 이미 포함되어 있습니다.` });
      continue;
    }

    usedApiKeys.add(apiKey);
    const apiUpdatedIso = await maxPathMtimeIso(sourcePaths, now);
    items.push({
      id: randomUUID(),
      method: "POST",
      tran: meta.tran,
      description: meta.description,
      name: apiKey,
      createdAt: now,
      updatedAt: apiUpdatedIso,
    });
    byApiName[apiKey] = labelSingleDefaultResponse(responses, meta.description);
    for (const fileName of validFileLabels) fileResults.push({ fileName, status: "imported" });
    if (meta.metadataMatched) metadataMappedApiCount += 1;
    else metadataUnmappedTrans.push(meta.tran);
  }

  if (serverDumpFiles) {
    const grouped = new Map<string, { responses: ApiResponseRowDisk[]; files: JsonImportFile[] }>();
    for (const file of trackFiles(dumpInputs, options?.advance)) {
      const { fileName, displayPath, absolutePath: absRoot } = file;
      const meta = serverDumpFiles.get(fileName);
      if (!meta) {
        skippedFileCount += 1;
        const issue = `${displayPath}: 파일명에서 트랜 ID와 sourceId를 찾지 못했습니다.`;
        validationIssues.push(issue);
        fileResults.push({ fileName: displayPath, status: "skipped", reason: "파일명에서 트랜 ID와 sourceId를 찾지 못했습니다." });
        continue;
      }
      const validated = await validateImportJsonFile(absRoot, displayPath);
      if (!validated.ok) {
        skippedFileCount += 1;
        validationIssues.push(validated.issue);
        fileResults.push({ fileName: displayPath, status: "failed", reason: validated.issue.slice(displayPath.length + 2) });
        continue;
      }
      const { configuration } = validated;
      const fileMs = await pathMtimeMs(absRoot);
      const fileMtimeIso = fileMs > 0 ? new Date(fileMs).toISOString() : now;
      const value = `saved-${randomUUID()}`;
      const response: ApiResponseRowDisk = {
        id: value,
        value,
        label: meta.label,
        description: `서버 더미 데이터 · ${meta.sourceId}`,
        editorType: "default",
        configuration,
        source: { type: "server-dump", id: meta.sourceId, fileName },
        folderFile: folderJson(displayPath, validated.raw),
        createdAt: fileMtimeIso,
        updatedAt: fileMtimeIso,
      };
      const bucket = grouped.get(meta.tran) ?? { responses: [], files: [] };
      bucket.responses.push(response);
      bucket.files.push(file);
      grouped.set(meta.tran, bucket);
    }

    for (const [tran, group] of grouped) {
      const responses = orderServerDumpResponses(group.responses);
      const apiUpdatedIso = await maxPathMtimeIso(group.files.map((file) => file.absolutePath), now);
      const metadata = findMetadataForApi(globalMetadataLookup, { tran, name: tran });
      const mappedApiName = metadata?.key.trim() || tran;
      const mappedTran = metadata?.tranId.trim() || tran;
      const mappedDescription = metadata?.desc.trim() || `서버 더미 데이터 · 응답 ${responses.length}개`;
      if (usedApiKeys.has(mappedApiName)) {
        skippedFileCount += group.responses.length;
        for (const file of group.files) {
          fileResults.push({ fileName: file.displayPath, status: "skipped", reason: `같은 API(${mappedApiName})가 이미 포함되어 있습니다.` });
        }
        continue;
      }
      items.push({
        id: randomUUID(),
        method: "POST",
        tran: mappedTran,
        description: mappedDescription,
        name: mappedApiName,
        createdAt: now,
        updatedAt: apiUpdatedIso,
      });
      byApiName[mappedApiName] = labelSingleDefaultResponse(responses, mappedDescription);
      importedResponseCount += responses.length;
      for (const file of group.files) fileResults.push({ fileName: file.displayPath, status: "imported" });
      usedApiKeys.add(mappedApiName);
      if (metadata) metadataMappedApiCount += 1;
      else metadataUnmappedTrans.push(mappedTran);
    }
  }

  const plainApis = new Map(items.map((api) => [api.name, api]));
  for (const file of trackFiles(plainInputs, options?.advance)) {
    const { fileName, absolutePath: absRoot, displayPath, condition } = file;
    const variant = isFolderVariant(file);
    const stemFromFile = condition?.tran ?? file.transaction ?? fileName.slice(0, -5).trim();
    if (!stemFromFile || !isValidApiKey(stemFromFile)) {
      skippedFileCount += 1;
      fileResults.push({ fileName: displayPath, status: "skipped", reason: "API 이름으로 사용할 수 없는 파일명입니다." });
      continue;
    }

    const validated = await validateImportJsonFile(absRoot, displayPath);
    if (!validated.ok) {
      skippedFileCount += 1;
      validationIssues.push(validated.issue);
      fileResults.push({ fileName: displayPath, status: "failed", reason: validated.issue.slice(displayPath.length + 2) });
      continue;
    }
    const { raw, configuration } = validated;

    const meta = inferImportedJsonApiMeta(
      branchTrans.has(normalizeTranIdKey(stemFromFile)) ? "" : raw,
      stemFromFile,
      `가져온 파일: ${condition?.tran ?? fileName}`,
      globalMetadataLookup,
    );
    const apiKey = meta.apiKey;
    if (!apiKey) {
      skippedFileCount += 1;
      fileResults.push({ fileName: displayPath, status: "skipped", reason: "API 이름을 확인할 수 없습니다." });
      continue;
    }
    const existing = plainApis.get(apiKey);
    if (usedApiKeys.has(apiKey) && (!existing || normalizeTranIdKey(existing.tran) !== normalizeTranIdKey(meta.tran))) {
      skippedFileCount += 1;
      fileResults.push({ fileName: displayPath, status: "skipped", reason: `같은 API(${apiKey})가 이미 포함되어 있습니다.` });
      continue;
    }

    const rootMs = await pathMtimeMs(absRoot);
    const rootMtimeIso = rootMs > 0 ? new Date(rootMs).toISOString() : now;
    if (!existing) {
      const entry: StoredApiEntry = {
        id: randomUUID(),
        method: "POST",
        tran: meta.tran,
        description: meta.description,
        name: apiKey,
        createdAt: now,
        updatedAt: rootMtimeIso,
      };
      items.push(entry);
      usedApiKeys.add(apiKey);
      plainApis.set(apiKey, entry);
      byApiName[apiKey] = [];
      if (meta.metadataMatched) metadataMappedApiCount += 1;
      else metadataUnmappedTrans.push(meta.tran);
    } else if (rootMtimeIso > existing.updatedAt) {
      existing.updatedAt = rootMtimeIso;
    }

    // 트랜 폴더의 추가 파일은 직접 선택할 수 있지만 기본 응답으로 자동 사용하지 않는다.
    const rows = byApiName[apiKey];
    const val = `saved-${randomUUID()}`;
    rows.push({
      id: val,
      value: val,
      label: condition
        ? uniqueResponseLabelForImport(rows, `${condition.key}=${condition.value}`)
        : existing || variant
          ? uniqueResponseLabelForImport(rows, variant ? fileName.slice(0, -5) : relative(sourceDir, absRoot).split(sep).join("/"))
          : meta.description.trim() || "default",
      description: `가져온 파일: ${displayPath}`,
      folderFile: folderJson(displayPath, raw),
      editorType: "default",
      ...(variant ? { folderVariant: true } : {}),
      ...(condition ? { queryParams: { [condition.key]: condition.value }, folderCondition: true } : {}),
      configuration,
      createdAt: rootMtimeIso,
      updatedAt: rootMtimeIso,
    });
    importedResponseCount += 1;
    fileResults.push({ fileName: displayPath, status: "imported" });
  }

  if (items.length === 0) return { ok: false, error: "no-json-files", validationIssues, fileResults };

  const detectedFormat = serverDumpFiles ? "server-dump" : nestedPlan.length > 0 ? "grouped-json" : "plain-json";
  if (options?.refresh) {
    const target = options.refresh;
    const summary = await mergeFolderResponses(target, items, byApiName, fileResults, validationIssues, detectedFormat);
    return { ok: true, project: target.project, summary };
  }

  const title = await uniqueProjectDisplayName(root, requestedTitle);
  const folderName = await uniqueFolderName(root, slugify(title));
  const dest = join(root, folderName);
  await fs.mkdir(join(dest, "apis"), { recursive: true });
  const manifestDescription =
    serverDumpFiles
      ? `서버 더미 데이터에서 ${items.length}개 API · ${importedResponseCount}개 응답`
      : nestedPlan.length > 0
      ? `하위 폴더(및 루트 JSON)에서 ${items.length}개 API`
      : `${importedResponseCount}개의 JSON 파일에서 생성`;

  const manifest: ProjectManifest = {
    version: PROJECT_MANIFEST_VERSION,
    id: randomUUID(),
    name: title,
    ...(options?.importRoute ? { importRoute: options.importRoute } : {}),
    description: manifestDescription,
    createdAt: now,
    updatedAt: now,
    isFavorite: false,
    folderName,
  };

  const rememberedMetadataFile = await readRememberedImportInterfaceFile();
  if (rememberedMetadataFile) {
    try {
      const rememberedLookup = buildTransactionMetadataLookup(parseApiMetadataEntries(await fs.readFile(rememberedMetadataFile, "utf-8")));
      if (items.some((item) => findMetadataForApi(rememberedLookup, item))) {
        manifest.apiMetadataSources = [rememberedMetadataFile];
      }
    } catch { /* 가져오기 자체는 API 정보 파일 상태와 분리 */ }
  }

  await fs.writeFile(join(dest, "project.json"), JSON.stringify(manifest, null, 2), "utf-8");
  await writeApisIndex(dest, items);
  await writeApiResponsesStore(dest, byApiName);
  await enrichProjectApisFromNearbyInterfaceFiles(dest);

  const responseTypeCounts = countResponseTypes(Object.values(byApiName).flat());
  return {
    ok: true,
    project: manifest,
    summary: {
      detectedFormat,
      apiCount: items.length,
      responseCount: serverDumpFiles ? importedResponseCount : Object.values(byApiName).reduce((sum, rows) => sum + rows.length, 0),
      skippedFileCount,
      ...responseTypeCounts,
      metadataMappedApiCount,
      metadataUnmappedApiCount: Math.max(0, items.length - metadataMappedApiCount),
      metadataUnmappedTrans: [...new Set(metadataUnmappedTrans)].sort((a, b) => a.localeCompare(b)),
      validationIssues,
      fileResults,
    },
  };
}

type RefreshFolder = {
  project: ProjectManifest;
  root: string;
  apis: StoredApiEntry[];
  responses: Record<string, ApiResponseRowDisk[]>;
  stamp: string;
  restoredLinks: boolean;
};

async function folderStamp(root: string): Promise<string> {
  const files = ["project.json", "apis/index.json", "apis/responses-store.json"];
  return (await Promise.all(files.map((name) => fileStamp(join(root, name))))).join("|");
}

// 기존 파일을 못 읽는 경우 빈 목록으로 간주하면 테스트 응답이 지워질 수 있다.
async function readCheckedApiFiles(root: string, allowMissingStore = false): Promise<{ apis: StoredApiEntry[]; store: ApiResponsesStoreFile }> {
  const index: unknown = JSON.parse(await fs.readFile(join(root, "apis/index.json"), "utf8"));
  const raw = await fs.readFile(join(root, "apis/responses-store.json"), "utf8").catch((error: NodeJS.ErrnoException) => {
    // 응답을 한 번도 추가하지 않은 빈 폴더에는 파일이 없다.
    if (allowMissingStore && error.code === "ENOENT") return null;
    throw error;
  });
  const store: ApiResponsesStoreFile = raw === null ? { version: API_RESPONSES_STORE_VERSION, byApiName: {} } : JSON.parse(raw);
  if (!Array.isArray(index) || store.version !== API_RESPONSES_STORE_VERSION || !store.byApiName || typeof store.byApiName !== "object"
    || Array.isArray(store.byApiName) || !Object.values(store.byApiName).every(Array.isArray)) throw new Error("invalid-store");
  const apis = index.map((item) => {
    const api = normalizeApisIndexItem(item);
    if (!api) throw new Error("invalid-api");
    return api;
  });
  return { apis, store };
}

async function readRefreshFolder(project: ProjectManifest): Promise<RefreshFolder> {
  if (!isSafeProjectFolderName(project.folderName)) throw new Error("invalid-folder");
  const root = join(getProjectsRoot(), project.folderName);
  const manifest = await readManifest(root);
  if (!manifest || manifest.id !== project.id) throw new Error("invalid-folder");
  const stamp = await folderStamp(root);
  const { apis, store } = await readCheckedApiFiles(root);
  const restoredLinks = Object.values(store.byApiName).some((rows) => rows.some((row) => legacyFolderJsonPath(manifest, row)))
    && Boolean((await findFolderSource(manifest))?.legacy);
  if (restoredLinks) restoreLegacyFolderFiles(manifest, store);
  return { project: manifest, root, stamp, apis, responses: Object.assign(Object.create(null), store.byApiName), restoredLinks };
}

async function mergeFolderResponses(
  target: RefreshFolder,
  incoming: StoredApiEntry[],
  incomingRows: Record<string, ApiResponseRowDisk[]>,
  fileResults: ImportFileResult[],
  validationIssues: string[],
  detectedFormat: ImportSummary["detectedFormat"],
): Promise<ImportSummary> {
  const { project, root, apis, responses } = target;
  const now = new Date().toISOString();
  const changed = new Set<StoredApiEntry>();
  const files = new Map(fileResults.map((file) => [file.fileName, file]));
  const linked = new Map<string, { api: StoredApiEntry; row: ApiResponseRowDisk }>();
  for (const api of apis) {
    for (const row of responses[api.name] ?? []) {
      if (!row.folderFile) continue;
      const key = normalizeImportSourcePathForCompare(row.folderFile.relativePath);
      if (linked.has(key)) throw new Error("duplicate-source");
      linked.set(key, { api, row });
    }
  }

  for (const candidate of incoming) {
    for (const row of incomingRows[candidate.name]) {
      const source = row.folderFile;
      if (!source) throw new Error("missing-source");
      const result = files.get(source.relativePath);
      if (!result) throw new Error("missing-result");
      const prior = linked.get(normalizeImportSourcePathForCompare(source.relativePath));
      if (prior) {
        if (prior.row.editorType !== "default") {
          result.status = "skipped";
          result.reason = "직접 설정한 응답 유형을 유지했습니다.";
          continue;
        }
        const original = prior.row.folderFile;
        if (original?.relativePath === source.relativePath &&
            (original.normalized ? prior.row.configuration === row.configuration : original.hash === source.hash)) {
          result.status = "skipped";
          result.change = "unchanged";
          result.reason = "변경 사항이 없습니다.";
          continue;
        }
        // 응답 선택과 히스토리가 참조하는 ID, 이름, 조건은 그대로 둔다.
        prior.row.configuration = row.configuration;
        prior.row.folderFile = source;
        prior.row.updatedAt = now;
        result.change = "updated";
        changed.add(prior.api);
        continue;
      }

      const matches = apis.filter((api) => api.method === candidate.method && normalizeTranIdKey(api.tran) === normalizeTranIdKey(candidate.tran));
      let api = matches.find((item) => item.name === candidate.name) ?? (matches.length === 1 ? matches[0] : undefined);
      if (!api) {
        if (matches.length || apis.some((item) => item.name === candidate.name) || Object.hasOwn(responses, candidate.name)) {
          result.status = "skipped";
          result.reason = "등록할 API를 하나로 확인할 수 없어 기존 응답을 유지했습니다.";
          continue;
        }
        api = candidate;
        apis.push(api);
      }
      const list = responses[api.name] ??= [];
      if (list.some((item) => item.editorType === "default" && item.folderFile === undefined)) {
        result.status = "skipped";
        result.reason = "기존 로컬 응답의 원본 경로를 확인할 수 없습니다.";
        continue;
      }
      list.push({ ...row, label: uniqueResponseLabelForImport(list, row.label) });
      changed.add(api);
    }
  }

  if (changed.size) {
    if (target.stamp !== await folderStamp(root)) throw new Error("folder-changed");
    for (const api of changed) api.updatedAt = now;
    project.updatedAt = now;
    if (/^\d+개의 JSON 파일에서 생성$/.test(project.description)) {
      const count = Object.values(responses).flat().filter((row) => row.folderFile).length;
      project.description = `${count}개의 JSON 파일에서 생성`;
    }
    await commitApiImportTransaction(root, apis, responses, project);
    target.restoredLinks = false;
  }
  const responseCount = fileResults.filter((file) => file.status === "imported").length;
  return {
    detectedFormat, apiCount: changed.size, responseCount, defaultCount: responseCount, testCount: 0, errorCount: 0,
    skippedFileCount: fileResults.length - responseCount, metadataMappedApiCount: 0, metadataUnmappedApiCount: 0, metadataUnmappedTrans: [],
    fileResults, validationIssues,
  };
}

type MultiFolderImportResult = {
  ok: true;
  project: ProjectManifest;
  projects: ProjectManifest[];
  summary: ImportSummary;
};

/**
 * 루트 JSON과 하위 폴더의 JSON을 각 더미 폴더에 등록합니다.
 */
async function importNestedJsonFoldersAsProjects(
  sourceDir: string,
  interfaceSearchRoots: string[],
  rootDisplayName?: string,
  advance?: () => void,
  previous: ProjectManifest[] = [],
): Promise<MultiFolderImportResult | { ok: false; error: "no-json-files"; validationIssues: string[]; fileResults: ImportFileResult[] } | null> {
  const groups = await collectJsonImportProjectGroups(sourceDir, rootDisplayName || basename(sourceDir));
  const hasNestedJson = groups.some((group) => group.files.some((file) => dirname(file.absolutePath) !== sourceDir));
  if (!hasNestedJson && !previous.length) return null;

  const refresh = previous.length > 0;
  const collection = previous.find((item) => item.importRoute)?.importRoute?.collection ?? randomUUID();
  const grouped = hasNestedJson || previous.some((item) => item.importRoute);
  const previousByFolder = new Map<string, RefreshFolder>();
  const ownerByFile = new Map<string, string>();
  for (const project of previous) {
    const folder = await readRefreshFolder(project);
    const key = normalizeImportSourcePathForCompare(project.importRoute?.directory ?? "");
    if (previousByFolder.has(key)) throw new Error("duplicate-directory");
    previousByFolder.set(key, folder);
    for (const rows of Object.values(folder.responses)) {
      for (const row of rows) {
        if (!row.folderFile) continue;
        const path = normalizeImportSourcePathForCompare(row.folderFile.relativePath);
        if (ownerByFile.has(path)) throw new Error("duplicate-source");
        ownerByFile.set(path, key);
      }
    }
  }
  // 폴더에 두 번째 JSON이 생기거나 사라져도 이미 가져온 동명 파일의 소속은 바꾸지 않는다.
  if (refresh) {
    const byFolder = new Map(groups.map((group) => [normalizeImportSourcePathForCompare(group.relativePath.split(sep).join("/")), group]));
    for (const [key, group] of byFolder) {
      group.files = group.files.filter((file) => {
        const owner = ownerByFile.get(normalizeImportSourcePathForCompare(file.displayPath));
        if (owner === undefined || owner === key) return true;
        let destination = byFolder.get(owner);
        if (!destination) {
          const directory = previousByFolder.get(owner)?.project.importRoute?.directory ?? "";
          if (directory && !validFolderJsonPath(directory + "/check.json")) throw new Error("invalid-directory");
          destination = { projectDirectory: join(sourceDir, directory), relativePath: directory, files: [] };
          groups.push(destination);
          byFolder.set(owner, destination);
        }
        destination.files.push(file);
        return false;
      });
    }
  }
  const metadataCache: ImportMetadataCache = new Map();
  const projects: ProjectManifest[] = [];
  const summaries: ImportSummary[] = [];
  const validationIssues: string[] = [];
  const fileResults: ImportFileResult[] = [];
  for (const group of groups) {
    if (!group.files.length) continue;
    const directory = group.relativePath.split(sep).join("/");
    const prior = previousByFolder.get(normalizeImportSourcePathForCompare(directory));
    const displayName = group.relativePath
      ? basename(group.projectDirectory)
      : rootDisplayName?.trim() || basename(sourceDir).trim() || "imported-project";
    const result = await importLooseJsonFolderAsProject(group.projectDirectory, {
      projectDisplayName: displayName,
      interfaceSearchRoots: [sourceDir, ...interfaceSearchRoots],
      files: group.files,
      importRoute: grouped ? { collection, directory, rootName: rootDisplayName } : undefined,
      refresh: prior,
      metadataCache,
      advance,
    });
    const details = result.ok ? result.summary : result;
    validationIssues.push(...(details.validationIssues ?? []));
    fileResults.push(...(details.fileResults ?? []));
    if (result.ok) {
      projects.push(result.project);
      summaries.push(result.summary);
    }
  }

  if (projects.length === 0) return { ok: false, error: "no-json-files", validationIssues, fileResults };

  // 원본에서 사라진 폴더도 등록과 원본 연결을 유지한다. 단일 폴더에 하위 폴더가 처음 추가된 경우 같은 트리에 묶는다.
  for (const { project, root, stamp, responses, restoredLinks } of previousByFolder.values()) {
    if (restoredLinks) {
      if (stamp !== await folderStamp(root)) throw new Error("folder-changed");
      await commitApiImportTransaction(root, null, responses, project);
    }
    if (grouped && !project.importRoute && projects.some((item) => item.importRoute)) {
      project.importRoute = { collection, directory: "", rootName: rootDisplayName };
      await writeJsonAtomically(join(root, "project.json"), project);
      mockDataRevision += 1;
    }
    if (!projects.some((item) => item.id === project.id)) projects.push(project);
  }
  const updated = fileResults.filter((file) => file.change === "updated").length;
  const unchanged = fileResults.filter((file) => file.change === "unchanged").length;
  const added = fileResults.filter((file) => file.status === "imported" && !file.change).length;
  return {
    ok: true,
    project: projects[0],
    projects,
    summary: {
      ...(refresh ? { refresh: { added, updated, unchanged } } : {}),
      detectedFormat: grouped ? "grouped-json" : summaries[0].detectedFormat,
      projectCount: projects.length,
      projectNames: projects.map((project) => project.name),
      apiCount: summaries.reduce((sum, summary) => sum + summary.apiCount, 0),
      responseCount: summaries.reduce((sum, summary) => sum + summary.responseCount, 0),
      skippedFileCount: fileResults.filter((file) => file.status !== "imported").length,
      defaultCount: summaries.reduce((sum, summary) => sum + summary.defaultCount, 0),
      testCount: summaries.reduce((sum, summary) => sum + summary.testCount, 0),
      errorCount: summaries.reduce((sum, summary) => sum + summary.errorCount, 0),
      metadataMappedApiCount: summaries.reduce((sum, summary) => sum + summary.metadataMappedApiCount, 0),
      metadataUnmappedApiCount: summaries.reduce((sum, summary) => sum + summary.metadataUnmappedApiCount, 0),
      metadataUnmappedTrans: [...new Set(summaries.flatMap((summary) => summary.metadataUnmappedTrans))].sort((a, b) => a.localeCompare(b)),
      validationIssues,
      fileResults,
    },
  };
}

export type ImportAnalysis = {
  sessionId: string;
  detectedFormat: "dataforge-project" | "server-dump" | "grouped-json" | "plain-json";
  projectName: string;
  projectCount?: number;
  projectNames?: string[];
  apiCount: number;
  responseCount: number;
  defaultCount: number;
  testCount: number;
  errorCount: number;
  skippedFileCount: number;
  metadataMappedApiCount?: number;
  metadataUnmappedApiCount?: number;
  metadataUnmappedTrans?: string[];
  validationIssues?: string[];
};

type ImportPlan = {
  /** 분석 시점에 고정한 원본 스냅샷. 실행 단계에서는 실제 원본을 다시 읽지 않는다. */
  sourcePath: string;
  /** 스냅샷 복사 전 사용자가 선택한 실제 위치. API 모듈 메타데이터 탐색에만 사용한다. */
  interfaceSearchRoots: string[];
  /** 사용자가 선택한 실제 폴더 경로. 스냅샷 경로와 구분한다. */
  importSourcePath?: string;
  snapshotRoot: string;
  analysis: Omit<ImportAnalysis, "sessionId">;
};

type PendingImportSession = { plan: ImportPlan; createdAt: number };

const pendingImportSessions = new Map<string, PendingImportSession>();
const IMPORT_SESSION_TTL_MS = 30 * 60 * 1000;

type ImportSourceRegistry = {
  version: 1;
  sources: Record<string, { projectId: string; projectName: string; folderIds?: string[]; root?: string }>;
};

function getImportSourceRegistryPath(): string {
  return join(app.getPath("userData"), "import-source-registry.json");
}

function normalizeImportSourcePathForCompare(value: string): string {
  const normalized = value.trim().replace(/[\\/]+$/, "");
  return process.platform === "win32" ? normalized.toLocaleLowerCase() : normalized;
}

// []는 신규 경로, null은 이름만 같거나 파일 연결을 검증할 수 없는 경우다.
async function previousImportFolders(importSourcePath: string, projectName: string): Promise<ProjectManifest[] | null> {
  const key = normalizeImportSourcePathForCompare(importSourcePath);
  const name = projectName.trim().toLocaleLowerCase();
  const manifests = await listDiskProjects();
  try {
    const registry = JSON.parse(await fs.readFile(getImportSourceRegistryPath(), "utf8")) as ImportSourceRegistry;
    const saved = registry.sources[key];
    if (saved) {
      const first = manifests.find((folder) => folder.id === saved.projectId);
      // project.json으로 복원한 작업 공간에는 원본 JSON 연결이 없다.
      if (saved.folderIds?.length === 0 && first) return null;
      const collection = first?.importRoute?.collection;
      const matches = manifests.filter((folder) => saved.folderIds
        ? saved.folderIds.includes(folder.id)
        : folder === first || (collection && folder.importRoute?.collection === collection));
      if (matches.length) return matches;
    }
    const known = new Set(Object.values(registry.sources).flatMap((item) => [item.projectId, ...(item.folderIds ?? [])]));
    return manifests.some((m) => !m.importRoute && !known.has(m.id) && m.name.trim().toLocaleLowerCase() === name) ? null : [];
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") return null;
    return manifests.some((m) => m.name.trim().toLocaleLowerCase() === name) ? null : [];
  }
}

async function rememberImportedSourceFolder(
  importSourcePath: string,
  { project, projects, summary }: { project: ProjectManifest; projects?: ProjectManifest[]; summary?: ImportSummary },
): Promise<void> {
  const key = normalizeImportSourcePathForCompare(importSourcePath);
  let registry: ImportSourceRegistry = { version: 1, sources: {} };
  try {
    const parsed = JSON.parse(await fs.readFile(getImportSourceRegistryPath(), "utf-8")) as ImportSourceRegistry;
    if (parsed?.version === 1 && parsed.sources && typeof parsed.sources === "object") registry = parsed;
  } catch {
    /* 최초 기록 */
  }
  // 일반 JSON 폴더만 원본에 쓸 수 있다. project.json으로 복원한 폴더는 연결 정보를 상속하지 않는다.
  const folderIds = summary ? (projects ?? [project]).map((item) => item.id) : [];
  registry.sources[key] = { projectId: project.id, projectName: project.name, folderIds, root: importSourcePath };
  await writeJsonAtomically(getImportSourceRegistryPath(), registry);
  historyNameCache = undefined;
}

// 예전 폴더는 목록을 불러올 때 묶음별 ID를 한 번만 확인한다.
const importCollections = new Map<string, string>();
function rememberImportCollections(projects: ProjectManifest[]): void {
  importCollections.clear();
  for (const project of projects) {
    if (project.importRoute) importCollections.set(project.id, project.importRoute.collection);
  }
}

// 원본 루트는 폴더 선택 대화상자로 등록한 경로만 사용한다. 렌더러와 가져온 프로젝트의 경로는 받지 않는다.
async function findFolderSource(manifest: ProjectManifest): Promise<{ root: string; legacy: boolean } | null> {
  try {
    const registry = JSON.parse(await fs.readFile(getImportSourceRegistryPath(), "utf8")) as ImportSourceRegistry;
    const entries = Object.entries(registry.sources);
    const current = entries.find(([, record]) => record.folderIds?.includes(manifest.id));
    if (current) return { root: current[1].root ?? current[0], legacy: false };

    // 이전 버전은 묶음의 첫 폴더 ID만 기록했다. 같은 묶음인지 확인한 뒤 상위 경로를 공유한다.
    if (entries.some(([, record]) => record.projectId === manifest.id && record.folderIds)) return null;
    const old = entries.filter(([, record]) => record.folderIds === undefined);
    if (!old.length) return null;
    let match = old.find(([, record]) => record.projectId === manifest.id);
    const collection = manifest.importRoute?.collection;
    if (!match && collection) {
      if (!importCollections.has(manifest.id)) rememberImportCollections(await listDiskProjects());
      match = old.find(([, record]) => importCollections.get(record.projectId) === collection);
    }
    if (match && (collection || basename(match[0]).toLowerCase() === manifest.name.toLowerCase())) {
      return { root: match[0], legacy: true };
    }
  } catch {
    // 원본 경로를 확인할 수 없으면 다른 폴더를 추측하지 않는다.
  }
  return null;
}

function legacyFolderJsonPath(manifest: ProjectManifest, row: ApiResponseRowDisk): string | undefined {
  if (row.folderFile !== undefined || row.source?.type === "json-file" || row.createdAt !== row.updatedAt || !row.value?.startsWith("saved-")) return;
  // 구버전이 생성한 파일 정보만 사용한다. 설명을 수정한 행이나 직접 만든 테스트는 추적하지 않는다.
  const directory = manifest.importRoute?.directory ?? "";
  const prefix = directory ? directory + "/" : "";
  const dump = row.source?.type === "server-dump";
  const path = dump ? prefix + row.source!.fileName
    : row.description?.startsWith("가져온 파일: ") ? row.description.slice("가져온 파일: ".length)
    : row.editorType === "default" && !row.description && row.label?.startsWith("가져온 파일: ") ? prefix + row.label.slice("가져온 파일: ".length)
    : "";
  if (!validFolderJsonPath(path) || !path.startsWith(prefix)) return;
  if (row.editorType !== "default" && !dump && !row.folderVariant && !row.folderCondition && row.label !== path.slice(prefix.length)) return;
  return path;
}

// 응답을 고른 뒤 기록용 유형만 보정한다. 기본 응답의 탐색 순서와 원본 파일은 바꾸지 않는다.
export function responseTypeForHistory(manifest: ProjectManifest, row: ApiResponseRowDisk): ApiResponseRowDisk["editorType"] {
  return row.editorType !== "default" && legacyFolderJsonPath(manifest, row) ? "default" : row.editorType;
}

export async function repairLegacyRequestTypes(requests: ProxyRequestRecord[]): Promise<void> {
  const candidates = requests.filter((entry) => entry.result === "mock" && (entry.editorType === "test" || entry.editorType === "error")
    && isApiIdentity(entry.apiSource) && entry.responseValue);
  if (!candidates.length) return;
  await readProjectDirectories(async (root) => {
    const manifest = await readManifest(root);
    if (!manifest) return null;
    const entries = candidates.filter((entry) => entry.apiSource?.projectId === manifest.id);
    if (!entries.length) return null;
    const apis = await readApiIndexFile(root);
    if (!apis) return null;
    const store = await readApiResponsesStore(root);
    for (const entry of entries) {
      const api = apis.find((item) => item.id === entry.apiSource?.apiId);
      if (!api || !Object.hasOwn(store.byApiName, api.name)) continue;
      const rows = store.byApiName[api.name];
      if (!Array.isArray(rows)) continue;
      const row = rows.find((item) => item?.value === entry.responseValue);
      if (row && row.editorType === entry.editorType && row.updatedAt <= entry.timestamp) {
        entry.editorType = responseTypeForHistory(manifest, row);
      }
    }
    return null;
  });
}

function restoreLegacyFolderFiles(manifest: ProjectManifest, store: ApiResponsesStoreFile): void {
  for (const rows of Object.values(store.byApiName)) {
    for (const row of rows) {
      const path = legacyFolderJsonPath(manifest, row);
      if (!path) continue;
      row.folderFile = { ...folderJson(path, row.configuration), normalized: true };
      row.editorType = "default";
    }
  }
}

function getImportInterfaceSourcePath(): string {
  return join(app.getPath("userData"), "import-interface-source.json");
}

async function readRememberedImportInterfaceFile(): Promise<string | null> {
  try {
    const parsed = JSON.parse(await fs.readFile(getImportInterfaceSourcePath(), "utf-8")) as { path?: unknown };
    const path = typeof parsed.path === "string" ? parsed.path.trim() : "";
    if (!path) return null;
    const text = await fs.readFile(path, "utf-8");
    return parseApiMetadataEntries(text).length > 0 ? path : null;
  } catch {
    return null;
  }
}

async function rememberImportInterfaceFile(path: string): Promise<void> {
  await fs.writeFile(getImportInterfaceSourcePath(), JSON.stringify({ path }, null, 2), "utf-8");
}

/** 원본 주변 → 이전 선택 파일 → 최초 1회 선택 순으로 API 메타데이터 위치를 결정한다. */
async function resolveImportInterfaceSearchRoots(picked: string): Promise<string[]> {
  const stat = await fs.lstat(picked);
  const originalRoot = stat.isDirectory() ? picked : dirname(picked);
  const nearbyDirs = await expandMetadataSearchDirs(ancestorDirsScanOrderForInterfaces(originalRoot, 5));
  if ((await collectApiMetadataEntriesFromDirs(nearbyDirs)).length > 0) return [originalRoot];

  const remembered = await readRememberedImportInterfaceFile();
  if (remembered) return [originalRoot, dirname(remembered)];

  const result = await dialog.showOpenDialog({
    title: "API 이름과 설명이 있는 모듈 파일 선택 (선택 사항)",
    buttonLabel: "모듈 파일 사용",
    properties: ["openFile"],
    filters: [{ name: "JavaScript, TypeScript, JSON", extensions: ["js", "mjs", "cjs", "ts", "json"] }],
  });
  const selected = result.canceled ? "" : (result.filePaths[0]?.trim() ?? "");
  if (!selected) return [originalRoot];
  try {
    const text = await fs.readFile(selected, "utf-8");
    if (parseApiMetadataEntries(text).length === 0) return [originalRoot];
    await rememberImportInterfaceFile(selected);
    return [originalRoot, dirname(selected)];
  } catch {
    return [originalRoot];
  }
}

function clearExpiredImportSessions(): void {
  const cutoff = Date.now() - IMPORT_SESSION_TTL_MS;
  for (const [sessionId, session] of pendingImportSessions) {
    if (session.createdAt < cutoff) {
      pendingImportSessions.delete(sessionId);
      void fs.rm(session.plan.snapshotRoot, { recursive: true, force: true }).catch(() => {});
    }
  }
}

function countResponseTypes(rows: ApiResponseRowDisk[]): { defaultCount: number; testCount: number; errorCount: number } {
  return rows.reduce(
    (counts, row) => {
      if (row.editorType === "error") counts.errorCount += 1;
      else if (row.editorType === "test") counts.testCount += 1;
      else counts.defaultCount += 1;
      return counts;
    },
    { defaultCount: 0, testCount: 0, errorCount: 0 },
  );
}

type ReportImportProgress = (percent: number, label: string) => void;

function fileProgress(report: ReportImportProgress | undefined, start: number, end: number, label: string, total: number): (() => void) | undefined {
  if (!report || !total) return;
  let done = 0;
  let previous = -1;
  let sentAt = 0;
  return () => {
    done += 1;
    const percent = start + Math.floor(((end - start) * done) / total);
    const now = Date.now();
    if (percent === previous && now - sentAt < 120 && done < total) return;
    previous = percent;
    sentAt = now;
    report(percent, `${label} · ${done.toLocaleString("ko-KR")} / ${total.toLocaleString("ko-KR")}개`);
  };
}

// continue로 건너뛴 파일도 처리한 수에 포함한다.
function* trackFiles<T>(files: T[], advance?: () => void): Generator<T> {
  for (const file of files) {
    yield file;
    advance?.();
  }
}

async function analyzeImportDirectory(
  sourceDir: string,
  projectNameOverride?: string,
  groupFiles?: JsonImportFile[],
  report?: ReportImportProgress,
  advance?: () => void,
): Promise<Omit<ImportAnalysis, "sessionId"> | { error: string; validationIssues?: string[] }> {
  const manifestDir = groupFiles ? null : await findProjectDirWithManifest(sourceDir);
  if (manifestDir) {
    const manifest = await readProjectManifestFile(manifestDir);
    if (!manifest) return { error: "invalid-manifest" };
    const apis = await readApisIndex(manifestDir);
    const store = await readApiResponsesStore(manifestDir);
    const responses = Object.values(store.byApiName).flat();
    return {
      detectedFormat: "dataforge-project",
      projectName: manifest.name,
      apiCount: apis.length,
      responseCount: responses.length,
      ...countResponseTypes(responses),
      skippedFileCount: 0,
    };
  }

  const nestedPlan = groupFiles ? [] : await collectNestedFolderJsonImports(sourceDir);
  const rootFiles = groupFiles ?? (await listJsonFileNamesInDirectory(sourceDir)).map((name) => jsonImportFile(sourceDir, name));
  const { branchTrans, serverDumpFiles, dumpInputs, plainInputs } = splitFolderImportFiles(rootFiles, nestedPlan.length === 0);
  const projectName = projectNameOverride?.trim() || basename(sourceDir).trim() || "imported-project";

  if (!groupFiles) {
    const groups = await collectJsonImportProjectGroups(sourceDir, projectName);
    const total = groups.reduce((sum, group) => sum + group.files.length, 0);
    advance = fileProgress(report, 12, 50, "JSON 파일 확인 중", total);
    const hasNestedJson = groups.some((group) => group.files.some((file) => dirname(file.absolutePath) !== sourceDir));
    if (hasNestedJson) {
      const childAnalyses: Array<Omit<ImportAnalysis, "sessionId">> = [];
      const validationIssues: string[] = [];
      let skippedFileCount = 0;
      for (const group of groups) {
        const displayName = group.relativePath ? basename(group.projectDirectory) : projectName;
        const child = await analyzeImportDirectory(group.projectDirectory, displayName, group.files, report, advance);
        validationIssues.push(...(child.validationIssues ?? []));
        if ("error" in child) {
          skippedFileCount += child.validationIssues?.length ?? 0;
        } else {
          childAnalyses.push(child);
          skippedFileCount += child.skippedFileCount;
        }
      }
      if (childAnalyses.length === 0) return { error: "no-json-files", validationIssues };
      const projectNames = childAnalyses.map((analysis) => analysis.projectName);
      return {
        detectedFormat: "grouped-json",
        projectName,
        projectCount: projectNames.length,
        projectNames,
        apiCount: childAnalyses.reduce((sum, analysis) => sum + analysis.apiCount, 0),
        responseCount: childAnalyses.reduce((sum, analysis) => sum + analysis.responseCount, 0),
        defaultCount: childAnalyses.reduce((sum, analysis) => sum + analysis.defaultCount, 0),
        testCount: childAnalyses.reduce((sum, analysis) => sum + analysis.testCount, 0),
        errorCount: childAnalyses.reduce((sum, analysis) => sum + analysis.errorCount, 0),
        skippedFileCount,
        validationIssues,
      };
    }
  }

  const dumpTrans = new Set<string>();
  let dumpCount = 0;
  const validationIssues: string[] = [];
  if (serverDumpFiles) {
    for (const { fileName, absolutePath, displayPath } of trackFiles(dumpInputs, advance)) {
      const meta = serverDumpFiles.get(fileName);
      if (!meta) {
        validationIssues.push(`${displayPath}: 파일명에서 트랜 ID와 sourceId를 찾지 못했습니다.`);
        continue;
      }
      const validated = await validateImportJsonFile(absolutePath, displayPath);
      if (!validated.ok) {
        validationIssues.push(validated.issue);
        continue;
      }
      dumpTrans.add(meta.tran);
      dumpCount += 1;
    }
  }
  let nestedResponseCount = 0;
  let nestedApiCount = 0;
  for (const item of nestedPlan) {
    let validInFolder = 0;
    for (const fileName of trackFiles(item.fileNames, advance)) {
      const validated = await validateImportJsonFile(join(sourceDir, item.folderName, fileName), `${item.folderName}/${fileName}`);
      if (validated.ok) validInFolder += 1;
      else validationIssues.push(validated.issue);
    }
    if (validInFolder > 0) nestedApiCount += 1;
    nestedResponseCount += validInFolder;
  }
  const rootApiNames = new Set<string>();
  let validRootCount = 0;
  for (const file of trackFiles(plainInputs, advance)) {
    const validated = await validateImportJsonFile(file.absolutePath, file.displayPath);
    if (validated.ok) {
      const stem = file.condition?.tran ?? file.transaction ?? file.fileName.slice(0, -5).trim();
      const name = inferImportedJsonApiMeta(branchTrans.has(normalizeTranIdKey(stem)) ? "" : validated.raw, stem, "").apiKey;
      rootApiNames.add(name);
      validRootCount += 1;
    } else {
      validationIssues.push(validated.issue);
    }
  }
  const responseCount = nestedResponseCount + validRootCount + dumpCount;
  if (responseCount === 0) return { error: "no-json-files", validationIssues };
  const apiCount = nestedApiCount + new Set([...rootApiNames, ...dumpTrans]).size;
  return {
    detectedFormat: serverDumpFiles ? "server-dump" : nestedPlan.length > 0 ? "grouped-json" : "plain-json",
    projectName,
    apiCount,
    responseCount,
    defaultCount: responseCount,
    testCount: 0,
    errorCount: 0,
    skippedFileCount: validationIssues.length,
    validationIssues,
  };
}

async function prepareImportPlan(picked: string, interfaceSearchRoots: string[], report?: ReportImportProgress): Promise<ImportPlan | { error: string; validationIssues?: string[] }> {
  const snapshotRoot = join(tmpdir(), `df-import-plan-${randomUUID()}`);
  try {
    await fs.mkdir(snapshotRoot, { mode: 0o700 });

    let sourcePath: string;
    let projectNameOverride: string | undefined;
    const stat = await fs.lstat(picked);
    if (stat.isDirectory()) {
      sourcePath = join(snapshotRoot, "source");
      let files = 0;
      let lastReport = 0;
      await copyImportTree(picked, sourcePath, () => {
        files += 1;
        const now = Date.now();
        if (now - lastReport < 120) return;
        report?.(8, `파일 준비 중 · ${files.toLocaleString("ko-KR")}개 발견`);
        lastReport = now;
      });
      projectNameOverride = basename(picked).trim() || undefined;
    } else if (stat.isFile() && picked.toLowerCase().endsWith(".json")) {
      if (basename(picked).toLowerCase() === "project.json") {
        sourcePath = join(snapshotRoot, "source");
        await copyImportTree(dirname(picked), sourcePath);
      } else {
        sourcePath = join(snapshotRoot, "source");
        await fs.mkdir(sourcePath, { recursive: true });
        await fs.copyFile(picked, join(sourcePath, basename(picked)));
        projectNameOverride = basename(dirname(picked)).trim() || undefined;
      }
    } else {
      await fs.rm(snapshotRoot, { recursive: true, force: true });
      return { error: "invalid-manifest" };
    }

    let analysis: Omit<ImportAnalysis, "sessionId"> | { error: string };
    const sourceStat = await fs.stat(sourcePath);
    if (sourceStat.isDirectory()) {
      report?.(12, "폴더 구조를 확인하고 있습니다.");
      analysis = await analyzeImportDirectory(sourcePath, projectNameOverride, undefined, report);
    } else {
      const parsed = JSON.parse(await fs.readFile(sourcePath, "utf-8")) as unknown;
      const manifest = manifestFromJsonFilePayload(parsed);
      analysis = manifest
        ? {
            detectedFormat: "dataforge-project",
            projectName: manifest.name,
            apiCount: 0,
            responseCount: 0,
            defaultCount: 0,
            testCount: 0,
            errorCount: 0,
            skippedFileCount: 0,
          }
        : { error: "invalid-manifest" };
    }

    if ("error" in analysis) {
      await fs.rm(snapshotRoot, { recursive: true, force: true });
      return analysis;
    }
    const pickedStat = await fs.stat(picked);
    const importSourcePath = pickedStat.isDirectory() ? await fs.realpath(picked).catch(() => picked) : undefined;
    return { sourcePath, interfaceSearchRoots, ...(importSourcePath ? { importSourcePath } : {}), snapshotRoot, analysis };
  } catch {
    await fs.rm(snapshotRoot, { recursive: true, force: true }).catch(() => {});
    return { error: "invalid-manifest" };
  }
}

type LegacyRow = {
  id?: string;
  name?: string;
  description?: string;
  createdAt?: string;
  updatedAt?: string;
  isFavorite?: boolean;
  folderName?: string;
  apis?: StoredApiEntry[];
  responses?: Record<string, ApiResponseRowDisk[]>;
  linkedClients?: LinkedClientEntry[];
  apiMetadataSources?: string[];
};

async function copyBrowserFolders(legacy: LegacyRow[], progress: BrowserFolderCheckpoint): Promise<number> {
  if (!legacy.length) return 0;
  await ensureProjectsRoot();
  const root = getProjectsRoot();
  const existingIds = new Set((await listDiskProjects()).map((manifest) => manifest.id));
  let count = 0;
  for (const [index, row] of legacy.entries()) {
    if (!row || typeof row.name !== "string" || !row.name.trim()) continue;
    const id =
      typeof row.id === "string" && row.id
        ? row.id
        : `legacy-${createHash("sha256")
            .update(JSON.stringify([index, row.name]))
            .digest("hex")}`;
    if (progress.done.has(id)) continue;
    if (existingIds.has(id)) {
      await progress.record(id);
      continue;
    }
    const folderName = await uniqueFolderName(root, slugify(row.folderName || row.name));
    const name = await uniqueProjectDisplayName(root, row.name);
    const now = new Date().toISOString();
    const manifest: ProjectManifest = {
      version: PROJECT_MANIFEST_VERSION,
      id,
      name,
      folderName,
      description: typeof row.description === "string" ? row.description : "",
      createdAt: row.createdAt || now,
      updatedAt: row.updatedAt || now,
      isFavorite: Boolean(row.isFavorite),
      linkedClients: coerceLinkedClients(row.linkedClients),
      ...(row.apiMetadataSources?.length ? { apiMetadataSources: row.apiMetadataSources } : {}),
    };
    const stage = await fs.mkdtemp(join(app.getPath("userData"), ".legacy-browser-folder-"));
    try {
      await fs.writeFile(join(stage, "project.json"), JSON.stringify(manifest, null, 2), "utf8");
      const apis = (row.apis ?? []).map(normalizeApisIndexItem).filter((item) => item !== null);
      await writeApisIndex(stage, apis);
      if (row.responses) await writeApiResponsesStore(stage, row.responses);
      await fs.rename(stage, join(root, folderName));
    } finally {
      await fs.rm(stage, { recursive: true, force: true });
    }
    await progress.record(id);
    existingIds.add(id);
    count++;
  }
  return count;
}

async function deleteProjectFolders(targets: FolderDeleteTarget[]): Promise<FolderDeleteResult> {
  await ensureProjectsRoot();
  const result: FolderDeleteResult = { deleted: [], missing: [], failures: [], settingsWarning: false };
  const removed: FolderDeleteTarget[] = [];
  for (const target of targets) {
    const { id, folderName } = target;
    const projectRoot = join(getProjectsRoot(), folderName);
    try {
      const entry = await fs.lstat(projectRoot).catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return null;
        throw error;
      });
      if (entry) {
        if (!entry.isDirectory()) throw new Error("invalid-folder");
        const manifest = await readManifest(projectRoot);
        if (!manifest || manifest.id !== id) {
          result.failures.push({ id, error: manifest ? "folder-changed" : "io-error" });
          continue;
        }
        await rememberFolderDeletion(app.getPath("userData"), id);
        // Windows에서 다른 프로세스가 일시적으로 파일을 점유한 경우 재시도한다.
        await fs.rm(projectRoot, { recursive: true, force: true, maxRetries: 3, retryDelay: 80 });
        result.deleted.push(id);
      } else {
        result.missing.push(id);
      }
      responseFiles.delete(projectRoot);
      importCollections.delete(id);
      removed.push(target);
    } catch {
      result.failures.push({ id, error: "io-error" });
    }
  }

  if (removed.length) {
    historyNameCache = undefined;
    // 삭제된 폴더를 즉시 응답 후보에서 제외한다. 설정 정리 실패로 삭제 결과를 뒤집지 않는다.
    mockDataRevision += 1;
    try {
      await updateAppProxyConfigDisk((config) => {
        for (const { id, folderName } of removed) forgetMockFolder(config, id, folderName);
        return config;
      });
    } catch (error) {
      console.error("[projects] failed to clear deleted folder settings:", error);
      result.settingsWarning = true;
    }
  }
  return result;
}

export function registerProjectFsIpc(): void {
  ipcMain.removeHandler("project-fs:historyApiNames");
  handle("project-fs:historyApiNames", () => {
    historyNameCache ??= readHistoryApiNames().catch(() => {
      historyNameCache = undefined;
      return [];
    });
    return historyNameCache;
  });
  ipcMain.removeHandler("project-fs:list");
  ipcMain.removeHandler("project-fs:create");
  ipcMain.removeHandler("project-fs:updateFavorite");
  ipcMain.removeHandler("project-fs:export");
  ipcMain.removeHandler("project-fs:import");
  ipcMain.removeHandler("project-fs:analyzeImport");
  ipcMain.removeHandler("project-fs:executeImport");
  ipcMain.removeHandler("project-fs:cancelImport");
  ipcMain.removeHandler("project-fs:migrateFromLegacy");
  ipcMain.removeHandler("project-fs:getRootPath");
  ipcMain.removeHandler("project-fs:importApisJsonPick");
  ipcMain.removeHandler("project-fs:delete");
  ipcMain.removeHandler("project-fs:deleteFolders");
  ipcMain.removeHandler("project-fs:listApis");
  ipcMain.removeHandler("project-fs:addApi");
  ipcMain.removeHandler("project-fs:updateApi");
  ipcMain.removeHandler("project-fs:syncApisFromMetadataFile");
  ipcMain.removeHandler("project-fs:pickInterfaceDefinition");
  ipcMain.removeHandler("project-fs:clearApiMetadataSources");
  ipcMain.removeHandler("project-fs:deleteApi");
  ipcMain.removeHandler("project-fs:getResponsesStore");
  ipcMain.removeHandler("project-fs:upsertApiResponse");
  ipcMain.removeHandler("project-fs:deleteApiResponse");
  ipcMain.removeHandler("project-fs:getAppProxyConfig");
  ipcMain.removeHandler("project-fs:setAppProxyConfig");
  ipcMain.removeHandler("project-fs:resetProxySettings");
  ipcMain.removeHandler("project-fs:resetAllUserData");
  ipcMain.removeHandler("project-fs:pickServerDirectory");
  ipcMain.removeHandler("project-fs:detectServerCommand");
  ipcMain.removeHandler("project-fs:prepareProxyTakeover");
  ipcMain.removeHandler("project-fs:restoreProxyTakeover");
  ipcMain.removeHandler("project-fs:restoreActiveProxyTakeover");
  ipcMain.removeHandler("project-fs:setLinkedClients");

  handle("project-fs:getAppProxyConfig", async (): Promise<AppProxyConfig> => readAppProxyConfigDisk());

  handle("project-fs:pickServerDirectory", async (event) => {
    const parentWindow = BrowserWindow.fromWebContents(event.sender);
    const options = { title: "실제 서버 코드 폴더 선택", properties: ["openDirectory"] as Array<"openDirectory"> };
    const result = parentWindow
      ? await dialog.showOpenDialog(parentWindow, options)
      : await dialog.showOpenDialog(options);
    return result.canceled || !result.filePaths[0] ? { ok: false as const, error: "cancelled" } : { ok: true as const, path: result.filePaths[0] };
  });

  handle("project-fs:pickInterfaceDefinition", async (_event, payload: unknown) => {
    const value = payload && typeof payload === "object" ? payload as { folderName?: unknown; forcePick?: unknown } : {};
    const folderName = typeof value.folderName === "string" ? value.folderName.trim() : "";
    if (!folderName || !isSafeProjectFolderName(folderName)) return { ok: false as const, error: "invalid-folder" };
    const projectRoot = join(getProjectsRoot(), folderName);
    const manifest = await readManifest(projectRoot);
    if (!manifest) return { ok: false as const, error: "not-found" };

    if (value.forcePick !== true && manifest.apiMetadataSources?.length) {
      const valid: string[] = [];
      for (const path of manifest.apiMetadataSources) {
        try {
          const text = await fs.readFile(path, "utf-8");
          if (parseApiMetadataEntries(text).length > 0) valid.push(path);
        } catch { /* moved or deleted */ }
      }
      if (valid.length > 0) return { ok: true as const, paths: valid, remembered: true as const };
    }

    const result = await dialog.showOpenDialog({
      title: "API 이름과 설명이 있는 파일 선택",
      buttonLabel: "선택한 파일로 분석",
      properties: ["openFile", "multiSelections"],
      filters: [{ name: "JavaScript, TypeScript, JSON", extensions: ["js", "mjs", "cjs", "ts", "json"] }],
    });
    const selected = result.canceled ? [] : result.filePaths.map((path) => path.trim()).filter(Boolean);
    if (selected.length === 0) return { ok: false as const, error: "cancelled" };
    const valid: string[] = [];
    for (const path of selected) {
      try {
        const text = await fs.readFile(path, "utf-8");
        if (parseApiMetadataEntries(text).length > 0) valid.push(path);
      } catch { /* reported below when none are usable */ }
    }
    if (valid.length === 0) return { ok: false as const, error: "no-interface-data" };
    const nextManifest = { ...manifest, apiMetadataSources: valid, updatedAt: new Date().toISOString() };
    await fs.writeFile(join(projectRoot, "project.json"), JSON.stringify(nextManifest, null, 2), "utf-8");
    historyNameCache = undefined;
    return { ok: true as const, paths: valid, remembered: false as const };
  });

  handle("project-fs:clearApiMetadataSources", async (_event, folderNameRaw: unknown) => {
    const folderName = typeof folderNameRaw === "string" ? folderNameRaw.trim() : "";
    if (!folderName || !isSafeProjectFolderName(folderName)) return { ok: false as const, error: "invalid-folder" };
    const projectRoot = join(getProjectsRoot(), folderName);
    const manifest = await readManifest(projectRoot);
    if (!manifest) return { ok: false as const, error: "not-found" };

    const { apiMetadataSources, ...manifestWithoutSources } = manifest;
    if (!apiMetadataSources?.length) return { ok: true as const, cleared: false as const };
    historyNameCache = undefined;
    await fs.writeFile(
      join(projectRoot, "project.json"),
      JSON.stringify({ ...manifestWithoutSources, updatedAt: new Date().toISOString() } satisfies ProjectManifest, null, 2),
      "utf-8",
    );
    return { ok: true as const, cleared: true as const };
  });

  handle("project-fs:detectServerCommand", async (_e, rawWorkdir: unknown) => {
    const workdir = typeof rawWorkdir === "string" ? rawWorkdir.trim() : "";
    if (!workdir) return { ok: false as const, error: "invalid-directory" };
    return detectServerCommandInDirectory(workdir);
  });

  handle("project-fs:prepareProxyTakeover", async (_e, payload: unknown) => {
    const value = payload && typeof payload === "object"
      ? payload as { clientPort?: unknown; upstreamPort?: unknown; workdir?: unknown; command?: unknown; token?: unknown }
      : {};
    const clientPort = typeof value.clientPort === "number" ? Math.floor(value.clientPort) : 0;
    const upstreamPort = typeof value.upstreamPort === "number" ? Math.floor(value.upstreamPort) : 0;
    const workdir = typeof value.workdir === "string" ? value.workdir.trim() : "";
    const command = typeof value.command === "string" ? value.command.trim() : "";
    const token = typeof value.token === "string" ? value.token : undefined;
    if (!Number.isInteger(clientPort) || !Number.isInteger(upstreamPort) || clientPort === upstreamPort || clientPort < 1 || clientPort > 65535 || upstreamPort < 1 || upstreamPort > 65535 || !workdir || !command) return { ok: false as const, error: "invalid-input" };
    const { prepareProxyPortTakeover } = await import("./proxy-port-takeover");
    return prepareProxyPortTakeover(clientPort, upstreamPort, workdir, command, token);
  });

  handle("project-fs:restoreProxyTakeover", async (_e, payload: unknown) => {
    const value = payload && typeof payload === "object"
      ? payload as { clientPort?: unknown; workdir?: unknown; command?: unknown }
      : {};
    const clientPort = typeof value.clientPort === "number" ? Math.floor(value.clientPort) : 0;
    const workdir = typeof value.workdir === "string" ? value.workdir.trim() : "";
    const command = typeof value.command === "string" ? value.command.trim() : "";
    if (clientPort < 1 || clientPort > 65535 || !workdir || !command) return { ok: false as const, error: "invalid-input" };
    const { restoreServerAfterFailedTakeover } = await import("./proxy-port-takeover");
    return restoreServerAfterFailedTakeover(clientPort, workdir, command);
  });

  handle("project-fs:restoreActiveProxyTakeover", async () => {
    const { restoreActiveProxyTakeover } = await import("./proxy-port-takeover");
    return restoreActiveProxyTakeover();
  });

  handle("project-fs:setAppProxyConfig", async (_e, partial: unknown): Promise<
    | { ok: true; config: AppProxyConfig }
    | { ok: false; error: string }
  > => {
    try {
      const next = await mergeAppProxyConfigDisk(partial);
      if (!isResponseSettingsUpdate(partial)) {
        const { applyMockProxyFromConfig } = await import("./mock-proxy-server");
        await applyMockProxyFromConfig();
      }
      return { ok: true as const, config: next };
    } catch {
      return { ok: false as const, error: "save-failed" };
    }
  });

  handle("project-fs:resetProxySettings", async (): Promise<
    | { ok: true; config: AppProxyConfig; restored: boolean }
    | { ok: false; error: string }
  > => {
    try {
      // 실행 중인 요청 연결과 DummyBridge가 시작한 프로젝트 서버부터 안전하게 중지한다.
      await mergeAppProxyConfigDisk({
        proxyServer: { enabled: false },
        interceptGateway: { enabled: false, autoStartUpstream: false },
      });
      const { applyMockProxyFromConfig } = await import("./mock-proxy-server");
      await applyMockProxyFromConfig();

      // 포트 전환 전에 실행 중이던 프로젝트 서버가 있으면 원래 포트로 복구한다.
      const { restoreActiveProxyTakeover } = await import("./proxy-port-takeover");
      const restoreResult = await restoreActiveProxyTakeover();
      if (!restoreResult.ok) return { ok: false as const, error: `restore-failed: ${restoreResult.error}` };

      // 프로젝트·응답 관련 설정은 보존하고 연결 설정만 최초값으로 되돌린다.
      const config = await mergeAppProxyConfigDisk({
        proxyServer: {
          enabled: false,
          port: DEFAULT_PROXY_SERVER_PORT,
          fallbackResponseDirectory: null,
          upstreamAutoStart: false,
          upstreamServerWorkdir: null,
          upstreamServerPort: DEFAULT_UPSTREAM_SERVER_PORT,
          upstreamServerCommand: null,
          upstreamNodePath: null,
          legacyUpstreamAutoStart: false,
          legacyUpstreamServerWorkdir: null,
          legacyUpstreamServerPort: DEFAULT_UPSTREAM_SERVER_PORT,
        },
        interceptGateway: defaultInterceptGateway(),
      });
      return { ok: true as const, config, restored: restoreResult.restored };
    } catch (error) {
      return { ok: false as const, error: error instanceof Error ? error.message : "reset-failed" };
    }
  });

  handle("project-fs:resetAllUserData", async (): Promise<
    | { ok: true; restored: boolean }
    | { ok: false; error: string }
  > => {
    try {
      // 데이터 삭제 전에 요청 연결 프로세스를 중지하고 기존 프로젝트 서버부터 복구한다.
      await mergeAppProxyConfigDisk({
        proxyServer: { enabled: false },
        interceptGateway: { enabled: false, autoStartUpstream: false },
      });
      const { applyMockProxyFromConfig } = await import("./mock-proxy-server");
      await applyMockProxyFromConfig();
      const { restoreActiveProxyTakeover } = await import("./proxy-port-takeover");
      const restored = await restoreActiveProxyTakeover();
      if (!restored.ok) return { ok: false as const, error: `restore-failed: ${restored.error}` };

      const { clearRecentProxyRequests } = await import("./intercept-gateway");
      await clearRecentProxyRequests();

      for (const session of pendingImportSessions.values()) {
        await fs.rm(session.plan.snapshotRoot, { recursive: true, force: true }).catch(() => {});
      }
      pendingImportSessions.clear();

      await browserFolderMigration?.catch(() => undefined);
      await finishLegacyMigrationAfterReset(app.getPath("userData"));
      const projectsRoot = getProjectsRoot();
      await fs.rm(projectsRoot, { recursive: true, force: true });
      responseFiles.clear();
      historyNameCache = undefined;
      await fs.mkdir(projectsRoot, { recursive: true });
      await Promise.all([
        fs.rm(getAppProxyConfigPath(), { force: true }),
        fs.rm(join(app.getPath("userData"), "recent-proxy-requests.json"), { force: true }),
        fs.rm(join(app.getPath("userData"), "import-interface-source.json"), { force: true }),
        fs.rm(getImportSourceRegistryPath(), { force: true }),
      ]);
      await updateAppProxyConfigDisk(defaultAppProxyConfig);
      return { ok: true as const, restored: restored.restored };
    } catch (error) {
      return { ok: false as const, error: error instanceof Error ? error.message : "reset-all-failed" };
    }
  });

  handle(
    "project-fs:setLinkedClients",
    async (_e, payload: unknown): Promise<{ ok: true } | { ok: false; error: string }> => {
      const p = payload != null && typeof payload === "object" ? (payload as { folderName?: unknown; linkedClients?: unknown }) : {};
      const fname = typeof p.folderName === "string" ? p.folderName.trim() : "";
      if (!fname || !isSafeProjectFolderName(fname)) return { ok: false as const, error: "invalid-folder" };
      const root = getProjectsRoot();
      const projectRoot = join(root, fname);
      const manifest = await readManifest(projectRoot);
      if (!manifest) return { ok: false as const, error: "not-found" };
      const linkedClients = coerceLinkedClients(p.linkedClients) ?? [];
      const now = new Date().toISOString();
      const next: ProjectManifest = {
        ...manifest,
        linkedClients: linkedClients.length ? linkedClients : undefined,
        updatedAt: now,
      };
      await fs.writeFile(join(projectRoot, "project.json"), JSON.stringify(next, null, 2), "utf-8");
      return { ok: true as const };
    },
  );

  handle("project-fs:list", async (): Promise<ProjectManifest[]> => {
    await ensureProjectsRoot();
    const root = getProjectsRoot();
    const entries = await fs.readdir(root, { withFileTypes: true });
    const projects: ProjectManifest[] = [];

    for (const ent of entries) {
      if (!ent.isDirectory()) continue;
      const folderName = ent.name;
      const manifest = await readManifest(join(root, folderName));
      if (!manifest) continue;
      projects.push({ ...manifest, folderName });
    }

    rememberImportCollections(projects);
    projects.sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime());
    return projects;
  });

  handle("project-fs:create", async (_e, payload: unknown) => {
    const p = payload != null && typeof payload === "object" ? (payload as { name?: unknown; description?: unknown; isFavorite?: unknown }) : {};
    await ensureProjectsRoot();
    const root = getProjectsRoot();
    const name = String(p.name ?? "").trim();
    if (!name) return { ok: false as const, error: "empty-name" };

    if (await hasProjectWithDisplayName(root, name)) {
      return { ok: false as const, error: "duplicate-name" };
    }

    const folderName = await uniqueFolderName(root, slugify(name));
    const projectRoot = join(root, folderName);
    await fs.mkdir(join(projectRoot, "apis"), { recursive: true });

    const now = new Date().toISOString();
    const manifest: ProjectManifest = {
      version: PROJECT_MANIFEST_VERSION,
      id: randomUUID(),
      name,
      description: String(p.description ?? "").trim(),
      createdAt: now,
      updatedAt: now,
      isFavorite: Boolean(p.isFavorite),
      folderName,
    };

    await fs.writeFile(join(projectRoot, "project.json"), JSON.stringify(manifest, null, 2), "utf-8");
    await fs.writeFile(join(projectRoot, "apis", "index.json"), JSON.stringify([], null, 2), "utf-8");

    mockDataRevision += 1;
    return { ok: true as const, project: manifest };
  });

  handle("project-fs:updateFavorite", async (_e, payload: { folderName: string; isFavorite: boolean }) => {
    const root = getProjectsRoot();
    if (!isSafeProjectFolderName(payload?.folderName)) return { ok: false as const, error: "invalid-folder" };
    const projectRoot = join(root, payload.folderName);
    const cur = await readManifest(projectRoot);
    if (!cur) return { ok: false as const, error: "not-found" };

    const next: ProjectManifest = {
      ...cur,
      isFavorite: payload.isFavorite,
      folderName: payload.folderName,
    };
    await fs.writeFile(join(projectRoot, "project.json"), JSON.stringify(next, null, 2), "utf-8");
    return { ok: true as const };
  });

  handle("project-fs:export", async (_e, folderName: string) => {
    const root = getProjectsRoot();
    if (!isSafeProjectFolderName(folderName)) return { ok: false as const, error: "invalid-folder" };
    const src = join(root, folderName);
    const cur = await readManifest(src);
    if (!cur) return { ok: false as const, error: "not-found" };

    const { canceled, filePaths } = await dialog.showOpenDialog({
      title: "보낼 위치(상위 폴더) 선택",
      properties: ["openDirectory", "createDirectory"],
    });
    if (canceled || !filePaths[0]) return { ok: false as const, error: "cancelled" };

    const dest = join(filePaths[0], folderName);
    try {
      await fs.access(dest);
      return { ok: false as const, error: "destination-exists" };
    } catch {
      /* unique */
    }

    await copyImportTree(src, dest);
    return { ok: true as const, path: dest };
  });

  const importPickedSource = async (
    picked: string,
    interfaceSearchRoots: string[] = [],
    projectDisplayNameOverride?: string,
    advance?: () => void,
    previous: ProjectManifest[] = [],
  ): Promise<
    | { ok: true; project: ProjectManifest; projects?: ProjectManifest[]; summary?: ImportSummary }
    | { ok: false; error: string; validationIssues?: string[]; fileResults?: ImportFileResult[] }
  > => {
    await ensureProjectsRoot();
    let srcDir = picked;
    let cleanupTmp: string | null = null;

    try {
      const st = await fs.stat(picked);
      if (st.isDirectory()) {
        const nested = await findProjectDirWithManifest(picked);
        srcDir = nested ?? picked;
      } else if (st.isFile()) {
        const fn = basename(picked);
        if (fn.toLowerCase() === "project.json") {
          srcDir = dirname(picked);
        } else if (picked.toLowerCase().endsWith(".json")) {
          const rawFile = await fs.readFile(picked, "utf-8");
          let parsed: unknown;
          try {
            parsed = JSON.parse(rawFile);
          } catch {
            return { ok: false as const, error: "invalid-manifest" };
          }
          const shell = manifestFromJsonFilePayload(parsed);
          if (!shell) return { ok: false as const, error: "invalid-manifest" };
          const tmpRoot = join(tmpdir(), `df-import-${randomUUID()}`);
          cleanupTmp = tmpRoot;
          await fs.mkdir(join(tmpRoot, "apis"), { recursive: true });
          await fs.writeFile(join(tmpRoot, "project.json"), JSON.stringify(shell, null, 2), "utf-8");
          await fs.writeFile(join(tmpRoot, "apis", "index.json"), "[]", "utf-8");
          await fs.writeFile(
            join(tmpRoot, "apis", "responses-store.json"),
            JSON.stringify({ version: 1, byApiName: {} }, null, 2),
            "utf-8",
          );
          srcDir = tmpRoot;
        } else {
          return { ok: false as const, error: "invalid-manifest" };
        }
      }
    } catch {
      return { ok: false as const, error: "invalid-manifest" };
    }

    const incoming = await readProjectManifestFile(srcDir).catch(() => null);
    if (!incoming) {
      try {
        const st = await fs.stat(srcDir);
        if (st.isDirectory()) {
          const split = await importNestedJsonFoldersAsProjects(
            srcDir,
            interfaceSearchRoots,
            projectDisplayNameOverride?.trim() || basename(srcDir).trim() || undefined,
            advance,
            previous,
          );
          if (split) {
            if (cleanupTmp) await fs.rm(cleanupTmp, { recursive: true, force: true }).catch(() => {});
            return split;
          }
          const loose = await importLooseJsonFolderAsProject(srcDir, {
            projectDisplayName: projectDisplayNameOverride?.trim() || basename(srcDir).trim() || undefined,
            interfaceSearchRoots,
            advance,
          });
          if (loose.ok) {
            if (cleanupTmp) await fs.rm(cleanupTmp, { recursive: true, force: true }).catch(() => {});
            return { ok: true as const, project: loose.project, summary: loose.summary };
          }
          if (loose.error === "duplicate-name") {
            if (cleanupTmp) await fs.rm(cleanupTmp, { recursive: true, force: true }).catch(() => {});
            return { ok: false as const, error: "duplicate-name" };
          }
          if (loose.error === "no-json-files") {
            if (cleanupTmp) await fs.rm(cleanupTmp, { recursive: true, force: true }).catch(() => {});
            return { ok: false as const, error: "no-json-files" };
          }
        }
      } catch {
        if (previous.length) return { ok: false as const, error: "refresh-failed" };
      }
      if (cleanupTmp) await fs.rm(cleanupTmp, { recursive: true, force: true }).catch(() => {});
      return { ok: false as const, error: "invalid-manifest" };
    }

    const root = getProjectsRoot();
    const importedName = await uniqueProjectDisplayName(root, incoming.name);

    const folderName = await uniqueFolderName(root, slugify(incoming.folderName || incoming.name));
    const dest = join(root, folderName);
    await copyImportTree(srcDir, dest);
    // 복사된 작업 공간이 원래 사용자의 파일 연결을 상속하지 않도록 한다.
    const copied = await readApiResponsesStore(dest);
    const copiedRows = Object.values(copied.byApiName).flat();
    if (copiedRows.some((row) => row.folderFile)) {
      for (const row of copiedRows) delete row.folderFile;
      await writeApiResponsesStore(dest, copied.byApiName);
    }

    const now = new Date().toISOString();
    const imported: ProjectManifest = {
      ...incoming,
      apiMetadataSources: undefined,
      linkedClients: undefined,
      id: randomUUID(),
      name: importedName,
      folderName,
      updatedAt: now,
    };
    await fs.writeFile(join(dest, "project.json"), JSON.stringify(imported, null, 2), "utf-8");
    await enrichProjectApisFromNearbyInterfaceFiles(dest);

    if (cleanupTmp) await fs.rm(cleanupTmp, { recursive: true, force: true }).catch(() => {});

    return { ok: true as const, project: imported };
  };

  handle("project-fs:analyzeImport", async (event) => {
    const reportProgress = (percent: number, label: string): void => {
      if (!event.sender.isDestroyed()) event.sender.send("project-fs:importProgress", { percent, label });
    };
    clearExpiredImportSessions();
    reportProgress(3, "가져올 데이터를 선택해 주세요.");
    const picked = await pickImportSourcePath();
    if (!picked) return { ok: false as const, error: "cancelled" };
    reportProgress(4, "선택한 폴더를 확인하고 있습니다.");
    const importSourcePath = await fs.realpath(picked).catch(() => picked);
    const previous = await previousImportFolders(importSourcePath, basename(picked));
    if (!previous) {
      return { ok: false as const, error: "duplicate-source-folder" };
    }
    reportProgress(6, "API 정보와 JSON 파일을 찾고 있습니다.");
    const interfaceSearchRoots = previous.length
      ? [picked, ...new Set(previous.flatMap((folder) => (folder.apiMetadataSources ?? []).map((file) => dirname(file))))]
      : await resolveImportInterfaceSearchRoots(picked);
    reportProgress(8, "가져올 데이터를 안전하게 준비하고 있습니다.");
    const plan = await prepareImportPlan(picked, interfaceSearchRoots, reportProgress);
    if ("error" in plan) return { ok: false as const, error: plan.error, validationIssues: plan.validationIssues };
    if (previous.length && plan.analysis.detectedFormat === "dataforge-project") {
      await fs.rm(plan.snapshotRoot, { recursive: true, force: true }).catch(() => {});
      return { ok: false as const, error: "duplicate-source-folder" };
    }
    const sessionId = randomUUID();
    pendingImportSessions.set(sessionId, { plan, createdAt: Date.now() });
    reportProgress(51, `${plan.analysis.responseCount}개 응답을 확인했습니다.`);
    return { ok: true as const, analysis: { sessionId, ...plan.analysis } satisfies ImportAnalysis };
  });

  const runningImports = new Set<string>();
  const applyImportPlan = async (plan: ImportPlan, report?: ReportImportProgress): Promise<
    | { ok: true; project: ProjectManifest; projects?: ProjectManifest[]; summary: ImportSummary | ImportPlan["analysis"] }
    | { ok: false; error: string; validationIssues?: string[]; fileResults?: ImportFileResult[] }
  > => {
    const key = normalizeImportSourcePathForCompare(plan.importSourcePath ?? plan.sourcePath);
    if (runningImports.has(key)) return { ok: false as const, error: "import-in-progress" };
    runningImports.add(key);
    try {
      const previous = plan.importSourcePath ? await previousImportFolders(plan.importSourcePath, plan.analysis.projectName) : [];
      if (!previous || (previous.length && plan.analysis.detectedFormat === "dataforge-project")) {
        return { ok: false as const, error: "duplicate-source-folder" };
      }
      report?.(52, previous.length ? "기존 응답과 변경 사항을 비교하고 있습니다." : "더미 폴더와 API를 생성하고 있습니다.");
      const { responseCount, skippedFileCount } = plan.analysis;
      const result = await importPickedSource(
        plan.sourcePath,
        plan.interfaceSearchRoots,
        plan.analysis.projectName,
        fileProgress(report, 52, 97, "더미 응답 처리 중", responseCount + skippedFileCount),
        previous,
      );
      if (!result.ok) return result;
      report?.(98, "가져온 폴더를 정리하고 있습니다.");
      if (plan.importSourcePath) await rememberImportedSourceFolder(plan.importSourcePath, result);
      report?.(100, "더미 데이터 가져오기가 완료되었습니다.");
      return { ...result, summary: result.summary ?? plan.analysis };
    } finally {
      runningImports.delete(key);
    }
  };

  handle("project-fs:executeImport", async (event, sessionId: unknown) => {
    const reportProgress = (percent: number, label: string): void => {
      if (!event.sender.isDestroyed()) event.sender.send("project-fs:importProgress", { percent, label });
    };
    clearExpiredImportSessions();
    const id = typeof sessionId === "string" ? sessionId.trim() : "";
    const session = id ? pendingImportSessions.get(id) : undefined;
    if (!session) return { ok: false as const, error: "import-session-not-found" };
    pendingImportSessions.delete(id);
    try {
      return await applyImportPlan(session.plan, reportProgress);
    } finally {
      await fs.rm(session.plan.snapshotRoot, { recursive: true, force: true }).catch(() => {});
    }
  });

  handle("project-fs:cancelImport", async (_e, sessionId: unknown) => {
    const id = typeof sessionId === "string" ? sessionId.trim() : "";
    const session = id ? pendingImportSessions.get(id) : undefined;
    if (id) pendingImportSessions.delete(id);
    if (session) await fs.rm(session.plan.snapshotRoot, { recursive: true, force: true }).catch(() => {});
    return { ok: true as const };
  });

  /** 기존 UI 호환: 분석 확인 단계가 연결되기 전까지 선택 후 즉시 가져오기 */
  handle("project-fs:import", async () => {
    const picked = await pickImportSourcePath();
    if (!picked) return { ok: false as const, error: "cancelled" };
    const roots = await resolveImportInterfaceSearchRoots(picked);
    const plan = await prepareImportPlan(picked, roots);
    if ("error" in plan) return { ok: false as const, ...plan };
    try {
      return await applyImportPlan(plan);
    } finally {
      await fs.rm(plan.snapshotRoot, { recursive: true, force: true });
    }
  });

  let browserFolderMigration: ReturnType<typeof migrateBrowserFoldersOnce> | undefined;
  handle("project-fs:migrateFromLegacy", (_event, legacy: LegacyRow[]) => {
    if (!Array.isArray(legacy)) return { ok: false, error: "invalid-folder-list" };
    browserFolderMigration ??= migrateBrowserFoldersOnce(app.getPath("userData"), (progress) => copyBrowserFolders(legacy, progress)).finally(() => {
      browserFolderMigration = undefined;
    });
    return browserFolderMigration;
  });

  handle("project-fs:getRootPath", async () => getProjectsRoot());

  handle("project-fs:listApis", async (_e, folderName: unknown) => {
    const name = typeof folderName === "string" ? folderName.trim() : "";
    if (!name || !isSafeProjectFolderName(name)) return [];
    const root = getProjectsRoot();
    const projectRoot = join(root, name);
    const cur = await readManifest(projectRoot);
    if (!cur) return [];
    return readApisIndex(projectRoot);
  });

  handle("project-fs:addApi", async (_e, folderName: unknown, payload: unknown) => {
    const fname = typeof folderName === "string" ? folderName.trim() : "";
    if (!fname || !isSafeProjectFolderName(fname)) return { ok: false as const, error: "invalid-folder" };

    const p = payload != null && typeof payload === "object" ? (payload as { method?: unknown; tran?: unknown; path?: unknown; description?: unknown; name?: unknown }) : {};
    const methodRaw = String(p.method ?? "GET")
      .trim()
      .toUpperCase();
    const tranStr = String(p.tran ?? p.path ?? "").trim();
    const description = String(p.description ?? "").trim();
    const apiDisplayName = String(p.name ?? "").trim();

    if (!HTTP_METHODS.has(methodRaw)) return { ok: false as const, error: "invalid-method" };
    if (!apiDisplayName) return { ok: false as const, error: "empty-name" };
    if (!description) return { ok: false as const, error: "empty-description" };
    if (!tranStr) return { ok: false as const, error: "empty-tran" };

    const root = getProjectsRoot();
    const projectRoot = join(root, fname);
    const manifest = await readManifest(projectRoot);
    if (!manifest) return { ok: false as const, error: "not-found" };

    const items = await readApisIndex(projectRoot);
    const normTran = tranStr;
    if (items.some((x) => x.method === methodRaw && x.tran.trim() === normTran)) {
      return { ok: false as const, error: "duplicate-endpoint" };
    }
    if (items.some((x) => x.name.trim() === apiDisplayName)) {
      return { ok: false as const, error: "duplicate-api-name" };
    }

    const now = new Date().toISOString();
    const entry: StoredApiEntry = {
      id: randomUUID(),
      method: methodRaw,
      tran: normTran,
      description,
      name: apiDisplayName,
      createdAt: now,
      updatedAt: now,
    };
    items.push(entry);
    await writeApisIndex(projectRoot, items);

    const nextManifest: ProjectManifest = { ...manifest, updatedAt: now };
    await fs.writeFile(join(projectRoot, "project.json"), JSON.stringify(nextManifest, null, 2), "utf-8");

    return { ok: true as const, api: entry };
  });

  handle("project-fs:updateApi", async (_e, folderName: unknown, apiId: unknown, payload: unknown) => {
    const fname = typeof folderName === "string" ? folderName.trim() : "";
    if (!fname || !isSafeProjectFolderName(fname)) return { ok: false as const, error: "invalid-folder" };

    const id = typeof apiId === "string" ? apiId.trim() : "";
    if (!id) return { ok: false as const, error: "api-not-found" };

    const p = payload != null && typeof payload === "object" ? (payload as { method?: unknown; tran?: unknown; path?: unknown; description?: unknown; name?: unknown }) : {};
    const methodRaw = String(p.method ?? "GET")
      .trim()
      .toUpperCase();
    const tranStr = String(p.tran ?? p.path ?? "").trim();
    const description = String(p.description ?? "").trim();
    const apiDisplayName = String(p.name ?? "").trim();

    if (!HTTP_METHODS.has(methodRaw)) return { ok: false as const, error: "invalid-method" };
    if (!apiDisplayName) return { ok: false as const, error: "empty-name" };
    if (!description) return { ok: false as const, error: "empty-description" };
    if (!tranStr) return { ok: false as const, error: "empty-tran" };

    const root = getProjectsRoot();
    const projectRoot = join(root, fname);
    const manifest = await readManifest(projectRoot);
    if (!manifest) return { ok: false as const, error: "not-found" };

    const items = await readApisIndex(projectRoot);
    const idx = items.findIndex((x) => x.id === id);
    if (idx < 0) return { ok: false as const, error: "api-not-found" };

    const normTran = tranStr;
    if (items.some((x, i) => i !== idx && x.method === methodRaw && x.tran.trim() === normTran)) {
      return { ok: false as const, error: "duplicate-endpoint" };
    }
    if (items.some((x, i) => i !== idx && x.name.trim() === apiDisplayName)) {
      return { ok: false as const, error: "duplicate-api-name" };
    }

    const now = new Date().toISOString();
    const prev = items[idx];
    const entry: StoredApiEntry = {
      ...prev,
      method: methodRaw,
      tran: normTran,
      description,
      name: apiDisplayName,
      updatedAt: now,
    };
    items[idx] = entry;
    await writeApisIndex(projectRoot, items);

    const oldName = prev.name.trim();
    const newName = apiDisplayName.trim();
    if (oldName !== newName) {
      const store = await readApiResponsesStore(projectRoot);
      const nest = { ...store.byApiName };
      if (Object.prototype.hasOwnProperty.call(nest, oldName)) {
        const moved = nest[oldName];
        if (moved != null && moved.length > 0) {
          nest[newName] = [...moved, ...(nest[newName] ?? [])];
        }
        delete nest[oldName];
        await writeApiResponsesStore(projectRoot, nest);
      }
    }

    const nextManifest: ProjectManifest = { ...manifest, updatedAt: now };
    await fs.writeFile(join(projectRoot, "project.json"), JSON.stringify(nextManifest, null, 2), "utf-8");

    return { ok: true as const, api: entry };
  });

  handle(
    "project-fs:syncApisFromMetadataFile",
    async (
      _e,
      folderName: unknown,
      metadataPath: unknown,
    ): Promise<
      | { ok: true; updated: number; skipped: string[] }
      | { ok: false; error: string }
    > => {
      const fname = typeof folderName === "string" ? folderName.trim() : "";
      if (!fname || !isSafeProjectFolderName(fname)) return { ok: false as const, error: "invalid-folder" };

      const sourcePaths = (Array.isArray(metadataPath) ? metadataPath : [metadataPath])
        .filter((value): value is string => typeof value === "string")
        .map((value) => value.trim())
        .filter(Boolean);
      if (sourcePaths.length === 0) return { ok: false as const, error: "empty-path" };

      const root = getProjectsRoot();
      const projectRoot = join(root, fname);
      const manifest = await readManifest(projectRoot);
      if (!manifest) return { ok: false as const, error: "not-found" };

      const sourceTexts: string[] = [];
      for (const path of sourcePaths) {
        try {
          sourceTexts.push(await fs.readFile(path, "utf-8"));
        } catch {
          return { ok: false as const, error: `read-failed: ${path}` };
        }
      }
      const text = sourceTexts.join("\n");

      historyNameCache = undefined;
      const metadataLookup = buildTransactionMetadataLookup(parseApiMetadataEntries(text));
      const items = await readApisIndex(projectRoot);
      const store = await readApiResponsesStore(projectRoot);
      const nest = { ...store.byApiName };
      const now = new Date().toISOString();
      let updated = 0;
      const skipped: string[] = [];
      const renamed = new Map<string, string>();

      for (let i = 0; i < items.length; i++) {
        const row = items[i]!;
        const metadata = findMetadataForApi(metadataLookup, row);
        if (!metadata) continue;
        const t = row.tran.trim() || row.name.trim();

        const newName = metadata.key.trim();
        const newDesc = metadata.desc.trim() || row.description.trim();
        const oldName = row.name.trim();

        if (row.name.trim() === newName && row.description.trim() === newDesc) continue;

        if (items.some((x, j) => j !== i && x.name.trim() === newName)) {
          skipped.push(`${t}: duplicate target name "${newName}"`);
          continue;
        }

        if (oldName !== newName && Object.prototype.hasOwnProperty.call(nest, oldName)) {
          const moved = nest[oldName];
          if (moved != null && moved.length > 0) {
            nest[newName] = labelSingleDefaultResponse([...moved, ...(nest[newName] ?? [])], newDesc);
          }
          delete nest[oldName];
          renamed.set(oldName, newName);
        } else if (Object.prototype.hasOwnProperty.call(nest, newName)) {
          nest[newName] = labelSingleDefaultResponse(nest[newName] ?? [], newDesc);
        }

        items[i] = {
          ...row,
          name: newName,
          description: newDesc,
          updatedAt: now,
        };
        updated += 1;
      }

      if (updated > 0) {
        await writeApisIndex(projectRoot, items);
        await writeApiResponsesStore(projectRoot, nest);
        const nextManifest: ProjectManifest = { ...manifest, updatedAt: now };
        await fs.writeFile(join(projectRoot, "project.json"), JSON.stringify(nextManifest, null, 2), "utf-8");
        if (renamed.size > 0) {
          await updateAppProxyConfigDisk((config) => {
            const active = { ...config.mockActiveApiResponses };
            for (const [oldName, newName] of renamed) {
              if (active[oldName] && !active[newName]) active[newName] = active[oldName];
              delete active[oldName];
            }
            return { ...config, mockActiveApiResponses: active };
          });
        }
      }

      return { ok: true as const, updated, skipped };
    },
  );

  handle("project-fs:deleteApi", async (_e, folderName: unknown, apiId: unknown) => {
    const fname = typeof folderName === "string" ? folderName.trim() : "";
    if (!fname || !isSafeProjectFolderName(fname)) return { ok: false as const, error: "invalid-folder" };

    const id = typeof apiId === "string" ? apiId.trim() : "";
    if (!id) return { ok: false as const, error: "api-not-found" };

    const root = getProjectsRoot();
    const projectRoot = join(root, fname);
    const manifest = await readManifest(projectRoot);
    if (!manifest) return { ok: false as const, error: "not-found" };

    try {
      const { apis, store } = await readCheckedApiFiles(projectRoot, true);
      const api = apis.find((item) => item.id === id);
      if (!api) return { ok: false as const, error: "api-not-found" };
      const next = apis.filter((item) => item !== api);
      if (next.some((item) => item.id === id || item.name === api.name)) return { ok: false as const, error: "delete-failed" };

      // 인덱스에 없는 키도 요청에서 조회하므로 응답 저장소와 사용 설정을 함께 정리한다.
      const sharedTran = next.some((item) => transactionKey(item.tran) === transactionKey(api.tran));
      delete store.byApiName[api.name];
      if (!sharedTran && !next.some((item) => transactionKey(item.name) === transactionKey(api.tran))) {
        delete store.byApiName[api.tran];
      }
      const nextManifest = { ...manifest, updatedAt: new Date().toISOString() };
      await commitApiImportTransaction(projectRoot, next, store.byApiName, nextManifest, async () => {
        await updateAppProxyConfigDisk((config) => {
          forgetMockApi(config, manifest.id, fname, id, sharedTran ? undefined : api.tran);
          return config;
        });
      });
      return { ok: true as const };
    } catch {
      return { ok: false as const, error: "delete-failed" };
    }
  });

  handle("project-fs:getResponsesStore", async (_e, folderName: unknown) => {
    const fname = typeof folderName === "string" ? folderName.trim() : "";
    if (!fname || !isSafeProjectFolderName(fname)) {
      return { version: API_RESPONSES_STORE_VERSION, byApiName: {} };
    }
    const root = getProjectsRoot();
    const projectRoot = join(root, fname);
    const manifest = await readManifest(projectRoot);
    if (!manifest) return { version: API_RESPONSES_STORE_VERSION, byApiName: {} };
    const store = await readResponsesStoreFromDisk(await describeResponseStore(projectRoot));
    const needsLegacyLookup = Object.values(store.byApiName).some((rows) => rows.some((row) => row.folderFile === undefined));
    const source = await findFolderSource(manifest);
    if (needsLegacyLookup && source?.legacy) restoreLegacyFolderFiles(manifest, store);
    return { ...store, hasFolderSource: Boolean(source) };
  });

  handle("project-fs:upsertApiResponse", async (_e, folderName: unknown, apiName: unknown, payload: unknown, target: unknown) => {
    const fname = typeof folderName === "string" ? folderName.trim() : "";
    if (!fname || !isSafeProjectFolderName(fname)) return { ok: false as const, error: "invalid-folder" };

    const api = typeof apiName === "string" ? apiName.trim() : "";
    if (!api) return { ok: false as const, error: "empty-api-name" };

    const pl = payload != null && typeof payload === "object" ? (payload as Record<string, unknown>) : {};
    const label = String(pl.label ?? "").trim() || api;
    const description = String(pl.description ?? "").trim();
    const editorRaw = String(pl.editorType ?? "default").toLowerCase();
    const editorType: "default" | "test" | "error" = editorRaw === "test" ? "test" : editorRaw === "error" ? "error" : "default";
    const configuration = String(pl.configuration ?? "");
    const queryParams = coerceResponseQueryParams(pl.queryParams);
    const existingValue = pl.value != null && String(pl.value).trim() ? String(pl.value).trim() : null;
    const expectedUpdatedAt = typeof pl.expectedUpdatedAt === "string" ? pl.expectedUpdatedAt.trim() : "";

    const root = getProjectsRoot();
    const projectRoot = join(root, fname);
    const manifest = await readManifest(projectRoot);
    if (!manifest) return { ok: false as const, error: "not-found" };
    const endpoint = await resolveResponseTarget(projectRoot, manifest.id, api, target);
    if (endpoint === null) return { ok: false as const, error: "api-target-changed" };

    const store = await readApiResponsesStore(projectRoot);
    const source = endpoint && (existingValue || editorType === "default") ? await findFolderSource(manifest) : null;
    if (source?.legacy) restoreLegacyFolderFiles(manifest, store);
    const list = [...(store.byApiName[api] ?? [])];
    const index = list.findIndex((row) => row.value === existingValue);
    const previous = list[index];
    if (existingValue && expectedUpdatedAt) {
      if (!previous || previous.updatedAt !== expectedUpdatedAt) return { ok: false as const, error: "response-conflict" };
    }
    const querySignature = responseConditionSignature({ queryParams, folderCondition: previous?.folderCondition });
    const duplicateQueryRow = querySignature ? list.find((row) => row.value !== existingValue && responseConditionSignature(row) === querySignature) : undefined;
    if (duplicateQueryRow) {
      return { ok: false as const, error: `duplicate-query-condition:${duplicateQueryRow.label || "이름 없는 응답"}` };
    }
    const now = new Date().toISOString();
    const outValue = previous?.value ?? `saved-${randomUUID()}`;
    const updated: ApiResponseRowDisk = {
      ...(previous ?? { id: outValue, value: outValue, createdAt: now, folderFile: null }),
      label,
      description,
      editorType,
      configuration,
      queryParams,
      updatedAt: now,
    };
    if (previous) list[index] = updated;
    else list.push(updated);

    store.byApiName[api] = list;
    const nextManifest: ProjectManifest = { ...manifest, updatedAt: now };
    const file = previous?.folderFile;
    const creating = !existingValue && editorType === "default" && endpoint !== undefined;
    const editing = file && editorType === "default" && endpoint && (previous.editorType !== "default" || previous.configuration !== configuration);
    if (!source && (editing || (creating && pl.expectFolderSource === true))) {
      return { ok: false as const, error: "source-unavailable" };
    }
    if (source && (creating || editing)) {
      const commit = async (next: FolderJson, write: () => Promise<void>): Promise<void> => {
        updated.folderFile = next;
        await commitApiImportTransaction(projectRoot, null, store.byApiName, nextManifest, write);
      };
      try {
        if (creating) {
          const directory = manifest.importRoute?.directory ?? "";
          const prefix = directory ? directory + "/" : "";
          const tran = endpoint.tran.trim();
          const paths = Object.values(store.byApiName).flatMap((rows) => rows.flatMap((row) => (row.folderFile ? [row.folderFile.relativePath] : [])));
          // 기본 JSON이 상위에 있으면 그 옆에 쓴다. 트랜 하위의 조건 키 폴더에는 만들지 않는다.
          const nested =
            isTransaction(tran) &&
            list.some((row) => row.folderFile?.relativePath.startsWith(prefix + tran + "/")) &&
            !list.some((row) => row.folderFile?.relativePath === prefix + tran + ".json");
          const dump =
            !nested && /^[a-z][a-z0-9]*\.[a-z][a-z0-9]*$/i.test(tran) && Object.values(store.byApiName).some((rows) => rows.some((row) => row.source?.type === "server-dump"));
          await createFolderJson(source.root, nested ? prefix + tran : directory, tran, configuration, paths, dump, async (next, write) => {
            const fileName = basename(next.relativePath);
            const meta = dump && parseServerDumpFileName(fileName);
            if (meta) updated.source = { type: "server-dump", id: meta.sourceId, fileName };
            else if (fileName !== tran + ".json") updated.folderVariant = true;
            await commit(next, write);
          });
        } else if (file) {
          await saveFolderJson(source.root, file, configuration, (raw) => JSON.stringify(parseImportJson(raw), null, 2), pl.allowJson5Conversion === true, commit);
        }
      } catch (error) {
        return { ok: false as const, error: error instanceof SourceError ? error.code : "save-failed" };
      }
    } else {
      await writeApiResponsesStore(projectRoot, store.byApiName);
      await writeJsonAtomically(join(projectRoot, "project.json"), nextManifest);
    }

    return { ok: true as const, value: outValue };
  });

  handle("project-fs:deleteApiResponse", async (_e, folderName: unknown, apiName: unknown, responseValue: unknown, target: unknown) => {
    const fname = typeof folderName === "string" ? folderName.trim() : "";
    if (!fname || !isSafeProjectFolderName(fname)) return { ok: false as const, error: "invalid-folder" };

    const api = typeof apiName === "string" ? apiName.trim() : "";
    if (!api) return { ok: false as const, error: "empty-api-name" };

    const val = typeof responseValue === "string" ? responseValue.trim() : "";
    if (!val) return { ok: false as const, error: "empty-value" };

    const root = getProjectsRoot();
    const projectRoot = join(root, fname);
    const manifest = await readManifest(projectRoot);
    if (!manifest) return { ok: false as const, error: "not-found" };
    if ((await resolveResponseTarget(projectRoot, manifest.id, api, target)) === null) {
      return { ok: false as const, error: "api-target-changed" };
    }

    const store = await readApiResponsesStore(projectRoot);
    const list = [...(store.byApiName[api] ?? [])];
    const idx = list.findIndex((r) => r.value === val);
    if (idx < 0) return { ok: false as const, error: "response-not-found" };

    list.splice(idx, 1);
    const nextByApi = { ...store.byApiName };
    if (list.length) nextByApi[api] = list;
    else delete nextByApi[api];

    await writeApiResponsesStore(projectRoot, nextByApi);

    const now = new Date().toISOString();
    const nextManifest: ProjectManifest = { ...manifest, updatedAt: now };
    await writeJsonAtomically(join(projectRoot, "project.json"), nextManifest);

    return { ok: true as const };
  });

  handle(
    "project-fs:importApisJsonPick",
    async (
      _e,
      folderName: unknown,
      options?: { sessionId?: unknown; conflictPolicy?: unknown },
    ): Promise<
      | { ok: true; imported: number; updated: number; skipped: number; touchedApiNames: string[]; errors: string[]; fileResults: ImportFileResult[] }
      | { ok: false; error: string; errors?: string[]; sessionId?: string; conflictFiles?: string[] }
    > => {
      const fname = typeof folderName === "string" ? folderName.trim() : "";
      if (!fname || !isSafeProjectFolderName(fname)) return { ok: false as const, error: "invalid-folder" };

      const root = getProjectsRoot();
      const projectRoot = join(root, fname);
      if (!(await readManifest(projectRoot))) return { ok: false as const, error: "not-found" };
      if (activeApiJsonImportRequests.has(projectRoot)) return { ok: false as const, error: "import-in-progress" };
      activeApiJsonImportRequests.add(projectRoot);

      try {
        let filePaths: string[];
        const requestedSessionId = typeof options?.sessionId === "string" ? options.sessionId : "";
        const conflictPolicy = options?.conflictPolicy;
        if (requestedSessionId) {
        const pending = pendingApiJsonImports.get(requestedSessionId);
        pendingApiJsonImports.delete(requestedSessionId);
        if (!pending || pending.folderName !== fname) return { ok: false as const, error: "import-session-expired" };
        if (conflictPolicy !== "overwrite" && conflictPolicy !== "add" && conflictPolicy !== "skip") {
          return { ok: false as const, error: "invalid-conflict-policy" };
        }
        filePaths = pending.filePaths;
        } else {
        const picked = await dialog.showOpenDialog({
          title: "API JSON 가져오기 (파일명이 API 이름이 됩니다)",
          buttonLabel: "가져오기",
          properties: ["openFile", "multiSelections"],
          filters: [
            { name: "JSON", extensions: ["json"] },
            { name: "모든 파일", extensions: ["*"] },
          ],
        });
        if (picked.canceled || !picked.filePaths?.length) return { ok: false as const, error: "cancelled" };
        filePaths = picked.filePaths;
        const conflictFiles = await findChangedApiJsonImports(projectRoot, filePaths);
        if (conflictFiles.length > 0) {
          const expiresBefore = Date.now() - 10 * 60 * 1000;
          for (const [id, session] of pendingApiJsonImports) {
            if (session.createdAt < expiresBefore) pendingApiJsonImports.delete(id);
          }
          const sessionId = randomUUID();
          pendingApiJsonImports.set(sessionId, { folderName: fname, filePaths, createdAt: Date.now() });
          return { ok: false as const, error: "changed-file-conflict", sessionId, conflictFiles };
        }
        }

        let result: Awaited<ReturnType<typeof importApisFromJsonPaths>>;
        try {
          result = await importApisFromJsonPaths(projectRoot, filePaths, (conflictPolicy || "skip") as ApiJsonConflictPolicy);
        } catch {
          return { ok: false as const, error: "import-write-failed" };
        }
        if (result.imported === 0 && result.updated === 0 && result.skipped === 0) {
          return { ok: false as const, error: "no-valid-json", errors: result.errors };
        }
        return { ok: true as const, ...result };
      } finally {
        activeApiJsonImportRequests.delete(projectRoot);
      }
    },
  );

  handle("project-fs:deleteFolders", async (_e, targets: FolderDeleteTarget[]) => {
    if (!Array.isArray(targets) || targets.some((item) => !item || typeof item.id !== "string" || !item.id || !isSafeProjectFolderName(item.folderName))) {
      throw new Error("삭제할 더미 폴더 정보가 올바르지 않습니다.");
    }
    await browserFolderMigration?.catch(() => undefined);
    return deleteProjectFolders(targets);
  });

  handle("project-fs:delete", async (_e, folderName: unknown) => {
    if (!isSafeProjectFolderName(folderName)) return { ok: false, error: "invalid-folder" };
    await browserFolderMigration?.catch(() => undefined);
    const project = await readManifest(join(getProjectsRoot(), folderName));
    if (!project) return { ok: false, error: "not-found" };
    const result = await deleteProjectFolders([{ id: project.id, folderName }]);
    if (result.failures.length) return { ok: false, error: result.failures[0].error };
    return { ok: true, settingsWarning: result.settingsWarning };
  });
}
