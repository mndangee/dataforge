"use client";

// React
import type { ReactNode } from "react";
import { useState } from "react";

type WidthUnitType = "px" | "%" | "em" | "vh";
export type InputSizeType = "large" | "medium" | "small";

export interface IInputProps {
  className?: string;
  type?: "text" | "search";
  autoFocus?: boolean;
  inputRef?: React.Ref<HTMLInputElement>;
  id?: string;
  "aria-label"?: string;
  /** 인풋 가로 길이 */
  width?: `${number}${WidthUnitType}` | number;
  /** 인풋 사이즈, 디자인 시스템(피그마 컨벤션) */
  size?: InputSizeType;
  /** 비활성화 여부 */
  disabled?: boolean;
  /** 유효성 여부 */
  error?: boolean;
  /** 입력 값 */
  value: string;
  /** placeholder */
  placeholder?: string;
  /** 입력 값 변경 이벤트 */
  onChange: (value: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => void;
  /** 키보드 입력 시 이벤트 */
  onKeyDown?: (value: React.KeyboardEvent<any>) => void;
  /** 키보드 포커스 이벤트 */
  onFocus?: () => void;
  /** 키보드 포커스 아웃 이벤트 */
  onBlur?: () => void;
  /** 인풋 오른쪽 접미사(단위 등), 필드 안에 표시 */
  suffix?: ReactNode;
}

export default function Input({ size = "medium", inputRef, ...args }: IInputProps): React.JSX.Element {
  const props = { ...args, size };

  const [isFocus, setIsFocus] = useState<boolean>(false);

  const inputWidth = props.width ? (typeof props.width === "string" ? props.width : `${props.width}px`) : "100%";

  const textSize: Record<InputSizeType, string> = {
    large: "typo-body-1-normal font-medium",
    medium: "typo-body-2-normal font-medium",
    small: "typo-caption-1 font-medium",
  };

  const inputType: Record<InputSizeType, string> = {
    large: `px-6 h-10 ${textSize["large"]}`,
    medium: `px-6 h-[40px] ${textSize["medium"]}`,
    small: `px-4 h-8 ${textSize["small"]}`,
  };

  return (
    <div
      className={`${props.className ?? ""} ${isFocus ? "outline-border-primary/70 outline-2" : ""} ${props.error ? "!outline-border-negative" : ""} ${props.disabled ? "!outline-border-week placeholder:text-label-disabled" : "hover:outline-border-primary/70"} rounded-4 outline-border-enabled flex w-full items-center gap-3 overflow-hidden outline outline-1`}
      style={{ width: inputWidth }}
    >
      <input
        ref={inputRef}
        type={props.type}
        autoFocus={props.autoFocus}
        id={props.id}
        aria-label={props["aria-label"]}
        className={`${inputType[size]} !bg-background-white placeholder:text-label-assistant disabled:text-label-disabled outline-none ${props.suffix != null ? "min-w-0 flex-1 !px-6 !pr-2" : "w-full"}`}
        placeholder={props.placeholder}
        disabled={props.disabled}
        value={props.value}
        onFocus={() => {
          setIsFocus(true);
          props.onFocus?.();
        }}
        onBlur={() => {
          setIsFocus(false);
          props.onBlur?.();
        }}
        onChange={props.onChange}
        onKeyDown={props.onKeyDown}
        onClick={(e) => e.stopPropagation()}
      />
      {props.suffix != null ? (
        <span className="typo-body-2-normal text-label-neutral shrink-0 pr-5 font-semibold select-none">{props.suffix}</span>
      ) : null}
    </div>
  );
}
