"use client";

import Btn from "@/components/common/Btn";
import type { Dispatch, SetStateAction } from "react";
import { useLayoutEffect, useRef, useState } from "react";

import ResponseEditButton from "@/components/api/ResponseEditButton";
import DeleteIcon from "@/assets/svg/DeleteIcon";
import Radio from "@/components/common/Radio";
import { ConfirmModal } from "@/components/common/modals";
import type { ApiResponseItem } from "@/libs/datadummy/api";

export interface ApiResponseRadioListProps {
  items: ApiResponseItem[];
  checkedValue: string;
  setCheckedValue: Dispatch<SetStateAction<string>>;
  onEdit: (item: ApiResponseItem) => void;
  activeValue?: string;
  onApplyActiveResponse: (item: ApiResponseItem) => void | Promise<void>;
  applyBusy: boolean;
  loadingSelection: boolean;
  onDeletePersistedResponse?: (item: ApiResponseItem) => void | Promise<void>;
}

export default function ApiResponseRadioList({
  items,
  checkedValue,
  setCheckedValue,
  activeValue,
  onEdit,
  onApplyActiveResponse,
  applyBusy,
  loadingSelection,
  onDeletePersistedResponse,
}: ApiResponseRadioListProps): React.JSX.Element {
  const [pendingDelete, setPendingDelete] = useState<ApiResponseItem | null>(null);
  const selectedRow = useRef<HTMLDivElement>(null);
  const selectionByUser = useRef(false);
  useLayoutEffect(() => {
    if (!selectionByUser.current) return;
    selectionByUser.current = false;
    const row = selectedRow.current;
    if (!row) return;
    row.scrollIntoView({ block: "nearest" });

    // 창을 줄여 행이 잘릴 때만 위치를 보정한다. 다른 항목을 보는 중에는 되돌아가지 않는다.
    const keepActionVisible = (): void => {
      const viewport = row.closest("main")?.getBoundingClientRect();
      const bounds = row.getBoundingClientRect();
      if (viewport && bounds.top >= viewport.top && bounds.top < viewport.bottom && bounds.bottom > viewport.bottom - 80) {
        row.scrollIntoView({ block: "nearest" });
      }
    };
    window.addEventListener("resize", keepActionVisible);
    return () => window.removeEventListener("resize", keepActionVisible);
  }, [checkedValue]);

  return (
    <>
      <ConfirmModal
        isOpen={pendingDelete != null}
        onClose={() => setPendingDelete(null)}
        title="응답 삭제"
        message={
          <>
            <p>이 응답을 삭제하시겠습니까?</p>
            <p className="typo-body-2-normal text-label-negative mt-3">삭제된 데이터는 복구할 수 없습니다.</p>
          </>
        }
        cancelLabel="취소"
        confirmLabel="삭제"
        anchorMain
        onConfirm={async () => {
          const item = pendingDelete;
          setPendingDelete(null);
          if (item) await onDeletePersistedResponse?.(item);
        }}
      />
      <div className="flex flex-col gap-4">
        {items.map((item) => {
          const deletable = Boolean(onDeletePersistedResponse);
          const selected = checkedValue === item.value;
          return (
            <div key={item.value} ref={selected ? selectedRow : null} className="w-full scroll-mb-[80px]">
              <div
                className={`rounded-3 flex items-center gap-2 border pr-2 ${selected ? "border-border-primary bg-background-primary-weak" : "border-border-enabled bg-background-white hover:bg-background-secondary-weak"}`}
              >
                <Radio
                  name="api-detail-response"
                  disabled={applyBusy}
                  className="min-w-0 flex-1 py-5 pl-3 [overflow-wrap:anywhere]"
                  label={item.label}
                  labelColorClassName={item.type === "error" ? "text-label-negative" : undefined}
                  value={item.value}
                  infoText={item.infoText}
                  description={item.description}
                  checkedValue={checkedValue}
                  setCheckedValue={(value) => {
                    selectionByUser.current = true;
                    setCheckedValue(value);
                  }}
                />
                <ResponseEditButton label={item.label} disabled={applyBusy} onClick={() => onEdit(item)} />
                {deletable && (
                  <Btn
                    appearance="icon"
                    className="hover:text-label-negative rounded-3 h-8 w-8 text-[#94A3B8] transition-colors"
                    aria-label={`${item.label} 응답 삭제`}
                    disabled={applyBusy}
                    onClick={() => setPendingDelete(item)}
                  >
                    <DeleteIcon className="h-6 w-6 shrink-0" />
                  </Btn>
                )}
              </div>
              {(selected || item.value === activeValue) && (
                <div className="mt-3 flex justify-end">
                  {item.value === activeValue ? (
                    <span className="typo-body-2-normal flex h-8 items-center font-medium text-[#087954]" role="status">
                      사용 중
                    </span>
                  ) : (
                    <Btn width="auto" size="small" disabled={applyBusy || loadingSelection} onClick={() => void onApplyActiveResponse(item)}>
                      응답으로 사용
                    </Btn>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </>
  );
}
