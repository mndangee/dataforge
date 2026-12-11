import type { ApiEndpoint } from "@/types";
import type { ProjectApi } from "./api-identity";
import { getEndpointsForProject, getStoredProjects } from "./store";

function linkParams(projectId: string, endpoint: Pick<ApiEndpoint, "id" | "name">): URLSearchParams {
  return new URLSearchParams({ projectId, apiId: endpoint.id });
}

export function getApiDetailHref(projectId: string, endpoint: Pick<ApiEndpoint, "id" | "name">): string {
  return `/api/${encodeURIComponent(endpoint.name)}?${linkParams(projectId, endpoint)}`;
}

export function getApiEditorHref(projectId: string, endpoint: Pick<ApiEndpoint, "id" | "name">, type: "default" | "test" | "error" = "default", responseValue?: string): string {
  const params = linkParams(projectId, endpoint);
  params.set("state", responseValue ? "edit" : "new");
  params.set("apiName", endpoint.name);
  params.set("type", type);
  if (responseValue) params.set("responseValue", responseValue);
  return `/api/json?${params}`;
}

export function resolveProjectApi(lookup: { projectId?: string | null; apiId?: string | null; apiName?: string | null; tranId?: string | null }): ProjectApi | null {
  const projects = getStoredProjects();
  if (lookup.projectId != null || lookup.apiId != null) {
    const project = projects.find((item) => item.id === lookup.projectId);
    const endpoint = project && getEndpointsForProject(project.id).find((item) => item.id === lookup.apiId);
    return project && endpoint ? { project, endpoint } : null;
  }

  // 이전 링크와 요청 기록에는 ID가 없다. 후보가 두 개면 폴더를 추측하지 않는다.
  const name = lookup.apiName?.trim().toLowerCase();
  const tran = lookup.tranId?.trim().toLowerCase();
  if (!name && !tran) return null;
  let match: ProjectApi | null = null;
  for (const project of projects) {
    for (const endpoint of getEndpointsForProject(project.id)) {
      const apiName = endpoint.name.toLowerCase();
      const tranId = endpoint.tran.toLowerCase();
      if (name && name !== apiName && !(tran && name === tranId)) continue;
      if (tran && tran !== tranId && tran !== apiName) continue;
      if (match) return null;
      match = { project, endpoint };
    }
  }
  return match;
}
