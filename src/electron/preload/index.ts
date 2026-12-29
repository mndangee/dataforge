import type { FolderDeleteTarget } from "../../types/folder-deletion";
import type { MockSelectionChange } from "../../libs/projects/mock-selection";
import type { ApiIdentity } from "../../libs/projects/api-identity";
import { contextBridge, ipcRenderer } from "electron";

import type { LinkedClientEntry } from "../../types";

const projects = {
  list: () => ipcRenderer.invoke("project-fs:list"),
  create: (payload: { name: string; description: string; isFavorite: boolean }) => ipcRenderer.invoke("project-fs:create", payload),
  updateFavorite: (payload: { folderName: string; isFavorite: boolean }) => ipcRenderer.invoke("project-fs:updateFavorite", payload),
  import: () => ipcRenderer.invoke("project-fs:import"),
  analyzeImport: () => ipcRenderer.invoke("project-fs:analyzeImport"),
  executeImport: (sessionId: string) => ipcRenderer.invoke("project-fs:executeImport", sessionId),
  cancelImport: (sessionId: string) => ipcRenderer.invoke("project-fs:cancelImport", sessionId),
  onImportProgress: (listener: (progress: { percent: number; label: string }) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, progress: { percent: number; label: string }): void => listener(progress);
    ipcRenderer.on("project-fs:importProgress", handler);
    return () => ipcRenderer.removeListener("project-fs:importProgress", handler);
  },
  migrateFromLegacy: (legacy: unknown[]) => ipcRenderer.invoke("project-fs:migrateFromLegacy", legacy),
  getRootPath: () => ipcRenderer.invoke("project-fs:getRootPath"),
  deleteFolder: (folderName: string) => ipcRenderer.invoke("project-fs:delete", folderName),
  deleteFolders: (targets: FolderDeleteTarget[]) => ipcRenderer.invoke("project-fs:deleteFolders", targets),
  listApis: (folderName: string) => ipcRenderer.invoke("project-fs:listApis", folderName),
  addApi: (folderName: string, payload: { method: string; tran: string; description: string; name: string }) => ipcRenderer.invoke("project-fs:addApi", folderName, payload),
  updateApi: (folderName: string, apiId: string, payload: { method: string; tran: string; description: string; name: string }) =>
    ipcRenderer.invoke("project-fs:updateApi", folderName, apiId, payload),
  syncApisFromMetadataFile: (folderName: string, metadataAbsolutePath: string | string[]) =>
    ipcRenderer.invoke("project-fs:syncApisFromMetadataFile", folderName, metadataAbsolutePath),
  pickInterfaceDefinition: (payload: { folderName: string; forcePick?: boolean }) => ipcRenderer.invoke("project-fs:pickInterfaceDefinition", payload),
  clearApiMetadataSources: (folderName: string) => ipcRenderer.invoke("project-fs:clearApiMetadataSources", folderName),
  deleteApi: (folderName: string, apiId: string) => ipcRenderer.invoke("project-fs:deleteApi", folderName, apiId),
  getResponsesStore: (folderName: string) => ipcRenderer.invoke("project-fs:getResponsesStore", folderName),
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
  ) => ipcRenderer.invoke("project-fs:upsertApiResponse", folderName, apiName, payload, target),
  deleteApiResponse: (folderName: string, apiName: string, responseValue: string, target?: ApiIdentity) => ipcRenderer.invoke("project-fs:deleteApiResponse", folderName, apiName, responseValue, target),
  getAppProxyConfig: () => ipcRenderer.invoke("project-fs:getAppProxyConfig"),
  pickServerDirectory: () => ipcRenderer.invoke("project-fs:pickServerDirectory"),
  detectServerCommand: (workdir: string) => ipcRenderer.invoke("project-fs:detectServerCommand", workdir),
  prepareProxyTakeover: (payload: { clientPort: number; upstreamPort: number; workdir: string; command: string; token?: string }) => ipcRenderer.invoke("project-fs:prepareProxyTakeover", payload),
  restoreProxyTakeover: (payload: { clientPort: number; workdir: string; command: string }) => ipcRenderer.invoke("project-fs:restoreProxyTakeover", payload),
  restoreActiveProxyTakeover: () => ipcRenderer.invoke("project-fs:restoreActiveProxyTakeover"),
  getStartupRecoveryNotice: () => ipcRenderer.invoke("proxy:get-startup-recovery-notice"),
  setAppProxyConfig: (partial: {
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
  }) => ipcRenderer.invoke("project-fs:setAppProxyConfig", partial),
  resetProxySettings: () => ipcRenderer.invoke("project-fs:resetProxySettings"),
  resetAllUserData: () => ipcRenderer.invoke("project-fs:resetAllUserData"),
  setLinkedClients: (payload: { folderName: string; linkedClients: LinkedClientEntry[] }) =>
    ipcRenderer.invoke("project-fs:setLinkedClients", payload),
  getMockProxyStatus: () => ipcRenderer.invoke("mock-proxy:status"),
  getProxyDiagnostics: () => ipcRenderer.invoke("mock-proxy:diagnostics"),
  getHistoryApiNames: () => ipcRenderer.invoke("project-fs:historyApiNames"),
  getRecentProxyRequests: () => ipcRenderer.invoke("mock-proxy:recentRequests"),
  getRequestHistoryUpdates: (latestId: string) => ipcRenderer.invoke("mock-proxy:historyUpdates", latestId),
  onRequestHistoryChanged: (listener: () => void) => {
    const handler = (): void => listener();
    ipcRenderer.on("mock-proxy:history-changed", handler);
    return () => { ipcRenderer.removeListener("mock-proxy:history-changed", handler); };
  },
  clearRecentProxyRequests: () => ipcRenderer.invoke("mock-proxy:clearRecentRequests"),
};

const api = { projects };

try {
  contextBridge.exposeInMainWorld("api", api);
} catch (error) {
  console.error("[preload] expose api (projects) failed", error);
}
