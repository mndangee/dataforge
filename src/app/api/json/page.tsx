"use client";

// React
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

// Components
import JsonResponseEditor from "@/components/api/JsonResponseEditor";
import Btn from "@/components/common/Btn";
import Input from "@/components/common/Input";
import Navigation from "@/components/shared/Navigation";
import { ConfirmModal, NoticeModal } from "@/components/common/modals";
import DeleteIcon from "@/assets/svg/DeleteIcon";

// Libs
import { getAppSearchParams, navigateApp } from "@/libs/app-navigation";
import { API_RESPONSE_TYPE_OPTIONS, getApiResponseItem } from "@/libs/datadummy/api";
import { readApiResponseEditorDraft, removeApiResponseEditorDraft } from "@/libs/datadummy/editor-draft";
import {
  formatSaveApiResponseUserError,
  getProjectRouteSlug,
  hasLocalResponseFolder,
  persistMockActiveApiResponse,
  upsertSavedApiResponse,
} from "@/libs/projects/store";
import { getApiDetailHref } from "@/libs/projects/api-route";
import type { ProjectApi } from "@/libs/projects/api-identity";

type QueryConditionRow = { id: string; key: string; value: string };

function createQueryConditionRows(params: Record<string, string> | undefined): QueryConditionRow[] {
  return Object.entries(params ?? {}).map(([key, value], index) => ({ id: `${index}-${key}`, key, value }));
}

function parseQueryConditionRows(rows: QueryConditionRow[]): { ok: true; value: Record<string, string> } | { ok: false } {
  const out: Record<string, string> = {};
  for (const row of rows) {
    const k = row.key.trim();
    const value = row.value.trim();
    if (!k && !value) continue;
    if (!k || Object.prototype.hasOwnProperty.call(out, k)) return { ok: false };
    out[k] = value;
  }
  return { ok: true, value: out };
}

const JSON_FORMAT_NOTICE_MESSAGE = "형식 오류\n\n형식이 올바른 JSON이 아닙니다. 응답 에디터 내용을 확인해 주세요.";

/** 문자열 리터럴 밖에서만 동작 — 객체·배열 마지막 항목 뒤 후행 쉼표 제거 */
function stripTrailingCommasOutsideStrings(input: string): string {
  const out: string[] = [];
  let i = 0;
  let inString = false;
  let escape = false;
  while (i < input.length) {
    const c = input[i];
    if (escape) {
      out.push(c);
      escape = false;
      i += 1;
      continue;
    }
    if (inString) {
      out.push(c);
      if (c === "\\") escape = true;
      else if (c === '"') inString = false;
      i += 1;
      continue;
    }
    if (c === '"') {
      out.push(c);
      inString = true;
      i += 1;
      continue;
    }
    if (c === ",") {
      let j = i + 1;
      while (j < input.length && /\s/.test(input[j]!)) j += 1;
      const next = input[j];
      if (next === "}" || next === "]") {
        i += 1;
        continue;
      }
    }
    out.push(c);
    i += 1;
  }
  return out.join("");
}

/** 닫히지 않은 `{` `[` 를 스택 순서대로 닫아 줌 (누락된 `}` 등) */
function appendMissingClosingBrackets(input: string): string {
  const stack: ("{" | "[")[] = [];
  let inString = false;
  let escape = false;
  for (let i = 0; i < input.length; i += 1) {
    const c = input[i]!;
    if (escape) {
      escape = false;
      continue;
    }
    if (c === "\\" && inString) {
      escape = true;
      continue;
    }
    if (c === '"') {
      inString = !inString;
      continue;
    }
    if (inString) continue;
    if (c === "{") stack.push("{");
    else if (c === "[") stack.push("[");
    else if (c === "}") {
      if (stack.length && stack[stack.length - 1] === "{") stack.pop();
    } else if (c === "]") {
      if (stack.length && stack[stack.length - 1] === "[") stack.pop();
    }
  }
  let suffix = "";
  for (let k = stack.length - 1; k >= 0; k -= 1) {
    suffix += stack[k] === "{" ? "}" : "]";
  }
  return input + suffix;
}

type ParseConfigurationResult = { ok: true; parsed: unknown; canonical: string } | { ok: false };

/** 엄격 JSON 실패 시 후행 쉼표·누락 닫는 괄호 보정 후 파싱 */
function parseConfigurationJson(raw: string): ParseConfigurationResult {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: false };

  const candidates = new Set<string>([
    trimmed,
    stripTrailingCommasOutsideStrings(trimmed),
    appendMissingClosingBrackets(trimmed),
    appendMissingClosingBrackets(stripTrailingCommasOutsideStrings(trimmed)),
    stripTrailingCommasOutsideStrings(appendMissingClosingBrackets(trimmed)),
  ]);

  for (const s of candidates) {
    try {
      const parsed: unknown = JSON.parse(s);
      return { ok: true, parsed, canonical: JSON.stringify(parsed, null, 2) };
    } catch {
      /* try next */
    }
  }
  return { ok: false };
}

export default function ApiJsonPage({ api }: { api: ProjectApi }): React.JSX.Element {
  const { project, endpoint } = api;
  const detailHref = getApiDetailHref(project.id, endpoint);
  const searchParams = typeof window !== "undefined" ? getAppSearchParams() : null;
  const editorState = searchParams?.get("state") ?? null;
  const sourceApiName = endpoint.name;
  const sourceType = searchParams?.get("type") ?? "default";
  const responseValue = searchParams?.get("responseValue") ?? null;
  const draftId = searchParams?.get("draftId") ?? null;
  const isNewState = editorState === "new";
  const importedDraft = isNewState ? readApiResponseEditorDraft(draftId) : null;
  // 새 응답의 본문만 초기화한다. 원본의 저장 ID와 쿼리 조건은 넘기지 않는다.
  const [copiedJson] = useState(() => {
    const sourceValue = isNewState && searchParams?.get("copyFrom");
    const source = sourceValue ? getApiResponseItem(api, sourceValue) : null;
    return source?.type === "local" ? source.configuration : undefined;
  });
  const selectedResponse = isNewState ? null : getApiResponseItem(api, responseValue);
  const savedRowRef = useRef({ value: isNewState ? null : responseValue, updatedAt: selectedResponse?.updatedAt });
  const initialResourceTitle = isNewState ? (importedDraft?.title ?? "") : ((selectedResponse?.label ?? sourceApiName) || "응답");
  const initialDescription = isNewState ? (importedDraft?.description ?? "") : (selectedResponse?.description ?? "");
  const initialConfiguration = isNewState
    ? (importedDraft?.configuration ?? copiedJson ?? "")
    : (selectedResponse?.configuration ?? "{}");
  const conditionLabel = selectedResponse?.folderCondition ? "요청 본문 조건" : "쿼리 조건";
  const initialQueryParams = isNewState ? importedDraft?.queryParams : selectedResponse?.queryParams;
  const initialResponseType = importedDraft?.editorType ?? (selectedResponse?.type === "local" ? "default" : selectedResponse?.type) ?? sourceType;
  const [resourceTitle, setResourceTitle] = useState(initialResourceTitle);
  const [description, setDescription] = useState(initialDescription);
  const [configuration, setConfiguration] = useState(initialConfiguration);
  const [queryConditions, setQueryConditions] = useState<QueryConditionRow[]>(() => createQueryConditionRows(initialQueryParams));
  const [queryConditionsOpen, setQueryConditionsOpen] = useState(() => Boolean(initialQueryParams && Object.keys(initialQueryParams).length));
  const [responseType, setResponseType] = useState<(typeof API_RESPONSE_TYPE_OPTIONS)[number]>(
    API_RESPONSE_TYPE_OPTIONS.find((option) => option.type === initialResponseType) ?? API_RESPONSE_TYPE_OPTIONS[0],
  );
  const savedResponse = isNewState && savedRowRef.current.value ? getApiResponseItem(api, savedRowRef.current.value) : selectedResponse;
  const sourceFilePath = responseType.type === "default" ? savedResponse?.sourceFilePath : undefined;
  const createsLocalFile = isNewState && responseType.type === "default" && !savedRowRef.current.value && hasLocalResponseFolder(project.id);
  const [json5Action, setJson5Action] = useState<"save" | "apply" | null>(null);
  const [noticeMessage, showNotice] = useState("");
  const [returnAfterSave, setReturnAfterSave] = useState(false);
  const [responseOperation, setResponseOperation] = useState<"idle" | "saving" | "applying">("idle");
  const initialEditorSnapshotRef = useRef(importedDraft || copiedJson !== undefined
    ? JSON.stringify({ importedDraftSaved: false, draftId })
    : JSON.stringify({
        resourceTitle: initialResourceTitle,
        description: initialDescription,
        configuration: initialConfiguration,
        queryConditions: createQueryConditionRows(initialQueryParams).map(({ key, value }) => ({ key, value })),
        responseType: API_RESPONSE_TYPE_OPTIONS.find((option) => option.type === initialResponseType)?.type ?? "default",
      }));
  const [savedEditorSnapshot, setSavedEditorSnapshot] = useState(initialEditorSnapshotRef.current);
  const [leaveConfirmOpen, setLeaveConfirmOpen] = useState(false);
  const responseOperationRef = useRef(false);
  const pendingLeaveActionRef = useRef<(() => void) | null>(null);

  const currentEditorSnapshot = useMemo(() => JSON.stringify({
    resourceTitle,
    description,
    configuration,
    queryConditions: queryConditions.map(({ key, value }) => ({ key, value })),
    responseType: responseType.type,
  }), [resourceTitle, description, configuration, queryConditions, responseType.type]);
  const hasUnsavedChanges = currentEditorSnapshot !== savedEditorSnapshot;
  const queryConditionCount = useMemo(() => {
    const parsed = parseQueryConditionRows(queryConditions);
    return parsed.ok ? Object.keys(parsed.value).length : null;
  }, [queryConditions]);
  const jsonIsValid = useMemo(() => parseConfigurationJson(configuration).ok, [configuration]);

  useEffect(() => {
    removeApiResponseEditorDraft(draftId);
  }, [draftId]);

  useEffect(() => {
    if (!hasUnsavedChanges) return;
    const warnBeforeUnload = (event: BeforeUnloadEvent): void => {
      event.preventDefault();
      event.returnValue = "";
    };
    const warnBeforeNavigate = (event: Event): void => {
      const { proceed } = (event as CustomEvent<{ proceed: () => void }>).detail;
      event.preventDefault();
      pendingLeaveActionRef.current = proceed;
      setLeaveConfirmOpen(true);
    };
    window.addEventListener("beforeunload", warnBeforeUnload);
    window.addEventListener("dataforge-before-navigate", warnBeforeNavigate);
    return () => {
      window.removeEventListener("beforeunload", warnBeforeUnload);
      window.removeEventListener("dataforge-before-navigate", warnBeforeNavigate);
    };
  }, [hasUnsavedChanges]);

  // 저장된 내용이 반영되어 미저장 경고가 해제된 뒤 상세로 이동한다.
  useEffect(() => {
    if (returnAfterSave) navigateApp(detailHref);
  }, [returnAfterSave, detailHref]);

  const formatConfigurationOnEditorBlur = useCallback(() => {
    const raw = configuration.trim();
    if (!raw) return;
    const r = parseConfigurationJson(configuration);
    if (r.ok) {
      if (r.canonical !== configuration) setConfiguration(r.canonical);
      return;
    }
    showNotice(JSON_FORMAT_NOTICE_MESSAGE);
  }, [configuration, showNotice]);

  const saveResponseDraft = async (action: "save" | "apply", allowJson5Conversion: boolean): Promise<{ ok: true; responseValue: string } | { ok: false }> => {
    const apiKey = sourceApiName.trim();
    if (!apiKey) {
      showNotice("API 이름이 없습니다.");
      return { ok: false };
    }
    const parsedConfig = parseConfigurationJson(configuration);
    if (!parsedConfig.ok) {
      showNotice(JSON_FORMAT_NOTICE_MESSAGE);
      return { ok: false };
    }
    const parsedQueryParams = parseQueryConditionRows(queryConditions);
    if (!parsedQueryParams.ok) {
      showNotice(`${conditionLabel}의 키를 입력하고 중복된 키가 없는지 확인해 주세요.`);
      return { ok: false };
    }
    const editorType = responseType.type === "test" ? "test" : responseType.type === "error" ? "error" : "default";
    const result = await upsertSavedApiResponse(api, {
      value: savedRowRef.current.value,
      label: resourceTitle.trim() || apiKey,
      description: description.trim(),
      editorType,
      configuration: parsedConfig.canonical,
      queryParams: parsedQueryParams.value,
      expectedUpdatedAt: savedRowRef.current.updatedAt,
      allowJson5Conversion,
    });
    if (!result.ok) {
      if (result.error === "source-confirm-json5") setJson5Action(action);
      else showNotice(formatSaveApiResponseUserError(result.error));
      return { ok: false };
    }
    savedRowRef.current = { value: result.value, updatedAt: getApiResponseItem(api, result.value)?.updatedAt };
    setConfiguration((current) => current === configuration ? parsedConfig.canonical : current);
    setSavedEditorSnapshot(JSON.stringify({
      resourceTitle,
      description,
      configuration: parsedConfig.canonical,
      queryConditions: queryConditions.map(({ key, value }) => ({ key, value })),
      responseType: editorType,
    }));
    return { ok: true, responseValue: result.value };
  };

  const saveResponse = async (action: "save" | "apply", allowJson5Conversion = false): Promise<void> => {
    if (responseOperationRef.current) return;
    responseOperationRef.current = true;
    setReturnAfterSave(false);
    setResponseOperation("saving");
    try {
      const saved = await saveResponseDraft(action, allowJson5Conversion);
      if (!saved.ok) return;
      if (action === "apply") {
        setResponseOperation("applying");
        const applied = await persistMockActiveApiResponse(api, saved.responseValue);
        if (!applied.ok) {
          showNotice(`응답은 저장했지만 사용 설정을 적용하지 못했습니다.\n\n${applied.error}`);
          return;
        }
      }
      setReturnAfterSave(true);
    } finally {
      responseOperationRef.current = false;
      setResponseOperation("idle");
    }
  };

  return (
    <div className="flex h-full min-h-0 w-full max-w-[100vw] min-w-0 overflow-x-hidden">
      <NoticeModal isOpen={Boolean(noticeMessage)} onClose={() => showNotice("")} message={noticeMessage} anchorMain />
      <ConfirmModal
        isOpen={json5Action !== null}
        anchorMain
        title="원본을 표준 JSON으로 저장할까요?"
        message={
          <>
            <p className="mb-3 break-all font-medium">{sourceFilePath}</p>
            <p className="break-keep">원본의 주석과 JSON5 서식이 사라집니다. 취소하면 편집 중인 내용은 그대로 유지됩니다.</p>
          </>
        }
        confirmLabel="변환 후 저장"
        onClose={() => setJson5Action(null)}
        onConfirm={() => {
          setJson5Action(null);
          return json5Action ? saveResponse(json5Action, true) : undefined;
        }}
      />
      <ConfirmModal
        isOpen={leaveConfirmOpen}
        anchorMain
        title="저장하지 않은 변경사항이 있습니다"
        message="이 화면을 나가면 수정한 내용이 사라집니다. 저장하지 않고 나갈까요?"
        cancelLabel="계속 수정"
        confirmLabel="나가기"
        onClose={() => {
          pendingLeaveActionRef.current = null;
          setLeaveConfirmOpen(false);
        }}
        onConfirm={() => {
          const action = pendingLeaveActionRef.current;
          pendingLeaveActionRef.current = null;
          setLeaveConfirmOpen(false);
          action?.();
        }}
      />
      <Navigation activeProjectSlug={getProjectRouteSlug(project)} api={api} editingResponses />

      <div id="app-main" className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-[#F6F8FB]">
        <main className="min-h-0 min-w-0 flex-1 overflow-auto">
          <header className="border-border-enabled bg-background-white shrink-0 border-b px-6 py-5">
            <div className="mx-auto flex w-full max-w-[1600px] flex-col gap-3">
              <Btn
                appearance="text"
                onClick={() => navigateApp(detailHref)}
                className="typo-caption-1 text-label-assistant hover:text-label-normal w-fit text-left transition-colors"
              >
                ← API 상세로 돌아가기
              </Btn>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                <h1 className="typo-title-2 text-label-normal min-w-0 break-all font-bold">{sourceApiName || "새 JSON 응답"}</h1>
                {endpoint?.tran ? <span className="typo-body-2-normal text-label-assistant border-border-enabled min-w-0 break-all border-l pl-4">트랜 ID&nbsp;&nbsp;<strong className="text-label-neutral">{endpoint.tran}</strong></span> : null}
                <span className={`typo-caption-1 rounded-full px-3 py-1 font-medium ${isNewState ? "bg-[#EAF2FF] text-[#3478F6]" : "bg-[#FFF4DD] text-[#9A6500]"}`}>
                  {isNewState ? "새 응답 등록" : "응답 편집"}
                </span>
              </div>
            </div>
          </header>

          <div className="mx-auto grid w-full max-w-[1640px] grid-cols-1 gap-5 p-6 xl:grid-cols-[340px_minmax(0,1fr)]">
            <section className="rounded-4 border-border-enabled bg-background-white h-fit border p-6">
              <h2 className="typo-title-3 text-label-normal mb-6 font-bold">응답 설정</h2>

              <div className="space-y-5">
                <div>
                  <label className="typo-caption-1 text-label-neutral mb-2 block font-medium">응답 이름</label>
                  <Input value={resourceTitle} onChange={(event) => setResourceTitle(event.target.value)} width="100%" placeholder="응답을 구분할 이름" />
                </div>

                <div>
                  <div className="typo-caption-1 text-label-neutral mb-2 font-medium">응답 유형</div>
                  <div className="border-border-enabled grid grid-cols-3 overflow-hidden rounded-lg border">
                    {API_RESPONSE_TYPE_OPTIONS.map((option) => (
                      <button
                        key={option.type}
                        type="button"
                        onClick={() => setResponseType(option)}
                        className={`typo-body-2-normal relative h-10 cursor-pointer border-r font-medium transition-colors last:border-r-0 focus-visible:z-20 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[#3478F6] ${
                          responseType.type === option.type
                            ? "z-10 border-border-enabled bg-[#EEF4FF] text-[#3478F6] shadow-[inset_0_0_0_1px_#3478F6]"
                            : "border-border-enabled text-label-neutral bg-background-white hover:bg-background-secondary-weak"
                        }`}
                      >
                        {option.value}
                      </button>
                    ))}
                  </div>
                  <p className="typo-caption-1 text-label-neutral mt-3 break-keep">
                    {sourceFilePath ? (
                      <>
                        JSON 본문을 수정하면 원본 파일에도 저장됩니다.
                        <span className="mt-1 block break-all font-medium">{sourceFilePath}</span>
                      </>
                    ) : createsLocalFile ? (
                      <>저장하면 가져온 더미 폴더에 새 JSON 파일이 생깁니다. 기존 파일은 그대로 유지됩니다.</>
                    ) : "이 응답은 앱에만 저장됩니다."}
                  </p>
                </div>

                <div>
                  <label className="typo-caption-1 text-label-neutral mb-2 block font-medium">설명</label>
                  <Input value={description} onChange={(event) => setDescription(event.target.value)} width="100%" placeholder="이 응답을 사용하는 상황" />
                </div>

                <div className="border-border-week border-t pt-5">
                  <button type="button" onClick={() => setQueryConditionsOpen((open) => !open)} className="flex w-full cursor-pointer items-center justify-between text-left">
                    <span className="typo-body-2-normal text-label-normal font-bold">
                      {conditionLabel} <span className="text-label-assistant font-normal">(선택)</span>
                    </span>
                    <span className={`text-label-assistant transition-transform ${queryConditionsOpen ? "rotate-180" : ""}`}>⌄</span>
                  </button>
                  <p className="typo-caption-1 text-label-assistant mt-2">
                    {selectedResponse?.folderCondition ? "자동 선택 시 요청 본문의 키와 값을 확인합니다." : "자동 선택 시 URL의 쿼리 값을 확인합니다."}
                  </p>

                  {queryConditionsOpen ? (
                    <div className="mt-4 space-y-3">
                      {queryConditions.map((row) => (
                        <div key={row.id} className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_36px] items-center gap-2">
                          <Input
                            size="small"
                            value={row.key}
                            error={queryConditionCount == null}
                            onChange={(event) => setQueryConditions((rows) => rows.map((item) => item.id === row.id ? { ...item, key: event.target.value } : item))}
                            placeholder="키"
                          />
                          <Input
                            size="small"
                            value={row.value}
                            onChange={(event) => setQueryConditions((rows) => rows.map((item) => item.id === row.id ? { ...item, value: event.target.value } : item))}
                            placeholder="값"
                          />
                          <Btn
                            appearance="icon"
                            aria-label={`${conditionLabel} 삭제`}
                            onClick={() => setQueryConditions((rows) => rows.filter((item) => item.id !== row.id))}
                            className="border-border-enabled text-label-assistant hover:text-label-negative flex h-8 w-8 items-center justify-center rounded-lg border transition-colors"
                          >
                            <DeleteIcon className="h-4 w-4" />
                          </Btn>
                        </div>
                      ))}
                      <Btn
                        category="secondary"
                        variant
                        size="small"
                        startIcon={<span className="text-[#3478F6]">＋</span>}
                        onClick={() => setQueryConditions((rows) => [...rows, { id: `${Date.now()}-${rows.length}`, key: "", value: "" }])}
                      >
                        조건 추가
                      </Btn>
                      <p className={`typo-caption-1 ${queryConditionCount == null ? "text-label-negative" : "text-label-assistant"}`}>
                        {queryConditionCount == null
                          ? "조건 키를 입력하고 중복된 키가 없는지 확인해 주세요."
                          : queryConditionCount > 0
                            ? `조건 ${queryConditionCount}개 · 자동 선택 시 모두 일치해야 합니다.`
                            : "추가된 조건이 없습니다."}
                      </p>
                    </div>
                  ) : null}
                </div>
              </div>
            </section>

            <section className="rounded-4 border-border-enabled bg-background-white flex min-h-[620px] min-w-0 flex-col border p-5">
              <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-4">
                  <h2 className="typo-title-3 text-label-normal font-bold">JSON 응답</h2>
                  <span className={`typo-caption-1 flex items-center gap-2 font-medium ${jsonIsValid ? "text-[#16A36A]" : "text-label-negative"}`}>
                    <span className={`h-2.5 w-2.5 rounded-full ${jsonIsValid ? "bg-[#20C77A]" : "bg-background-negative"}`} />
                    {jsonIsValid ? "올바른 JSON" : "JSON 형식 확인 필요"}
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <Btn category="secondary" variant width={110} onClick={formatConfigurationOnEditorBlur}>포맷 정리</Btn>
                </div>
              </div>
              <div className="min-h-0 flex-1">
                <JsonResponseEditor value={configuration} onChange={setConfiguration} />
              </div>
            </section>
          </div>
        </main>

        <footer className="border-border-enabled bg-background-white shrink-0 border-t py-4 pr-[96px] pl-6">
          <div className="mx-auto flex w-full max-w-[1600px] flex-wrap items-center justify-between gap-4">
            <div className="typo-caption-1 text-label-assistant flex items-center gap-2">
              <span className={`h-2.5 w-2.5 rounded-full ${hasUnsavedChanges ? "bg-[#FFAD0D]" : "bg-[#20C77A]"}`} />
              {hasUnsavedChanges ? "수정된 내용이 있습니다." : "저장된 내용과 같습니다."}
            </div>
            <div className="flex flex-wrap items-center justify-end gap-3">
              <p className="typo-caption-1 text-label-assistant mr-2 hidden max-w-[360px] text-right 2xl:block">
                응답으로 사용하면 선택을 해제할 때까지 이 응답을 우선합니다.
              </p>
              <Btn
                category="secondary"
                variant
                width={88}
                disabled={responseOperation !== "idle"}
                onClick={() => navigateApp(detailHref)}
              >
                취소
              </Btn>
              <Btn category="secondary" variant width={88} disabled={responseOperation !== "idle"} onClick={() => void saveResponse("save")}>
                {responseOperation === "saving" ? "저장 중" : "저장"}
              </Btn>
              <Btn category="primary" width={190} disabled={responseOperation !== "idle"} onClick={() => void saveResponse("apply")}>
                {responseOperation === "saving" ? "저장 중" : responseOperation === "applying" ? "적용 중" : "저장하고 응답으로 사용"}
              </Btn>
            </div>
          </div>
        </footer>
      </div>
    </div>
  );
}
