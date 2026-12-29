"use client";

// React
import Btn from "@/components/common/Btn";
import { useCallback, useEffect, useMemo, useState } from "react";

// Assets
import EditIcon from "@/assets/svg/EditIcon";
import DeleteIcon from "@/assets/svg/DeleteIcon";
import ExpandArrowIcon from "@/assets/svg/ExpandArrowIcon";

// Components
import ResponseEditButton from "@/components/api/ResponseEditButton";
import MethodTag from "@/components/common/MethodTag";
import DropDown from "@/components/common/DropDown";
import { DeleteApiModal, NoticeModal } from "@/components/common/modals";
import Table from "@/components/shared/Table";

// Libs
import { getApiDetailHref, getApiEditorHref } from "@/libs/projects/api-route";
import { navigateApp } from "@/libs/app-navigation";
import {
  formatApiEndpointTableDate,
  getSavedApiResponsesForProjectApi,
  PROJECT_API_RESPONSES_CHANGED_EVENT,
  sortApiEndpointsByCreatedAt,
  sortApiEndpointsByModifiedAt,
} from "@/libs/projects/store";
import type { SavedApiResponseRow } from "@/libs/projects/store";
import { compareResponseConditions, responseConditionSignature } from "@/libs/projects/response-condition";
import { activeResponseForDisplay } from "@/libs/projects/mock-selection";
import { useMockResponseSelection } from "@/libs/projects/use-mock-selection";

// Types
import type { ApiEndpoint } from "@/types";
import type { Project } from "@/types";
import type { TableHeaderType } from "@/types/commonType";

type HttpMethod = "GET" | "POST" | "PUT" | "DELETE" | "PATCH";
type CreatedSortOption = { value: string; order: "asc" | "desc" };

const CREATED_SORT_OPTIONS: CreatedSortOption[] = [
  { value: "오래된 순", order: "asc" },
  { value: "최근 생성 순", order: "desc" },
];

const apiHeaderRowClass = "typo-body-2-normal border-border-enabled bg-gray-50 text-label-normal flex min-h-12 items-center rounded-t-4 border-b font-semibold";

const apiBodyRowClass = "items-center typo-body-2-normal border-b border-gray-100 text-label-normal flex min-h-14 max-h-none border-t-0 py-3 last:rounded-b-4 last:border-b-0";

interface ApiEndpointsTableProps {
  endpoints: ApiEndpoint[];
  project: Project;
  onListChange?: () => void;
  onEdit: (row: ApiEndpoint) => void;
}

function buildHeader(params: {
  projectId: string;
  onEdit: (row: ApiEndpoint) => void;
  requestDelete: (row: ApiEndpoint) => void;
  onModifiedSortClick: () => void;
  sortField: "created" | "modified";
  modifiedOrder: "asc" | "desc";
  getResponses: (apiName: string) => SavedApiResponseRow[];
  expandedApiId: string | null;
  toggleExpanded: (apiId: string) => void;
}): TableHeaderType[] {
  const { onEdit, requestDelete, onModifiedSortClick, sortField, modifiedOrder, getResponses, expandedApiId, toggleExpanded } = params;

  return [
    {
      value: "method",
      name: "메서드",
      width: "8%",
      textAlign: "center",
      cellClassName: "flex items-center justify-center",
      render: (row) => <MethodTag method={row.method as HttpMethod} className="inline-flex min-w-0" />,
    },
    {
      value: "name",
      name: "API 이름",
      width: "16%",
      textAlign: "left",
      cellClassName: "min-w-0 overflow-hidden",
      render: (row) => (
        <a
          href={getApiDetailHref(params.projectId, row)}
          className="typo-body-2-normal hover:text-label-normal block max-w-full min-w-0 cursor-pointer truncate hover:underline"
          title={row.name || undefined}
        >
          {row.name || "—"}
        </a>
      ),
    },
    {
      value: "tran",
      name: "트랜 이름",
      width: "18%",
      textAlign: "left",
      cellClassName: "min-w-0 overflow-hidden",
      render: (row) => (
        <span className="typo-body-2-normal block max-w-full min-w-0 truncate font-medium" title={row.tran?.trim() || undefined}>
          {row.tran?.trim() ? row.tran : "—"}
        </span>
      ),
    },
    {
      value: "responses",
      name: "응답",
      width: "24%",
      textAlign: "left",
      cellClassName: "min-w-0",
      render: (row) => {
        const responses = getResponses(row.name || "");
        const counts = responses.reduce(
          (acc, response) => {
            acc[response.editorType] += 1;
            if (response.queryParams && Object.keys(response.queryParams).length > 0) acc.conditional += 1;
            return acc;
          },
          { default: 0, test: 0, error: 0, conditional: 0 },
        );
        if (responses.length === 0) return <span className="typo-caption-1 text-label-assistant">응답 없음</span>;
        return (
          <button
            type="button"
            onClick={() => toggleExpanded(row.id)}
            className="flex min-w-0 cursor-pointer flex-wrap items-center gap-1 rounded-3 text-left hover:bg-gray-50"
            title={`전체 응답 ${responses.length}개 · ${expandedApiId === row.id ? "접기" : "펼치기"}`}
            aria-expanded={expandedApiId === row.id}
          >
            {counts.default > 0 ? <span className="typo-body-2-normal font-semibold text-gray-700">로컬 {counts.default}</span> : null}
            {counts.default > 0 && (counts.test > 0 || counts.error > 0 || counts.conditional > 0) ? <span className="typo-body-2-normal text-gray-300">·</span> : null}
            {counts.test > 0 ? <span className="typo-body-2-normal font-semibold text-blue-700">테스트 {counts.test}</span> : null}
            {counts.test > 0 && (counts.error > 0 || counts.conditional > 0) ? <span className="typo-body-2-normal text-gray-300">·</span> : null}
            {counts.error > 0 ? <span className="typo-body-2-normal font-semibold text-red-700">에러 {counts.error}</span> : null}
            {counts.error > 0 && counts.conditional > 0 ? <span className="typo-body-2-normal text-gray-300">·</span> : null}
            {counts.conditional > 0 ? <span className="typo-body-2-normal font-semibold text-violet-700">조건 {counts.conditional}</span> : null}
            <ExpandArrowIcon className={`text-label-assistant ml-1 h-[7px] w-3 transition-transform ${expandedApiId === row.id ? "rotate-180" : ""}`} />
          </button>
        );
      },
    },
    {
      value: "description",
      name: "설명",
      width: "14%",
      textAlign: "left",
      cellClassName: "min-w-0 overflow-hidden",
      render: (row) => (
        <span className="typo-body-2-normal block max-w-full min-w-0 truncate" title={row.description || undefined}>
          {row.description || "—"}
        </span>
      ),
    },
    {
      value: "lastModified",
      name: (
        <button
          type="button"
          onClick={onModifiedSortClick}
          className="typo-body-2-normal text-label-normal -mx-1 flex cursor-pointer items-center gap-1 rounded px-1 text-left font-semibold hover:underline"
        >
          <span>마지막 변경일</span>
          {sortField === "modified" ? (
            <span className="text-label-assistant font-normal" aria-hidden>
              {modifiedOrder === "asc" ? "↑" : "↓"}
            </span>
          ) : null}
        </button>
      ),
      width: "12%",
      textAlign: "left",
      render: (row) => <span className="whitespace-nowrap">{formatApiEndpointTableDate(row.updatedAt ?? row.lastModified)}</span>,
    },
    {
      value: "actions",
      name: "작업",
      width: "8%",
      textAlign: "left",
      cellClassName: "flex items-center",
      render: (row) => (
        <div className="flex items-center justify-end gap-3">
          <Btn
            appearance="icon"
            className="hover:text-label-primary focus-visible:text-label-primary h-7 w-7 rounded p-1.5 text-[#94A3B8] transition-colors"
            aria-label="수정"
            onClick={() => onEdit(row)}
          >
            <EditIcon />
          </Btn>
          <Btn
            appearance="icon"
            className="hover:text-label-neutral h-7 w-7 rounded p-1.5 text-[#94A3B8] transition-colors"
            aria-label="삭제"
            onClick={() => requestDelete(row)}
          >
            <DeleteIcon />
          </Btn>
        </div>
      ),
    },
  ];
}

export default function ApiEndpointsTable({ endpoints, project, onListChange, onEdit }: ApiEndpointsTableProps): React.JSX.Element {
  const [deleteTarget, setDeleteTarget] = useState<ApiEndpoint | null>(null);
  const [sortField, setSortField] = useState<"created" | "modified">("created");
  const [createdSort, setCreatedSort] = useState<"asc" | "desc">("asc");
  const [modifiedSort, setModifiedSort] = useState<"asc" | "desc">("desc");
  const [noticeOpen, setNoticeOpen] = useState(false);
  const [noticeMessage, setNoticeMessage] = useState("");
  const [responsesTick, setResponsesTick] = useState(0);
  const [expandedApiId, setExpandedApiId] = useState<string | null>(null);

  const sortedEndpoints = useMemo(() => {
    if (sortField === "created") return sortApiEndpointsByCreatedAt(endpoints, createdSort);
    return sortApiEndpointsByModifiedAt(endpoints, modifiedSort);
  }, [endpoints, sortField, createdSort, modifiedSort]);

  const onModifiedHeaderClick = useCallback(() => {
    if (sortField === "modified") {
      setModifiedSort((d) => (d === "asc" ? "desc" : "asc"));
    } else {
      setModifiedSort("desc");
    }
    setSortField("modified");
  }, [sortField]);
  useEffect(() => {
    const onResponsesChanged = (): void => setResponsesTick((tick) => tick + 1);
    window.addEventListener(PROJECT_API_RESPONSES_CHANGED_EVENT, onResponsesChanged);
    return () => window.removeEventListener(PROJECT_API_RESPONSES_CHANGED_EVENT, onResponsesChanged);
  }, []);

  const showNotice = useCallback((message: string) => {
    setNoticeMessage(message);
    setNoticeOpen(true);
  }, []);

  const { config, saving, updateSelection } = useMockResponseSelection(showNotice);

  const header = useMemo(
    () =>
      buildHeader({
        projectId: project.id,
        onEdit,
        requestDelete: (row) => setDeleteTarget(row),
        onModifiedSortClick: onModifiedHeaderClick,
        sortField,
        modifiedOrder: modifiedSort,
        getResponses: (apiName) => getSavedApiResponsesForProjectApi(project.id, apiName),
        expandedApiId,
        toggleExpanded: (apiId) => setExpandedApiId((current) => current === apiId ? null : apiId),
      }),
    [onEdit, onModifiedHeaderClick, sortField, modifiedSort, project.id, responsesTick, expandedApiId],
  );

  const renderExpandedResponses = (endpoint: ApiEndpoint): React.JSX.Element | null => {
    if (expandedApiId !== endpoint.id) return null;
    const responses = getSavedApiResponsesForProjectApi(project.id, endpoint.name);
    const api = { project, endpoint };
    const activeValue = activeResponseForDisplay(config, api);
    const activeResponse = responses.find((response) => response.value === activeValue);
    const conditionMeta = responses.map((response) => {
      return {
        response,
        conditionCount: Object.keys(response.queryParams ?? {}).length,
        signature: responseConditionSignature(response) ?? "",
      };
    });
    const rankedConditions = conditionMeta
      .filter((item) => item.conditionCount > 0)
      .sort((a, b) => compareResponseConditions(a.response, b.response));
    const priorityByValue = new Map(rankedConditions.map((item, index) => [item.response.value, index + 1]));
    const duplicateConditionCounts = rankedConditions.reduce((counts, item) => {
      counts.set(item.signature, (counts.get(item.signature) ?? 0) + 1);
      return counts;
    }, new Map<string, number>());
    return (
      <div className="bg-gray-50 px-6 py-4 pl-[68px]">
        <div className="mb-3 flex items-center justify-between gap-3">
          <div>
            <p className="typo-body-2-normal text-label-normal font-semibold">
              {endpoint.tran || endpoint.name} 응답 {responses.length}개
            </p>
            {config && responses.length > 0 && (
              <p className="typo-caption-1 text-label-assistant mt-1">
                {activeResponse ? "선택을 해제할 때까지 지정한 응답을 사용합니다." : "자동 선택 · 요청 본문, URL 쿼리, 기본 응답 순으로 확인합니다."}
              </p>
            )}
          </div>
          <Btn appearance="text" className="typo-caption-1 text-label-primary hover:underline" onClick={() => navigateApp(getApiDetailHref(project.id, endpoint))}>
            API 상세 보기
          </Btn>
        </div>
        <div className="space-y-2">
          {conditionMeta.map(({ response, conditionCount, signature }) => {
            const isActive = activeValue === response.value;
            const queryText = Object.entries(response.queryParams ?? {}).map(([key, value]) => `${key}=${value}`).join(" · ");
            const isDuplicateCondition = conditionCount > 0 && (duplicateConditionCounts.get(signature) ?? 0) > 1;
            const conditionPriority = priorityByValue.get(response.value);
            return (
              <div key={response.value} className={`rounded-3 flex flex-wrap items-center gap-3 border px-4 py-3 ${isActive ? "border-emerald-300 bg-emerald-50" : "border-border-enabled bg-background-white"}`}>
                <span
                  className={`typo-caption-1 rounded-8 inline-flex min-w-[80px] justify-center px-4 py-2 text-center font-bold ${
                    response.editorType === "error"
                      ? "bg-red-100 text-red-800"
                      : response.editorType === "test"
                        ? "bg-blue-100 text-blue-800"
                        : "bg-gray-100 text-gray-800"
                  }`}
                >
                  {response.editorType === "default" ? "로컬" : response.editorType === "test" ? "테스트" : "에러"}
                </span>
                <div className="min-w-[180px] flex-1">
                  <p className="typo-body-2-normal text-label-normal font-medium">{response.label || "이름 없는 응답"}</p>
                  {response.description ? <p className="typo-caption-1 text-label-assistant mt-0.5">{response.description}</p> : null}
                  {queryText ? (
                    <p className="typo-caption-1 mt-1 text-violet-700">
                      {response.folderCondition ? "요청 본문" : "URL 쿼리"} · {queryText} · 조건 {conditionCount}개 · 자동 선택 순위 {conditionPriority}
                    </p>
                  ) : null}
                  {isDuplicateCondition ? <p className="typo-caption-1 mt-1 font-medium text-amber-700">동일한 조건이 있습니다. 목록에서 위 응답이 우선됩니다.</p> : null}
                </div>
                {isActive && <span className="typo-caption-1 font-semibold text-emerald-700">사용 중</span>}
                <Btn
                  category={isActive ? "secondary" : "primary"}
                  variant
                  size="small"
                  width="auto"
                  disabled={!config || saving}
                  onClick={() => void updateSelection(api, response.value, isActive ? "clear" : "response")}
                >
                  {isActive ? "선택 해제" : "응답으로 사용"}
                </Btn>
                <ResponseEditButton
                  label={response.label}
                  onClick={() => navigateApp(getApiEditorHref(project.id, endpoint, response.editorType, response.value))}
                />
              </div>
            );
          })}
        </div>
      </div>
    );
  };

  return (
    <>
      <DeleteApiModal target={deleteTarget ? { project, endpoint: deleteTarget } : null} onClose={() => setDeleteTarget(null)} onDeleted={onListChange} />
      <NoticeModal isOpen={noticeOpen} onClose={() => setNoticeOpen(false)} message={noticeMessage} />

      <div className="w-full min-w-0">
        <div className="mb-3 flex flex-wrap items-center gap-3">
          <DropDown
            label="생성일 기준"
            labelPosition="horizon"
            size="medium"
            width={180}
            data={CREATED_SORT_OPTIONS}
            checkedData={CREATED_SORT_OPTIONS.find((option) => option.order === createdSort) ?? CREATED_SORT_OPTIONS[0]}
            setCheckedData={(next: React.SetStateAction<CreatedSortOption>) => {
              const current = CREATED_SORT_OPTIONS.find((option) => option.order === createdSort) ?? CREATED_SORT_OPTIONS[0];
              const selected = typeof next === "function" ? next(current) : next;
              setSortField("created");
              setCreatedSort(selected.order);
            }}
          />
        </div>

        <div className="rounded-4 border-border-enabled bg-background-white ds-scrollbar-none max-h-[min(65vh,720px)] overflow-auto overscroll-y-contain border">
          <Table
            className="w-full min-w-[980px]"
            header={header}
            data={sortedEndpoints}
            headerRowClassName={apiHeaderRowClass}
            bodyRowClassName={apiBodyRowClass}
            stickyHeader
            renderExpandedRow={renderExpandedResponses}
          />
        </div>
      </div>
    </>
  );
}
