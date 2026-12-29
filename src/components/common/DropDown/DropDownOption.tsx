import type { ReactNode } from "react";

import type { DropDownCategoryType, DropDownSizeType } from "@/components/common/DropDown";

export interface IDropDownOptionProps {
  size: DropDownSizeType;
  label: string;
  children: ReactNode;
  category: DropDownCategoryType;
  id: string;
}

export function DropDownOption({ id, size, label, children, category }: IDropDownOptionProps): React.JSX.Element {
  const dropDownDefaultSize: Record<DropDownSizeType, string> = {
    large: "top-10 max-h-[264px] [&>div]:h-10",
    medium: "top-[40px] max-h-[220px] [&>div]:h-[40px]",
    small: "top-8 max-h-[220px] [&>div]:h-9",
  };

  const dropDownFluidSize: Record<DropDownSizeType, string> = {
    large: "top-12 max-h-[264px] [&>div]:h-10",
    medium: "top-[40px] max-h-[220px] [&>div]:h-[40px]",
    small: "top-10 max-h-[220px] [&>div]:h-9",
  };

  const dropDownOptionCategory: Record<DropDownCategoryType, string> = {
    default: dropDownDefaultSize[size],
    fluid: dropDownFluidSize[size],
  };

  return (
    <div
      id={id}
      role="listbox"
      aria-label={label}
      className={`${dropDownOptionCategory[category]} rounded-4 border-border-enabled bg-background-white absolute z-50 mt-2 w-full overflow-y-auto overscroll-contain border shadow-lg`}
    >
      {children}
    </div>
  );
}
