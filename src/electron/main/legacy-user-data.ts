import { checkEntry, isSafeProjectFolderName } from "./project-paths";
import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { copyFile, cp, lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

const projectsDir = "DummyBridge-projects";
const previousProjectsDir = "DataForge-projects";
const completed = ".legacy-data-migrated-to-dummybridge-v2";
const firstMigration = ".legacy-data-migrated-to-dummybridge";
const pendingBrowserFolders = ".legacy-browser-folders-pending";
const stateFiles = ["proxy-app-config.json", "recent-proxy-requests.json", "import-source-registry.json", "import-interface-source.json", "active-proxy-takeover.json"];
const migrationWork = ".legacy-folder-migration";
const deletedDuringMigration = ".legacy-folder-deletions";

interface Profile {
  path: string;
  entries: Set<string>;
  projectDir?: string;
}
type Folder = { id: string; name: string; folderName: string };
type FolderCopy = Folder & { source: string };
type StateCopy = { file: string; source: string; folderIds?: Record<string, string> };
type Plan = { folders: FolderCopy[]; state: StateCopy[]; browserOnly: boolean };

function missing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === "ENOENT";
}

async function exists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if (missing(error)) return false;
    throw error;
  }
}

// 복사가 실패한 동안에도 사용자는 현재 폴더를 관리할 수 있다. 이후 재시도에서 명시한 삭제를 우선한다.
export async function rememberFolderDeletion(currentPath: string, id: string | undefined): Promise<void> {
  if (!id || (!(await exists(join(currentPath, migrationWork))) && !(await exists(join(currentPath, pendingBrowserFolders))))) return;
  const dir = join(currentPath, deletedDuringMigration);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, createHash("sha256").update(id).digest("hex")), id);
}

async function deletedFolderIds(currentPath: string): Promise<string[]> {
  const dir = join(currentPath, deletedDuringMigration);
  if (!(await exists(dir))) return [];
  return Promise.all((await readdir(dir)).map((file) => readFile(join(dir, file), "utf8")));
}

async function getSources(appData: string, current: Profile): Promise<Profile[]> {
  const sources: Profile[] = [];
  const repaired = current.entries.has(firstMigration);
  // v1은 옛 레이아웃을 현재 프로필 안에 복사한 빌드다. 이미 사용한 현재 폴더(빈 폴더 포함)를 우선한다.
  if (current.entries.has(previousProjectsDir) && !(repaired && current.entries.has(projectsDir))) {
    sources.push({ ...current, projectDir: previousProjectsDir });
  }
  if (repaired) return sources;

  const names = await readdir(appData);
  let proxyAlreadyMigrated = current.entries.has(".legacy-proxy-data-migrated");
  for (const name of ["DataForge", "dataforge", "proxy"]) {
    if (!names.includes(name) || (name === "proxy" && proxyAlreadyMigrated)) continue;
    const path = join(appData, name);
    if (path === current.path) continue;
    if (!(await lstat(path)).isDirectory()) continue;
    const entries = new Set(await readdir(path));
    const projectDir = [projectsDir, previousProjectsDir].find((dir) => entries.has(dir));
    sources.push({ path, entries, projectDir });
    if (entries.has(".legacy-proxy-data-migrated")) proxyAlreadyMigrated = true;
  }
  return sources;
}

async function getFolders(root: string): Promise<FolderCopy[]> {
  const out: FolderCopy[] = [];
  if (!(await exists(root))) return out;
  await checkEntry(root, "directory");
  for (const entry of (await readdir(root, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isDirectory() || !isSafeProjectFolderName(entry.name)) continue;
    const source = join(root, entry.name);
    const manifestPath = join(source, "project.json");
    if (!(await exists(manifestPath)) || !(await lstat(manifestPath)).isFile()) continue;
    const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
    if (manifest?.version === 1 && typeof manifest.id === "string" && manifest.id && typeof manifest.name === "string") {
      out.push({ source, id: manifest.id, name: manifest.name, folderName: entry.name });
    }
  }
  return out;
}

async function makePlan(current: Profile, sources: Profile[]): Promise<Plan> {
  const ids = new Set((await getFolders(join(current.path, projectsDir))).map((folder) => folder.id));
  const folders: FolderCopy[] = [];
  const state: StateCopy[] = [];
  const occupied = new Set(current.entries);

  for (const profile of sources) {
    const rows = profile.projectDir ? await getFolders(join(profile.path, profile.projectDir)) : [];
    const folderIds = Object.fromEntries(rows.map((row) => [row.folderName, row.id]));
    for (const row of rows) {
      if (ids.has(row.id)) continue;
      ids.add(row.id);
      folders.push(row);
    }
    for (const file of stateFiles) {
      if (occupied.has(file) || !profile.entries.has(file)) continue;
      occupied.add(file);
      state.push({
        file,
        source: join(profile.path, file),
        ...((file === "proxy-app-config.json" || file === "recent-proxy-requests.json") && { folderIds }),
      });
    }
  }
  return { folders, state, browserOnly: !current.entries.has(firstMigration) && !current.entries.has(projectsDir) && !sources.some((p) => p.projectDir) };
}

function availableName(base: string, reserved: Set<string>): string {
  let candidate = base;
  for (let suffix = 2; reserved.has(candidate.normalize("NFC").toLowerCase()); suffix++) candidate = `${base}-${suffix}`;
  return candidate;
}

async function publishFolder(root: string, scratch: string, row: FolderCopy, names: Set<string>, displayNames: Set<string>): Promise<Folder> {
  if (!isSafeProjectFolderName(row.folderName)) throw new Error("이전할 폴더 이름을 확인해 주세요.");
  const folderName = availableName(row.folderName, names);
  const name = availableName(row.name, displayNames);
  await checkEntry(row.source, "directory");
  await cp(row.source, scratch, { recursive: true, errorOnExist: true, force: false, filter: async (path) => {
    const entry = await lstat(path);
    return entry.isFile() || entry.isDirectory();
  } });
  const manifestPath = join(scratch, "project.json");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  if (manifest.id !== row.id) throw new Error(`이전할 더미 폴더의 ID가 변경되었습니다: ${row.folderName}`);
  if (manifest.folderName !== folderName || manifest.name !== name) {
    await rm(manifestPath);
    await writeFile(manifestPath, JSON.stringify({ ...manifest, name, folderName }, null, 2));
  }
  await rename(scratch, join(root, folderName));
  names.add(folderName.normalize("NFC").toLowerCase());
  displayNames.add(name.normalize("NFC").toLowerCase());
  return { id: row.id, folderName, name };
}

async function publishState(current: string, scratch: string, item: StateCopy, byId: Map<string, Folder>): Promise<void> {
  const dest = join(current, item.file);
  if (await exists(dest)) return;
  await checkEntry(item.source, "file");
  await copyFile(item.source, scratch, constants.COPYFILE_EXCL);
  const ids = item.folderIds;
  if (ids) {
    const json = JSON.parse(await readFile(scratch, "utf8"));
    const resolveFolder = (key: string): Folder | undefined => (Object.hasOwn(ids, key) ? byId.get(ids[key]) : undefined);
    let changed = false;
    if (item.file === "proxy-app-config.json") {
      const selected = json.proxyServer?.servingFolderName;
      if (typeof selected === "string") {
        const folder = resolveFolder(selected)?.folderName ?? null;
        if (folder !== selected) {
          json.proxyServer.servingFolderName = folder;
          changed = true;
        }
      }
      for (const [tran, key] of Object.entries(json.mockTranFolderSelections ?? {})) {
        if (typeof key !== "string") continue;
        const folder = resolveFolder(key)?.folderName;
        if (folder === key) continue;
        if (folder) json.mockTranFolderSelections[tran] = folder;
        else delete json.mockTranFolderSelections[tran];
        changed = true;
      }
    } else if (Array.isArray(json.requests)) {
      for (const request of json.requests) {
        if (!Array.isArray(request?.candidateFolders)) continue;
        request.candidateFolders = request.candidateFolders.flatMap((candidate: { folderName: string; name: string }) => {
          const target = candidate && resolveFolder(candidate.folderName);
          if (target && candidate.name === target.name && candidate.folderName === target.folderName) return [candidate];
          changed = true;
          return target ? [{ ...candidate, name: target.name, folderName: target.folderName }] : [];
        });
        if (request.selectionRequired && !request.candidateFolders.length) {
          request.selectionRequired = false;
          changed = true;
        }
      }
    }
    if (changed) await writeFile(scratch, JSON.stringify(json, null, 2));
  }
  await rename(scratch, dest);
}

async function writeAtomic(path: string, text: string): Promise<void> {
  const temp = path + "." + randomUUID();
  try {
    await writeFile(temp, text, { flag: "wx", mode: 0o600 });
    await rename(temp, path);
  } finally {
    await rm(temp, { force: true });
  }
}

export async function migrateLegacyUserData(appData: string, currentPath: string, showStartup: () => void): Promise<void> {
  await mkdir(currentPath, { recursive: true });
  const current: Profile = { path: currentPath, entries: new Set(await readdir(currentPath)) };
  const work = join(currentPath, migrationWork);
  const planPath = join(work, "plan.json");
  let sources: Profile[] = [];
  let savedPlan: Plan | undefined;
  try {
    if (current.entries.has(completed)) return;
    await mkdir(work, { recursive: true });
    await checkEntry(work, "directory");
    if (await exists(planPath)) {
      await checkEntry(planPath, "file");
      savedPlan = JSON.parse(await readFile(planPath, "utf8")) as Plan;
    } else {
      // 실패한 실행에서도 앱은 열리며 빈 프로젝트 디렉터리를 만든다. 첫 실행 당시의 레이아웃으로 판단한다.
      const initial = join(work, "initial-entries.json");
      if (await exists(initial)) current.entries = new Set<string>(JSON.parse(await readFile(initial, "utf8")));
      else await writeAtomic(initial, JSON.stringify([...current.entries]));
      sources = await getSources(appData, current);
      // 첫 창이 열리기 전에 원본 LevelDB 전체를 복사한다.
      const storage = sources.find((p) => p.entries.has("Local Storage"));
      if (storage && !(await exists(join(currentPath, "Local Storage")))) {
        const stage = await mkdtemp(join(currentPath, ".legacy-local-storage-"));
        try {
          await cp(join(storage.path, "Local Storage"), stage, { recursive: true, filter: (file) => basename(file) !== "LOCK" });
          await rename(stage, join(currentPath, "Local Storage"));
        } finally {
          await rm(stage, { recursive: true, force: true });
        }
      }
    }
  } finally {
    showStartup();
  }

  const plan = savedPlan ?? (await makePlan(current, sources));
  const profiles = new Set([currentPath, ...["DataForge", "dataforge", "proxy"].map((name) => join(appData, name))]);
  for (const row of plan.folders) {
    const sourceRoot = dirname(row.source);
    if (!isSafeProjectFolderName(row.folderName) || !profiles.has(dirname(sourceRoot)) ||
        ![projectsDir, previousProjectsDir].includes(basename(sourceRoot)) || row.source !== join(sourceRoot, row.folderName)) {
      throw new Error("이전 기록의 더미 폴더 위치를 확인할 수 없습니다.");
    }
    await checkEntry(dirname(sourceRoot), "directory");
    await checkEntry(sourceRoot, "directory");
  }
  for (const item of plan.state) {
    const profile = dirname(item.source);
    if (!stateFiles.includes(item.file) || !profiles.has(profile) || item.source !== join(profile, item.file)) {
      throw new Error("이전 기록의 설정 파일 위치를 확인할 수 없습니다.");
    }
    await checkEntry(profile, "directory");
  }
  if (!savedPlan) await writeAtomic(planPath, JSON.stringify(plan));
  const cursorPath = join(work, "next");
  const next: number = (await exists(cursorPath)) ? JSON.parse(await readFile(cursorPath, "utf8")) : 0;
  if (!Number.isSafeInteger(next) || next < 0 || next > plan.folders.length + plan.state.length) throw new Error("데이터 이전 진행 기록을 확인할 수 없습니다.");
  const root = join(currentPath, projectsDir);
  const deleted = new Set(await deletedFolderIds(currentPath));
  const currentFolders = await getFolders(root);
  const byId = new Map<string, Folder>(currentFolders.map((row) => [row.id, row]));
  const names = new Set((await exists(root)) ? (await readdir(root)).map((name) => name.normalize("NFC").toLowerCase()) : []);
  const displayNames = new Set(currentFolders.map((row) => row.name.normalize("NFC").toLowerCase()));
  const scratch = join(work, "copy");
  for (let i = next; i < plan.folders.length + plan.state.length; i++) {
    await rm(scratch, { recursive: true, force: true });
    if (i < plan.folders.length) {
      const row = plan.folders[i];
      if (!byId.has(row.id) && !deleted.has(row.id)) {
        await mkdir(root, { recursive: true });
        byId.set(row.id, await publishFolder(root, scratch, row, names, displayNames));
      }
    } else {
      await publishState(currentPath, scratch, plan.state[i - plan.folders.length], byId);
    }
    // 다음 항목에서 실패한 뒤 사용자가 완료된 폴더를 삭제해도 다음 실행에서 되살리지 않는다.
    await writeAtomic(cursorPath, String(i + 1));
  }
  if (plan.browserOnly) await writeFile(join(currentPath, pendingBrowserFolders), "[]");
  await writeFile(join(currentPath, completed), new Date().toISOString());
  await rm(work, { recursive: true, force: true });
  if (!plan.browserOnly) await rm(join(currentPath, deletedDuringMigration), { recursive: true, force: true });
}

export type BrowserFolderCheckpoint = { done: ReadonlySet<string>; record: (id: string) => Promise<void> };

export async function migrateBrowserFoldersOnce(
  currentPath: string,
  migrate: (progress: BrowserFolderCheckpoint) => Promise<number>,
): Promise<{ ok: true; count: number } | { ok: false; error: string }> {
  if (!(await exists(join(currentPath, completed)))) return { ok: false, error: "profile-migration-pending" };
  const pending = join(currentPath, pendingBrowserFolders);
  if (!(await exists(pending))) return { ok: true, count: 0 };
  const done = new Set<string>([...JSON.parse(await readFile(pending, "utf8")), ...(await deletedFolderIds(currentPath))]);
  const count = await migrate({
    done,
    record: async (id) => {
      done.add(id);
      await writeAtomic(pending, JSON.stringify([...done]));
    },
  });
  await rm(pending);
  await rm(join(currentPath, deletedDuringMigration), { recursive: true, force: true });
  return { ok: true, count };
}

export async function finishLegacyMigrationAfterReset(currentPath: string): Promise<void> {
  await writeAtomic(join(currentPath, completed), new Date().toISOString());
  await rm(join(currentPath, pendingBrowserFolders), { force: true });
  await rm(join(currentPath, migrationWork), { recursive: true, force: true });
  await rm(join(currentPath, deletedDuringMigration), { recursive: true, force: true });
}
