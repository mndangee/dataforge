import type { IncomingHttpHeaders } from "node:http";
import type { MockProfileType } from "../../types";

type RequestKeys = { tranId?: string; mockKey?: string };

function textValue(value: unknown): string | undefined {
  return typeof value === "string" ? value.trim() || undefined : undefined;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return undefined;
    }
  }
  return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

/** 폴더 조건에는 폼 body 필드 또는 JSON 요청 본문의 직접 속성만 사용한다. */
export function readFolderRequestBody(raw: string, contentType: string | undefined): Record<string, unknown> {
  if (!raw || contentType?.startsWith("multipart/")) return {};
  if (raw.trimStart().startsWith("{")) {
    const data = asRecord(raw);
    return asRecord(asRecord(data?.requestMessage)?.body) ?? asRecord(data?.body) ?? data ?? {};
  }
  if (contentType?.includes("application/x-www-form-urlencoded") || raw.startsWith("header=") || raw.startsWith("body=")) {
    const fields = new URLSearchParams(raw);
    return asRecord(fields.get("body")) ?? Object.fromEntries(fields);
  }
  return {};
}

/** 화면 식별자는 구분선 판정에만 쓰고 히스토리에는 저장하지 않는다. */
export function requestPageId(headers: IncomingHttpHeaders, body: Buffer): string | undefined {
  const header = textValue(headers["x-page-id"]) ?? textValue(asRecord(headers.header)?.pageId);
  if (header || !body.includes("pageId") || headers["content-type"]?.startsWith("multipart/")) return header;
  const raw = body.toString().trimStart();
  if (raw.startsWith("{")) {
    const data = asRecord(raw);
    return textValue(asRecord(data?.header)?.pageId) ?? textValue(asRecord(asRecord(data?.requestMessage)?.header)?.pageId);
  }
  const fields = new URLSearchParams(raw);
  return textValue(asRecord(fields.get("header"))?.pageId) ?? textValue(asRecord(asRecord(fields.get("requestMessage"))?.header)?.pageId);
}

function tranIdIn(value: unknown): string | undefined {
  const pending = [value];
  while (pending.length) {
    const row = asRecord(pending.pop());
    if (!row) continue;
    const id = row.tranId;
    if (typeof id === "number" && Number.isFinite(id)) return String(id);
    const text = textValue(id);
    if (text) return text;
    // 스택에서 header, requestMessage, request, data 순서로 확인한다.
    pending.push(row.data, row.request, row.requestMessage, row.header);
  }
  return undefined;
}

function formKeys(fields: URLSearchParams | FormData): RequestKeys {
  return {
    tranId: tranIdIn({
      tranId: fields.get("tranId"),
      header: fields.get("header"),
      requestMessage: fields.get("requestMessage"),
      request: fields.get("request"),
      data: fields.get("data"),
    }),
    mockKey: textValue(fields.get("mockKey")) ?? textValue(fields.get("key")),
  };
}

async function readBodyKeys(body: string | Buffer, contentType = ""): Promise<RequestKeys> {
  if (!body.length) return {};
  const raw = body.toString();
  if (contentType.toLowerCase().startsWith("multipart/form-data")) {
    try {
      return formKeys(await new Response(raw, { headers: { "content-type": contentType } }).formData());
    } catch {
      return {};
    }
  }
  const trimmed = raw.trimStart();
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    const row = asRecord(trimmed);
    return row ? { tranId: tranIdIn(row), mockKey: textValue(row.mockKey) ?? textValue(row.key) } : {};
  }
  return raw.includes("=") ? formKeys(new URLSearchParams(raw)) : {};
}

/** 트랜 ID를 정할 때는 HTTP 헤더, 요청 URL, 본문 순서로 확인한다. */
export async function readRequestKeys(
  headers: IncomingHttpHeaders,
  url: URL | null,
  body: string | Buffer,
  profile: MockProfileType = "legacy-tran-envelope",
): Promise<RequestKeys> {
  const first = (value: string | string[] | undefined): string | undefined => (Array.isArray(value) ? value[0] : value);
  const headerId = textValue(first(headers["x-tran-id"])) ?? textValue(first(headers.tranid)) ?? tranIdIn(first(headers.header));
  const queryId = textValue(url?.searchParams.get("tranId"));

  if (profile === "generic-json" && !queryId) {
    // REST는 명시한 본문 mockKey로도 응답을 선택할 수 있다.
    const keys = await readBodyKeys(body, headers["content-type"]);
    return { ...keys, tranId: headerId ?? keys.tranId };
  }

  const tranId = headerId ?? queryId ?? /\/([A-Za-z0-9_.-]+)\.do\/?$/i.exec(url?.pathname ?? "")?.[1];
  return tranId ? { tranId } : readBodyKeys(body, headers["content-type"]);
}
