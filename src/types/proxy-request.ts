import type { ApiIdentity } from "../libs/projects/api-identity";

// 내부 응답 헤더와 기록 파일에는 진단 코드만 저장한다.
const failureCodes = [
  "missing-key", "no-folders", "unknown-tran", "folder-mismatch", "multiple-folders",
  "no-response", "conditions", "variant-only", "invalid-json", "store-unavailable",
  "disabled", "mock-unavailable", "denied", "too-large", "internal",
] as const;
export type MockFailure = (typeof failureCodes)[number];

export function isMockFailure(code: unknown): code is MockFailure {
  return failureCodes.some((item) => item === code);
}

/** 기록 수집과 화면 표시에서 같은 경로만 허용한다. 주소의 쿼리와 호스트는 저장하지 않는다. */
export function historyRequestPath(method: string | undefined, url: string | undefined): string | undefined {
  if (!url || (method !== "GET" && method !== "POST")) return;
  const path = URL.parse(url, "http://127.0.0.1")?.pathname;
  if (!path) return;
  if (method === "POST" && /^\/api(?:\/api)?\/?$/i.test(path)) return "/api";
  if (/^\/(?:api|vd\/data)\/[a-z0-9_.-]+\.do\/?$/i.test(path)) return path;
  return undefined;
}

export type ProxyRequestRecord = {
  id: string;
  timestamp: string;
  method: string;
  path: string;
  result: "mock" | "upstream" | "error";
  statusCode: number;
  durationMs: number;
  tranId?: string;
  /** 페이지 주소나 쿼리 값 대신 같은 화면의 연속 요청에 부여한 임의 ID. */
  pageGroup?: string;
  mockFailure?: MockFailure;
  responseLabel?: string;
  apiName?: string;
  /** 이전 기록은 이 속성이 없고, 외부 파일 응답은 null이다. */
  apiSource?: ApiIdentity | null;
  responseValue?: string;
  editorType?: "default" | "test" | "error";
  error?: string;
  selectionRequired?: boolean;
  candidateFolders?: Array<{ folderName: string; name: string }>;
};
