"use client";

// React
import Btn from "@/components/common/Btn";
import { useState, type Dispatch, type ReactNode, type SetStateAction } from "react";
import Input from "@/components/common/Input";

// Assets
import AddBtnIcon from "@/assets/svg/AddBtnIcon";

// Components
import ApiResponseRadioList from "@/components/api/ApiResponseRadioList";
import ApiResponseStatus from "@/components/api/ApiResponseStatus";

// Libs
import { getApiEditorHref } from "@/libs/projects/api-route";
import type { ProjectApi } from "@/libs/projects/api-identity";
import { navigateApp } from "@/libs/app-navigation";
import { filterApiResponses, getApiResponseGroups, type ApiResponseEditorTypeKey, type ApiResponseItem } from "@/libs/datadummy/api";

export interface ApiResponseSectionProps {
  latencyField: ReactNode;
  onAdd: (type: ApiResponseEditorTypeKey) => void;
  api: ProjectApi;
  className?: string;
  checkedValue: string;
  setCheckedValue: Dispatch<SetStateAction<string>>;
  activeItem?: Pick<ApiResponseItem, "value" | "label">;
  onApplyActiveResponse: (item: ApiResponseItem) => void | Promise<void>;
  onClearActiveResponse: (value: string) => void | Promise<void>;
  loadingSelection: boolean;
  applyBusy?: boolean;
  /** 디스크에 저장된 응답만 삭제 (내장 템플릿 제외) */
  onDeletePersistedResponse?: (item: ApiResponseItem) => void | Promise<void>;
}

function ApiResponseColumnHeader({ title, onAdd }: { title: string; onAdd: () => void }): React.JSX.Element {
  return (
    <div className="border-border-enabled flex items-center justify-between border-b pb-5">
      <div className="flex min-w-0 items-center gap-2">
        <span className="typo-body-1-normal text-label-normal font-bold tracking-wide">{title}</span>
      </div>
      <Btn appearance="icon" onClick={onAdd} aria-label={`${title} 추가`}>
        <AddBtnIcon />
      </Btn>
    </div>
  );
}

function ApiResponseColumn({
  title,
  onAdd,
  withDivider = false,
  children,
}: {
  title: string;
  onAdd: () => void;
  withDivider?: boolean;
  children: ReactNode;
}): React.JSX.Element {
  return (
    <div className={withDivider ? "border-border-enabled min-w-0 lg:mr-5 lg:border-r lg:pr-5" : "min-w-0"}>
      <div className="flex flex-col gap-7">
        <ApiResponseColumnHeader title={title} onAdd={onAdd} />
        {children}
      </div>
    </div>
  );
}

export default function ApiResponseSection({
  latencyField,
  onAdd,
  api,
  className = "",
  checkedValue,
  setCheckedValue,
  activeItem,
  onApplyActiveResponse,
  onClearActiveResponse,
  loadingSelection,
  applyBusy = false,
  onDeletePersistedResponse,
}: ApiResponseSectionProps): React.JSX.Element {
  const [query, setQuery] = useState("");
  const groups = getApiResponseGroups(api);
  const localResponses = filterApiResponses(groups.localResponses, query);
  const testResponses = filterApiResponses(groups.testResponses, query);
  const errorResponses = filterApiResponses(groups.errorResponses, query);
  const hasResults = localResponses.length + testResponses.length + errorResponses.length > 0;
  const activeValue = activeItem?.value;

  const onEdit = (item: ApiResponseItem): void => {
    const type = item.type === "local" ? "default" : item.type;
    navigateApp(getApiEditorHref(api.project.id, api.endpoint, type, item.value));
  };
  const listProps = { checkedValue, setCheckedValue, activeValue, onApplyActiveResponse, applyBusy, loadingSelection, onDeletePersistedResponse, onEdit };

  return (
    <div className={`mx-auto w-full max-w-[1600px] space-y-5 ${className}`}>
      <div className="flex flex-wrap items-end justify-between gap-5">
        {latencyField}
        <Input
          type="search"
          size="small"
          aria-label="응답 검색"
          placeholder="응답 이름, 설명, 조건 검색"
          className="ml-auto max-w-[300px] min-w-0 flex-[1_1_280px]"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      </div>
      <ApiResponseStatus
        title={loadingSelection ? "응답 설정 확인 중" : (activeItem?.label ?? "자동 선택")}
        status={loadingSelection ? "" : activeItem ? "사용 중" : "요청 본문과 일치하는 응답을 먼저 찾고, 없으면 URL 쿼리와 기본 응답을 확인합니다."}
        isActiveResponse={Boolean(activeItem)}
        action={
          activeItem && (
            <Btn
              category="secondary"
              variant
              size="small"
              width="auto"
              disabled={applyBusy}
              title="선택을 해제하고 요청에 맞춰 자동으로 응답합니다."
              onClick={() => void onClearActiveResponse(activeItem.value)}
            >
              선택 해제
            </Btn>
          )
        }
      />
      <div>
        {!hasResults ? (
          <p className="typo-body-2-normal text-label-neutral py-12 text-center">검색 결과가 없습니다. 다른 검색어를 입력해 주세요.</p>
        ) : (
          <div className="border-border-enabled rounded-3 bg-background-white grid grid-cols-1 gap-y-7 border p-7 lg:grid-cols-3">
            <ApiResponseColumn title="로컬 응답" onAdd={() => onAdd("default")} withDivider>
              <ApiResponseRadioList items={localResponses} {...listProps} />
            </ApiResponseColumn>

            <ApiResponseColumn title="테스트 응답" onAdd={() => onAdd("test")} withDivider>
              <ApiResponseRadioList items={testResponses} {...listProps} />
            </ApiResponseColumn>

            <ApiResponseColumn title="에러 응답" onAdd={() => onAdd("error")}>
              <ApiResponseRadioList items={errorResponses} {...listProps} />
            </ApiResponseColumn>
          </div>
        )}
      </div>
    </div>
  );
}
