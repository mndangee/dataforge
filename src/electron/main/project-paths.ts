import { promises as fs } from "node:fs";
import { basename, dirname, join } from "node:path";

export const importJournal = ".dataforge-api-import.json";
const stagePrefix = ".dataforge-api-import-";
const uuidStage = /^\.dataforge-api-import-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isSafeProjectFolderName(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 200 && value === value.trim()
    && !value.includes("..") && !/[. ]$/.test(value) && !/[\\/:<>"|?*]/.test(value)
    && !Array.from(value).some((char) => char.charCodeAt(0) < 32) && !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(value);
}

export async function checkEntry(path: string, kind: "file" | "directory", optional = false): Promise<void> {
  const entry = await fs.lstat(path).catch((err: NodeJS.ErrnoException) => {
    if (optional && err.code === "ENOENT") return null;
    throw err;
  });
  if (entry && !(kind === "file" ? entry.isFile() : entry.isDirectory())) throw new Error("안전한 일반 파일 또는 폴더가 필요합니다.");
}

export async function checkProjectLayout(managedRoot: string, project: string): Promise<void> {
  if (dirname(project) !== managedRoot || !isSafeProjectFolderName(basename(project))) throw new Error("잘못된 더미 폴더 위치입니다.");
  await Promise.all([
    checkEntry(managedRoot, "directory"), checkEntry(project, "directory"), checkEntry(join(project, "apis"), "directory", true),
    checkEntry(join(project, "project.json"), "file", true), checkEntry(join(project, "apis", "index.json"), "file", true),
    checkEntry(join(project, "apis", "responses-store.json"), "file", true),
  ]);
}

export function copyImportTree(source: string, destination: string, onFile?: () => void): Promise<void> {
  return fs.cp(source, destination, {
    recursive: true,
    filter: async (path) => {
      const name = basename(path).toLowerCase();
      if (name === importJournal || name.startsWith(stagePrefix)) return false;
      const entry = await fs.lstat(path);
      if (entry.isFile()) onFile?.();
      return entry.isFile() || entry.isDirectory();
    },
  });
}

const journalFiles = [
  { relativePath: join("apis", "index.json"), backupName: "index.backup.json" },
  { relativePath: join("apis", "responses-store.json"), backupName: "responses.backup.json" },
  { relativePath: "project.json", backupName: "project.backup.json" },
];

export type ApiImportJournal = { directory: string; files: Array<{ relativePath: string; backupName: string; existed: boolean }> };

export function parseImportJournal(value: unknown): ApiImportJournal | null {
  if (!value || typeof value !== "object") return null;
  const { directory, files } = value as Partial<ApiImportJournal>;
  if (typeof directory !== "string" || !uuidStage.test(directory) || !Array.isArray(files) || files.length !== journalFiles.length) return null;
  const entries: ApiImportJournal["files"] = [];
  for (const expected of journalFiles) {
    const row = files.find((item) => item?.relativePath === expected.relativePath && item.backupName === expected.backupName);
    if (typeof row?.existed !== "boolean") return null;
    entries.push({ ...expected, existed: row.existed });
  }
  return { directory, files: entries };
}
