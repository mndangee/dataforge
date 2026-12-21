"use client";

// Assets
import FolderIcon from "@/assets/svg/FolderIcon";
import PlusIcon from "@/assets/svg/PlusIcon";

// Components
import Btn from "@/components/common/Btn";

// Libs
import { requestOpenCreateProjectModal } from "@/libs/projects/store";

export default function NoProject(): React.JSX.Element {
  return (
    <div className="bg-background-white rounded-5 mt-9 flex w-full max-w-[1600px] flex-col items-center border-1 border-gray-200 py-14 text-center">
      <FolderIcon />
      <div className="typo-title-3 mt-7 mb-8 font-bold">더미 폴더가 없습니다</div>
      <Btn category="secondary" variant size="medium" onClick={() => requestOpenCreateProjectModal({ anchorMain: true })} width={240}>
        <span className="relative inline-flex items-center">
          <PlusIcon className="absolute right-full mr-3" />빈 더미 폴더 만들기
        </span>
      </Btn>
    </div>
  );
}
