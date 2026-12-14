"use client";

// React
import Btn from "@/components/common/Btn";
import type { Dispatch, ReactNode, SetStateAction } from "react";

// Assets
import AddBtnIcon from "@/assets/svg/AddBtnIcon";

// Components
import ApiResponseRadioList from "@/components/api/ApiResponseRadioList";
import ApiResponseStatus from "@/components/api/ApiResponseStatus";

// Libs
import { getApiEditorHref } from "@/libs/projects/api-route";
import type { ProjectApi } from "@/libs/projects/api-identity";
import { navigateApp } from "@/libs/app-navigation";
import { getApiResponseGroups, type ApiResponseItem } from "@/libs/datadummy/api";

export interface ApiResponseSectionProps {
  api: ProjectApi;
  className?: string;
  checkedValue: string;
  setCheckedValue: Dispatch<SetStateAction<string>>;
  activeValue?: string;
  onApplyActiveResponse: (item: ApiResponseItem) => void | Promise<void>;
  applyBusy?: boolean;
  /** 디스크에 저장된 응답만 삭제 (내장 템플릿 제외) */
  onDeletePersistedResponse?: (item: ApiResponseItem) => void | Promise<void>;
}

function ApiResponseColumnHeader({ title, api, type }: { title: string; api: ProjectApi; type: "default" | "test" | "error" }) {
  return (
    <div className="border-border-enabled flex items-center justify-between border-b pb-5">
      <div className="flex min-w-0 items-center gap-2">
        <span className="typo-body-1-normal text-label-normal font-bold tracking-wide">{title}</span>
      </div>
      <Btn appearance="icon" onClick={() => navigateApp(getApiEditorHref(api.project.id, api.endpoint, type))} aria-label={`${title} 추가`}>
        <AddBtnIcon />
      </Btn>
    </div>
  );
}

function ApiResponseColumn({
  className = "",
  title,
  api,
  type,
  withDivider = false,
  children,
}: {
  className?: string;
  title: string;
  api: ProjectApi;
  type: "default" | "test" | "error";
  withDivider?: boolean;
  children: ReactNode;
}) {
  return (
    <div
      className={`${withDivider ? "after:bg-border-enabled relative mr-5 pr-5 after:absolute after:top-0 after:right-0 after:h-full after:w-px after:content-['']" : ""} ${className}`}
    >
      <div className="flex flex-col gap-7">
        <ApiResponseColumnHeader title={title} api={api} type={type} />
        {children}
      </div>
    </div>
  );
}

export default function ApiResponseSection({
  api,
  className = "",
  checkedValue,
  setCheckedValue,
  activeValue,
  onApplyActiveResponse,
  applyBusy = false,
  onDeletePersistedResponse,
}: ApiResponseSectionProps) {
  const { localResponses, testResponses, errorResponses } = getApiResponseGroups(api);
  const allItems = [...localResponses, ...testResponses, ...errorResponses];
  const selectedItem = allItems.find((item) => item.value === checkedValue) ?? localResponses[0];
  const isActiveSelection = Boolean(selectedItem && activeValue === selectedItem.value);

  return (
    <div className={`mx-auto w-full max-w-[1600px] space-y-5 ${className}`}>
      <ApiResponseStatus
        title={selectedItem?.label ?? ""}
        status={isActiveSelection ? "사용중" : (selectedItem?.description ?? "")}
        hasSelectedResponse={Boolean(selectedItem)}
        isActiveResponse={isActiveSelection}
        showApplyButton={Boolean(selectedItem && !isActiveSelection)}
        onApplyAsActive={selectedItem ? () => onApplyActiveResponse(selectedItem) : undefined}
        applyBusy={applyBusy}
      />

      {/* Three columns */}
      <div className="border-border-enabled rounded-3 bg-background-white flex border p-7">
        <ApiResponseColumn title="로컬 응답" api={api} type="default" className="flex-[0_0_25%]" withDivider>
          <ApiResponseRadioList
            items={localResponses}
            checkedValue={checkedValue}
            setCheckedValue={setCheckedValue}
            onDeletePersistedResponse={onDeletePersistedResponse}
          />
        </ApiResponseColumn>

        <ApiResponseColumn title="테스트 응답" api={api} type="test" className="flex-[0_0_30%]" withDivider>
          <ApiResponseRadioList
            items={testResponses}
            checkedValue={checkedValue}
            setCheckedValue={setCheckedValue}
            onDeletePersistedResponse={onDeletePersistedResponse}
          />
        </ApiResponseColumn>

        <ApiResponseColumn title="에러 응답" api={api} type="error" className="flex-[0_0_calc(45%-32px)]">
          <ApiResponseRadioList
            items={errorResponses}
            checkedValue={checkedValue}
            setCheckedValue={setCheckedValue}
            onDeletePersistedResponse={onDeletePersistedResponse}
          />
        </ApiResponseColumn>
      </div>
    </div>
  );
}
