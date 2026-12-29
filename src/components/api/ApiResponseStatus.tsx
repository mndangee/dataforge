"use client";

import type { ReactNode } from "react";

// Assets
import DefaultRadioBoxIcon from "@/assets/svg/DefaultRadioBoxIcon";
import NoActiveIcon from "@/assets/svg/NoActiveIcon";
import SelectedRadioBoxIcon from "@/assets/svg/SelectedRadioBoxIcon";

interface ApiResponseStatusProps {
  className?: string;
  title: string;
  status: string;
  action?: ReactNode;
  /** 목록에서 선택된 응답 행이 있을 때 true (컬럼에 항목이 전혀 없으면 false) */
  hasSelectedResponse?: boolean;
  /** 현재 선택값이 실제 활성(사용 중) 응답과 일치할 때 true */
  isActiveResponse?: boolean;
}

export default function ApiResponseStatus({
  className = "",
  title,
  status,
  action,
  hasSelectedResponse = true,
  isActiveResponse = false,
}: ApiResponseStatusProps): React.JSX.Element {
  const statusIcon = !hasSelectedResponse ? <NoActiveIcon /> : isActiveResponse ? <SelectedRadioBoxIcon className="h-8 w-8" /> : <DefaultRadioBoxIcon className="h-8 w-8" />;

  return (
    <div className={`rounded-3 bg-background-white border-border-enabled border px-5 py-4 ${className}`}>
      <div className="flex min-w-0 items-center gap-3">
        <div className="flex h-8 w-8 shrink-0 items-center justify-center">{statusIcon}</div>
        <div className="min-w-0 flex-1" role="status">
          <div className="typo-heading-2 text-label-normal truncate font-bold" title={title}>
            {title}
          </div>
          <div className="typo-body-2-normal text-label-neutral [overflow-wrap:anywhere] break-keep">{status}</div>
        </div>
        {action}
      </div>
    </div>
  );
}
