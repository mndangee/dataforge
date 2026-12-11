import type { ApiEndpoint, AppProxyConfig } from "../../types";
import type { ProjectApi } from "./api-identity";

export type MockSelectionChange =
  | { kind: "folder"; tran: string; folderName: string }
  | { kind: "response" | "clear"; tran: string; folderName: string; projectId: string; apiId: string; apiName: string; responseValue: string };

export function transactionKey(value: string): string {
  return value.trim().replace(/\.do$/i, "").replace(/\s+/g, " ").toUpperCase();
}

export function folderForTran(selections: AppProxyConfig["mockTranFolderSelections"], tran: string): string | undefined {
  if (!selections) return undefined;
  if (Object.hasOwn(selections, tran)) return selections[tran];
  const key = transactionKey(tran);
  return Object.entries(selections).find(([candidate]) => transactionKey(candidate) === key)?.[1];
}

export function coerceResponseValues(raw: unknown): NonNullable<AppProxyConfig["mockResponseValuesByApi"]> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  return Object.fromEntries(
    Object.entries(raw).flatMap(([projectId, rows]) => {
      if (!rows || typeof rows !== "object" || Array.isArray(rows)) return [];
      const values = Object.entries(rows).filter((pair): pair is [string, string | null] => pair[1] === null || (typeof pair[1] === "string" && Boolean(pair[1].trim())));
      return values.length ? [[projectId, Object.fromEntries(values)]] : [];
    }),
  );
}

export function configuredResponseValue(config: AppProxyConfig, projectId: string, endpoint: Pick<ApiEndpoint, "id" | "name" | "tran">): string | null | undefined {
  const scoped = config.mockResponseValuesByApi?.[projectId];
  if (scoped && Object.hasOwn(scoped, endpoint.id)) return scoped[endpoint.id];
  return config.mockActiveApiResponses?.[endpoint.tran]?.responseValue ?? config.mockActiveApiResponses?.[endpoint.name]?.responseValue;
}

export function activeResponseForDisplay(config: AppProxyConfig | null, { project, endpoint }: ProjectApi): string | undefined {
  if (!config) return undefined;
  const folder = folderForTran(config.mockTranFolderSelections, endpoint.tran || endpoint.name) ?? config.proxyServer.servingFolderName;
  if (folder && folder !== (project.folderName ?? project.id)) return undefined;
  return configuredResponseValue(config, project.id, endpoint) ?? undefined;
}

/** 한 요청의 선택만 현재 설정에 반영한다. 호출자는 완성된 설정을 한 번에 저장한다. */
export function applyMockSelectionChange(config: AppProxyConfig, change: unknown): void {
  if (!change || typeof change !== "object") throw new Error("invalid-mock-selection");
  const row = change as Record<string, unknown>;
  const text = (key: string): string => {
    const value = row[key];
    if (typeof value !== "string" || !value.trim()) throw new Error("invalid-mock-selection");
    return value.trim();
  };
  const kind = row.kind;
  if (kind !== "folder" && kind !== "response" && kind !== "clear") throw new Error("invalid-mock-selection");
  const tran = text("tran");
  const folderName = text("folderName");
  if (kind !== "folder") {
    const projectId = text("projectId");
    const apiId = text("apiId");
    const value = text("responseValue");
    const name = text("apiName");
    if (kind === "clear" && configuredResponseValue(config, projectId, { id: apiId, tran, name }) !== value) return;
    config.mockResponseValuesByApi = {
      ...config.mockResponseValuesByApi,
      [projectId]: { ...config.mockResponseValuesByApi?.[projectId], [apiId]: kind === "clear" ? null : value },
    };
    if (kind === "clear") return;
  }
  const key = transactionKey(tran);
  const others = Object.entries(config.mockTranFolderSelections ?? {}).filter(([candidate]) => transactionKey(candidate) !== key);
  config.mockTranFolderSelections = { ...Object.fromEntries(others), [tran]: folderName };
}

export function forgetMockFolder(config: AppProxyConfig, projectId: string | undefined, folderName: string): void {
  if (projectId && config.mockResponseValuesByApi) delete config.mockResponseValuesByApi[projectId];
  config.mockTranFolderSelections = Object.fromEntries(Object.entries(config.mockTranFolderSelections ?? {}).filter(([, folder]) => folder !== folderName));
  if (config.proxyServer.servingFolderName === folderName) config.proxyServer.servingFolderName = null;
}
