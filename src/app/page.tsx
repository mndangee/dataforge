"use client";

// React
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

// Components
import Header from "@/components/shared/Header";
import { ImportProjectResultModal, NoticeModal } from "@/components/common/modals";
import Modal from "@/components/common/Modal";
import ProjectsList from "@/components/main/ProjectList";
import ProjectTab, { type ProjectTabValue } from "@/components/main/ProjectTab";
import ProxyServerSettingsCard from "@/components/main/ProxyServerSettingsCard";
import DataSettingsCard from "@/components/main/DataSettingsCard";
import Btn from "@/components/common/Btn";
// Libs
import { navigateApp } from "@/libs/app-navigation";
import {
  DUPLICATE_PROJECT_NAME_MESSAGE,
  analyzeSharedProjectImport,
  executeSharedProjectImport,
  getAppProxyConfig,
  getMockProxyStatus,
  getStartupProxyRecoveryNotice,
  getProjectHref,
  getStoredProjects,
  hydrateProjects,
  PROJECTS_CHANGED_EVENT,
  readHomeProjectTabFromUrl,
  subscribeSharedProjectImportProgress,
  type ProjectImportProgress,
  type ProjectImportSummary,
} from "@/libs/projects/store";

// Types
import type { Project } from "@/types";

type HomeProxyConnectionState = "disconnected" | "connected" | "attention";

export default function HomePage(): React.JSX.Element {
  const [projects, setProjects] = useState<Project[]>([]);
  const [folderQuery, setFolderQuery] = useState("");
  const [projectsHydrated, setProjectsHydrated] = useState(false);
  const [projectTab, setProjectTab] = useState<ProjectTabValue>(() => readHomeProjectTabFromUrl());
  const [importModal, setImportModal] = useState<{ open: boolean; message: string }>({ open: false, message: "" });
  const [importComplete, setImportComplete] = useState<{ projectName: string; projectHref: string; summary: ProjectImportSummary } | null>(null);
  const [proxySettingsOpen, setProxySettingsOpen] = useState(false);
  const [proxySettingsBusy, setProxySettingsBusy] = useState(false);
  const [dataSettingsOpen, setDataSettingsOpen] = useState(false);
  const [dataSettingsBusy, setDataSettingsBusy] = useState(false);
  const [startupRecoveryMessage, setStartupRecoveryMessage] = useState("");
  const [proxyConnectionState, setProxyConnectionState] = useState<HomeProxyConnectionState>("disconnected");
  const [importBusy, setImportBusy] = useState(false);
  const [importProgress, setImportProgress] = useState<ProjectImportProgress | null>(null);
  const importBusyRef = useRef(false);

  const refreshProxyConnectionState = useCallback(async () => {
    const [config, status] = await Promise.all([getAppProxyConfig(), getMockProxyStatus()]);
    const configured = Boolean(config.proxyServer.enabled && config.interceptGateway?.enabled);
    if (!configured) {
      setProxyConnectionState("disconnected");
      return;
    }
    setProxyConnectionState(status?.listening && status.interceptGateway?.listening ? "connected" : "attention");
  }, []);

  const refreshProjects = useCallback(() => {
    setProjects(getStoredProjects());
  }, []);

  /** 즐겨찾기가 1개 이상일 때만 탭 노출 */
  const showProjectTabs = projects.some((p) => p.isFavorite);
  /** 탭을 숨길 땐 항상 전체 목록(즐겨찾기만 보기 상태로 비어 보이지 않도록) */
  const tabForList = showProjectTabs ? projectTab : "all";
  const visibleProjects = useMemo(() => tabForList === "favorites" ? projects.filter((p) => p.isFavorite) : projects, [projects, tabForList]);

  useEffect(() => {
    if (projectsHydrated && !showProjectTabs && projectTab !== "all") setProjectTab("all");
  }, [projectsHydrated, showProjectTabs, projectTab]);

  const showImportModal = useCallback((message: string) => setImportModal({ open: true, message }), []);
  const closeImportModal = useCallback(() => setImportModal({ open: false, message: "" }), []);

  const showImportError = useCallback(
    (error: string | undefined, validationIssues: string[] = []) => {
      if (validationIssues.length > 0) {
        const visible = validationIssues.slice(0, 5);
        showImportModal(
          ["가져올 수 있는 JSON 응답이 없습니다.", "", ...visible, ...(validationIssues.length > visible.length ? [`외 ${validationIssues.length - visible.length}개`] : [])].join(
            "\n",
          ),
        );
        return;
      }
      if (error === "electron-only") showImportModal("Electron 앱에서만 더미 데이터를 가져올 수 있습니다.");
      else if (error === "no-json-files") showImportModal("가져올 수 있는 JSON 응답 파일이 없습니다.");
      else if (error === "invalid-manifest") showImportModal("지원하지 않거나 읽을 수 없는 더미 폴더입니다.");
      else if (error === "duplicate-name") showImportModal(DUPLICATE_PROJECT_NAME_MESSAGE);
      else if (error === "duplicate-source-folder") showImportModal("이미 동일한 폴더를 가져왔습니다.\n\n기존 더미 폴더에서 응답을 확인해 주세요.");
      else if (error === "import-session-not-found") showImportModal("가져오기 정보가 만료되었습니다. 파일을 다시 선택해 주세요.");
      else if (error === "app-restart-required") showImportModal("새 가져오기 기능을 사용하려면 앱을 완전히 종료한 후 다시 실행해 주세요.");
      else showImportModal(`가져오기에 실패했습니다. (${error ?? "알 수 없는 오류"})`);
    },
    [showImportModal],
  );

  const importProject = useCallback(
    () => {
      if (importBusyRef.current) return;
      importBusyRef.current = true;
      setImportBusy(true);
      setImportProgress({ percent: 3, label: "가져오기를 준비하고 있습니다." });
      void (async () => {
        try {
          const analyzed = await analyzeSharedProjectImport();
          if (!analyzed.ok) {
            if (analyzed.error === "cancelled") return;
            showImportError(analyzed.error, analyzed.validationIssues);
            return;
          }

          const analysis = analyzed.analysis;
          const imported = await executeSharedProjectImport(analysis.sessionId);
          if (!imported.ok) {
            showImportError(imported.error);
            return;
          }

          refreshProjects();
          setProjectTab("all");
          setFolderQuery("");
          const summary = imported.summary ?? analysis;
          const importedProjectCount = imported.projects.length;
          setImportComplete({
            projectName:
              importedProjectCount > 1
                ? `${imported.projects[0].name} 외 ${importedProjectCount - 1}개 더미 폴더`
                : imported.project.name,
            projectHref: getProjectHref(imported.project),
            summary: { ...summary, projectCount: summary.projectCount ?? importedProjectCount },
          });
        } finally {
          importBusyRef.current = false;
          setImportBusy(false);
          setImportProgress(null);
        }
      })();
    },
    [refreshProjects, showImportError],
  );

  const requestProjectImport = useCallback(() => {
    importProject();
  }, [importProject]);

  useEffect(() => {
    return subscribeSharedProjectImportProgress((progress) => {
      setImportProgress({
        percent: Math.min(100, Math.max(0, Math.round(progress.percent))),
        label: progress.label,
      });
    });
  }, []);

  useEffect(() => {
    void hydrateProjects().then(() => {
      refreshProjects();
      setProjectsHydrated(true);
    });
    void refreshProxyConnectionState();
    void getStartupProxyRecoveryNotice().then((notice) => {
      if (notice) setStartupRecoveryMessage(notice.message);
    });
    const timer = window.setInterval(() => void refreshProxyConnectionState(), 1500);
    return () => window.clearInterval(timer);
  }, [refreshProjects, refreshProxyConnectionState]);

  useEffect(() => {
    refreshProjects();
    const onChange = (): void => refreshProjects();
    window.addEventListener(PROJECTS_CHANGED_EVENT, onChange);
    return () => window.removeEventListener(PROJECTS_CHANGED_EVENT, onChange);
  }, [refreshProjects]);

  return (
    <>
      <NoticeModal isOpen={Boolean(startupRecoveryMessage)} onClose={() => setStartupRecoveryMessage("")} message={startupRecoveryMessage} anchorMain />
      <ImportProjectResultModal
        isOpen={Boolean(importComplete)}
        projectName={importComplete?.projectName ?? ""}
        summary={importComplete?.summary ?? null}
        onClose={() => setImportComplete(null)}
        onOpenProject={() => {
          if (!importComplete) return;
          navigateApp(importComplete.projectHref);
          setImportComplete(null);
        }}
      />
      <NoticeModal isOpen={importModal.open} onClose={closeImportModal} message={importModal.message} />
      <Modal isOpen={importBusy && importProgress != null} size="small" panelClassName="max-w-[440px]" anchorMain>
        <div className="p-7">
          <div className="flex items-center justify-between gap-4">
            <h2 className="typo-title-3 text-label-normal font-bold">더미 데이터 가져오는 중</h2>
            <strong className="text-lg tabular-nums text-[#3478F6]">{importProgress?.percent ?? 0}%</strong>
          </div>
          <p className="typo-body-2-normal text-label-assistant mt-3 min-h-6">{importProgress?.label}</p>
          <div
            className="mt-5 h-2.5 overflow-hidden rounded-full bg-gray-200"
            role="progressbar"
            aria-label="더미 데이터 가져오기 진행률"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={importProgress?.percent ?? 0}
            aria-valuetext={`${importProgress?.percent ?? 0}% ${importProgress?.label ?? ""}`}
          >
            <div
              className="h-full rounded-full bg-[#3478F6] transition-[width] duration-100 ease-out"
              style={{ width: `${importProgress?.percent ?? 0}%` }}
            />
          </div>
          <p className="typo-caption-1 text-label-assistant mt-4">가져오기가 끝날 때까지 앱을 종료하지 마세요.</p>
        </div>
      </Modal>
      <Modal
        isOpen={proxySettingsOpen}
        onClose={
          proxySettingsBusy
            ? undefined
            : () => {
                setProxySettingsOpen(false);
                void refreshProxyConnectionState();
              }
        }
        size="large"
        panelClassName="max-w-[700px] !overflow-hidden"
        anchorMain
      >
        <div className="max-h-[84vh] overflow-y-auto">
          <ProxyServerSettingsCard
            onClose={
              proxySettingsBusy
                ? undefined
                : () => {
                    setProxySettingsOpen(false);
                    void refreshProxyConnectionState();
                  }
            }
            onBusyChange={setProxySettingsBusy}
          />
        </div>
      </Modal>
      <Modal
        isOpen={dataSettingsOpen}
        onClose={dataSettingsBusy ? undefined : () => setDataSettingsOpen(false)}
        size="medium"
        panelClassName="max-w-[620px] !overflow-hidden"
        anchorMain
      >
        <DataSettingsCard onClose={() => setDataSettingsOpen(false)} onBusyChange={setDataSettingsBusy} />
      </Modal>

      <div className="flex h-full min-h-0 flex-col overflow-hidden">
        <Header variant="main" title="더미 폴더 관리" onImportProject={requestProjectImport} importBusy={importBusy} />

        <div className="min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto w-full max-w-[1600px] px-6">
            <div className="mt-8 mb-8">
              <div className="mb-4 flex items-end justify-between gap-3 border-b border-gray-200">
                <div>{showProjectTabs ? <ProjectTab activeTab={projectTab} onTabChange={setProjectTab} /> : null}</div>
                <div className="mb-2 flex flex-wrap items-center justify-end gap-2">
                  <Btn category="secondary" variant size="medium" width={160} onClick={() => setDataSettingsOpen(true)}>
                    데이터 관리
                  </Btn>
                  <Btn
                    category="secondary"
                    variant
                    size="medium"
                    width={160}
                    className="!justify-center"
                    startIcon={
                      <span
                        role="status"
                        aria-label={proxyConnectionState === "connected" ? "연결됨" : proxyConnectionState === "attention" ? "연결 확인 필요" : "연결 안 됨"}
                        className="inline-block h-3 w-3 shrink-0 rounded-full"
                        style={{ backgroundColor: proxyConnectionState === "connected" ? "#22C55E" : proxyConnectionState === "attention" ? "#E81F1F" : "#BBBBBB" }}
                      />
                    }
                    onClick={() => setProxySettingsOpen(true)}
                  >
                    {proxyConnectionState === "attention" ? "연결 확인" : proxyConnectionState === "connected" ? "연결 중" : "더미 응답 연결"}
                  </Btn>
                </div>
              </div>
              {projectsHydrated && (
                <ProjectsList
                  projects={visibleProjects}
                  query={folderQuery}
                  onQueryChange={setFolderQuery}
                  onSearchAll={tabForList === "favorites" ? () => setProjectTab("all") : undefined}
                  onProjectsChange={refreshProjects}
                />
              )}
            </div>
          </div>
        </div>
      </div>
    </>
  );
}
