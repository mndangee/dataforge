// React
import Btn from "@/components/common/Btn";
import { useState } from "react";

// Assets
import ExpandArrowIcon from "@/assets/svg/ExpandArrowIcon";
import DeleteIcon from "@/assets/svg/DeleteIcon";
import StarIcon from "@/assets/svg/StarIcon";
import FillStarIcon from "@/assets/svg/FillStarIcon";

// Components
import CheckBox, { type checkBoxObjectType } from "@/components/common/CheckBox";

// Libs
import {
  formatProjectUpdatedLabel,
  getProjectHref,
  updateProjectFavorite,
} from "@/libs/projects/store";
import { navigateApp } from "@/libs/app-navigation";

// Types
import type { Project } from "@/types";

export interface IProjectCardProps {
  project: Project;
  onRequestDelete: () => void;
  selectionMode?: boolean;
  checkedFolders: checkBoxObjectType;
  setCheckedFolders: React.Dispatch<React.SetStateAction<checkBoxObjectType>>;
  apiCount?: number;
  childCount?: number;
  searchMatch?: string;
  onOpenMatch?: () => void;
  matchesExpanded?: boolean;
  onToggleApis?: () => void;
  apisExpanded?: boolean;
  matchedAction?: React.ReactNode;
}

export default function ProjectCard(props: IProjectCardProps): React.JSX.Element {
  const { project } = props;
  const description = props.searchMatch || project.description;
  const [pendingFavorite, setPendingFavorite] = useState<boolean | null>(null);
  const isFavorite = pendingFavorite ?? project.isFavorite;
  const projectPath = getProjectHref(project);
  const selectionMode = props.selectionMode === true;
  const selected = props.checkedFolders[project.id] === true;

  const openOrSelectProject = (): void => {
    if (selectionMode) {
      props.setCheckedFolders((current) => ({ ...current, [project.id]: current[project.id] !== true }));
      return;
    }
    if (props.onOpenMatch) props.onOpenMatch();
    else navigateApp(projectPath);
  };

  return (
    <article
      role={selectionMode ? "checkbox" : "button"}
      tabIndex={0}
      aria-label={selectionMode ? `${project.name} 더미 폴더` : `${project.name} 더미 폴더 열기`}
      aria-checked={selectionMode ? selected : undefined}
      aria-expanded={selectionMode ? undefined : props.matchesExpanded}
      aria-description={!selectionMode && props.onOpenMatch ? props.searchMatch : undefined}
      className={`bg-background-white relative grid min-h-[64px] w-full min-w-0 cursor-pointer grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-2 pr-4 pl-2 py-2 transition-colors hover:bg-gray-50 sm:grid-cols-[auto_minmax(0,1fr)_90px_130px_auto] sm:pr-5 ${selected ? "bg-blue-50 ring-1 ring-inset ring-[#3478F6]" : ""}`}
      onClick={openOrSelectProject}
      onKeyDown={(event) => {
        if (event.currentTarget === event.target && (event.key === "Enter" || event.key === " ")) {
          event.preventDefault();
          openOrSelectProject();
        }
      }}
    >
      <div className="relative z-10 flex items-center justify-center" aria-hidden={selectionMode || undefined}>
        {selectionMode ? (
          <CheckBox indicatorOnly size="small" value={project.id} checkBoxStateList={props.checkedFolders} setCheckBoxStateList={props.setCheckedFolders} />
        ) : <Btn
          appearance="icon"
          aria-label={isFavorite ? "즐겨찾기 해제" : "즐겨찾기에 추가"}
          disabled={pendingFavorite !== null}
          aria-pressed={isFavorite}
          className="text-label-assistant hover:bg-background-secondary-weak rounded p-1 transition-colors"
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            const next = !isFavorite;
            setPendingFavorite(next);
            void (async () => {
              try {
                await updateProjectFavorite(project.id, next);
              } catch (err) {
                console.error(err);
              } finally {
                setPendingFavorite(null);
              }
            })();
          }}
        >
          {isFavorite ? <FillStarIcon /> : <StarIcon />}
        </Btn>}
      </div>
      <div className="pointer-events-none min-w-0">
          <div className="flex items-center gap-2">
            <span className="typo-body-1-normal text-label-normal truncate font-bold" title={project.name}>{project.name}</span>
            {!selectionMode && props.matchesExpanded !== undefined ? (
              <ExpandArrowIcon className={`text-label-neutral h-2 w-3 shrink-0 ${props.matchesExpanded ? "rotate-180" : ""}`} />
            ) : null}
            {Boolean(props.childCount) && <span className="typo-caption-1 text-label-assistant shrink-0">하위 폴더 {props.childCount}개</span>}
          </div>
          {description ? (
            <p className={`typo-caption-1 mt-0.5 truncate ${props.searchMatch ? "text-label-neutral" : "text-label-assistant"}`} title={description}>
              {description}
            </p>
          ) : null}
      </div>
      <div className="typo-caption-1 text-label-assistant col-start-2 sm:col-start-auto">
        {props.onToggleApis && !selectionMode ? (
          <Btn
            appearance="text"
            aria-expanded={props.apisExpanded}
            aria-label={`${project.name} 트랜 목록 ${props.apisExpanded ? "접기" : "펼치기"}`}
            className="text-label-neutral hover:text-label-primary inline-flex h-7 items-center gap-2 whitespace-nowrap"
            onClick={(event) => {
              event.stopPropagation();
              props.onToggleApis?.();
            }}
          >
            API {props.apiCount}개
            <ExpandArrowIcon className={`h-2 w-3 shrink-0 ${props.apisExpanded ? "rotate-180" : ""}`} />
          </Btn>
        ) : (
          <>API {props.apiCount ?? 0}개</>
        )}
      </div>
      <div className="typo-caption-1 text-label-assistant pointer-events-none col-start-2 truncate sm:col-start-auto">{formatProjectUpdatedLabel(project.updatedAt)}</div>
      {!selectionMode ? (
        <div className="relative z-10 col-start-3 row-start-1 flex items-center sm:col-start-auto sm:row-start-auto">
          {props.matchedAction ?? (
            <Btn
              appearance="icon"
              aria-label="더미 폴더 삭제"
              className="text-label-assistant hover:text-label-neutral flex h-7 w-7 shrink-0 items-center justify-center rounded bg-transparent"
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                props.onRequestDelete();
              }}
            >
              <DeleteIcon />
            </Btn>
          )}
        </div>
      ) : null}
    </article>
  );
}
