/** 같은 경로에 새 폴더가 생겨도 사용자가 선택한 ID만 지운다. */
export type FolderDeleteTarget = { id: string; folderName: string };

export type FolderDeleteResult = {
  deleted: string[];
  missing: string[];
  failures: { id: string; error: string }[];
  settingsWarning: boolean;
};
