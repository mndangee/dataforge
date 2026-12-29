"use client";

// React
import { useMemo, useState, type ReactNode } from "react";

// Components
import Btn from "@/components/common/Btn";
import DropDown from "@/components/common/DropDown";
import Input from "@/components/common/Input";
import Modal from "@/components/common/Modal";
import TextArea from "@/components/common/TextArea";

import NoticeModal from "./NoticeModal";

// Libs
import { addProjectApiEndpoint, formatAddApiUserError, updateProjectApiEndpoint } from "@/libs/projects/store";

// Types
import type { ApiEndpoint } from "@/types";
import type { Project } from "@/types";

const METHOD_OPTIONS = [
  { value: "GET", type: "GET" },
  { value: "POST", type: "POST" },
  { value: "PUT", type: "PUT" },
  { value: "PATCH", type: "PATCH" },
  { value: "DELETE", type: "DELETE" },
];

function methodOption(method: string): (typeof METHOD_OPTIONS)[number] {
  return METHOD_OPTIONS.find((o) => o.type === method.toUpperCase()) ?? METHOD_OPTIONS[0];
}

type RegisterApiModalProps = {
  isOpen: boolean;
  onClose: () => void;
  onRegistered?: (project: Project, name: string) => void;
} & ({ project: Project; projects?: never; initialEndpoint?: ApiEndpoint | null } | { projects: Project[]; project?: never; initialEndpoint?: never });

export type { RegisterApiModalProps };

function folderOptions(projects: Project[]): { id: string; value: string; searchText: string }[] {
  const paths = projects.map((project) => {
    const route = project.importRoute;
    const path = route?.directory ? [route.rootName, route.directory].filter(Boolean).join("/") : project.name;
    return { project, path };
  });
  const counts = new Map<string, number>();
  for (const { path } of paths) counts.set(path, (counts.get(path) ?? 0) + 1);
  return paths
    .sort((a, b) => Number(b.project.isFavorite) - Number(a.project.isFavorite) || a.path.localeCompare(b.path, "ko", { numeric: true }))
    .map(({ project, path }) => ({
      id: project.id,
      searchText: [project.name, project.folderName, path].join("\n"),
      value: (project.isFavorite ? "★ " : "") + (counts.get(path) === 1 ? path : `${path} (${project.folderName ?? project.id})`),
    }));
}

export default function RegisterApiModal(props: RegisterApiModalProps): React.JSX.Element | null {
  return props.isOpen ? <RegisterApiForm {...props} /> : null;
}

function RegisterApiForm({ onClose, project: fixedProject, projects, onRegistered, initialEndpoint }: RegisterApiModalProps): React.JSX.Element {
  const isEdit = Boolean(initialEndpoint?.id);
  const options = useMemo(() => folderOptions(projects ?? []), [projects]);
  const [folderId, setFolderId] = useState(options.length === 1 ? options[0].id : "");
  const project = fixedProject ?? projects?.find((item) => item.id === folderId);
  const [saving, setSaving] = useState(false);
  const [method, setMethod] = useState(() => methodOption(initialEndpoint?.method ?? "GET"));
  const [apiName, setApiName] = useState(initialEndpoint?.name ?? "");
  const [trans, setTrans] = useState(initialEndpoint?.tran ?? "");
  const [description, setDescription] = useState(initialEndpoint?.description ?? "");
  const [nameError, setNameError] = useState(false);
  const [transError, setTransError] = useState(false);
  const [descriptionError, setDescriptionError] = useState(false);
  const [noticeOpen, setNoticeOpen] = useState(false);
  const [noticeMessage, setNoticeMessage] = useState("");

  const handleSubmit = async (): Promise<void> => {
    if (saving || !project) return;
    const n = apiName.trim();
    const transTrim = trans.trim();
    const desc = description.trim();
    let invalid = false;
    if (!n) {
      setNameError(true);
      invalid = true;
    } else {
      setNameError(false);
    }
    if (!transTrim) {
      setTransError(true);
      invalid = true;
    } else {
      setTransError(false);
    }
    if (!desc) {
      setDescriptionError(true);
      invalid = true;
    } else {
      setDescriptionError(false);
    }
    if (invalid) return;
    const body = {
      method: method.type,
      tran: transTrim,
      description: desc,
      name: n,
    };
    setSaving(true);
    try {
      const res = initialEndpoint?.id ? await updateProjectApiEndpoint(project.id, initialEndpoint.id, body) : await addProjectApiEndpoint(project.id, body);
      if (!res.ok) {
        setNoticeMessage(formatAddApiUserError(res.error));
        setNoticeOpen(true);
        return;
      }
      onClose();
      onRegistered?.(project, n);
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <NoticeModal isOpen={noticeOpen} onClose={() => setNoticeOpen(false)} message={noticeMessage} />
      <Modal isOpen onClose={saving ? undefined : onClose} size="medium" showCloseBtn={!saving} anchorMain>
        <div className="px-8 pt-12 pb-8">
          <h2 className="typo-title-3 text-label-normal font-bold">{isEdit ? "API 수정" : "API 등록"}</h2>
          <p className="typo-body-2-normal text-label-assistant mt-2">표시된 필수 항목을 입력하면 더미 폴더의 API 목록에 반영됩니다.</p>

          <div className="mt-6 space-y-5">
            {projects && (
              <DropDown
                label="저장할 더미 폴더"
                size="medium"
                width="100%"
                data={options}
                checkedData={options.find((item) => item.id === folderId) ?? { value: "" }}
                setCheckedData={(option: { id: string }) => setFolderId(option.id)}
                placeHolder="더미 폴더를 선택해 주세요"
                searchPlaceholder="폴더 이름 또는 경로 검색"
                emptyText="검색과 일치하는 폴더가 없습니다."
                readonly={saving}
                required
              />
            )}
            <div className="flex flex-row items-start gap-4">
              <div className="flex min-w-0 flex-1 flex-col gap-3">
                <RequiredLabel>API 이름</RequiredLabel>
                <Input
                  value={apiName}
                  placeholder="예: goPinCertRequest"
                  width="100%"
                  error={nameError}
                  onChange={(e) => {
                    setApiName(e.target.value);
                    if (nameError) setNameError(false);
                  }}
                />
                {nameError ? <p className="typo-caption-1 text-label-negative mt-2">API 이름을 입력해 주세요.</p> : null}
              </div>
              <div className="w-[200px] shrink-0">
                <DropDown
                  label="HTTP 메서드"
                  size="medium"
                  width="100%"
                  labelPosition="vertical"
                  data={METHOD_OPTIONS}
                  checkedData={method}
                  setCheckedData={setMethod}
                  placeHolder="선택"
                  required
                />
              </div>
            </div>

            <div className="flex flex-col gap-3">
              <RequiredLabel>트랜 이름</RequiredLabel>
              <Input
                value={trans}
                placeholder="예: DEMO.API0001"
                width="100%"
                error={transError}
                onChange={(e) => {
                  setTrans(e.target.value);
                  if (transError) setTransError(false);
                }}
              />
              {transError ? <p className="typo-caption-1 text-label-negative mt-2">트랜 이름을 입력해 주세요.</p> : null}
            </div>

            <div className="flex flex-col gap-3">
              <RequiredLabel>API 설명</RequiredLabel>
              <TextArea
                value={description}
                placeholder="이 API의 역할을 간단히 적어 주세요."
                width="100%"
                error={descriptionError}
                onChange={(e) => {
                  setDescription(e.target.value);
                  if (descriptionError) setDescriptionError(false);
                }}
              />
              {descriptionError ? <p className="typo-caption-1 text-label-negative mt-2">API 설명을 입력해 주세요.</p> : null}
            </div>
          </div>

          <div className="mt-10 flex justify-center gap-3">
            <Btn category="secondary" variant width={100} disabled={saving} onClick={onClose}>
              취소
            </Btn>
            <Btn category="primary" width={100} disabled={!project || saving} onClick={() => void handleSubmit()}>
              {isEdit ? "저장" : "등록"}
            </Btn>
          </div>
        </div>
      </Modal>
    </>
  );
}

function RequiredLabel({ children }: { children: ReactNode }): React.JSX.Element {
  return (
    <div className="typo-body-2-normal font-medium text-neutral-500">
      {children}
      <span className="typo-caption-1 ml-1 font-semibold text-red-500">*</span>
    </div>
  );
}
