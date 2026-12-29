"use client";

// React
import Btn from "@/components/common/Btn";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

// Components
import ApiTabs from "@/components/api/ApiTabs";
import ApiExplorerHeader from "@/components/api/ApiExplorerHeader";
import ApiResponseLatencyField from "@/components/api/ApiResponseLatencyField";
import ApiResponseSection from "@/components/api/ApiResponseSection";
import EmptyApiJsonResponseState from "@/components/api/EmptyApiJsonResponseState";
import { ConfirmModal, NoticeModal } from "@/components/common/modals";
import Navigation from "@/components/shared/Navigation";

// Libs
import { activeResponseForDisplay } from "@/libs/projects/mock-selection";
import { useMockResponseSelection } from "@/libs/projects/use-mock-selection";
import { navigateApp } from "@/libs/app-navigation";
import type { ProjectApi } from "@/libs/projects/api-identity";
import { getApiEditorHref } from "@/libs/projects/api-route";
import type { ApiResponseEditorTypeKey, ApiResponseItem } from "@/libs/datadummy/api";
import { getApiResponseGroups } from "@/libs/datadummy/api";
import {
  deleteSavedApiResponse,
  formatSaveApiResponseUserError,
  getProjectHref,
  getProjectRouteSlug,
  clearMockActiveApiResponseIfMatches,
  loadStoredApiLatencyMs,
  getSavedApiResponsesForProjectApi,
  setStoredApiLatencyMs,
} from "@/libs/projects/store";

const MAX_LATENCY_SECONDS = 300;

function formatLatencySecondsFromMs(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "0";
  const sec = ms / 1000;
  const rounded = Math.round(sec * 1000) / 1000;
  return Number.isInteger(rounded) ? String(rounded) : String(rounded);
}

function parseLatencySecondsInput(raw: string): number | null {
  const s = raw.trim().replace(/,/g, "").replace(/\s/g, "");
  if (!s) return 0;
  const n = Number(s);
  if (!Number.isFinite(n) || n < 0 || n > MAX_LATENCY_SECONDS) return null;
  return n;
}

export default function ProjectApiPage({ api }: { api: ProjectApi }): React.JSX.Element {
  const { project, endpoint } = api;
  const resolvedApiName = endpoint.name;
  const mainScrollRef = useRef<HTMLElement>(null);
  const [copyPrompt, setCopyPrompt] = useState<{ type: ApiResponseEditorTypeKey; sourceValue: string } | null>(null);
  const [chosenValue, setCheckedValue] = useState("");
  const [errorNotice, setErrorNotice] = useState<{ open: boolean; message: string }>({ open: false, message: "" });
  const [latencyInput, setLatencyInput] = useState("0");
  const [latencyApplyBusy, setLatencyApplyBusy] = useState(false);
  const [latencyAppliedHint, setLatencyAppliedHint] = useState<string | null>(null);
  const latencyLoadSeqRef = useRef(0);

  useLayoutEffect(() => {
    mainScrollRef.current?.scrollTo(0, 0);
  }, [resolvedApiName]);

  useEffect(() => {
    const loadSeq = ++latencyLoadSeqRef.current;
    const apiKey = resolvedApiName.trim();
    setLatencyInput("0");
    setLatencyAppliedHint(null);
    if (!apiKey) return;
    void (async () => {
      const ms = await loadStoredApiLatencyMs(apiKey);
      if (latencyLoadSeqRef.current !== loadSeq) return;
      setLatencyInput(formatLatencySecondsFromMs(ms));
    })();
  }, [resolvedApiName]);

  const { config, saving, updateSelection } = useMockResponseSelection((message) => setErrorNotice({ open: true, message }));
  const rows = getSavedApiResponsesForProjectApi(project.id, endpoint.name);
  const configuredValue = activeResponseForDisplay(config, api);
  const activeItem = rows.find((row) => row.value === configuredValue);
  // 라디오 선택은 적용 전 미리보기다. 자동 상태에서는 첫 응답을 임의로 체크하지 않는다.
  const checkedValue = chosenValue && rows.some((row) => row.value === chosenValue) ? chosenValue : (activeItem?.value ?? "");

  const changeSelection = async (value: string, action: "response" | "clear"): Promise<void> => {
    if (await updateSelection(api, value, action)) setCheckedValue("");
  };

  const explorerSubtext = `${endpoint.tran?.trim() || "—"} · ${endpoint.description?.trim() || "등록된 설명이 없습니다."}`;

  const requestNewResponse = (type: ApiResponseEditorTypeKey): void => {
    const defaults = getApiResponseGroups(api).localResponses;
    const source = defaults.find((item) => item.value === activeItem?.value) ?? defaults.find((item) => !Object.keys(item.queryParams ?? {}).length) ?? defaults[0];
    if (!source) {
      navigateApp(getApiEditorHref(project.id, endpoint, type));
      return;
    }
    setCopyPrompt({ type, sourceValue: source.value });
  };

  const openNewResponse = (copy: boolean): void => {
    if (!copyPrompt) return;
    const href = getApiEditorHref(project.id, endpoint, copyPrompt.type);
    setCopyPrompt(null);
    navigateApp(copy ? `${href}&copyFrom=${encodeURIComponent(copyPrompt.sourceValue)}` : href);
  };

  const applyLatencyInput = (): void => {
    const key = resolvedApiName.trim();
    if (!key || latencyApplyBusy) return;
    const seconds = parseLatencySecondsInput(latencyInput);
    if (seconds === null) {
      void loadStoredApiLatencyMs(key).then((ms) => setLatencyInput(formatLatencySecondsFromMs(ms)));
      return;
    }
    const ms = Math.round(seconds * 1000);
    const tran = endpoint.tran?.trim();
    const alsoKeys = tran && tran !== key ? [tran] : [];
    setLatencyApplyBusy(true);
    void (async () => {
      try {
        await setStoredApiLatencyMs(key, ms, { alsoKeys });
        setLatencyInput(formatLatencySecondsFromMs(ms));
        setLatencyAppliedHint(ms > 0 ? `${formatLatencySecondsFromMs(ms)}초 지연이 적용되었습니다.` : "응답 지연이 해제되었습니다.");
      } finally {
        setLatencyApplyBusy(false);
      }
    })();
  };

  const latencyField = (
    <ApiResponseLatencyField
      value={latencyInput}
      onValueChange={(v) => {
        setLatencyInput(v);
        if (latencyAppliedHint) setLatencyAppliedHint(null);
      }}
      onApply={applyLatencyInput}
      applyBusy={latencyApplyBusy}
      appliedHint={latencyAppliedHint}
    />
  );

  return (
    <div className="flex h-full min-h-0 w-full max-w-[100vw] min-w-0 overflow-x-hidden">
      <Navigation activeProjectSlug={getProjectRouteSlug(project)} api={api} />
      <div id="app-main" className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-x-hidden">
        <ConfirmModal
          isOpen={copyPrompt !== null}
          title="로컬 응답을 복사할까요?"
          message={
            <>
              <p>확인을 누르면 JSON 본문만 복사합니다.</p>
              <p>취소를 누르면 빈 응답으로 시작합니다.</p>
            </>
          }
          onConfirm={() => openNewResponse(true)}
          onCancel={() => openNewResponse(false)}
          onClose={() => setCopyPrompt(null)}
          showCloseBtn
          anchorMain
        />
        <NoticeModal isOpen={errorNotice.open} onClose={() => setErrorNotice({ open: false, message: "" })} message={errorNotice.message} anchorMain />
        <ApiTabs api={api} />
        <main ref={mainScrollRef} className="min-h-0 min-w-0 flex-1 overflow-auto">
          <div className="border-border-enabled bg-background-white border-b">
            <div className="mx-auto w-full max-w-[1600px] px-6 pt-6">
              <Btn
                appearance="text"
                onClick={() => navigateApp(getProjectHref(project))}
                className="typo-caption-1 text-label-assistant hover:text-label-normal mb-1 w-fit text-left transition-colors"
              >
                ← 더미 폴더로 돌아가기
              </Btn>
            </div>
            <ApiExplorerHeader
              className="!pt-3"
              title={resolvedApiName}
              subtext={explorerSubtext}
              onNewResponseClick={() => requestNewResponse("test")}
            />
          </div>
          <div className="min-w-0 px-6 pt-8 pb-[88px]">
            <div className="mx-auto w-full max-w-[1600px] space-y-6">
              {!rows.length ? (
                <>
                  {latencyField}
                  <EmptyApiJsonResponseState href={getApiEditorHref(project.id, endpoint, "test")} />
                </>
              ) : (
                <ApiResponseSection
                  key={endpoint.id}
                  latencyField={latencyField}
                  onAdd={requestNewResponse}
                  api={api}
                  checkedValue={checkedValue}
                  setCheckedValue={setCheckedValue}
                  activeItem={activeItem}
                  loadingSelection={!config}
                  applyBusy={saving}
                  onApplyActiveResponse={(item) => changeSelection(item.value, "response")}
                  onClearActiveResponse={(value) => changeSelection(value, "clear")}
                  onDeletePersistedResponse={async (item: ApiResponseItem) => {
                    const result = await deleteSavedApiResponse(api, item.value);
                    if (!result.ok) {
                      setErrorNotice({ open: true, message: formatSaveApiResponseUserError(result.error) });
                      return;
                    }
                    if (chosenValue === item.value) setCheckedValue("");
                    const cleared = await clearMockActiveApiResponseIfMatches(api, item.value);
                    if (!cleared.ok) {
                      setErrorNotice({
                        open: true,
                        message: `응답은 삭제했지만 사용 설정을 정리하지 못했습니다. 다른 응답을 선택해 적용해 주세요. (${cleared.error})`,
                      });
                    }
                  }}
                />
              )}
            </div>
          </div>
        </main>
      </div>
    </div>
  );
}
