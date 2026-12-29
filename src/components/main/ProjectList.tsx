// React
import { useEffect, useMemo, useState } from "react";

// Components
import DeleteIcon from "@/assets/svg/DeleteIcon";
import ExpandArrowIcon from "@/assets/svg/ExpandArrowIcon";
import SearchIcon from "@/assets/svg/SearchIcon";
import Btn from "@/components/common/Btn";
import Input from "@/components/common/Input";
import type { checkBoxObjectType } from "@/components/common/CheckBox";
import { ConfirmModal, DeleteApiModal, NoticeModal } from "@/components/common/modals";
import ProjectCard from "@/components/main/ProjectCard";
import NoProject from "@/components/main/NoProject";

// Libs
import { navigateApp } from "@/libs/app-navigation";
import { useFolderTree, type FolderNode } from "@/libs/projects/use-folder-tree";
import { getApiDetailHref } from "@/libs/projects/api-route";
import { deleteProjects, formatDeleteProjectUserError, getEndpointsForProject, getProjectApiCount } from "@/libs/projects/store";

// Types
import type { ProjectApi } from "@/libs/projects/api-identity";
import type { ApiEndpoint, Project } from "@/types";

interface IProjectListProps {
  projects: Project[];
  query: string;
  onQueryChange: (value: string) => void;
  onSearchAll?: () => void;
}

type TranMatch = { api: ApiEndpoint; label: string };

function describeTran(api: ApiEndpoint): TranMatch {
  return { api, label: [...new Set([api.tran, api.name, api.description].filter(Boolean))].join(" · ") };
}

function searchText(value: string): string {
  return value.normalize("NFC").trim().toLowerCase();
}

export default function ProjectsList(props: IProjectListProps): React.JSX.Element {
  const [isDeleting, setIsDeleting] = useState(false);
  const [selectionMode, setSelectionMode] = useState(false);
  const [checkedFolders, setCheckedFolders] = useState<checkBoxObjectType>({});
  const [deleteApi, setDeleteApi] = useState<ProjectApi | null>(null);
  const [deleteTargets, setDeleteTargets] = useState<Project[]>([]);
  const [deleteNotice, setDeleteNotice] = useState("");
  const [openResult, setOpenResult] = useState<{ projectId: string; query: string } | null>(null);
  const query = searchText(props.query);
  const searching = Boolean(query);
  // 홈에 들어올 때는 건수만 읽고, 첫 검색어가 입력되면 캐시에서 검색용 문자열을 만든다.
  const index = useMemo(() => {
    if (!searching) return [];
    return props.projects.map((project) => ({
      project,
      folderText: searchText([project.name, project.description, project.importRoute?.directory].join("\n")),
      apis: getEndpointsForProject(project.id).map((api) => {
        const { label } = describeTran(api);
        return { api, label, text: searchText(label), tran: searchText(api.tran ?? "") };
      }),
    }));
  }, [props.projects, searching]);
  const { results, details } = useMemo(() => {
    const results: Project[] = [];
    const details = new Map<string, { match?: string; transactions: TranMatch[] }>();
    if (!query) return { results: props.projects, details };
    for (const { project, folderText, apis } of index) {
      const matches = apis.filter((item) => item.text.includes(query));
      const folderMatch = folderText.includes(query);
      if (!folderMatch && !matches.length) continue;
      // 같은 접두사를 가진 다른 트랜이 있어도 ID가 정확히 일치하면 그 트랜을 연다.
      const exact = matches.filter((item) => item.tran === query);
      const transactions = exact.length ? exact : searchText(project.name) === query ? [] : matches.filter((item) => item.tran.includes(query));
      const shown = transactions.length ? transactions : folderMatch ? [] : matches;
      const match = shown.length ? shown[0].label + (shown.length > 1 ? ` 외 ${shown.length - 1}개` : "") : undefined;
      results.push(project);
      details.set(project.id, { match, transactions: shown });
    }
    return { results, details };
  }, [index, query, props.projects]);
  const { roots, isExpanded, toggleFolder } = useFolderTree(results, selectionMode || searching);
  const deleteTargetLabel = deleteTargets.length === 1 ? `‘${deleteTargets[0].name}’ 폴더` : `더미 폴더 ${deleteTargets.length}개`;
  const selectedProjects = results.filter((project) => checkedFolders[project.id] === true);
  const allSelected = results.length > 0 && selectedProjects.length === results.length;

  useEffect(() => {
    const visibleIds = new Set(results.map((project) => project.id));
    setCheckedFolders((current) => {
      if (Object.keys(current).every((id) => visibleIds.has(id))) return current;
      return Object.fromEntries(Object.entries(current).filter(([id]) => visibleIds.has(id)));
    });
  }, [results]);

  const closeSelectionMode = (): void => {
    setSelectionMode(false);
    setCheckedFolders({});
  };

  const deleteConfirmedProjects = async (): Promise<void> => {
    if (deleteTargets.length === 0 || isDeleting) return;
    setIsDeleting(true);
    try {
      const { deletedCount, missingCount, failures, warnings } = await deleteProjects(deleteTargets.map((project) => project.id));
      closeSelectionMode();
      const lines: string[] = [];
      if (deletedCount) lines.push(`${deletedCount}개 더미 폴더를 삭제했습니다.`);
      if (missingCount) lines.push(`이미 삭제된 폴더 ${missingCount}개를 목록에서 정리했습니다.`);
      if (failures.length) {
        const details = failures.map(({ name, error }) => `${name}: ${formatDeleteProjectUserError(error)}`);
        lines.push(`삭제하지 못한 더미 폴더 ${failures.length}개\n${details.join("\n")}`);
      }
      setDeleteNotice([...lines, ...warnings].join("\n\n"));
    } catch (error) {
      setDeleteNotice(formatDeleteProjectUserError(error instanceof Error ? error.message : "delete-failed"));
    } finally {
      setDeleteTargets([]);
      setIsDeleting(false);
    }
  };

  const deleteAction = (project: Project, endpoint: ApiEndpoint): React.JSX.Element => (
    <Btn
      appearance="text"
      className="typo-caption-1 text-label-neutral hover:text-label-negative focus-visible:text-label-negative inline-flex h-8 shrink-0 items-center gap-1 rounded px-1 whitespace-nowrap"
      aria-label={`${project.name} ${endpoint.tran || endpoint.name} 트랜 삭제`}
      onClick={(event) => {
        event.stopPropagation();
        setDeleteApi({ project, endpoint });
      }}
    >
      <DeleteIcon className="h-4 w-4" />
      트랜 삭제
    </Btn>
  );

  const renderFolder = (node: FolderNode): React.JSX.Element => {
    const { id, project, name, children } = node;
    const expanded = isExpanded(id);
    const result = project && details.get(project.id);
    const transactions = result?.transactions ?? [];
    const apiCount = project ? getProjectApiCount(project.id) : 0;
    const showMatches = !selectionMode && openResult?.query === query && openResult.projectId === project?.id && transactions.length !== 1;
    const rows = showMatches && project ? (transactions.length ? transactions : getEndpointsForProject(project.id).map(describeTran)) : [];
    const toggleApis = (): void => {
      if (project) setOpenResult(showMatches ? null : { projectId: project.id, query });
    };
    return (
      <li key={id}>
        <div className="flex min-w-0 items-center border-b border-gray-100 pl-2">
          {children.length ? (
            <Btn
              appearance="icon"
              className="text-label-neutral h-8 w-8 rounded hover:bg-gray-100"
              aria-expanded={expanded}
              aria-label={`${name} 하위 폴더 ${expanded ? "접기" : "펼치기"}`}
              disabled={selectionMode || searching}
              onClick={() => toggleFolder(id)}
            >
              <ExpandArrowIcon className={`h-2 w-3 ${expanded ? "" : "-rotate-90"}`} />
            </Btn>
          ) : <span className="w-8 shrink-0" />}
          {project ? (
            <ProjectCard
              project={project}
              apiCount={apiCount}
              onToggleApis={!transactions.length && apiCount ? toggleApis : undefined}
              apisExpanded={showMatches}
              matchedAction={
                transactions.length === 1 ? (
                  deleteAction(project, transactions[0].api)
                ) : transactions.length > 1 ? (
                  <span className="typo-caption-1 text-label-neutral">{transactions.length}건 일치</span>
                ) : undefined
              }
              searchMatch={result?.match}
              onOpenMatch={transactions.length === 1 ? () => navigateApp(getApiDetailHref(project.id, transactions[0].api)) : transactions.length ? toggleApis : undefined}
              matchesExpanded={transactions.length > 1 ? showMatches : undefined}
              onRequestDelete={() => setDeleteTargets([project])}
              selectionMode={selectionMode}
              checkedFolders={checkedFolders}
              setCheckedFolders={setCheckedFolders}
              childCount={children.length}
            />
          ) : (
            <div className="typo-body-1-normal flex min-w-0 items-center gap-2 px-2 py-4 font-bold">
              <span className="truncate">{name}</span>
              <span className="typo-caption-1 text-label-assistant shrink-0 font-normal">하위 폴더 {children.length}개</span>
            </div>
          )}
        </div>
        {project && rows.length > 0 && (
          <ul aria-label={`${name} 트랜 ${transactions.length ? "검색 결과" : "목록"}`} className="max-h-64 overflow-y-auto border-b border-gray-100 bg-gray-50 py-1">
            {/* 폴더명 시작선까지 트리 여백·화살표 36px + 즐겨찾기 영역·간격 40px */}
            {rows.map(({ api, label }) => (
              <li key={api.id} className="flex items-center gap-2 pr-4 sm:pr-5">
                <Btn
                  appearance="text"
                  className="typo-body-2-normal text-label-normal hover:text-label-primary hover:bg-background-primary-weak block min-w-0 flex-1 truncate py-2 pl-[76px] text-left"
                  title={label}
                  onClick={() => navigateApp(getApiDetailHref(project.id, api))}
                >
                  {label}
                </Btn>
                {deleteAction(project, api)}
              </li>
            ))}
          </ul>
        )}
        {expanded && children.length > 0 && (
          <ul className="ml-6 border-l border-gray-200">{children.map(renderFolder)}</ul>
        )}
      </li>
    );
  };

  return (
    <div className="relative w-full">
      {props.projects.length > 0 ? (
        <>
          <div className="mt-6 flex min-h-10 flex-wrap items-center justify-end gap-3">
            <div className="mr-auto flex min-w-0 flex-1 flex-wrap items-center gap-3">
              <div className="w-full max-w-[390px] min-w-[260px]">
                <Input
                  type="search"
                  aria-label="더미 폴더 검색"
                  placeholder="폴더명, API 이름, 트랜 ID, 설명 검색"
                  value={props.query}
                  onChange={(event) => props.onQueryChange(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Escape" && !event.nativeEvent.isComposing) props.onQueryChange("");
                  }}
                  className="bg-background-white"
                  suffix={!searching ? <SearchIcon className="text-label-assistant" width={18} height={18} /> : undefined}
                />
              </div>
              {searching && (
                <span role="status" className="typo-body-2-normal text-label-neutral">
                  {props.onSearchAll ? "즐겨찾기" : "검색 결과"} {results.length}개
                </span>
              )}
            </div>
            {selectionMode ? (
              <>
                <span className="typo-body-2-normal text-label-assistant mr-auto">{selectedProjects.length}개 더미 폴더 선택</span>
                <Btn
                  category="secondary"
                  variant
                  size="small"
                  width="auto"
                  disabled={!results.length}
                  onClick={() => setCheckedFolders(allSelected ? {} : Object.fromEntries(results.map((project) => [project.id, true])))}
                >
                  {allSelected ? "전체 해제" : searching ? "검색 결과 전체 선택" : "전체 선택"}
                </Btn>
                <Btn category="secondary" variant size="small" width="auto" onClick={closeSelectionMode}>취소</Btn>
                <Btn
                  category="primary"
                  size="small"
                  width="auto"
                  className="!bg-red-600 hover:!bg-red-700"
                  disabled={selectedProjects.length === 0}
                  onClick={() => setDeleteTargets(selectedProjects)}
                >
                  선택 삭제
                </Btn>
              </>
            ) : (
              <Btn category="secondary" variant size="small" width="auto" disabled={!results.length} onClick={() => setSelectionMode(true)}>더미 폴더 일괄 삭제</Btn>
            )}
          </div>
          {results.length > 0 ? (
            <ul className="border-border-enabled mt-4 overflow-hidden rounded-xl border bg-white" aria-label="더미 폴더 목록">
              {roots.map(renderFolder)}
            </ul>
          ) : (
            <div className="border-border-enabled mt-4 flex flex-col items-center gap-3 rounded-xl border bg-white px-4 py-12">
              <p className="typo-body-2-normal text-label-neutral">검색과 일치하는 더미 폴더가 없습니다.</p>
              <Btn category="secondary" variant width="auto" size="small" onClick={props.onSearchAll ?? (() => props.onQueryChange(""))}>
                {props.onSearchAll ? "모든 더미 폴더에서 검색" : "검색어 지우기"}
              </Btn>
            </div>
          )}
        </>
      ) : (
        <NoProject />
      )}
      <DeleteApiModal target={deleteApi} onClose={() => setDeleteApi(null)} />
      <ConfirmModal
        isOpen={deleteTargets.length > 0}
        title="선택한 더미 폴더를 삭제할까요?"
        message={`${deleteTargetLabel}와 그 안의 API·더미 응답을 삭제합니다. 삭제 후에는 복구할 수 없습니다.`}
        cancelLabel="취소"
        confirmLabel={isDeleting ? "삭제 중…" : "삭제"}
        onClose={() => setDeleteTargets([])}
        onConfirm={deleteConfirmedProjects}
      />
      <NoticeModal isOpen={Boolean(deleteNotice)} message={deleteNotice} onClose={() => setDeleteNotice("")} />
    </div>
  );
}
