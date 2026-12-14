// React
import Btn from "@/components/common/Btn";
import { useState } from "react";

// Assets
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
  /** 즐겨찾기 변경 후 목록 갱신 */
  onProjectsChange?: () => void;
  selectionMode?: boolean;
  checkedFolders: checkBoxObjectType;
  setCheckedFolders: React.Dispatch<React.SetStateAction<checkBoxObjectType>>;
  apiCount?: number;
}

export default function ProjectCard(props: IProjectCardProps): React.JSX.Element {
  const { project } = props;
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
    navigateApp(projectPath);
  };

  return (
    <article
      role={selectionMode ? "checkbox" : "button"}
      tabIndex={0}
      aria-label={selectionMode ? `${project.name} 더미 폴더` : `${project.name} 더미 폴더 열기`}
      aria-checked={selectionMode ? selected : undefined}
      className={`bg-background-white relative grid min-h-[76px] w-full min-w-0 cursor-pointer grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-2 border-b border-gray-100 px-4 py-3 transition-colors last:border-b-0 hover:bg-gray-50 sm:grid-cols-[auto_minmax(0,1fr)_90px_130px_auto] sm:px-5 ${selected ? "bg-blue-50 ring-1 ring-inset ring-[#3478F6]" : ""}`}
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
                props.onProjectsChange?.();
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
          <div className="typo-body-1-normal text-label-normal truncate font-bold">{project.name}</div>
          {project.description ? (
            <p className="typo-caption-1 text-label-assistant mt-0.5 truncate">{project.description}</p>
          ) : null}
      </div>
      <div className="typo-caption-1 text-label-assistant pointer-events-none col-start-2 sm:col-start-auto">API {props.apiCount ?? 0}개</div>
      <div className="typo-caption-1 text-label-assistant pointer-events-none col-start-2 truncate sm:col-start-auto">{formatProjectUpdatedLabel(project.updatedAt)}</div>
      {!selectionMode ? <div className="relative z-10 col-start-3 row-start-1 flex items-center sm:col-start-auto sm:row-start-auto">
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
      </div> : null}
    </article>
  );
}
