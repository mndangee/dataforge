import { getSavedApiResponsesForProjectApi } from "@/libs/projects/store";
import type { ProjectApi } from "@/libs/projects/api-identity";
import type { ResponseCondition } from "@/libs/projects/response-condition";
import type { SavedApiResponseRow } from "@/libs/projects/store";

export type ApiResponseKind = "local" | "test" | "error";

export interface ApiResponseItem extends ResponseCondition {
  type: ApiResponseKind;
  label: string;
  value: string;
  infoText?: string;
  description: string;
  configuration: string;
  updatedAt?: string;
  sourceFilePath?: string;
}

export interface ApiResponseGroups {
  localResponses: ApiResponseItem[];
  testResponses: ApiResponseItem[];
  errorResponses: ApiResponseItem[];
}

/** 응답 편집 화면과 목록에서 공통으로 사용하는 응답 유형 */
export const API_RESPONSE_TYPE_OPTIONS = [
  { value: "로컬", type: "default" as const },
  { value: "테스트", type: "test" as const },
  { value: "에러", type: "error" as const },
];

export type ApiResponseEditorTypeKey = "default" | "test" | "error";

export function normalizeApiResponseEditorType(input: unknown): ApiResponseEditorTypeKey {
  if (input == null) return "default";
  if (typeof input === "string") {
    const t = input.trim().toLowerCase();
    if (t === "test" || t === "테스트") return "test";
    if (t === "error" || t === "에러") return "error";
    if (t === "default" || t === "기본") return "default";
  }
  return "default";
}

/** `title` / `description` / `type` / `configuration` 추출 포맷 (한 번 파싱한 객체에 사용) */
export interface ParsedApiResponseBundle {
  title: string;
  description: string;
  editorType: ApiResponseEditorTypeKey;
  configuration: string;
  queryParams: Record<string, string>;
}

function parseBundleQueryParams(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    const k = key.trim();
    if (k && typeof value === "string") out[k] = value;
  }
  return out;
}

function tryStringifyConfigurationValue(cfg: unknown): string | null {
  if (cfg === null || cfg === undefined) return null;
  try {
    if (typeof cfg === "string") {
      return JSON.stringify(JSON.parse(cfg), null, 2);
    }
    return JSON.stringify(cfg, null, 2);
  } catch {
    return null;
  }
}

export function tryParseApiResponseExportBundle(parsed: unknown): ParsedApiResponseBundle | null {
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const o = parsed as Record<string, unknown>;
  if (!Object.prototype.hasOwnProperty.call(o, "configuration")) return null;
  const configuration = tryStringifyConfigurationValue(o.configuration);
  if (configuration == null) return null;
  const title = typeof o.title === "string" ? o.title.trim() : "";
  const description = typeof o.description === "string" ? o.description.trim() : "";
  const editorType = normalizeApiResponseEditorType(o.type ?? o.responseType);
  return {
    title: title || "가져온 응답",
    description,
    editorType,
    configuration,
    queryParams: parseBundleQueryParams(o.queryParams),
  };
}

function savedRowToApiItem(row: SavedApiResponseRow): ApiResponseItem {
  const type: ApiResponseKind = row.editorType === "test" ? "test" : row.editorType === "error" ? "error" : "local";
  return {
    type,
    label: row.label,
    value: row.value,
    description: row.description,
    configuration: row.configuration,
    queryParams: row.queryParams,
    folderCondition: row.folderCondition,
    updatedAt: row.updatedAt,
    sourceFilePath: row.sourceFilePath,
    infoText:
      row.queryParams && Object.keys(row.queryParams).length
        ? `${row.folderCondition ? "요청 본문 · " : "?"}${Object.entries(row.queryParams)
            .map(([key, value]) => `${key}=${value}`)
            .join("&")}`
        : undefined,
  };
}

export function filterApiResponses(items: ApiResponseItem[], query: string): ApiResponseItem[] {
  const keyword = query.trim().toLowerCase();
  if (!keyword) return items;
  return items.filter(
    (item) =>
      [item.label, item.description, item.infoText].some((field) => field?.toLowerCase().includes(keyword)) ||
      (!item.folderCondition && item.queryParams && `?${new URLSearchParams(item.queryParams)}`.toLowerCase().includes(keyword)),
  );
}

export function getApiResponseGroups({ project, endpoint }: ProjectApi): ApiResponseGroups {
  const saved = getSavedApiResponsesForProjectApi(project.id, endpoint.name).map(savedRowToApiItem);
  return {
    localResponses: saved.filter((s) => s.type === "local"),
    testResponses: saved.filter((s) => s.type === "test"),
    errorResponses: saved.filter((s) => s.type === "error"),
  };
}

export function getApiResponseItem({ project, endpoint }: ProjectApi, value: string | null): ApiResponseItem | null {
  const row = getSavedApiResponsesForProjectApi(project.id, endpoint.name).find((item) => item.value === value);
  return row ? savedRowToApiItem(row) : null;
}
