import type { FolderDeleteResult, FolderDeleteTarget } from "../../types/folder-deletion";
import type { MockSelectionChange } from "../../libs/projects/mock-selection";
import type { ProxyRequestRecord, RequestHistoryUpdates } from "../../types/proxy-request";
import type { ApiIdentity } from "../../libs/projects/api-identity";
import type { AppProxyConfig, LinkedClientEntry } from "@/types";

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
}

export interface StoredApiEntry {
  id: string;
  method: string;
  tran: string;
  description: string;
  name: string;
  createdAt: string;
  updatedAt: string;
}

export interface ProjectFsApi {
  list: () => Promise<ProjectManifest[]>;
  create: (payload: { name: string; description: string; isFavorite: boolean }) => Promise<{ ok: true; project: ProjectManifest } | { ok: false; error: string }>;
  updateFavorite: (payload: { folderName: string; isFavorite: boolean }) => Promise<{ ok: true } | { ok: false; error: string }>;
  import: () => Promise<
    | {
        ok: true;
        project: ProjectManifest;
        projects?: ProjectManifest[];
        summary?: { refresh?: { added: number; updated: number; unchanged: number }; detectedFormat: "server-dump" | "grouped-json" | "plain-json"; projectCount?: number; projectNames?: string[]; apiCount: number; responseCount: number; skippedFileCount: number; defaultCount?: number; testCount?: number; errorCount?: number; metadataMappedApiCount?: number; metadataUnmappedApiCount?: number; metadataUnmappedTrans?: string[]; validationIssues?: string[]; fileResults?: Array<{ change?: "updated" | "unchanged"; fileName: string; status: "imported" | "skipped" | "failed"; reason?: string }> };
      }
    | { ok: false; error: string }
  >;
  analyzeImport: () => Promise<
    | {
        ok: true;
        analysis: {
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
          fileResults?: Array<{ change?: "updated" | "unchanged"; fileName: string; status: "imported" | "skipped" | "failed"; reason?: string }>;
        };
      }
    | { ok: false; error: string; validationIssues?: string[] }
  >;
  executeImport: (sessionId: string) => ReturnType<ProjectFsApi["import"]>;
  cancelImport: (sessionId: string) => Promise<{ ok: true } | { ok: false; error: string }>;
  onImportProgress: (listener: (progress: { percent: number; label: string }) => void) => () => void;
  migrateFromLegacy: (legacy: unknown[]) => Promise<{ ok: true; count: number } | { ok: false; error: string }>;
  getRootPath: () => Promise<string>;
  deleteFolder: (folderName: string) => Promise<{ ok: true; settingsWarning: boolean } | { ok: false; error: string }>;
  deleteFolders: (targets: FolderDeleteTarget[]) => Promise<FolderDeleteResult>;
  listApis: (folderName: string) => Promise<StoredApiEntry[]>;
  addApi: (
    folderName: string,
    payload: { method: string; tran: string; description: string; name: string },
  ) => Promise<{ ok: true; api: StoredApiEntry } | { ok: false; error: string }>;
  updateApi: (
    folderName: string,
    apiId: string,
    payload: { method: string; tran: string; description: string; name: string },
  ) => Promise<{ ok: true; api: StoredApiEntry } | { ok: false; error: string }>;
  syncApisFromMetadataFile: (
    folderName: string,
    metadataAbsolutePath: string | string[],
  ) => Promise<{ ok: true; updated: number; skipped: string[] } | { ok: false; error: string }>;
  pickInterfaceDefinition: (payload: { folderName: string; forcePick?: boolean }) => Promise<{ ok: true; paths: string[]; remembered: boolean } | { ok: false; error: string }>;
  clearApiMetadataSources: (folderName: string) => Promise<
    { ok: true; cleared: boolean } | { ok: false; error: string }
  >;
  deleteApi: (folderName: string, apiId: string) => Promise<{ ok: true } | { ok: false; error: string }>;
  getResponsesStore: (folderName: string) => Promise<{ version: number; byApiName: Record<string, unknown[]>; hasFolderSource?: boolean }>;
  upsertApiResponse: (
    folderName: string,
    apiName: string,
    payload: {
      value: string | null;
      label: string;
      description: string;
      editorType: string;
      configuration: string;
      queryParams?: Record<string, string>;
      expectedUpdatedAt?: string;
      allowJson5Conversion?: boolean;
      expectFolderSource?: boolean;
    },
    target?: ApiIdentity,
  ) => Promise<{ ok: true; value: string } | { ok: false; error: string }>;
  deleteApiResponse: (folderName: string, apiName: string, responseValue: string, target?: ApiIdentity) => Promise<{ ok: true } | { ok: false; error: string }>;
  getAppProxyConfig: () => Promise<AppProxyConfig>;
  pickServerDirectory: () => Promise<{ ok: true; path: string } | { ok: false; error: string }>;
  detectServerCommand: (workdir: string) => Promise<
    { ok: true; command: string; script: string; packageManager: string } | { ok: false; error: string }
  >;
  prepareProxyTakeover: (payload: { clientPort: number; upstreamPort: number; workdir: string; command: string; token?: string }) => Promise<
    { ok: true; stopped: number[] } | { ok: false; error: string; port?: number; detail?: string; token?: string }
  >;
  restoreProxyTakeover: (payload: { clientPort: number; workdir: string; command: string }) => Promise<
    { ok: true } | { ok: false; error: string }
  >;
  restoreActiveProxyTakeover: () => Promise<{ ok: true; restored: boolean } | { ok: false; error: string }>;
  getStartupRecoveryNotice: () => Promise<{ type: "success" | "error"; message: string } | null>;
  setAppProxyConfig: (
    partial: {
      proxyServer?: {
        port?: number;
        enabled?: boolean;
        servingFolderName?: string | null;
        fallbackResponseDirectory?: string | null;
        upstreamAutoStart?: boolean;
        upstreamServerWorkdir?: string | null;
        upstreamServerPort?: number;
        upstreamServerCommand?: string | null;
        upstreamNodePath?: string | null;
        legacyUpstreamAutoStart?: boolean;
        legacyUpstreamServerWorkdir?: string | null;
        legacyUpstreamServerPort?: number;
      };
      interceptGateway?: {
        enabled?: boolean;
        clientPort?: number;
        upstreamPort?: number;
        autoStartUpstream?: boolean;
        upstreamWorkdir?: string | null;
      };
      mockTranAliases?: Record<string, string> | null;
      mockProfile?: "legacy-tran-envelope" | "generic-json";
      mockTranFolderSelections?: Record<string, string> | null;
      mockSelection?: MockSelectionChange;
    },
  ) => Promise<{ ok: true; config: AppProxyConfig } | { ok: false; error: string }>;
  resetProxySettings: () => Promise<
    { ok: true; config: AppProxyConfig; restored: boolean } | { ok: false; error: string }
  >;
  resetAllUserData: () => Promise<
    { ok: true; restored: boolean } | { ok: false; error: string }
  >;
  setLinkedClients: (payload: { folderName: string; linkedClients: LinkedClientEntry[] }) => Promise<{ ok: true } | { ok: false; error: string }>;
  getMockProxyStatus: () => Promise<{
    listening: boolean;
    port: number | null;
    lastError?: string;
    interceptGateway?: { listening: boolean; port: number | null; lastError?: string };
    upstreamSpawn?: { running: boolean; lastError?: string };
    fallbackSpawn?: { running: boolean; lastError?: string };
  }>;
  getProxyDiagnostics: () => Promise<{
    overall: "healthy" | "checking" | "error" | "inactive";
    summary: string;
    steps: Record<string, {
      state: "healthy" | "checking" | "error" | "inactive";
      title: string;
      detail: string;
      port?: number;
      solution?: string;
    }>;
  }>;
  getHistoryApiNames: () => Promise<[string, string][]>;
  getRecentProxyRequests: () => Promise<ProxyRequestRecord[]>;
  getRequestHistoryUpdates: (latestId: string) => Promise<RequestHistoryUpdates>;
  onRequestHistoryChanged: (listener: () => void) => () => void;
  clearRecentProxyRequests: () => Promise<{ ok: true }>;
}

export {};
