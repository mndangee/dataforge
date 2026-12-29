"use client";

// React
import Btn from "@/components/common/Btn";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

// Assets
import ExpandArrowIcon from "@/assets/svg/ExpandArrowIcon";
import FillStarIcon from "@/assets/svg/FillStarIcon";
import StarIcon from "@/assets/svg/StarIcon";
import ToggleNaviIcon from "@/assets/svg/ToggleNaviIcon";
import NavigationTopHomeIcon from "@/assets/svg/NavigationTopHomeIcon";

// Components
import Input from "@/components/common/Input";

// Hooks
import useInput from "@/hooks/useInput";

// Libs
import { filterApiResponses, getApiResponseGroups, type ApiResponseItem } from "@/libs/datadummy/api";
import { getAppSearchParams } from "@/libs/app-navigation";
import { useFolderTree, type FolderNode } from "@/libs/projects/use-folder-tree";
import { getEndpointsForProject, getProjectBySlug, getProjectHref, getStoredProjects, PROJECT_APIS_CHANGED_EVENT, PROJECTS_CHANGED_EVENT } from "@/libs/projects/store";

// Types
import type { Project } from "@/types";
import type { ProjectApi } from "@/libs/projects/api-identity";
import { getApiDetailHref, getApiEditorHref } from "@/libs/projects/api-route";

export interface NavigationProps {
  /** 현재 선택된 프로젝트 slug (경로용, 예: "e-commerce-mock"). 일치하는 항목을 활성 스타일로 표시 */
  activeProjectSlug?: string | null;
  api?: ProjectApi;
  editingResponses?: boolean;
}

function JsonEditorResponseNav({ api, searchQuery }: { api: ProjectApi; searchQuery: string }): React.JSX.Element {
  const { localResponses, testResponses, errorResponses } = getApiResponseGroups(api);
  const searchParams = typeof window !== "undefined" ? getAppSearchParams() : null;
  const currentResponseValue = searchParams?.get("responseValue") ?? "";
  const currentType = searchParams?.get("type") ?? "default";

  const groups = [
    { title: "로컬 응답", items: filterApiResponses(localResponses, searchQuery), editorType: "default" as const },
    { title: "테스트 응답", items: filterApiResponses(testResponses, searchQuery), editorType: "test" as const },
    { title: "에러 응답", items: filterApiResponses(errorResponses, searchQuery), editorType: "error" as const },
  ];
  const hasVisibleResponse = groups.some((group) => group.items.length > 0);

  const renderGroup = (sectionTitle: string, items: ApiResponseItem[], editorType: "default" | "test" | "error"): React.JSX.Element | null => items.length > 0 ? (
    <div key={sectionTitle} className="mb-6 last:mb-0">
      <div className="typo-caption-1 text-label-assistant mb-3 px-1 font-medium tracking-wide">{sectionTitle}</div>
      <div className="flex flex-col gap-1.5">
        {items.map((item) => {
          const href = getApiEditorHref(api.project.id, api.endpoint, editorType, item.value);
          const isActive = currentResponseValue === item.value && currentType === editorType;
          return (
            <a
              key={item.value}
              href={href}
              title={[item.label, item.description, item.infoText].filter(Boolean).join(" · ")}
              className={`typo-body-2-normal rounded-3 block px-4 py-3 no-underline transition-colors ${
                isActive ? "bg-[#13A4EC]/10 text-[#13A4EC]" : "text-label-common bg-white/5 hover:bg-white/10"
              }`}
            >
              <div className="truncate font-medium">{item.label}</div>
              {item.infoText ? <div className="typo-caption-1 text-label-assistant mt-1 truncate">{item.infoText}</div> : null}
            </a>
          );
        })}
      </div>
    </div>
  ) : null;

  return (
    <div className="flex flex-col">
      {hasVisibleResponse
        ? groups.map((group) => renderGroup(group.title, group.items, group.editorType))
        : <p className="typo-body-2-normal text-label-assistant px-4 py-8 text-center">검색과 일치하는 응답이 없습니다.</p>}
    </div>
  );
}

export default function Navigation({ activeProjectSlug = null, api, editingResponses = false }: NavigationProps): React.JSX.Element {
  const [isNavOpen, setIsNavOpen] = useState(true);
  const [navProjects, setNavProjects] = useState<Project[]>(getStoredProjects);
  const activeProject = activeProjectSlug && !api ? getProjectBySlug(activeProjectSlug) : null;
  // 전체 목록에서 즐겨찾기가 아닌 폴더를 열었을 때도 현재 위치를 보여 준다.
  const [favoritesOnlyInNav, setFavoritesOnlyInNav] = useState(() => activeProject?.isFavorite ?? true);
  const [apisTick, setApisTick] = useState(0);

  const navSearchInput = useInput();
  const isApiJsonPage = editingResponses;
  const isApiDetailRoute = Boolean(api && !editingResponses);
  const projectId = api?.project.id;
  const apiEndpointItems = useMemo(() => (projectId ? getEndpointsForProject(projectId) : []), [projectId, apisTick]);
  const filteredApiEndpointItems = useMemo(() => {
    if (!isApiDetailRoute) return apiEndpointItems;
    const q = navSearchInput.value.trim().toLowerCase();
    if (!q) return apiEndpointItems;
    return apiEndpointItems.filter((e) => {
      const name = (e.name ?? "").toLowerCase();
      const tran = (e.tran ?? "").toLowerCase();
      const description = (e.description ?? "").toLowerCase();
      return name.includes(q) || tran.includes(q) || description.includes(q);
    });
  }, [apiEndpointItems, isApiDetailRoute, navSearchInput.value]);

  const showProjectListInNav = !isApiJsonPage && !isApiDetailRoute;
  const hasFavoriteProjects = navProjects.some((project) => project.isFavorite);
  const folderQuery = showProjectListInNav ? navSearchInput.value.trim().normalize("NFC").toLowerCase() : "";
  const projectsForNav = useMemo(() => {
    if (!showProjectListInNav) return [];
    return navProjects.filter((project) => {
      if (favoritesOnlyInNav && hasFavoriteProjects && !project.isFavorite) return false;
      if (!folderQuery) return true;
      const route = project.importRoute;
      return [project.name, project.description, project.folderName, route?.directory, route?.rootName].some((value) =>
        value?.normalize("NFC").toLowerCase().includes(folderQuery),
      );
    });
  }, [favoritesOnlyInNav, hasFavoriteProjects, navProjects, folderQuery, showProjectListInNav]);
  const { roots, isExpanded, toggleFolder } = useFolderTree(projectsForNav, Boolean(folderQuery));
  const currentLink = useRef<HTMLAnchorElement>(null);
  useLayoutEffect(() => {
    if (!folderQuery) currentLink.current?.scrollIntoView({ block: "nearest" });
  }, [activeProject?.id, isNavOpen, folderQuery, roots]);

  useEffect(() => {
    const load = (): void => setNavProjects(getStoredProjects());
    window.addEventListener(PROJECTS_CHANGED_EVENT, load);
    return () => window.removeEventListener(PROJECTS_CHANGED_EVENT, load);
  }, []);

  useEffect(() => {
    const bump = (): void => setApisTick((t) => t + 1);
    window.addEventListener(PROJECT_APIS_CHANGED_EVENT, bump);
    return () => window.removeEventListener(PROJECT_APIS_CHANGED_EVENT, bump);
  }, []);

  useEffect(() => {
    const compact = window.matchMedia("(max-width: 1180px)");
    const collapseForSmallWindow = (event: MediaQueryListEvent | MediaQueryList): void => {
      if (event.matches) setIsNavOpen(false);
    };
    collapseForSmallWindow(compact);
    compact.addEventListener("change", collapseForSmallWindow);
    return () => compact.removeEventListener("change", collapseForSmallWindow);
  }, []);

  const renderFolder = (node: FolderNode, depth: number, parent: string): React.JSX.Element => {
    const { id, name, project, children } = node;
    const path = parent ? `${parent} / ${name}` : name;
    const active = project && project.id === activeProject?.id;
    const expanded = isExpanded(id);
    const toggle = children.length ? (
      <Btn
        appearance={project ? "icon" : "text"}
        className={
          project
            ? "rounded-3 hover:text-label-common h-8 w-7 text-gray-400 hover:bg-[#484848]"
            : "flex h-[40px] min-w-0 flex-1 items-center text-left font-medium text-gray-300 disabled:opacity-100"
        }
        aria-label={`${name} 하위 폴더 ${expanded ? "접기" : "펼치기"}`}
        aria-expanded={expanded}
        title={path}
        disabled={Boolean(folderQuery)}
        onClick={() => toggleFolder(id)}
      >
        <span className="flex w-7 shrink-0 justify-center">
          <ExpandArrowIcon className={`h-[6px] w-[10px] text-gray-400 ${expanded ? "" : "-rotate-90"}`} />
        </span>
        {!project && <span className="truncate">{name}</span>}
      </Btn>
    ) : null;
    return (
      <li key={id} className="min-w-0">
        <div className={`typo-body-2-normal rounded-4 flex min-w-0 items-center pr-3 ${active ? "bg-[#13A4EC]/15 text-[#68CEFF]" : "text-label-common hover:bg-[#383838]"}`}>
          {toggle ?? <span className="w-7 shrink-0" />}
          {project && (
            <a
              ref={active ? currentLink : undefined}
              href={getProjectHref(project)}
              title={path}
              aria-current={active ? "page" : undefined}
              className="flex h-[40px] min-w-0 flex-1 items-center gap-3 font-medium no-underline"
            >
              <span className="truncate">{name}</span>
              {project.isFavorite && <FillStarIcon className="h-[15px] w-[15px] shrink-0" />}
            </a>
          )}
        </div>
        {expanded && children.length > 0 && (
          <ul className={depth < 6 ? "ml-4 border-l border-[#515151] pl-2" : ""}>{children.map((child) => renderFolder(child, depth + 1, path))}</ul>
        )}
      </li>
    );
  };

  return (
    <div
      className={`flex h-full max-h-full min-h-0 shrink-0 flex-col self-stretch overflow-hidden border-r bg-[#2D2D2D] transition-[width,padding] duration-200 ease-in-out ${
        isNavOpen ? (isApiJsonPage ? "w-[280px] p-6" : "w-[320px] p-7") : "w-14 overflow-hidden px-3 py-7"
      }`}
    >
      {/* 상단: 즐겨찾기·홈 · 토글 */}
      <div className={`shrink-0 ${isNavOpen ? "flex items-center justify-between gap-2" : "flex flex-col items-center gap-6"}`}>
        {isNavOpen ? (
          <div className="flex items-center gap-3">
            <a href="/" className="text-label-assistant hover:text-label-common rounded-md p-2 transition-colors hover:bg-white/10" aria-label="홈">
              <NavigationTopHomeIcon className="h-[18px] w-[18px] shrink-0" />
            </a>
            {showProjectListInNav && hasFavoriteProjects ? (
              <Btn
                appearance="icon"
                aria-label="즐겨찾기 더미 폴더만 보기"
                aria-pressed={favoritesOnlyInNav}
                onClick={() => setFavoritesOnlyInNav((v) => !v)}
                className={`rounded-md p-2 transition-colors hover:bg-white/10 ${favoritesOnlyInNav ? "" : "text-label-assistant hover:text-label-common"}`}
              >
                {favoritesOnlyInNav ? <FillStarIcon className="h-[22px] w-[22px] shrink-0" /> : <StarIcon className="h-[22px] w-[22px] shrink-0" />}
              </Btn>
            ) : null}
          </div>
        ) : null}
        <Btn
          appearance="icon"
          onClick={() => setIsNavOpen((open) => !open)}
          className="text-label-common rounded-md p-1.5 transition-colors hover:bg-white/10"
          aria-expanded={isNavOpen}
          aria-label={isNavOpen ? "네비게이션 접기" : "네비게이션 펼치기"}
        >
          <ToggleNaviIcon className="h-[18px] w-[18px] shrink-0" />
        </Btn>
        {!isNavOpen ? (
          <div className="flex flex-col items-center gap-6">
            <a href="/" className="text-label-assistant hover:text-label-common rounded-md p-1.5 transition-colors hover:bg-white/10" aria-label="홈">
              <NavigationTopHomeIcon className="h-[18px] w-[18px] shrink-0" />
            </a>
            {showProjectListInNav && hasFavoriteProjects ? (
              <Btn
                appearance="icon"
                aria-label="즐겨찾기 더미 폴더만 보기"
                aria-pressed={favoritesOnlyInNav}
                onClick={() => setFavoritesOnlyInNav((v) => !v)}
                className={`rounded-md p-1.5 transition-colors hover:bg-white/10 ${favoritesOnlyInNav ? "" : "text-label-assistant hover:text-label-common"}`}
              >
                {favoritesOnlyInNav ? <FillStarIcon className="h-[22px] w-[22px] shrink-0" /> : <StarIcon className="h-[22px] w-[22px] shrink-0" />}
              </Btn>
            ) : null}
          </div>
        ) : null}
      </div>

      {!isNavOpen ? <div className="min-h-0 flex-1" aria-hidden /> : null}

      {isNavOpen && (
        <div className="mt-5 flex min-h-0 flex-1 flex-col gap-5">
          <div className="shrink-0">
            <Input
              value={navSearchInput.value}
              onChange={navSearchInput.onChange}
              error={navSearchInput.error}
              width="100%"
              type={showProjectListInNav ? "search" : "text"}
              aria-label={showProjectListInNav ? "내비게이션 폴더 검색" : undefined}
              placeholder={showProjectListInNav ? "폴더 이름, 경로 검색" : isApiDetailRoute ? "API 이름, 트랜, 설명 검색" : "검색"}
            />
          </div>

          {/* 프로젝트 목록 — 뷰포트(최대 1080px) 높이 초과 시 이 영역만 스크롤 */}
          <div className="ds-scrollbar-dark flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-y-contain">
            {isApiJsonPage && api ? (
              <JsonEditorResponseNav api={api} searchQuery={navSearchInput.value} />
            ) : isApiDetailRoute && api ? (
              <div className="flex flex-col gap-2">
                {apiEndpointItems.length > 0 && filteredApiEndpointItems.length === 0 ? (
                  <p className="typo-body-2-normal text-label-assistant px-5 py-4 text-center">검색과 일치하는 API가 없습니다.</p>
                ) : (
                  filteredApiEndpointItems.map((item) => {
                    const isItemActive = item.id === api.endpoint.id;
                    const callFn = item.tran?.trim() || "—";
                    const apiTitle = item.name || "—";
                    const lineClass = `${isItemActive ? "text-[#13A4EC]" : "text-label-assistant"}`;
                    return (
                      <a
                        key={item.id}
                        href={getApiDetailHref(api.project.id, item)}
                        title={`${callFn} · ${apiTitle}${item.description ? ` — ${item.description}` : ""}`}
                        className={`rounded-3 block min-w-0 px-5 py-4 no-underline transition-colors ${
                          isItemActive ? "bg-[#13A4EC]/10" : "text-label-common bg-white/5 hover:bg-white/10"
                        }`}
                      >
                        <div className={`flex min-w-0 items-center justify-between`}>
                          <span className={`typo-body-1-normal shrink truncate font-bold ${isItemActive ? "text-[#13A4EC]" : "text-label-common"}`}>{apiTitle}</span>
                          <span className="typo-caption-1 text-label-common truncate font-bold">{callFn}</span>
                        </div>
                        <div className={`${lineClass} text-label-common typo-caption-1 mt-3 truncate font-bold`}>{item.description || "—"}</div>
                      </a>
                    );
                  })
                )}
              </div>
            ) : (
              <nav aria-label="더미 폴더 탐색" className="min-w-0">
                {roots.length ? (
                  <ul>{roots.map((node) => renderFolder(node, 0, ""))}</ul>
                ) : (
                  <p role="status" className="typo-body-2-normal px-3 py-6 text-center text-gray-300">
                    검색과 일치하는 폴더가 없습니다.
                  </p>
                )}
              </nav>
            )}
          </div>

        </div>
      )}
    </div>
  );
}
