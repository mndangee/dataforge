"use client";

import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, type JSX } from "react";
import { createPortal } from "react-dom";

import CloseIcon from "@/assets/svg/CloseIcon";
import HistoryIcon from "@/assets/svg/HistoryIcon";
import Radio from "@/components/common/Radio";
import Btn from "@/components/common/Btn";
import Input from "@/components/common/Input";
import Modal from "@/components/common/Modal";
import { ConfirmModal, NoticeModal } from "@/components/common/modals";
import { navigateApp } from "@/libs/app-navigation";
import { folderForTran, transactionKey } from "@/libs/projects/mock-selection";
import {
  clearRecentProxyRequests,
  getAppProxyConfig,
  getMockProxyStatus,
  getRecentProxyRequests,
  getStoredProjects,
  cachedEndpoints,
  PROJECTS_CHANGED_EVENT,
  PROJECT_APIS_CHANGED_EVENT,
  setAppProxyConfig,
} from "@/libs/projects/store";

import { historyFolderPath, historyRequestPath, type MockFailure, type ProxyRequestRecord } from "@/types/proxy-request";
import { getApiDetailHref, resolveProjectApi } from "@/libs/projects/api-route";

function hasSelectedText(element: HTMLElement): boolean {
  const selection = window.getSelection();
  return Boolean(selection && !selection.isCollapsed && selection.containsNode(element, true));
}

function isNearBottom(list: HTMLDivElement | null): boolean {
  return !list || list.scrollHeight - list.scrollTop - list.clientHeight < 12;
}

function requiresFolderSelection(request: ProxyRequestRecord, selections: Record<string, string>): boolean {
  if (!request.selectionRequired || !request.tranId) return false;
  const selected = folderForTran(selections, request.tranId);
  return !request.candidateFolders?.some((folder) => folder.folderName === selected);
}

const failureMessages: Record<MockFailure, string> = {
  "missing-key": "요청에서 트랜 ID나 API 키를 찾지 못했습니다. 요청 헤더와 본문을 확인해 주세요.",
  "no-folders": "조회할 더미 폴더가 없습니다. 더미 폴더를 먼저 가져와 주세요.",
  "unknown-tran": "트랜 ID가 이 폴더에 등록되어 있는지 확인해 주세요.",
  "folder-mismatch": "다른 폴더에만 이 트랜이 있습니다. 페이지 경로와 상품 폴더를 확인해 주세요.",
  "multiple-folders": "여러 폴더에 같은 트랜이 있어 응답을 정하지 못했습니다.",
  "no-response": "API 상세에서 이 트랜에 응답을 추가해 주세요.",
  "missing-default": "요청 본문과 일치하는 응답이 없고, 대신 사용할 기본 응답이 없습니다. API 상세에서 조건 없는 로컬 응답을 추가해 주세요.",
  conditions: "요청 조건과 일치하는 응답이 없습니다. 요청 본문, URL 쿼리와 기본 응답을 확인해 주세요.",
  "variant-only": "직접 선택해야 하는 응답만 있습니다. API 상세에서 사용할 응답을 선택해 주세요.",
  "invalid-json": "저장된 응답이 비어 있거나 JSON 형식이 올바르지 않습니다.",
  "store-unavailable": "응답 파일을 읽지 못했습니다. 파일 형식과 읽기 권한을 확인해 주세요.",
  disabled: "더미 응답이 꺼져 있습니다. 연결 설정을 확인해 주세요.",
  "mock-unavailable": "더미 서버에 연결할 수 없습니다. 연결 상태와 내부 포트를 확인해 주세요.",
  denied: "이 요청의 출처가 허용되지 않았습니다. 연결한 주소를 확인해 주세요.",
  "too-large": "요청 본문이 10MB를 초과해 처리하지 못했습니다.",
  internal: "더미 응답을 처리하는 중 오류가 발생했습니다. 연결 상태를 확인해 주세요.",
};

function usedSavedResponse(request: ProxyRequestRecord): boolean {
  return request.result === "mock" && request.statusCode < 400;
}

const badgeStyles = {
  "로컬 응답": "border-[#96DCC4] bg-[#E8F8F1] text-[#096447]",
  "테스트 응답": "border-[#6441BC] bg-[#6441BC] text-[#FFFFFF]",
  "에러 응답": "border-[#F2BDCA] bg-[#FFF0F3] text-[#A31D40]",
  "저장된 응답": "border-[#CBD5E1] bg-[#F1F5F9] text-[#334155]",
  "선택 필요": "border-[#F0CB80] bg-[#FFF6E0] text-[#854700]",
  "조건 불일치": "border-[#F0CB80] bg-[#FFF6E0] text-[#854700]",
  "연결 실패": "border-[#F2BDCA] bg-[#FFF0F3] text-[#A31D40]",
};

type RequestSummary = { resultText: keyof typeof badgeStyles; reason?: string; serverResult?: string; searchAlias?: string };

function describeRequest(request: ProxyRequestRecord): RequestSummary {
  if (usedSavedResponse(request)) {
    if (request.editorType === "test") return { resultText: "테스트 응답" };
    if (request.editorType === "error") return { resultText: "에러 응답" };
    return { resultText: request.editorType === "default" ? "로컬 응답" : "저장된 응답" };
  }
  const failure = request.mockFailure ?? (request.selectionRequired ? "multiple-folders" : undefined);
  const reason = failure ? failureMessages[failure] : undefined;
  let serverResult: string | undefined;
  if (request.result === "upstream") serverResult = "프로젝트 서버에서 응답";
  else if (request.error?.includes("ECONNREFUSED")) serverResult = "프로젝트 서버가 연결을 거부했습니다. 서버 실행 여부와 포트를 확인해 주세요.";
  else if (request.statusCode === 499 || request.error?.includes("연결이 끊겼습니다")) serverResult = "응답을 모두 보내기 전에 연결이 끊겼습니다.";
  else if (request.statusCode === 502) serverResult = "프로젝트 서버에서 응답을 받지 못했습니다.";
  // 헤더가 먼저 전송된 뒤 끊긴 요청은 상태 코드가 200이어도 전송 실패다.
  const transmissionFailed = request.statusCode === 499 || (request.result === "error" && Boolean(request.error));
  if (failure && ["no-folders", "unknown-tran", "folder-mismatch", "no-response"].includes(failure)) {
    return {
      resultText: "연결 실패",
      reason: failure === "no-folders" ? reason : "해당 폴더에 해당 더미데이터가 없습니다. " + failureMessages[failure],
      serverResult,
      searchAlias: "더미 없음",
    };
  }
  if (failure === "missing-default") {
    return { resultText: transmissionFailed ? "연결 실패" : "조건 불일치", reason, serverResult, searchAlias: "디폴트 응답 없음 기본 응답 없음" };
  }
  if (!transmissionFailed && failure) {
    if (failure === "conditions") return { resultText: "조건 불일치", reason, serverResult };
    if (failure === "multiple-folders" || failure === "variant-only") return { resultText: "선택 필요", reason, serverResult };
  }
  return {
    resultText: "연결 실패",
    reason: reason ?? (serverResult && request.result === "error" ? undefined : "더미를 불러오지 못했습니다. 이 기록에는 상세 사유가 없습니다."),
    serverResult,
  };
}

type RequestItem = RequestSummary & {
  request: ProxyRequestRecord;
  apiName?: string;
  folderPath?: string;
  description?: string;
  detailHref: string | null;
  searchText: string;
};

// 검색용 이름은 폴더와 무관하게 찾되, 실제 응답을 보낸 API만 이동 대상으로 삼는다.
type HistoryNames = Map<string, Set<string>>;

function collectHistoryNames(metadata: [string, string][]): HistoryNames {
  const names: HistoryNames = new Map();
  const add = (tran?: string, name?: string): void => {
    if (!tran || !name?.trim()) return;
    const key = transactionKey(tran);
    if (key === transactionKey(name)) return;
    const values = names.get(key) ?? new Set<string>();
    values.add(name.trim());
    names.set(key, values);
  };
  for (const project of getStoredProjects()) {
    for (const api of cachedEndpoints(project.id)) add(api.tran, api.name);
  }
  for (const [tran, name] of metadata) add(tran, name);
  return names;
}

function getRequestItem(request: ProxyRequestRecord, names: HistoryNames): RequestItem {
  const saved = usedSavedResponse(request);
  const api = saved && request.apiSource !== null ? resolveProjectApi(request.apiSource ?? { apiName: request.apiName, tranId: request.tranId }) : null;
  // 이전 기록은 저장된 ID로 확인한다. 현재의 사용 설정으로 과거 응답 폴더를 추정하지 않는다.
  const source = request.folderPath ? undefined : (api?.project ?? (request.apiSource && getStoredProjects().find((item) => item.id === request.apiSource?.projectId)));
  const folderPath = request.folderPath ?? (source ? historyFolderPath(source) : undefined);
  const knownNames = !saved && request.tranId ? names.get(transactionKey(request.tranId)) : undefined;
  const apiName = knownNames?.size ? [...knownNames].join(" · ") : (api?.endpoint.name ?? request.apiName);
  const description = api?.endpoint.description;
  const detailHref = api ? getApiDetailHref(api.project.id, api.endpoint) : null;
  const summary = describeRequest(request);
  const searchText = [
    request.tranId,
    folderPath,
    apiName,
    description,
    request.responseLabel,
    summary.resultText,
    summary.reason,
    summary.searchAlias,
    summary.serverResult,
    request.statusCode,
    request.error,
  ]
    .join(" ")
    .normalize()
    .toLowerCase();
  return { request, apiName, folderPath, description, detailHref, ...summary, searchText };
}

type RequestDateGroup = { key: string; label: string; requests: (RequestItem & { transition?: Date })[] };
const HISTORY_PAGE_SIZE = 100;
const RECENT_REQUESTS_SEEN_AT_KEY = "dataforge-recent-requests-seen-at";

function groupRequestsByDate(requests: RequestItem[]): RequestDateGroup[] {
  const now = new Date();
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const yesterdayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1).getTime();
  const groups = new Map<string, RequestDateGroup>();
  const seenPages = new Set<string>();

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
    // 같은 화면의 느린 응답이 뒤늦게 도착해도 구분선을 다시 그리지 않는다.
    const page = item.request.pageGroup;
    if (!group) seenPages.clear();
    const pageBreak = Boolean(page && seenPages.size && !seenPages.has(page));
    if (page) seenPages.add(page);
    const entry = { ...item, transition: pageBreak ? date : undefined };
    if (group) group.requests.push(entry);
    else groups.set(key, { key, label, requests: [entry] });
  }

  return [...groups.values()];
}

export default function RecentRequestsDrawer(): JSX.Element {
  const [open, setOpen] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [query, setQuery] = useState("");
  const [visibleCount, setVisibleCount] = useState(HISTORY_PAGE_SIZE);
  const listRef = useRef<HTMLDivElement>(null);
  const scrollAnchor = useRef<{ first: Element; top: number } | null>(null);
  const latestRequests = useRef<ProxyRequestRecord[]>([]);
  const followLatest = useRef(true);
  const searchRef = useRef<HTMLInputElement>(null);
  const [portalTarget, setPortalTarget] = useState<HTMLElement | null>(null);
  const [requests, setRequests] = useState<ProxyRequestRecord[]>([]);
  const [historyUnavailable, setHistoryUnavailable] = useState(false);
  const [listeningPort, setListeningPort] = useState<number | null | undefined>(undefined);
  const [clearing, setClearing] = useState(false);
  const [seenThroughMs, setSeenThroughMs] = useState(0);
  const [clearConfirmOpen, setClearConfirmOpen] = useState(false);
  const [clearErrorOpen, setClearErrorOpen] = useState(false);
  const [folderSelections, setFolderSelections] = useState<Record<string, string>>({});
  const [selectionTarget, setSelectionTarget] = useState<ProxyRequestRecord | null>(null);
  const [folderQuery, setFolderQuery] = useState("");
  const [selectedFolderName, setSelectedFolderName] = useState("");
  const [selectionSaving, setSelectionSaving] = useState(false);
  const [selectionFailed, setSelectionFailed] = useState(false);

  useEffect(() => {
    setPortalTarget(document.body);
    const saved = Number(window.localStorage.getItem(RECENT_REQUESTS_SEEN_AT_KEY));
    if (Number.isFinite(saved) && saved > 0) setSeenThroughMs(saved);
  }, []);

  useEffect(() => {
    let disposed = false;
    let requestId = 0;
    let scheduled: number | undefined;
    const reload = async (): Promise<void> => {
      const id = ++requestId;
      const previous = latestRequests.current;
      const next = await getRecentProxyRequests(previous);
      if (disposed || id !== requestId) return;
      setHistoryUnavailable(next === null);
      if (!next || next === previous) return;
      latestRequests.current = next;
      followLatest.current = isNearBottom(listRef.current);
      if (!followLatest.current && previous.length) {
        const added = next.findIndex((request) => request.id === previous[0].id);
        if (added > 0) setVisibleCount((count) => Math.min(next.length, count + added));
      }
      // 저장과 IPC는 최신순을 유지하고, 채팅형 목록에서만 최신 요청을 아래에 쌓는다.
      setRequests(next.filter(({ method, path }) => historyRequestPath(method, path)).reverse());
    };
    const schedule = (): void => {
      if (scheduled !== undefined) return;
      scheduled = window.setTimeout(() => {
        scheduled = undefined;
        void reload();
      }, 50);
    };
    const refresh = (): void => {
      void reload();
      if (!open) return;
      // 기록 조회가 디스크 설정 읽기나 서버 상태 확인을 기다리지 않도록 한다.
      void getAppProxyConfig().then((config) => {
        if (!disposed) setFolderSelections(config.mockTranFolderSelections ?? {});
      });
      void getMockProxyStatus().then((status) => {
        if (!disposed) setListeningPort(status?.interceptGateway?.listening ? status.interceptGateway.port : null);
      });
    };
    const unsubscribe = window.api?.projects?.onRequestHistoryChanged?.(schedule);
    window.addEventListener("focus", refresh);
    refresh();
    // 백그라운드에서 알림을 놓치거나 이전 preload를 사용해도 다음 조회에서 복원한다.
    const timer = window.setInterval(refresh, unsubscribe ? 5000 : 1500);
    return () => {
      disposed = true;
      window.clearTimeout(scheduled);
      window.clearInterval(timer);
      window.removeEventListener("focus", refresh);
      unsubscribe?.();
    };
  }, [open]);

  const changeQuery = (value: string): void => {
    setQuery(value);
    setVisibleCount(HISTORY_PAGE_SIZE);
    scrollAnchor.current = null;
    followLatest.current = true;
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
    const newestTimestamp = Date.parse(requests[requests.length - 1].timestamp);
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
      latestRequests.current = [];
      setRequests([]);
      setVisibleCount(HISTORY_PAGE_SIZE);
      setOpen(true);
    } else {
      setClearErrorOpen(true);
    }
    setClearing(false);
  };

  const [metadata, setMetadata] = useState<[string, string][]>([]);
  const needsNames = open && requests.some((request) => request.tranId && !usedSavedResponse(request));
  useEffect(() => {
    if (!open) return;
    let version = 0;
    const changed = (): void => {
      const current = ++version;
      const source = (needsNames && window.api?.projects?.getHistoryApiNames?.()) || Promise.resolve([]);
      void source
        .catch(() => [])
        .then((pairs) => {
          if (version === current) setMetadata(pairs);
        });
    };
    changed();
    window.addEventListener(PROJECTS_CHANGED_EVENT, changed);
    window.addEventListener(PROJECT_APIS_CHANGED_EVENT, changed);
    return () => {
      version++;
      window.removeEventListener(PROJECTS_CHANGED_EVENT, changed);
      window.removeEventListener(PROJECT_APIS_CHANGED_EVENT, changed);
    };
  }, [open, needsNames]);

  const keyword = query.trim().normalize().toLowerCase();
  const searching = Boolean(keyword);
  // 일반 목록은 보이는 범위만 변환하고, 검색은 보관 중인 전체 기록에서 찾는다.
  const catalog = useMemo(() => (open ? collectHistoryNames(metadata) : new Map<string, Set<string>>()), [open, metadata]);
  const describe = useMemo(() => {
    const names = new Map(catalog);
    if (open) {
      for (const { tranId, apiName } of requests) {
        if (!tranId || !apiName) continue;
        const key = transactionKey(tranId);
        if (key !== transactionKey(apiName) && !names.get(key)?.has(apiName)) names.set(key, new Set([...(names.get(key) ?? []), apiName]));
      }
    }
    return (request: ProxyRequestRecord): RequestItem => getRequestItem(request, names);
  }, [open, requests, catalog]);
  const searchIndex = useMemo(() => (open && searching ? requests.map(describe) : []), [open, searching, requests, describe]);
  const matches = useMemo(() => searchIndex.filter((item) => item.searchText.includes(keyword)), [searchIndex, keyword]);
  const matchCount = searching ? matches.length : requests.length;
  const visibleItems = useMemo(() => {
    if (!open) return [];
    return searching ? matches.slice(-visibleCount) : requests.slice(-visibleCount).map(describe);
  }, [open, searching, matches, requests, visibleCount, describe]);
  const requestGroups = useMemo(() => groupRequestsByDate(visibleItems), [visibleItems]);
  const latestId = visibleItems.at(-1)?.request.id;

  const onListScroll = (): void => {
    const list = listRef.current;
    if (!list) return;
    followLatest.current = isNearBottom(list);
    if (list.scrollTop > 48 || visibleCount >= matchCount || scrollAnchor.current) return;
    const first = list.querySelector("section button");
    if (!first) return;
    scrollAnchor.current = { first, top: first.getBoundingClientRect().top };
    setVisibleCount((count) => count + HISTORY_PAGE_SIZE);
  };

  useLayoutEffect(() => {
    const list = listRef.current;
    const anchor = scrollAnchor.current;
    scrollAnchor.current = null;
    if (!open || !list) {
      followLatest.current = true;
      return;
    }
    if (anchor && list.contains(anchor.first)) {
      // 날짜·화면 전환 헤더와 가변 높이 카드가 추가돼도 읽던 요청은 같은 위치에 둔다.
      list.scrollTop += anchor.first.getBoundingClientRect().top - anchor.top;
    } else if (followLatest.current && !hasSelectedText(list)) {
      list.scrollTop = list.scrollHeight;
    }
  }, [open, expanded, query, latestId, visibleCount, metadata]);
  const unreadCount = requests.filter((request) => new Date(request.timestamp).getTime() > seenThroughMs).length;

  const folderChoices = useMemo(() => {
    if (!selectionTarget) return [];
    const folders = new Map(getStoredProjects().map((project) => [project.folderName, project]));
    const filter = folderQuery.trim().normalize().toLowerCase();
    return (selectionTarget.candidateFolders ?? [])
      .map(({ name, folderName }) => {
        const folder = folders.get(folderName);
        const route = folder?.importRoute;
        const path = route?.directory ? [route.rootName, route.directory].filter(Boolean).join("/") : folderName;
        return { name, folderName, path, favorite: Boolean(folder?.isFavorite) };
      })
      .filter(({ name, path, folderName }) => [name, path, folderName].some((value) => value.normalize().toLowerCase().includes(filter)))
      .sort((a, b) => Number(b.favorite) - Number(a.favorite) || a.name.localeCompare(b.name, "ko"));
  }, [selectionTarget, folderQuery]);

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
          <Input
            className="mt-4"
            type="search"
            size="small"
            aria-label="사용할 더미 폴더 검색"
            placeholder="폴더 이름 또는 경로 검색"
            value={folderQuery}
            disabled={selectionSaving}
            onChange={(event) => {
              setFolderQuery(event.target.value);
              setSelectedFolderName("");
            }}
          />
          <div className="mt-3 max-h-[min(36vh,300px)] space-y-2 overflow-y-auto overscroll-contain p-1">
            {folderChoices.length === 0 && <p className="typo-body-2-normal text-label-neutral py-4 text-center">검색과 일치하는 폴더가 없습니다.</p>}
            {folderChoices.map((candidate) => (
              <Radio
                key={candidate.folderName}
                name="dummy-folder-selection"
                category="box"
                className="!px-4 !py-3"
                label={candidate.name}
                infoText={candidate.name !== candidate.path ? candidate.path : undefined}
                value={candidate.folderName}
                checkedValue={selectedFolderName}
                setCheckedValue={setSelectedFolderName}
                disabled={selectionSaving}
                endIcon={
                  candidate.favorite ? (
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
          className="bg-background-primary text-label-common hover:bg-background-primary-hover focus-visible:outline-border-primary relative h-full w-full rounded-full shadow-lg transition-[transform,box-shadow] hover:shadow-xl focus-visible:outline-1 focus-visible:outline-offset-2 motion-safe:hover:scale-105"
          aria-label={open ? "최근 요청 패널 닫기" : "최근 요청 패널 열기"}
          aria-description={!open && unreadCount > 0 ? `새 요청 ${unreadCount}개` : undefined}
          title={open ? "최근 API 요청 닫기" : "최근 API 요청"}
          aria-expanded={open}
          aria-controls={open ? "recent-requests-drawer" : undefined}
          onClick={() => {
            changeQuery("");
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
                placeholder="트랜 ID, 폴더, API, 응답, 실패 사유 검색"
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
                onClick={() => {
                  followLatest.current = isNearBottom(listRef.current);
                  setExpanded((value) => !value);
                }}
              >
                {expanded ? "기본 크기" : "크게 보기"}
              </Btn>
            </header>
            {historyUnavailable && (
              <p role="alert" className="typo-caption-1 border-b border-[#F4D38C] bg-[#FFF9EB] px-5 py-2 text-[#805000]">
                기록을 불러오지 못했습니다. 잠시 후 자동으로 다시 확인합니다.
              </p>
            )}
            <div
              ref={listRef}
              onScroll={onListScroll}
              className={`min-h-0 flex-1 overflow-y-auto overscroll-contain select-text ${visibleItems.length > 0 ? "bg-gray-50 px-4 py-3" : "flex items-center justify-center px-6 py-4"}`}
            >
              {requests.length === 0 ? (
                <div className="max-w-[280px] text-center">
                  <p className="typo-body-1-normal text-label-normal font-semibold">
                    {historyUnavailable ? "기록 조회 실패" : listeningPort === null ? "더미 응답 연결이 꺼져 있습니다" : "트랜 요청 대기 중"}
                  </p>
                  <p className="typo-body-2-normal text-label-neutral mt-2 leading-relaxed">
                    {historyUnavailable
                      ? "앱과의 연결을 확인해 주세요."
                      : listeningPort === null
                        ? "메인에서 더미 응답을 연결한 뒤 API를 호출해 주세요."
                        : listeningPort
                          ? `현재 ${listeningPort}번 포트에서 요청을 기다립니다. 브라우저가 이 포트로 API 요청을 보내는지 확인해 주세요.`
                          : "API를 호출하면 요청한 트랜이 여기에 표시됩니다."}
                  </p>
                </div>
              ) : visibleItems.length === 0 ? (
                <p className="typo-body-2-normal text-label-neutral text-center">검색과 일치하는 요청이 없습니다.</p>
              ) : (
                <div className="space-y-6">
                  {matchCount > visibleItems.length && <p className="typo-caption-1 text-label-neutral text-center">위로 스크롤하면 이전 기록을 볼 수 있습니다.</p>}
                  {requestGroups.map((group) => (
                    <section key={group.key} aria-labelledby={`recent-request-date-${group.key}`}>
                      <h3 id={`recent-request-date-${group.key}`} className="typo-caption-1 text-label-assistant mb-2 font-semibold">
                        {group.label}
                      </h3>
                      <div className="flex flex-col gap-2">
                        {group.requests.map(({ request, apiName, folderPath, description, detailHref, resultText, reason, serverResult, transition }) => {
                          const needsFolderSelection = requiresFolderSelection(request, folderSelections);
                          return (
                            <Fragment key={request.id}>
                              {transition && (
                                <div
                                  role="separator"
                                  aria-label="페이지 전환"
                                  className="typo-caption-1 rounded-5 text-label-common my-3 flex h-9 w-full items-center gap-3 bg-[#475569] px-4 font-semibold"
                                >
                                  <span className="h-[2px] flex-1 rounded-full bg-[#A8B7CA]" />
                                  화면 전환
                                  <time dateTime={transition.toISOString()} title="첫 요청 시각" className="font-medium text-[#E2E8F0] tabular-nums">
                                    {transition.toTimeString().slice(0, 8)}
                                  </time>
                                  <span className="h-[2px] flex-1 rounded-full bg-[#A8B7CA]" />
                                </div>
                              )}
                              <Btn
                                appearance="text"
                                disabled={!detailHref && !needsFolderSelection}
                                title={needsFolderSelection ? "사용할 더미 폴더 선택" : detailHref ? "API 응답 목록 열기" : undefined}
                                className={`rounded-4 bg-background-white w-full border px-4 py-3 text-left select-text! disabled:cursor-text! disabled:opacity-100! ${needsFolderSelection ? "cursor-pointer border-[#EAC579] hover:bg-[#FFF9EB]" : detailHref ? "hover:border-border-primary hover:bg-background-primary-weak cursor-pointer border-gray-200 transition-colors" : "cursor-default border-gray-200"}`}
                                onClick={(event) => {
                                  // 드래그를 끝낼 때 발생하는 클릭과 키보드로 실행하는 클릭을 구분한다.
                                  if (event.detail > 0 && hasSelectedText(event.currentTarget)) return;
                                  if (needsFolderSelection) {
                                    setFolderQuery("");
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
                                  <p className="typo-body-2-normal text-label-normal min-w-0 truncate font-semibold" title={request.tranId || "트랜 ID 없음"}>
                                    {request.tranId || "트랜 ID 확인 불가"}
                                  </p>
                                  <span
                                    className={`inline-flex h-[20px] shrink-0 items-center rounded-full border px-3 text-[11px] leading-none font-semibold ${badgeStyles[resultText]}`}
                                  >
                                    {resultText}
                                  </span>
                                </div>
                                <div className={`typo-caption-1 text-label-neutral mt-1 flex gap-y-1 ${expanded ? "flex-wrap items-center justify-between gap-x-4" : "flex-col"}`}>
                                  {folderPath && (
                                    <p className="flex min-w-0 items-center gap-2" title={folderPath}>
                                      <span className="shrink-0">{usedSavedResponse(request) ? "응답 폴더" : "조회 폴더"}</span>
                                      <span className="text-label-normal min-w-0 truncate text-left font-medium" dir="rtl">
                                        <bdi dir="ltr">{folderPath}</bdi>
                                      </span>
                                    </p>
                                  )}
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
                                {reason ? <p className="typo-caption-1 text-label-normal mt-2 break-keep [overflow-wrap:anywhere]">{reason}</p> : null}
                                {serverResult ? <p className="typo-caption-1 text-label-neutral mt-1 break-keep">{serverResult}</p> : null}
                                {needsFolderSelection ? (
                                  <p className="typo-caption-1 mt-2 text-[#945609]">다음 요청에 사용할 더미 폴더 선택 ({request.candidateFolders?.length ?? 0}개)</p>
                                ) : null}
                              </Btn>
                            </Fragment>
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
                {keyword ? `검색 결과 ${matchCount}건 / 전체 ${requests.length}건` : `총 ${requests.length}건`}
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
