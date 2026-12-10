// React
import { useEffect, useState } from "react";

// Components
import Btn from "@/components/common/Btn";
import Loader from "@/components/common/Loader";
import { ConfirmModal, NoticeModal } from "@/components/common/modals";
import ProjectCard from "@/components/main/ProjectCard";
import NoProject from "@/components/main/NoProject";

// Libs
import { deleteProject, formatDeleteProjectUserError, getEndpointsForProject } from "@/libs/projects/store";

// Types
import type { Project } from "@/types";

interface IProjectListProps {
  folderId: string;
  projects: Project[];
  onProjectsChange?: () => void;
  activeFolderName?: string | null;
}

export default function ProjectsList(props: IProjectListProps) {
  const [isLoading, setIsLoading] = useState(false);
  const [selectionMode, setSelectionMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
  const [deleteNotice, setDeleteNotice] = useState("");
  const orderedProjects = [...props.projects].sort(
    (a, b) => Number(b.isFavorite) - Number(a.isFavorite) || new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime(),
  );

  useEffect(() => {
    const visibleIds = new Set(props.projects.map((project) => project.id));
    setSelectedIds((current) => new Set([...current].filter((id) => visibleIds.has(id))));
  }, [props.projects]);

  const closeSelectionMode = () => {
    setSelectionMode(false);
    setSelectedIds(new Set());
  };

  const deleteSelectedProjects = async (): Promise<void> => {
    if (selectedIds.size === 0 || isLoading) return;
    setIsLoading(true);
    setDeleteConfirmOpen(false);
    let deletedCount = 0;
    const failures: string[] = [];
    try {
      for (const project of props.projects.filter((item) => selectedIds.has(item.id))) {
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
      setIsLoading(false);
    }
  };

  return (
    <div className="relative w-full">
      {isLoading && <Loader />}
      {props.projects.length > 0 ? (
        <>
          <div className="mt-6 flex min-h-9 flex-wrap items-center justify-end gap-2">
            {selectionMode ? (
              <>
                <span className="typo-body-2-normal text-label-assistant mr-auto">{selectedIds.size}개 더미 폴더 선택</span>
                <Btn
                  category="secondary"
                  variant
                  size="small"
                  width="auto"
                  onClick={() => setSelectedIds(selectedIds.size === props.projects.length ? new Set() : new Set(props.projects.map((project) => project.id)))}
                >
                  {selectedIds.size === props.projects.length ? "전체 해제" : "전체 선택"}
                </Btn>
                <Btn category="secondary" variant size="small" width="auto" onClick={closeSelectionMode}>취소</Btn>
                <Btn category="primary" size="small" width="auto" className="!bg-red-600 hover:!bg-red-700" disabled={selectedIds.size === 0} onClick={() => setDeleteConfirmOpen(true)}>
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
                active={Boolean(props.activeFolderName && project.folderName === props.activeFolderName)}
                setIsLoading={setIsLoading}
                onProjectsChange={props.onProjectsChange}
                selectionMode={selectionMode}
                selected={selectedIds.has(project.id)}
                onSelectionChange={(projectId, selected) => {
                  setSelectedIds((current) => {
                    const next = new Set(current);
                    if (selected) next.add(projectId);
                    else next.delete(projectId);
                    return next;
                  });
                }}
              />
            ))}
          </div>
          <ConfirmModal
            isOpen={deleteConfirmOpen}
            title="선택한 더미 폴더를 삭제할까요?"
            message={`${selectedIds.size}개 더미 폴더와 그 안의 API·더미 응답이 모두 삭제되며 복구할 수 없습니다.`}
            cancelLabel="취소"
            confirmLabel="삭제"
            onClose={() => setDeleteConfirmOpen(false)}
            onConfirm={() => void deleteSelectedProjects()}
          />
          <NoticeModal isOpen={Boolean(deleteNotice)} message={deleteNotice} onClose={() => setDeleteNotice("")} />
        </>
      ) : (
        <>
          <NoProject text={""} buttonText={""} />
        </>
      )}
    </div>
  );
}
