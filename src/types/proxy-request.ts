import type { ApiIdentity } from "../libs/projects/api-identity";

export type ProxyRequestRecord = {
  id: string;
  timestamp: string;
  method: string;
  path: string;
  result: "mock" | "upstream" | "error";
  statusCode: number;
  durationMs: number;
  tranId?: string;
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
