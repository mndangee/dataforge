"use client";

// React
import { useState, type ReactNode } from "react";

// Components
import Btn from "@/components/common/Btn";
import Modal from "@/components/common/Modal";

export interface ConfirmModalProps {
  isOpen: boolean;
  /** 배경 또는 닫기 버튼 클릭 */
  onClose: () => void;
  /** 취소 버튼에 별도 동작이 있을 때만 지정 */
  onCancel?: () => void;
  title?: string;
  message: ReactNode;
  cancelLabel?: string;
  confirmLabel?: string;
  /** 확인 클릭 시 (비동기 허용). 닫기/후처리는 호출부에서 처리 */
  onConfirm: () => void | Promise<void>;
  showCloseBtn?: boolean;
  /** `#app-main` 기준 오버레이 (내비 제외) */
  anchorMain?: boolean;
}

export default function ConfirmModal({
  isOpen,
  onClose,
  onCancel = onClose,
  title,
  message,
  cancelLabel = "취소",
  confirmLabel = "확인",
  onConfirm,
  showCloseBtn = false,
  anchorMain = false,
}: ConfirmModalProps): React.JSX.Element {
  const [busy, setBusy] = useState(false);

  const handleConfirm = (): void => {
    void (async () => {
      setBusy(true);
      try {
        await Promise.resolve(onConfirm());
      } finally {
        setBusy(false);
      }
    })();
  };

  /** X 버튼과 겹치지 않도록 상단 여백 */
  const pad = showCloseBtn ? "px-8 pt-12 pb-8" : "px-8 py-10";

  return (
    <Modal isOpen={isOpen} onClose={busy ? undefined : onClose} size="small" showCloseBtn={showCloseBtn && !busy} anchorMain={anchorMain}>
      <div className={`flex w-full flex-col items-center text-center ${pad}`}>
        {title ? <h2 className="typo-title-3 text-label-normal w-full font-bold">{title}</h2> : null}
        <div className={`typo-body-2-normal text-label-neutral w-full ${title ? "mt-3" : ""}`}>{message}</div>
        <div className="mt-8 flex w-full flex-wrap items-center justify-center gap-3">
          <Btn category="secondary" variant width={128} disabled={busy} onClick={onCancel}>
            {cancelLabel}
          </Btn>
          <Btn category="primary" width={128} disabled={busy} onClick={handleConfirm}>
            {confirmLabel}
          </Btn>
        </div>
      </div>
    </Modal>
  );
}
