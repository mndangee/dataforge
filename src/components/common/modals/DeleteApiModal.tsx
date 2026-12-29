import { useState } from "react";

import type { ProjectApi } from "@/libs/projects/api-identity";
import { deleteProjectApiEndpoint, formatAddApiUserError } from "@/libs/projects/store";

import ConfirmModal from "./ConfirmModal";
import NoticeModal from "./NoticeModal";

interface DeleteApiModalProps {
  target: ProjectApi | null;
  onClose: () => void;
  onDeleted?: () => void;
}

export default function DeleteApiModal({ target, onClose, onDeleted }: DeleteApiModalProps): React.JSX.Element {
  const [notice, setNotice] = useState("");

  return (
    <>
      <ConfirmModal
        isOpen={Boolean(target)}
        title="이 트랜을 삭제할까요?"
        message={
          target && (
            <div className="space-y-2 [overflow-wrap:anywhere] break-keep">
              <p className="text-label-normal font-semibold">
                {target.project.name} · {target.endpoint.tran || target.endpoint.name}
              </p>
              <p>이 폴더에서 트랜과 저장된 응답을 모두 삭제합니다. 직접 만든 테스트·에러 응답은 복구할 수 없습니다.</p>
              <p>원본 JSON 파일은 삭제하지 않습니다. 원본이 남아 있으면 다시 가져올 수 있습니다.</p>
            </div>
          )
        }
        onClose={onClose}
        confirmLabel="삭제"
        onConfirm={async () => {
          if (!target) return;
          const result = await deleteProjectApiEndpoint(target.project.id, target.endpoint.id);
          onClose();
          if (result.ok) onDeleted?.();
          else setNotice(formatAddApiUserError(result.error));
        }}
      />
      <NoticeModal isOpen={Boolean(notice)} message={notice} onClose={() => setNotice("")} />
    </>
  );
}
