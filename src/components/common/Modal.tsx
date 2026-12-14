// Assets
import Btn from "@/components/common/Btn";
import CloseIcon from "@/assets/svg/CloseIcon";

// Internal
import ModalMainPortal from "./ModalMainPortal";
import ModalPortal from "./ModalPortal";

type ModalSizeType = "small" | "medium" | "large";

export interface ICommonModalProps {
  /** 모달 오픈 유무 */
  isOpen: boolean;
  /** 모달 닫기 */
  onClose?: () => void;
  /** 모달 컨텐츠 */
  children: React.ReactNode;
  /** 모달 사이즈 */
  size: ModalSizeType;
  /** 패널 max-width 등 (지정 시 `size`의 max-width 대신 사용) */
  panelClassName?: string;
  /** 우측 상단 Close 버튼 유무 */
  showCloseBtn?: boolean;
  /**
   * true이면 `#app-main`이 있을 때 그 영역 기준 absolute 오버레이(내비 제외 가운데).
   * 없으면 기존처럼 `#modal` + fixed.
   */
  anchorMain?: boolean;
}

const modalSize: Record<ModalSizeType, string> = {
  small: "max-w-[400px]",
  medium: "max-w-[560px]",
  large: "max-w-[980px]",
};

const ModalContents = (props: ICommonModalProps) => {
  const overlay = props.anchorMain ? "absolute" : "fixed";
  return (
    <div className={`${overlay} inset-0 z-[1000] flex items-center justify-center p-6`}>
      <button type="button" className={`${overlay} inset-0 bg-black/70`} onClick={props.onClose} aria-label="닫기" />
      <div
        role="dialog"
        aria-modal="true"
        className={`${props.panelClassName ?? modalSize[props.size]} border-border-enabled rounded-4 bg-background-white relative z-[1] max-h-[86vh] w-full overflow-y-auto border shadow-lg`}
        onClick={(e) => e.stopPropagation()}
      >
        {props.children}
        {props.showCloseBtn && (
          <Btn
            appearance="icon"
            className="hover:bg-background-secondary-weak absolute top-6 right-6 rounded p-1 text-neutral-900 hover:text-neutral-700"
            onClick={props.onClose}
            aria-label="닫기"
          >
            <CloseIcon />
          </Btn>
        )}
      </div>
    </div>
  );
};

export default function Modal(props: ICommonModalProps) {
  const isStorybook = typeof window !== "undefined" && window.self !== window.top;
  const useMain = Boolean(props.anchorMain) && typeof document !== "undefined" && document.getElementById("app-main") != null;

  return (
    props.isOpen &&
    (isStorybook ? (
      <ModalContents {...props} anchorMain={false} />
    ) : useMain ? (
      <ModalMainPortal>
        <ModalContents {...props} anchorMain />
      </ModalMainPortal>
    ) : (
      <ModalPortal>
        <ModalContents {...props} anchorMain={false} />
      </ModalPortal>
    ))
  );
}
