type WidthUnitType = "px" | "%" | "em" | "vh";
type BtnCategoryType = "primary" | "secondary";
type BtnSizeType = "large" | "medium" | "small";

export interface IButtonProps extends Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, "type"> {
  appearance?: "button" | "text" | "icon";
  /** 버튼 내용(텍스트) */
  children: React.ReactNode;
  /** 버튼 카테고리, 디자인 시스템(피그마 컨벤션) */
  category?: BtnCategoryType;
  /** 버튼 사이즈, 디자인 시스템(피그마 컨벤션) */
  size?: BtnSizeType;
  /** 버튼 변형 유무 */
  variant?: boolean;
  /** 버튼 왼쪽 아이콘 */
  startIcon?: React.ReactNode;
  /** 버튼 오른쪽 아이콘 */
  endIcon?: React.ReactNode;
  /** 버튼 가로 길이 */
  width?: `${number}${WidthUnitType}` | number | "auto";
}

export default function Btn({
  appearance = "button", category = "primary", size = "medium", variant, width,
  startIcon, endIcon, children, className = "", style, ...nativeProps
}: IButtonProps): React.JSX.Element {
  const btnCategory: Record<BtnCategoryType, string> = {
    primary: "text-label-common bg-background-primary [&:not(:disabled)]:hover:bg-background-primary-hover",
    secondary: "text-label-common bg-background-secondary [&:not(:disabled)]:hover:bg-background-secondary-hover",
  };

  const variantCategory: Record<BtnCategoryType, string> = {
    primary: "text-label-primary border-1 border-border-primary bg-background-white [&:not(:disabled)]:hover:bg-background-primary-weak",
    secondary: "text-label-neutral border-1 border-border-enabled bg-background-white [&:not(:disabled)]:hover:bg-background-secondary-weak",
  };

  const btnSize: Record<BtnSizeType, string> = {
    large: "typo-body-2-normal h-10 px-5 gap-3",
    medium: "typo-body-2-normal h-9 px-5 gap-3",
    small: "typo-caption-1 h-8 px-4 gap-2",
  };

  const appearanceClass = {
    button: `${variant ? variantCategory[category] : btnCategory[category]} ${btnSize[size]} cn-center box-border shrink-0 whitespace-nowrap rounded-3 leading-none font-medium`,
    icon: "inline-flex shrink-0 items-center justify-center",
    text: "",
  };

  return (
    <button
      {...nativeProps}
      type="button"
      className={`${appearanceClass[appearance]} cursor-pointer disabled:cursor-no-drop disabled:opacity-50 ${className}`}
      style={{ ...style, width: width ?? style?.width ?? (appearance === "button" ? "100%" : undefined) }}
    >
      {startIcon}{children}{endIcon}
    </button>
  );
}
