import type { DropDownCategoryType, DropDownSizeType, IDropDownProps } from "@/components/common/DropDown";
import { DropDownLabel } from "@/components/common/DropDown/DropDownLabel";

import DropdownDown from "@/assets/svg/DropdownDown";
import DropdownUp from "@/assets/svg/DropdownUp";

export interface IDropDownSelectedValueProps {
  props: IDropDownProps;
  category: DropDownCategoryType;
  dropDownOpen: boolean;
  selectedText?: string;
}

export function DropDownSelectedValue({ props: field, category, dropDownOpen, selectedText }: IDropDownSelectedValueProps): React.JSX.Element {
  const selectedValueText = selectedText ?? field.checkedData.value;

  const dropDownDefaultSize: Record<DropDownSizeType, string> = {
    large: "h-10 px-5 py-4 typo-body-2-normal",
    medium: "h-[40px] px-5 typo-body-2-normal",
    small: "h-8 px-4 typo-caption-1",
  };

  const dropDownFluidSize: Record<DropDownSizeType, string> = {
    large: "h-12 px-5 py-4 typo-body-2-normal",
    medium: "h-[40px] px-5 typo-body-2-normal",
    small: "h-10 px-4 py-[6px] typo-caption-1",
  };

  const dropDownCategory: Record<DropDownCategoryType, string> = {
    default: `${dropDownDefaultSize[field.size]} font-medium`,
    fluid: `${dropDownFluidSize[field.size]} font-medium`,
  };

  return (
    <div
      className={` ${dropDownCategory[category]} ${field.readonly ? "outline-border-week cursor-not-allowed" : "outline-border-enabled hover:outline-border-primary/70 group-focus-within/dropdown:outline-border-primary/70 cursor-pointer group-focus-within/dropdown:outline-2"} ${field.error ? "!outline-border-negative" : ""} ${field.backgroundClassName ?? "bg-background-white"} cn-between rounded-4 outline outline-1`}
    >
      <div className="min-w-0 flex-auto" title={selectedValueText}>
        {category === "fluid" && <DropDownLabel className={`${field.size === "small" && "!typo-caption-2"} typo-caption-1 font-medium text-neutral-300`} {...field} />}

        <div className={`truncate ${field.readonly ? "text-label-disabled" : !selectedValueText ? "text-label-assistant" : "text-label-normal"}`}>
          {selectedValueText !== "" ? selectedValueText : field.placeHolder ? field.placeHolder : ""}
        </div>
      </div>

      <div className={`flex-[0_0_20px] ${field.readonly ? "[&_path]:fill-label-disabled" : "[&_path]:fill-label-normal"}`}>{dropDownOpen ? <DropdownUp /> : <DropdownDown />}</div>
    </div>
  );
}
