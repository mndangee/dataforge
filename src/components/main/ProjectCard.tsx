// React
import { useEffect, useState } from "react";

// Assets
import DeleteIcon from "@/assets/svg/DeleteIcon";
import StarIcon from "@/assets/svg/StarIcon";
import FillStarIcon from "@/assets/svg/FillStarIcon";

// Components
import { ConfirmModal, NoticeModal } from "@/components/common/modals";

// Libs
import {
  deleteProject,
  formatDeleteProjectUserError,
  formatProjectUpdatedLabel,
  getProjectHref,
  updateProjectFavorite,
} from "@/libs/projects/store";
import { navigateApp } from "@/libs/app-navigation";

// Types
import type { Project } from "@/types";

export interface IProjectCardProps {
  project: Project;
  setIsLoading?: React.Dispatch<React.SetStateAction<boolean>>;
  /** 즐겨찾기 변경·삭제 등 목록 갱신이 필요할 때 */
  onProjectsChange?: () => void;
  selectionMode?: boolean;
  selected?: boolean;
  onSelectionChange?: (projectId: string, selected: boolean) => void;
  apiCount?: number;
  active?: boolean;
}

export default function ProjectCard(props: IProjectCardProps) {
  const { project } = props;
  const [isFavorite, setIsFavorite] = useState(project.isFavorite);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [deleteErrorOpen, setDeleteErrorOpen] = useState(false);
  const [deleteErrorMessage, setDeleteErrorMessage] = useState("");
  const projectPath = getProjectHref(project);
  const selectionMode = props.selectionMode === true;
  const selected = props.selected === true;

  const openOrSelectProject = () => {
    if (selectionMode) {
      props.onSelectionChange?.(project.id, !selected);
      return;
    }
    navigateApp(projectPath);
  };

  useEffect(() => {
    setIsFavorite(project.isFavorite);
  }, [project.id, project.isFavorite]);

  return (
    <>
      <article
        role="button"
        tabIndex={0}
        aria-label={selectionMode ? `${project.name} 더미 폴더 ${selected ? "선택 해제" : "선택"}` : `${project.name} 더미 폴더 열기`}
        aria-pressed={selectionMode ? selected : undefined}
        className={`bg-background-white relative grid min-h-[76px] w-full min-w-0 cursor-pointer grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-2 border-b border-gray-100 px-4 py-3 transition-colors last:border-b-0 hover:bg-gray-50 sm:grid-cols-[auto_minmax(0,1fr)_90px_130px_92px_auto] sm:px-5 ${selected ? "bg-blue-50 ring-1 ring-inset ring-[#3478F6]" : ""}`}
        onClick={openOrSelectProject}
        onKeyDown={(event) => {
          if (event.currentTarget === event.target && (event.key === "Enter" || event.key === " ")) {
            event.preventDefault();
            openOrSelectProject();
          }
        }}
      >
        <div className="relative z-10 flex items-center justify-center">
          {selectionMode ? (
            <span
              aria-hidden="true"
              className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full border text-sm font-bold ${selected ? "border-[#3478F6] bg-[#3478F6] text-white" : "border-border-enabled bg-white text-transparent"}`}
            >
              ✓
            </span>
          ) : <button
            type="button"
            aria-label={isFavorite ? "즐겨찾기 해제" : "즐겨찾기에 추가"}
            aria-pressed={isFavorite}
            className="text-label-assistant hover:bg-background-secondary-weak cursor-pointer rounded p-1 transition-colors"
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              const next = !isFavorite;
              const prev = isFavorite;
              setIsFavorite(next);
              void (async () => {
                try {
                  await updateProjectFavorite(project.id, next);
                  props.onProjectsChange?.();
                } catch (err) {
                  console.error(err);
                  setIsFavorite(prev);
                }
              })();
            }}
          >
            {isFavorite ? <FillStarIcon /> : <StarIcon />}
          </button>}
        </div>
        <div className="pointer-events-none min-w-0">
            <div className="typo-body-1-normal text-label-normal truncate font-bold">{project.name}</div>
            {project.description ? (
              <p className="typo-caption-1 text-label-assistant mt-0.5 truncate">{project.description}</p>
            ) : null}
        </div>
        <div className="typo-caption-1 text-label-assistant pointer-events-none col-start-2 sm:col-start-auto">API {props.apiCount ?? 0}개</div>
        <div className="typo-caption-1 text-label-assistant pointer-events-none col-start-2 truncate sm:col-start-auto">{formatProjectUpdatedLabel(project.updatedAt)}</div>
        <div className="pointer-events-none col-start-2 sm:col-start-auto">
          {props.active ? <span className="typo-caption-1 inline-flex items-center gap-1.5 font-semibold text-emerald-700"><span className="h-2 w-2 rounded-full bg-emerald-500" />연결 중</span> : <span className="typo-caption-1 text-label-assistant">—</span>}
        </div>

        {!selectionMode ? <div className="relative z-10 col-start-3 row-start-1 flex items-center sm:col-start-auto sm:row-start-auto">
          <button
            type="button"
            aria-label="더미 폴더 삭제"
            className="text-label-assistant hover:text-label-neutral flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded bg-transparent"
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              setConfirmDeleteOpen(true);
            }}
          >
            <DeleteIcon />
          </button>
        </div> : null}
      </article>

      <NoticeModal
        isOpen={deleteErrorOpen}
        onClose={() => setDeleteErrorOpen(false)}
        message={deleteErrorMessage}
      />

      <ConfirmModal
        isOpen={confirmDeleteOpen}
        onClose={() => setConfirmDeleteOpen(false)}
        title="더미 폴더 삭제"
        message="삭제하면 복구할 수 없습니다. 삭제하시겠습니까?"
        cancelLabel="취소"
        confirmLabel="삭제"
        onConfirm={async () => {
          const r = await deleteProject(project.id);
          if (!r.ok) {
            setDeleteErrorMessage(formatDeleteProjectUserError(r.error ?? "delete-failed"));
            setDeleteErrorOpen(true);
            return;
          }
          setConfirmDeleteOpen(false);
          props.onProjectsChange?.();
        }}
      />
    </>
  );
}
