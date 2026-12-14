"use client";

// Assets
import AnyCheckedCheckBoxIcon from "@/assets/svg/AnyCheckedCheckBoxIcon";
import DefaultCheckBoxIcon from "@/assets/svg/DefaultCheckBoxIcon";
import DefaultCheckIcon from "@/assets/svg/DefaultCheckIcon";
import SelectedCheckBoxIcon from "@/assets/svg/SelectedCheckBoxIcon";
import SelectedCheckIcon from "@/assets/svg/SelectedCheckIcon";

export type checkBoxObjectType = { [key: number | string]: boolean };

type CheckBoxCategoryType = "checkbox" | "check";
type CheckBoxSizeType = "small" | "medium";

interface Iprops {
  className?: string;
  /** 행 자체가 선택 컨트롤일 때 체크 표시만 그립니다. */
  indicatorOnly?: boolean;
  "aria-label"?: string;
  /** 비활성 여부 */
  disabled?: boolean;
  /** 전체 체크박스 여부 */
  isAllCheckBox?: boolean;
  /** 체크박스 타입 */
  category?: CheckBoxCategoryType;
  /** 체크박스 타입 */
  size?: CheckBoxSizeType;
  /** 체크박스 데이터 */
  label?: string;
  /** 데이터 ID */
  value?: number | string;
  /** checkBox 데이터 상태 리스트 */
  checkBoxStateList: checkBoxObjectType;
  /** checkBox 데이터 상태 리스트업데이트 */
  setCheckBoxStateList: React.Dispatch<React.SetStateAction<checkBoxObjectType>>;
}

export default function CheckBox({ category = "checkbox", size = "medium", ...props }: Iprops): React.JSX.Element {
  const { className, disabled, isAllCheckBox, label, value, checkBoxStateList, setCheckBoxStateList } = props;

  const checkBoxSize: Record<CheckBoxSizeType, string> = {
    small: `
      [&_span]:typo-body-2-normal [&_span]:font-medium
      [&_svg]:w-6 [&_svg]:h-6
    `,
    medium: `
      [&_span]:typo-body-1-normal [&_span]:font-medium
      [&_svg]:w-7 [&_svg]:h-7
    `,
  };

  const checkBoxCategory: Record<CheckBoxCategoryType, string> = {
    checkbox: `
      [&:not(.disabled)_path.border-path]:hover:fill-border-primary
    `,
    check: `
      [&:not(.disabled)_path]:hover:stroke-background-primary
    `,
  };

  const checkedCheckBoxCategory: Record<CheckBoxCategoryType, string> = {
    checkbox: `
      [&:not(.disabled)_path]:hover:fill-background-primary-hover
    `,
    check: `
      [&:not(.disabled)_path]:hover:stroke-background-primary-hover
    `,
  };

  const groupValues = isAllCheckBox ? Object.values(checkBoxStateList) : [];
  const isChecked = isAllCheckBox
    ? groupValues.length > 0 && groupValues.every(Boolean)
    : value !== undefined && checkBoxStateList[value] === true;
  const isAnyChecked = groupValues.some(Boolean);

  const toggle = (): void => {
    if (isAllCheckBox) {
      setCheckBoxStateList((current) => {
        const next = !Object.values(current).some(Boolean);
        return Object.fromEntries(Object.keys(current).map((key) => [key, next]));
      });
    } else if (value !== undefined) {
      setCheckBoxStateList((before) => ({ ...before, [value]: before[value] !== true }));
    }
  };

  const Container = props.indicatorOnly ? "span" : "label";
  return (
    <Container
      className={`${className ?? ""} cn-center relative items-start gap-3 rounded has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-blue-600 ${isChecked || isAnyChecked ? checkedCheckBoxCategory[category] : checkBoxCategory[category]} ${disabled ? "disabled cursor-no-drop opacity-50" : "cursor-pointer"} ${checkBoxSize[size]}`}
      onClick={props.indicatorOnly ? undefined : (event) => event.stopPropagation()}
    >
      {!props.indicatorOnly && (
        <input
          type="checkbox"
          className="sr-only"
          checked={isChecked}
          disabled={disabled}
          aria-label={props["aria-label"]}
          ref={(input) => { if (input) input.indeterminate = isAnyChecked && !isChecked; }}
          onChange={toggle}
        />
      )}
      <span className="flex-[0_0_auto]" aria-hidden="true">
        {isChecked ? (
          category === "checkbox" ? (
            <SelectedCheckBoxIcon />
          ) : (
            <SelectedCheckIcon />
          )
        ) : category === "checkbox" && isAnyChecked ? (
          <AnyCheckedCheckBoxIcon />
        ) : category === "checkbox" ? (
          <DefaultCheckBoxIcon />
        ) : (
          <DefaultCheckIcon />
        )}
      </span>

      {label && <span className="text-label-neutral flex-auto">{label}</span>}
    </Container>
  );
}
