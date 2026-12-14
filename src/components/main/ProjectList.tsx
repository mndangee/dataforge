// React
import { useEffect, useState } from "react";

// Components
import Btn from "@/components/common/Btn";
import type { checkBoxObjectType } from "@/components/common/CheckBox";
import Loader from "@/components/common/Loader";
import { ConfirmModal, NoticeModal } from "@/components/common/modals";
import ProjectCard from "@/components/main/ProjectCard";
import NoProject from "@/components/main/NoProject";

// Libs
import { deleteProject, formatDeleteProjectUserError, getEndpointsForProject } from "@/libs/projects/store";

// Types
import type { Project } from "@/types";

interface IProjectListProps {
  projects: Project[];
  onProjectsChange?: () => void;
}

export default function ProjectsList(props: IProjectListProps): React.JSX.Element {
  const [isDeleting, setIsDeleting] = useState(false);
  const [selectionMode, setSelectionMode] = useState(false);
  const [checkedFolders, setCheckedFolders] = useState<checkBoxObjectType>({});
  const [deleteTargets, setDeleteTargets] = useState<Project[]>([]);
  const [deleteNotice, setDeleteNotice] = useState("");
  const orderedProjects = [...props.projects].sort(
    (a, b) => Number(b.isFavorite) - Number(a.isFavorite) || new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime(),
  );
  const deleteTargetLabel = deleteTargets.length === 1 ? `‘${deleteTargets[0].name}’ 폴더` : `더미 폴더 ${deleteTargets.length}개`;
  const selectedProjects = props.projects.filter((project) => checkedFolders[project.id] === true);
  const allSelected = props.projects.length > 0 && selectedProjects.length === props.projects.length;

  useEffect(() => {
    const visibleIds = new Set(props.projects.map((project) => project.id));
    setCheckedFolders((current) => {
      if (Object.keys(current).every((id) => visibleIds.has(id))) return current;
      return Object.fromEntries(Object.entries(current).filter(([id]) => visibleIds.has(id)));
    });
  }, [props.projects]);

  const closeSelectionMode = (): void => {
    setSelectionMode(false);
    setCheckedFolders({});
  };

  const deleteConfirmedProjects = async (): Promise<void> => {
    if (deleteTargets.length === 0 || isDeleting) return;
    setIsDeleting(true);
    setDeleteTargets([]);
    let deletedCount = 0;
    const failures: string[] = [];
    try {
      for (const project of deleteTargets) {
        const result = await deleteProject(project.id);
        if (result.ok) deletedCount += 1;
        else failures.push(`${project.name}: ${formatDeleteProjectUserError(result.error ?? "delete-failed")}`);
      }
      closeSelectionMode();
      props.onProjectsChange?.();
      setDeleteNotice(
        failures.length > 0
          ? `${deletedCount}개 더미 폴더를 삭제했습니다.\n\n삭제하지 못한 더미 폴더 ${failures.length}개\n${failures.join("\n")}`
          : `${deletedCount}개 더미 폴더를 삭제했습니다.`,
      );
    } finally {
      setIsDeleting(false);
    }
  };

  return (
    <div className="relative w-full">
      {isDeleting && <Loader />}
      {props.projects.length > 0 ? (
        <>
          <div className="mt-6 flex min-h-9 flex-wrap items-center justify-end gap-2">
            {selectionMode ? (
              <>
                <span className="typo-body-2-normal text-label-assistant mr-auto">{selectedProjects.length}개 더미 폴더 선택</span>
                <Btn
                  category="secondary"
                  variant
                  size="small"
                  width="auto"
                  onClick={() => setCheckedFolders(allSelected ? {} : Object.fromEntries(props.projects.map((project) => [project.id, true])))}
                >
                  {allSelected ? "전체 해제" : "전체 선택"}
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
              <Btn category="secondary" variant size="small" width="auto" onClick={() => setSelectionMode(true)}>더미 폴더 일괄 삭제</Btn>
            )}
          </div>
          <div className="border-border-enabled mt-4 overflow-hidden rounded-xl border bg-white">
            {orderedProjects.map((project) => (
              <ProjectCard
                key={project.id}
                project={project}
                apiCount={getEndpointsForProject(project.id).length}
                onRequestDelete={() => setDeleteTargets([project])}
                onProjectsChange={props.onProjectsChange}
                selectionMode={selectionMode}
                checkedFolders={checkedFolders}
                setCheckedFolders={setCheckedFolders}
              />
            ))}
          </div>
        </>
      ) : (
        <NoProject />
      )}
      <ConfirmModal
        isOpen={deleteTargets.length > 0}
        title="선택한 더미 폴더를 삭제할까요?"
        message={`${deleteTargetLabel}와 그 안의 API·더미 응답을 삭제합니다. 삭제 후에는 복구할 수 없습니다.`}
        cancelLabel="취소"
        confirmLabel="삭제"
        onClose={() => setDeleteTargets([])}
        onConfirm={deleteConfirmedProjects}
      />
      <NoticeModal isOpen={Boolean(deleteNotice)} message={deleteNotice} onClose={() => setDeleteNotice("")} />
    </div>
  );
}
