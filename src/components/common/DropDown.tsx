"use client";

import { useId, useRef, useState } from "react";

import Input from "@/components/common/Input";
import DropdownUp from "@/assets/svg/DropdownUp";

import { DropDownLabel } from "@/components/common/DropDown/DropDownLabel";
import { DropDownSelectedValue } from "@/components/common/DropDown/DropDownSelectedValue";
import { DropDownOption } from "@/components/common/DropDown/DropDownOption";
import { DropDownHelperText } from "@/components/common/DropDown/DropDownHelperText";

export type DropDownCategoryType = "default" | "fluid";
export type DropDownSizeType = "large" | "medium" | "small";
type WidthUnitType = "px" | "%" | "em" | "vh";
type LabelPositionType = "vertical" | "horizon";

export interface IDropDownProps {
  className?: string;
  /** dropDown selected value 영역 backgroun color className 지정*/
  backgroundClassName?: string;
  /** readonly 여부 */
  readonly?: boolean;
  /** 필수 값 여부 */
  required?: boolean;
  /** 에러 여부 */
  error?: boolean;
  /** 드롭다운 사이즈, 디자인 시스템(피그마 컨벤션) */
  size: DropDownSizeType;
  /** 드롭다운 카테고리, 디자인 시스템(피그마 컨벤션) */
  category?: DropDownCategoryType;
  /** 드롭다운 가로 길이 */
  width: `${number}${WidthUnitType}` | number;
  /** Placeholder */
  placeHolder?: string;
  /** 지정하면 목록을 열 때 선택 영역에서 바로 검색할 수 있습니다. */
  searchPlaceholder?: string;
  emptyText?: string;
  /** 드롭다운 label */
  label: string;
  /** 드롭다운 label 위치 */
  labelPosition?: LabelPositionType;
  /** helperText */
  helperText?: string;
  /** 드롭다운 데이터 */
  data: any[];
  /** 선택된 드롭다운 상태값 -> const [sample, setSample] = useState<string>("") */
  checkedData: { [key: string]: any } & { value: string };
  /** 선택된 드롭다운 상태값 업데이트 -> const [sample, setSample] = useState<string>("") */
  setCheckedData: React.Dispatch<React.SetStateAction<any & { value: string }>>;
}

export default function DropDown({ labelPosition = "vertical", category = "default", ...props }: IDropDownProps): React.JSX.Element {
  const [dropDownOpen, setDropDownOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(-1);
  const dropDownOptionRef = useRef<HTMLDivElement>(null);
  const listId = useId();
  const keyword = query.trim().normalize().toLowerCase();
  const options = keyword
    ? props.data.filter((item) => [item.value, item.searchText].some((value) => typeof value === "string" && value.normalize().toLowerCase().includes(keyword)))
    : props.data;

  const toggle = (open: boolean): void => {
    if (props.readonly) return;
    setDropDownOpen(open);
    setQuery("");
    setActive(-1);
    dropDownOptionRef.current?.focus({ preventScroll: true });
  };

  const choose = (index: number): void => {
    const item = options[index];
    if (!item || item.isDisabled || props.readonly) return;
    props.setCheckedData(item);
    toggle(false);
  };

  const handleKeys = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    if (event.nativeEvent.isComposing || props.readonly) return;
    const { key } = event;
    if (key === "Escape" && dropDownOpen) {
      event.preventDefault();
      event.stopPropagation();
      toggle(false);
    } else if (key === "Enter" || (key === " " && event.target === event.currentTarget)) {
      event.preventDefault();
      if (!dropDownOpen) toggle(true);
      else choose(active >= 0 ? active : options.length === 1 ? 0 : -1);
    } else if (key === "ArrowDown" || key === "ArrowUp") {
      event.preventDefault();
      if (!dropDownOpen) {
        toggle(true);
        return;
      }
      const step = key === "ArrowDown" ? 1 : -1;
      let index = active < 0 && step < 0 ? options.length : active;
      do {
        index += step;
      } while (options[index]?.isDisabled);
      if (!options[index]) return;
      setActive(index);
      document.getElementById(`${listId}-${index}`)?.scrollIntoView({ block: "nearest" });
    }
  };

  return (
    <div className={`${props.className ?? ""} ${labelPosition === "vertical" ? "flex-col gap-3" : "items-center gap-5"} flex`}>
      {category === "default" && <DropDownLabel className={`${props.size === "small" && "!typo-caption-1"} typo-body-2-normal font-medium text-neutral-500`} {...props} />}

      <div
        className={`group/dropdown relative outline-none ${dropDownOpen ? "z-40" : "z-0"}`}
        tabIndex={props.readonly ? -1 : 0}
        role="combobox"
        aria-label={props.label}
        aria-expanded={dropDownOpen}
        aria-disabled={props.readonly}
        aria-controls={dropDownOpen ? listId : undefined}
        aria-activedescendant={dropDownOpen && options[active] ? `${listId}-${active}` : undefined}
        ref={dropDownOptionRef}
        style={{ width: props.width }}
        onClick={() => toggle(!dropDownOpen)}
        onKeyDown={handleKeys}
        onBlur={(event) => {
          if (event.currentTarget.contains(event.relatedTarget)) return;
          setDropDownOpen(false);
          setQuery("");
          setActive(-1);
        }}
      >
        {props.searchPlaceholder && dropDownOpen ? (
          <Input
            autoFocus
            type="search"
            size={props.size}
            aria-label={props.label + " 검색"}
            placeholder={props.searchPlaceholder}
            value={query}
            error={props.error}
            suffix={<DropdownUp />}
            onChange={(event) => {
              setQuery(event.target.value);
              setActive(-1);
            }}
          />
        ) : (
          <DropDownSelectedValue props={props} category={category} dropDownOpen={dropDownOpen} />
        )}
        {dropDownOpen && (
          <DropDownOption id={listId} label={props.label} size={props.size} category={category}>
            {options.length === 0 && <p className="typo-body-2-normal text-label-neutral px-5 py-4">{props.emptyText ?? "검색 결과가 없습니다."}</p>}
            {options.map((data, index) => (
              <div
                key={data.id ?? data.index ?? data.value}
                id={`${listId}-${index}`}
                role="option"
                aria-selected={props.checkedData.value === data.value}
                aria-disabled={Boolean(data.isDisabled)}
                className={` ${active === index ? "bg-background-primary-weak text-label-primary" : props.checkedData.value === data.value ? "bg-gray-100" : ""} ${data.isDisabled ? "text-label-disabled cursor-no-drop" : "hover:bg-background-primary-weak hover:text-label-primary cursor-pointer"} typo-body-2-normal flex items-center px-5 font-medium`}
                onMouseDown={(event) => event.preventDefault()}
                onClick={(event) => {
                  event.stopPropagation();
                  choose(index);
                }}
              >
                <span className="truncate" title={data.value}>
                  {data.value}
                </span>
              </div>
            ))}
          </DropDownOption>
        )}

        {/* helper Text 영역 */}
        <DropDownHelperText {...props} />
      </div>
    </div>
  );
}
