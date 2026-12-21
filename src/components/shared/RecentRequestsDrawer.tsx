"use client";

import { useEffect, useMemo, useRef, useState, type JSX } from "react";
import { createPortal } from "react-dom";

import CloseIcon from "@/assets/svg/CloseIcon";
import HistoryIcon from "@/assets/svg/HistoryIcon";
import Radio from "@/components/common/Radio";
import Btn from "@/components/common/Btn";
import Input from "@/components/common/Input";
import Modal from "@/components/common/Modal";
import { ConfirmModal, NoticeModal } from "@/components/common/modals";
import { navigateApp } from "@/libs/app-navigation";
import { folderForTran } from "@/libs/projects/mock-selection";
import { clearRecentProxyRequests, getAppProxyConfig, getRecentProxyRequests, getStoredProjects, setAppProxyConfig } from "@/libs/projects/store";

import type { ProxyRequestRecord } from "@/types/proxy-request";
import { getApiDetailHref, resolveProjectApi } from "@/libs/projects/api-route";

function isTranApiRequest(request: ProxyRequestRecord): boolean {
  if (request.method !== "POST") return false;
  try {
    return new URL(request.path, "http://127.0.0.1").pathname === "/api";
  } catch {
    return request.path.split("?", 1)[0] === "/api";
  }
}

function requiresFolderSelection(request: ProxyRequestRecord, selections: Record<string, string>): boolean {
  if (!request.selectionRequired || !request.tranId) return false;
  const selected = folderForTran(selections, request.tranId);
  return !request.candidateFolders?.some((folder) => folder.folderName === selected);
}

type RequestItem = {
  request: ProxyRequestRecord;
  apiName?: string;
  description?: string;
  detailHref: string | null;
  resultText: string;
  searchText: string;
};

function getRequestItem(request: ProxyRequestRecord): RequestItem {
  const api = request.apiSource === null ? null : resolveProjectApi(request.apiSource ?? { apiName: request.apiName, tranId: request.tranId });
  const apiName = api?.endpoint.name ?? request.apiName;
  const description = api?.endpoint.description;
  const detailHref = api && request.result === "mock" ? getApiDetailHref(api.project.id, api.endpoint) : null;
  const resultText = request.result === "mock" ? "저장된 JSON으로 응답" : request.result === "upstream" ? "프로젝트 서버에서 응답" : "요청 처리 실패";
  const searchText = [request.tranId, apiName, description, request.responseLabel, resultText, request.statusCode, request.error].join(" ").normalize().toLowerCase();
  return { request, apiName, description, detailHref, resultText, searchText };
}

type RequestDateGroup = { key: string; label: string; requests: RequestItem[] };
const RECENT_REQUESTS_SEEN_AT_KEY = "dataforge-recent-requests-seen-at";

function groupRequestsByDate(requests: RequestItem[]): RequestDateGroup[] {
  const now = new Date();
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const yesterdayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1).getTime();
  const groups = new Map<string, RequestDateGroup>();

  for (const item of requests) {
    const date = new Date(item.request.timestamp);
    const dateStart = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
    const key = `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`;
    const label =
      dateStart === todayStart
        ? "오늘"
        : dateStart === yesterdayStart
          ? "어제"
          : date.toLocaleDateString("ko-KR", { year: "numeric", month: "long", day: "numeric", weekday: "short" });
    const group = groups.get(key);
    if (group) group.requests.push(item);
    else groups.set(key, { key, label, requests: [item] });
  }

  return [...groups.values()];
}

export default function RecentRequestsDrawer(): JSX.Element {
  const [open, setOpen] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [query, setQuery] = useState("");
  const listRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const [portalTarget, setPortalTarget] = useState<HTMLElement | null>(null);
  const [requests, setRequests] = useState<ProxyRequestRecord[]>([]);
  const [clearing, setClearing] = useState(false);
  const [seenThroughMs, setSeenThroughMs] = useState(0);
  const [clearConfirmOpen, setClearConfirmOpen] = useState(false);
  const [clearErrorOpen, setClearErrorOpen] = useState(false);
  const [folderSelections, setFolderSelections] = useState<Record<string, string>>({});
  const [selectionTarget, setSelectionTarget] = useState<ProxyRequestRecord | null>(null);
  const [selectedFolderName, setSelectedFolderName] = useState("");
  const [selectionSaving, setSelectionSaving] = useState(false);
  const [selectionFailed, setSelectionFailed] = useState(false);

  useEffect(() => {
    setPortalTarget(document.body);
    const saved = Number(window.localStorage.getItem(RECENT_REQUESTS_SEEN_AT_KEY));
    if (Number.isFinite(saved) && saved > 0) setSeenThroughMs(saved);
  }, []);

  useEffect(() => {
    const reload = async (): Promise<void> => {
      const [next, config] = await Promise.all([getRecentProxyRequests(), getAppProxyConfig()]);
      setRequests(next.filter(isTranApiRequest));
      setFolderSelections(config.mockTranFolderSelections ?? {});
    };
    void reload();
    const timer = window.setInterval(() => void reload(), 1500);
    return () => window.clearInterval(timer);
  }, []);

  const changeQuery = (value: string): void => {
    setQuery(value);
    listRef.current?.scrollTo(0, 0);
  };

  useEffect(() => {
    if (!open) return;
    const close = (): void => {
      setQuery("");
      setOpen(false);
    };
    const closeOnEscape = (event: KeyboardEvent): void => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
      if (document.querySelector('[aria-modal="true"]:not([aria-hidden="true"])')) return;
      close();
    };
    // 이동을 취소하면 팝업과 검색어가 유지되도록 확정된 이동만 처리한다.
    window.addEventListener("dataforge-navigate", close);
    window.addEventListener("popstate", close);
    window.addEventListener("keydown", closeOnEscape);
    return () => {
      window.removeEventListener("dataforge-navigate", close);
      window.removeEventListener("popstate", close);
      window.removeEventListener("keydown", closeOnEscape);
    };
  }, [open]);

  useEffect(() => {
    if (!open || requests.length === 0) return;
    const newestTimestamp = Math.max(...requests.map((request) => new Date(request.timestamp).getTime()).filter(Number.isFinite));
    if (!Number.isFinite(newestTimestamp) || newestTimestamp <= seenThroughMs) return;
    setSeenThroughMs(newestTimestamp);
    window.localStorage.setItem(RECENT_REQUESTS_SEEN_AT_KEY, String(newestTimestamp));
  }, [open, requests, seenThroughMs]);

  const clearHistory = async (): Promise<void> => {
    if (requests.length === 0 || clearing) return;
    setClearing(true);
    const cleared = await clearRecentProxyRequests();
    setClearConfirmOpen(false);
    if (cleared) {
      setRequests([]);
      setOpen(true);
    } else {
      setClearErrorOpen(true);
    }
    setClearing(false);
  };

  const items = useMemo(() => (open ? requests.map(getRequestItem) : []), [open, requests]);
  const keyword = query.trim().normalize().toLowerCase();
  const visibleItems = keyword ? items.filter((item) => item.searchText.includes(keyword)) : items;
  const requestGroups = groupRequestsByDate(visibleItems);
  const unreadCount = requests.filter((request) => new Date(request.timestamp).getTime() > seenThroughMs).length;

  if (!portalTarget) return <></>;

  return createPortal(
    <>
      <ConfirmModal
        isOpen={clearConfirmOpen}
        title="최근 요청 기록을 지울까요?"
        message="저장된 최근 요청 기록이 모두 삭제되며 복구할 수 없습니다."
        cancelLabel="취소"
        confirmLabel="기록 지우기"
        onClose={() => {
          setClearConfirmOpen(false);
          setOpen(true);
        }}
        onConfirm={clearHistory}
      />
      <NoticeModal
        isOpen={clearErrorOpen}
        message="요청 기록을 지우지 못했습니다. 잠시 후 다시 시도해 주세요."
        onClose={() => {
          setClearErrorOpen(false);
          setOpen(true);
        }}
      />
      <Modal
        isOpen={selectionTarget != null}
        onClose={
          selectionSaving
            ? undefined
            : () => {
                setSelectionTarget(null);
                setOpen(true);
              }
        }
        size="small"
        panelClassName="max-w-[480px]"
        anchorMain
      >
        <div className="p-7">
          <h2 className="typo-title-3 text-label-normal font-bold">사용할 더미 폴더 선택</h2>
          <p className="typo-body-2-normal text-label-assistant mt-2">동일한 트랜이 여러 더미 폴더에 있습니다. 다음 요청부터 선택한 폴더의 응답을 사용합니다.</p>
          <p className="typo-body-2-normal text-label-normal mt-4 font-semibold">{selectionTarget?.tranId}</p>
          <div className="mt-4 space-y-2">
            {[...(selectionTarget?.candidateFolders ?? [])]
              .sort((a, b) => {
                const projects = getStoredProjects();
                const af = projects.find((project) => project.folderName === a.folderName)?.isFavorite ?? false;
                const bf = projects.find((project) => project.folderName === b.folderName)?.isFavorite ?? false;
                return Number(bf) - Number(af) || a.name.localeCompare(b.name, "ko");
              })
              .map((candidate) => (
                <Radio
                  key={candidate.folderName}
                  name="dummy-folder-selection"
                  category="box"
                  className="!px-4 !py-3"
                  label={candidate.name}
                  infoText={candidate.name !== candidate.folderName ? candidate.folderName : undefined}
                  value={candidate.folderName}
                  checkedValue={selectedFolderName}
                  setCheckedValue={setSelectedFolderName}
                  disabled={selectionSaving}
                  endIcon={
                    getStoredProjects().some((project) => project.folderName === candidate.folderName && project.isFavorite) ? (
                      <span className="text-amber-500" aria-label="즐겨찾기">
                        ★
                      </span>
                    ) : undefined
                  }
                />
              ))}
          </div>
          {selectionFailed && (
            <p role="alert" className="typo-caption-1 text-label-negative mt-3">
              폴더 선택을 저장하지 못했습니다. 다시 시도해 주세요.
            </p>
          )}
          <div className="mt-6 grid grid-cols-2 gap-3">
            <Btn
              category="secondary"
              variant
              disabled={selectionSaving}
              onClick={() => {
                setSelectionTarget(null);
                setOpen(true);
              }}
            >
              취소
            </Btn>
            <Btn
              category="primary"
              disabled={!selectedFolderName || selectionSaving}
              onClick={() => {
                const tranId = selectionTarget?.tranId?.trim();
                if (!tranId || !selectedFolderName || selectionSaving) return;
                setSelectionSaving(true);
                setSelectionFailed(false);
                void (async () => {
                  try {
                    const saved = await setAppProxyConfig({ mockSelection: { kind: "folder", tran: tranId, folderName: selectedFolderName } });
                    if (!saved.ok) {
                      setSelectionFailed(true);
                      return;
                    }
                    setFolderSelections(saved.config.mockTranFolderSelections ?? {});
                    setSelectionTarget(null);
                    setOpen(true);
                  } catch {
                    setSelectionFailed(true);
                  } finally {
                    setSelectionSaving(false);
                  }
                })();
              }}
            >
              {selectionSaving ? "저장 중" : "이 폴더 사용"}
            </Btn>
          </div>
        </div>
      </Modal>
      <div className="fixed right-6 z-[900] h-11 w-11" style={{ bottom: "calc(100vh - min(100vh, 1080px) + 64px)" }}>
        <Btn
          appearance="icon"
          className="bg-background-primary hover:bg-background-primary-hover text-label-common focus-visible:outline-border-primary relative h-full w-full rounded-full shadow-lg transition-[transform,box-shadow] hover:shadow-xl focus-visible:outline-1 focus-visible:outline-offset-2 motion-safe:hover:scale-105"
          aria-label={open ? "최근 요청 패널 닫기" : "최근 요청 패널 열기"}
          aria-description={!open && unreadCount > 0 ? `새 요청 ${unreadCount}개` : undefined}
          title={open ? "최근 API 요청 닫기" : "최근 API 요청"}
          aria-expanded={open}
          aria-controls={open ? "recent-requests-drawer" : undefined}
          onClick={() => {
            setQuery("");
            setOpen(!open);
          }}
        >
          {open ? <CloseIcon /> : <HistoryIcon className="h-6 w-6" color="currentColor" />}
          {!open && unreadCount > 0 ? (
            <span
              aria-hidden="true"
              className="typo-caption-1 bg-background-negative text-label-common absolute -top-2 -right-2 flex h-[22px] min-w-[22px] items-center justify-center rounded-full px-2 font-semibold"
            >
              {unreadCount > 99 ? "99+" : unreadCount}
            </span>
          ) : null}
        </Btn>
        {open && (
          <aside
            id="recent-requests-drawer"
            role="dialog"
            aria-labelledby="recent-requests-drawer-title"
            className="border-border-enabled bg-background-white absolute right-0 bottom-[68px] flex max-w-[calc(100vw-40px)] origin-bottom-right flex-col overflow-hidden rounded-[18px] border shadow-2xl motion-safe:transition-[opacity,translate] motion-safe:duration-150 starting:translate-y-2 starting:opacity-0"
            style={{
              width: expanded ? 528 : 392,
              height: expanded ? "min(100dvh, 1080px)" : "min(calc(60dvh + 40px), 600px)",
              maxHeight: "calc(min(100dvh, 1080px) - 148px)",
            }}
          >
            <header className="border-border-enabled flex shrink-0 flex-wrap items-center gap-3 border-b px-5 py-3">
              <HistoryIcon className="text-label-primary h-6 w-6" color="currentColor" />
              <h2 id="recent-requests-drawer-title" className="typo-heading-2 text-label-normal shrink-0 font-bold">
                최근 API 요청
              </h2>
              <Input
                inputRef={searchRef}
                className={expanded ? "min-w-0 flex-[1_1_210px]" : "order-last"}
                size="small"
                type="search"
                aria-label="최근 API 요청 검색"
                placeholder="트랜 ID, API 이름, 설명, 응답 이름 검색"
                value={query}
                onChange={(event) => changeQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Escape" && !event.nativeEvent.isComposing && query) {
                    event.preventDefault();
                    changeQuery("");
                  }
                }}
              />
              <Btn
                appearance="text"
                className="typo-body-2-normal text-label-neutral hover:text-label-primary ml-auto h-8 font-medium"
                onClick={() => setExpanded((value) => !value)}
              >
                {expanded ? "기본 크기" : "크게 보기"}
              </Btn>
            </header>
            <div
              ref={listRef}
              className={`min-h-0 flex-1 overflow-y-auto overscroll-contain ${visibleItems.length > 0 ? "bg-gray-50 px-4 py-3" : "flex items-center justify-center px-6 py-4"}`}
            >
              {requests.length === 0 ? (
                <div className="max-w-[280px] text-center">
                  <p className="typo-body-1-normal text-label-normal font-semibold">트랜 요청 대기 중</p>
                  <p className="typo-body-2-normal text-label-assistant mt-2 leading-relaxed">클라이언트에서 API를 사용하면 POST /api 요청의 tranId가 여기에 표시됩니다.</p>
                </div>
              ) : visibleItems.length === 0 ? (
                <p className="typo-body-2-normal text-label-neutral text-center">검색과 일치하는 요청이 없습니다.</p>
              ) : (
                <div className="space-y-6">
                  {requestGroups.map((group) => (
                    <section key={group.key} aria-labelledby={`recent-request-date-${group.key}`}>
                      <h3 id={`recent-request-date-${group.key}`} className="typo-caption-1 text-label-assistant mb-2 font-semibold">
                        {group.label}
                      </h3>
                      <div className="space-y-2">
                        {group.requests.map(({ request, apiName, description, detailHref, resultText }) => {
                          const needsFolderSelection = requiresFolderSelection(request, folderSelections);
                          return (
                            <button
                              type="button"
                              key={request.id}
                              disabled={!detailHref && !needsFolderSelection}
                              title={needsFolderSelection ? "사용할 더미 폴더 선택" : detailHref ? "API 응답 목록 열기" : undefined}
                              className={`rounded-4 bg-background-white w-full border px-4 py-3 text-left ${needsFolderSelection ? "cursor-pointer border-[#EAC579] hover:bg-[#FFF9EB]" : detailHref ? "hover:border-border-primary hover:bg-background-primary-weak cursor-pointer border-gray-200 transition-colors" : "cursor-default border-gray-200"}`}
                              onClick={() => {
                                if (needsFolderSelection) {
                                  setSelectedFolderName("");
                                  setSelectionFailed(false);
                                  setSelectionTarget(request);
                                  setOpen(false);
                                  return;
                                }
                                if (detailHref) navigateApp(detailHref);
                              }}
                            >
                              <div className="flex items-center justify-between gap-3">
                                <p className="typo-body-1-normal text-label-normal min-w-0 truncate font-bold" title={request.tranId || "트랜 ID 없음"}>
                                  {request.tranId || "트랜 ID 확인 불가"}
                                </p>
                                <span
                                  className={`typo-caption-1 shrink-0 font-semibold ${request.result === "mock" ? "text-blue-700" : request.result === "upstream" ? "text-[#087954]" : "text-red-700"}`}
                                >
                                  {resultText}
                                </span>
                              </div>
                              <div className={`typo-caption-1 text-label-neutral mt-1 flex gap-y-1 ${expanded ? "flex-wrap items-center justify-between gap-x-4" : "flex-col"}`}>
                                {apiName ? (
                                  <p className="min-w-0 truncate" title={[apiName, description].filter(Boolean).join(" · ")}>
                                    <span className="text-label-normal font-medium">{apiName}</span>
                                    {description ? <span> · {description}</span> : null}
                                  </p>
                                ) : null}
                                <div className="flex min-w-0 items-center gap-2">
                                  <span className="shrink-0 tabular-nums">
                                    {new Date(request.timestamp).toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit", second: "2-digit" })}
                                  </span>
                                  <span>·</span>
                                  <span>{request.statusCode}</span>
                                  <span>·</span>
                                  <span>{request.durationMs}ms</span>
                                  {request.responseLabel ? (
                                    <>
                                      <span>·</span>
                                      <span className="min-w-0 truncate" title={request.responseLabel}>
                                        {request.responseLabel}
                                      </span>
                                    </>
                                  ) : null}
                                </div>
                              </div>
                              {request.error ? <p className="typo-caption-1 mt-2 [overflow-wrap:anywhere] text-red-700">{request.error}</p> : null}
                              {needsFolderSelection ? (
                                <p className="typo-caption-1 mt-2 text-[#945609]">다음 요청에 사용할 더미 폴더 선택 ({request.candidateFolders?.length ?? 0}개)</p>
                              ) : null}
                            </button>
                          );
                        })}
                      </div>
                    </section>
                  ))}
                </div>
              )}
            </div>

            <footer className="border-border-enabled flex shrink-0 items-center justify-between border-t px-5 py-3">
              <span className="typo-caption-1 text-label-neutral" role="status">
                POST /api · {keyword ? `검색 결과 ${visibleItems.length}건 / 전체 ${requests.length}건` : `총 ${requests.length}건`}
              </span>
              {keyword ? (
                <Btn
                  appearance="text"
                  className="typo-body-2-normal text-label-primary hover:underline"
                  onClick={() => {
                    changeQuery("");
                    searchRef.current?.focus();
                  }}
                >
                  검색 초기화
                </Btn>
              ) : (
                <Btn
                  appearance="text"
                  className="typo-body-2-normal text-label-neutral hover:text-label-normal hover:underline"
                  disabled={requests.length === 0 || clearing}
                  onClick={() => {
                    setOpen(false);
                    setClearConfirmOpen(true);
                  }}
                >
                  {clearing ? "지우는 중" : "기록 지우기"}
                </Btn>
              )}
            </footer>
          </aside>
        )}
      </div>
    </>,
    portalTarget,
  );
}
