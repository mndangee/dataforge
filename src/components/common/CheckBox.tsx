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
      [&_div]:typo-body-2-normal [&_div]:font-medium
      [&_svg]:w-6 [&_svg]:h-6
    `,
    medium: `
      [&_div]:typo-body-1-normal [&_div]:font-medium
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

  const updateTotalCheckBoxState = (event: React.MouseEvent<HTMLDivElement>): void => {
    event.stopPropagation();
    setCheckBoxStateList(Object.keys(checkBoxStateList).reduce((pre, cur) => ({ ...pre, [cur]: !isAnyChecked }), {}));
  };

  const updateCheckBoxState = (event: React.MouseEvent<HTMLDivElement>): void => {
    event.stopPropagation();
    if (value === undefined) return;

    setCheckBoxStateList((before) => ({ ...before, [value]: before[value] !== true }));
  };

  return (
    <div
      className={` ${className} cn-center items-start gap-3 ${isChecked || isAnyChecked ? checkedCheckBoxCategory[category] : checkBoxCategory[category]} ${disabled ? "disabled cursor-no-drop opacity-50" : "cursor-pointer"} ${checkBoxSize[size]} `}
      onClick={(event: React.MouseEvent<HTMLDivElement>) => {
        if (disabled) return;
        isAllCheckBox ? updateTotalCheckBoxState(event) : updateCheckBoxState(event);
      }}
    >
      <div className="flex-[0_0_auto]">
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
      </div>

      {label && <div className={`text-label-neutral flex-auto`}>{label}</div>}
    </div>
  );
}
