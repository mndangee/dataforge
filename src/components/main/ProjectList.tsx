// React
import { useEffect, useMemo, useState } from "react";

// Components
import ExpandArrowIcon from "@/assets/svg/ExpandArrowIcon";
import SearchIcon from "@/assets/svg/SearchIcon";
import Btn from "@/components/common/Btn";
import Input from "@/components/common/Input";
import type { checkBoxObjectType } from "@/components/common/CheckBox";
import { ConfirmModal, NoticeModal } from "@/components/common/modals";
import ProjectCard from "@/components/main/ProjectCard";
import NoProject from "@/components/main/NoProject";

// Libs
import { deleteProjects, formatDeleteProjectUserError, getEndpointsForProject } from "@/libs/projects/store";

// Types
import type { Project } from "@/types";

interface IProjectListProps {
  projects: Project[];
  query: string;
  onQueryChange: (value: string) => void;
  onSearchAll?: () => void;
  onProjectsChange?: () => void;
}

interface FolderNode {
  id: string;
  name: string;
  project?: Project;
  children: Map<string, FolderNode>;
}

// 실제로 JSON이 있는 폴더만 프로젝트다. 경로를 보여 주는 중간 폴더에는 삭제·즐겨찾기를 제공하지 않는다.
function buildFolderTree(projects: Project[]): FolderNode[] {
  const roots = new Map<string, FolderNode>();
  function ensure(nodes: Map<string, FolderNode>, id: string, name: string): FolderNode {
    const found = nodes.get(id);
    if (found) return found;
    const node: FolderNode = { id, name, children: new Map() };
    nodes.set(id, node);
    return node;
  }

  for (const project of projects) {
    const route = project.importRoute;
    if (!route) {
      ensure(roots, `project:${project.id}`, project.name).project = project;
      continue;
    }
    let node = ensure(roots, `collection:${route.collection}`, route.rootName || "가져온 폴더");
    for (const part of route.directory.split(/[\\/]/).filter(Boolean)) {
      node = ensure(node.children, `${node.id}/${part}`, part);
    }
    node.project = project;
    node.name = project.name;
  }
  return [...roots.values()];
}

function searchText(value: string): string {
  return value.normalize("NFC").trim().toLowerCase();
}

export default function ProjectsList(props: IProjectListProps): React.JSX.Element {
  const [isDeleting, setIsDeleting] = useState(false);
  const [selectionMode, setSelectionMode] = useState(false);
  const [checkedFolders, setCheckedFolders] = useState<checkBoxObjectType>({});
  const [deleteTargets, setDeleteTargets] = useState<Project[]>([]);
  const [deleteNotice, setDeleteNotice] = useState("");
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const query = searchText(props.query);
  const searching = Boolean(query);
  // 홈에서 이미 읽은 API 목록만 사용한다. 입력할 때마다 디스크나 응답 본문을 읽지 않는다.
  const index = useMemo(() => props.projects.map((project) => ({
    project,
    folderText: searchText([project.name, project.description, project.importRoute?.directory].join("\n")),
    apis: getEndpointsForProject(project.id).map((api) => {
      const label = [...new Set([api.tran, api.name, api.description].filter(Boolean))].join(" · ");
      return { label, text: searchText(label) };
    }),
  })), [props.projects]);
  const { results, details } = useMemo(() => {
    const results: Project[] = [];
    const details = new Map<string, { count: number; match?: string }>();
    for (const { project, folderText, apis } of index) {
      const matches = query && !folderText.includes(query) ? apis.filter((api) => api.text.includes(query)) : null;
      if (matches && !matches.length) continue;
      const match = matches ? matches[0].label + (matches.length > 1 ? ` 외 ${matches.length - 1}개` : "") : undefined;
      results.push(project);
      details.set(project.id, { count: apis.length, match });
    }
    return { results, details };
  }, [index, query]);
  const orderedProjects = [...results].sort(
    (a, b) => Number(b.isFavorite) - Number(a.isFavorite) || new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime(),
  );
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
      const { deletedCount, failures } = await deleteProjects(deleteTargets.map((project) => project.id));
      closeSelectionMode();
      const details = failures.map(({ name, error }) => `${name}: ${formatDeleteProjectUserError(error)}`);
      setDeleteNotice(
        failures.length > 0
          ? `${deletedCount}개 더미 폴더를 삭제했습니다.\n\n삭제하지 못한 더미 폴더 ${failures.length}개\n${details.join("\n")}`
          : `${deletedCount}개 더미 폴더를 삭제했습니다.`,
      );
    } catch (error) {
      setDeleteNotice(formatDeleteProjectUserError(error instanceof Error ? error.message : "delete-failed"));
    } finally {
      setDeleteTargets([]);
      setIsDeleting(false);
    }
  };

  const toggleFolder = (id: string): void => {
    setCollapsed((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const renderFolder = (node: FolderNode): React.JSX.Element => {
    const { id, project, name } = node;
    const children = [...node.children.values()].sort(
      (a, b) => Number(Boolean(b.project?.isFavorite)) - Number(Boolean(a.project?.isFavorite)) || a.name.localeCompare(b.name, "ko", { numeric: true }),
    );
    const expanded = selectionMode || searching || !collapsed.has(id);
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
              apiCount={details.get(project.id)?.count}
              searchMatch={details.get(project.id)?.match}
              onRequestDelete={() => setDeleteTargets([project])}
              onProjectsChange={props.onProjectsChange}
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
              {buildFolderTree(orderedProjects).map(renderFolder)}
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
