import EditIcon from "@/assets/svg/EditIcon";
import Btn from "@/components/common/Btn";

interface ResponseEditButtonProps {
  label: string;
  disabled?: boolean;
  onClick: () => void;
}

export default function ResponseEditButton({ label, disabled, onClick }: ResponseEditButtonProps): React.JSX.Element {
  const action = `${label || "이름 없는 응답"} 응답 편집`;
  return (
    <Btn
      appearance="icon"
      className="enabled:hover:text-label-primary focus-visible:text-label-primary focus-visible:outline-border-primary rounded-3 h-8 w-8 text-[#94A3B8] transition-colors focus-visible:outline-1"
      aria-label={action}
      title={action}
      disabled={disabled}
      onClick={onClick}
    >
      <EditIcon />
    </Btn>
  );
}
