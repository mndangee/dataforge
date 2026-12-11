import type { ApiEndpoint, Project } from "@/types";

export interface ApiIdentity {
  projectId: string;
  apiId: string;
}

export interface ProjectApi {
  project: Project;
  endpoint: ApiEndpoint;
}

export function isApiIdentity(value: unknown): value is ApiIdentity {
  if (!value || typeof value !== "object") return false;
  return (
    "projectId" in value &&
    typeof value.projectId === "string" &&
    Boolean(value.projectId.trim()) &&
    "apiId" in value &&
    typeof value.apiId === "string" &&
    Boolean(value.apiId.trim())
  );
}

// 구버전 API도 인덱스를 다시 읽거나 앱을 재시작했을 때 같은 ID로 열 수 있다.
export function legacyApiId(method: string, tran: string, name: string): string {
  return `legacy:${JSON.stringify([method, tran, name])}`;
}
