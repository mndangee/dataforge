"use client";

// Assets
import DefaultRadioBoxIcon from "@/assets/svg/DefaultRadioBoxIcon";
import SelectedRadioBoxIcon from "@/assets/svg/SelectedRadioBoxIcon";

type RadioCategoryType = "default" | "box";

export interface IRadioProps {
  className?: string;
  labelColorClassName?: string;
  name: string;
  endIcon?: React.ReactNode;
  /** 비활성 여부 */
  disabled?: boolean;
  /** 라디오 카테고리, 디자인 시스템(피그마 컨벤션) */
  category?: RadioCategoryType;
  /** 라디오버튼 데이터 */
  label?: string;
  /** 라디오버튼 보조 문구 (캡션) */
  infoText?: string;
  /** infoText 아래에 표시하는 본문 설명 */
  description?: string;
  /** 라디오 값 */
  value: string;
  /** 선택된 라디오 값 -> const [sample, setSample] = useState<string>("") */
  checkedValue: string;
  /** 선택된 라디오 값 업데이트 -> const [sample, setSample] = useState<string>("") */
  setCheckedValue: (value: string) => void;
}

export default function Radio({ category = "default", ...props }: IRadioProps): React.JSX.Element {
  const checked = props.checkedValue === props.value;
  const boxStyle = checked
    ? "bg-blue-50 outline-blue-200"
    : "bg-white outline-gray-200 hover:bg-blue-50";

  return (
    <label
      className={`relative flex items-center gap-3 rounded-3 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-blue-600 ${category === "box" ? `p-5 outline outline-1 ${boxStyle}` : ""} ${props.disabled ? "cursor-not-allowed opacity-50" : "cursor-pointer"} ${props.className ?? ""}`}
    >
      <input
        className="sr-only"
        type="radio"
        name={props.name}
        value={props.value}
        checked={checked}
        disabled={props.disabled}
        onChange={() => props.setCheckedValue(props.value)}
      />
      <span aria-hidden="true" className="h-6 w-6 shrink-0">
        {checked ? <SelectedRadioBoxIcon className="h-6 w-6" /> : <DefaultRadioBoxIcon className="h-6 w-6" />}
      </span>
      <span className="min-w-0 flex-1 break-words">
        {props.label && <span className={`typo-body-1-normal block ${props.labelColorClassName ?? "text-label-normal"}`}>{props.label}</span>}
        {props.infoText && <span className="typo-caption-1 text-label-assistant block">{props.infoText}</span>}
        {props.description?.trim() && <span className="typo-body-2-normal text-label-neutral mt-0.5 block">{props.description.trim()}</span>}
      </span>
      {props.endIcon}
    </label>
  );
}
