// React
import type { ReactNode } from "react";
import { useState } from "react";

// Assets
import SearchIcon from "@/assets/svg/SearchIcon";

// Components
import Input from "@/components/common/Input";
import Btn from "@/components/common/Btn";

export type HeaderVariant = "main" | "sub";

const MAIN_HEADER_ACTION_BTN_WIDTH = 160;

export interface HeaderProps {
  className?: string;
  /** 'main' = 메인 페이지 헤더, 'sub' = 그 외 (프로젝트 등) */
  variant?: HeaderVariant;
  /** 서비스/페이지 타이틀 (메인: "Project Management", 서브: 프로젝트명) */
  title: string;
  /** 홈에서 더미 데이터 폴더 가져오기를 시작합니다. */
  onImportProject?: () => void;
  onRegisterApi?: () => void;
  importBusy?: boolean;
  /** 서브 전용: 검색 입력 시 (선택) */
  onSearch?: (value: string) => void;
}

export default function Header({ className = "", variant = "sub", ...props }: HeaderProps): React.JSX.Element {
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchValue, setSearchValue] = useState("");

  const inner = (children: ReactNode): React.JSX.Element => <div className={`mx-auto flex w-full max-w-[1600px] items-center justify-between gap-4 px-6`}>{children}</div>;

  if (variant === "main") {
    return (
      <div className={`bg-background-white w-full min-w-0 py-7 ${className}`}>
        {inner(
          <>
            <div className="typo-title-3 text-label-normal shrink-0">{props.title}</div>
            {props.onImportProject != null && (
              <div className="flex min-w-0 flex-wrap items-center justify-end gap-3">
                {props.onRegisterApi && (
                  <Btn category="secondary" variant size="medium" width={MAIN_HEADER_ACTION_BTN_WIDTH} disabled={props.importBusy} onClick={props.onRegisterApi}>
                    API 직접 등록
                  </Btn>
                )}
                <Btn category="primary" size="medium" width={MAIN_HEADER_ACTION_BTN_WIDTH} disabled={props.importBusy} onClick={props.onImportProject}>
                  {props.importBusy ? "가져오는 중..." : "더미 데이터 가져오기"}
                </Btn>
              </div>
            )}
          </>,
        )}
      </div>
    );
  }

  return (
    <header className={`bg-background-white w-full min-w-0 py-6 ${className}`}>
      {inner(
        <>
          <div className="min-w-0 flex-1 overflow-hidden">
            <a href="/" className="typo-body-1-normal text-label-assistant block truncate font-medium hover:underline hover:decoration-black">
              Projects / <span className="text-label-normal">{props.title}</span>
            </a>
          </div>
          {props.onSearch ? (
            <div className="flex shrink-0 items-center gap-2">
              {searchOpen ? (
                <Input
                  type="search"
                  placeholder="검색"
                  value={searchValue}
                  onChange={(e) => {
                    setSearchValue(e.target.value);
                    props.onSearch?.(e.target.value);
                  }}
                  onBlur={() => setSearchOpen(false)}
                  autoFocus
                  size="small"
                  width={192}
                  aria-label="검색"
                />
              ) : (
                <Btn
                  appearance="icon"
                  onClick={() => setSearchOpen(true)}
                  className="text-label-assistant hover:bg-background-secondary-weak hover:text-label-neutral rounded p-2"
                  aria-label="검색"
                >
                  <SearchIcon className="shrink-0" />
                </Btn>
              )}
            </div>
          ) : null}
        </>,
      )}
    </header>
  );
}
