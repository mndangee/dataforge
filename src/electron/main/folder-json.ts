import { createHash, randomUUID } from "node:crypto";
import { constants, promises as fs } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";

import { checkEntry, isSafeProjectFolderName } from "./project-paths";

export const MAX_IMPORT_JSON_BYTES = 10 * 1024 * 1024;

export type FolderJson = {
  relativePath: string;
  hash: string;
  /** 구버전에는 정규화한 JSON만 남아 있다. 첫 저장 후부터는 원본 바이트를 비교한다. */
  normalized?: boolean;
};

export function folderJson(relativePath: string, contents: string): FolderJson {
  return { relativePath, hash: createHash("sha256").update(contents).digest("hex") };
}

export function validFolderJsonPath(path: string): boolean {
  return (
    typeof path === "string" &&
    /\.json$/i.test(path) &&
    basename(path).toLowerCase() !== "project.json" &&
    !path.includes("\0") &&
    !/[\\:]/.test(path) &&
    path.split("/").every((part) => part && part !== "." && part !== "..")
  );
}

async function checkedParent(root: string, path: string): Promise<string> {
  if (!isAbsolute(root) || !validFolderJsonPath(path)) throw new Error("invalid-path");
  await checkEntry(root, "directory");
  const parts = path.split("/");
  let parent = root;
  for (const part of parts.slice(0, -1)) {
    parent = join(parent, part);
    await checkEntry(parent, "directory");
  }
  return parent;
}

async function checkOriginal(root: string, path: string): Promise<string> {
  const parent = await checkedParent(root, path);
  const file = join(parent, basename(path));
  await checkEntry(file, "file");
  const resolved = relative(root, await fs.realpath(file)).split(sep).join("/");
  if (resolved !== path) throw new Error("outside-root");
  return file;
}

type SyncError = "source-invalid-name" | "source-unavailable" | "source-changed" | "source-write-failed" | "source-invalid-json" | "source-confirm-json5";

export class SourceError extends Error {
  constructor(public readonly code: SyncError) {
    super(code);
  }
}

function serializeFolderJson(configuration: string): string {
  try {
    const data: unknown = JSON.parse(configuration);
    const object = (value: unknown): boolean => !!value && typeof value === "object" && !Array.isArray(value);
    if (!(Array.isArray(data) ? data.every(object) : object(data))) throw new Error();
    const output = JSON.stringify(data, null, 2);
    if (Buffer.byteLength(output) > MAX_IMPORT_JSON_BYTES) throw new Error();
    return output;
  } catch {
    throw new SourceError("source-invalid-json");
  }
}

type SaveWithSource = (next: FolderJson, write: () => Promise<void>) => Promise<void>;

/** 원본 폴더에서 비어 있는 이름을 정하고 앱 저장 단계에서만 새 파일을 연다. */
export async function createFolderJson(
  root: string,
  directory: string,
  tran: string,
  configuration: string,
  reserved: Iterable<string>,
  dump: boolean,
  save: SaveWithSource,
): Promise<void> {
  const output = serializeFolderJson(configuration);
  if (!isSafeProjectFolderName(tran) || tran.startsWith(".") || tran.toLowerCase() === "project" || Buffer.byteLength(tran) > 220) {
    throw new SourceError("source-invalid-name");
  }
  const prefix = directory ? directory + "/" : "";
  const checkDirectory = async (): Promise<string> => {
    const parent = await checkedParent(root, prefix + "check.json");
    const resolved = relative(root, await fs.realpath(parent))
      .split(sep)
      .join("/");
    if (resolved !== directory) throw new Error("outside-root");
    return parent;
  };
  const key = (name: string): string => name.normalize("NFC").toLowerCase();
  const parent = await checkDirectory().catch(() => {
    throw new SourceError("source-unavailable");
  });
  try {
    const taken = new Set((await fs.readdir(parent)).map(key));
    // 원본이 잠시 사라진 기존 응답에도 같은 경로를 다시 배정하지 않는다.
    for (const path of reserved) {
      if (path.startsWith(prefix)) taken.add(key(path.slice(prefix.length)));
    }
    const candidate = (n: number): string => (dump ? tran.replace(".", "_") + "_" + n + "_Local.json" : tran + (n === 1 ? "" : ".local-" + n) + ".json");
    let number = 1;
    if (dump) {
      const start = key(tran).replace(".", "_") + "_";
      for (const file of taken) {
        const normalized = file.replaceAll(".", "_");
        if (!normalized.startsWith(start)) continue;
        const id = Number(normalized.slice(start.length).split("_")[0]);
        if (Number.isSafeInteger(id) && id >= number) number = id + 1;
      }
    }
    while (taken.has(key(candidate(number))) && Number.isSafeInteger(number)) number++;
    if (!Number.isSafeInteger(number)) throw new SourceError("source-invalid-name");
    const path = prefix + candidate(number);
    await save(folderJson(path, output), async () => {
      const file = join(await checkDirectory(), basename(path));
      // wx는 이름 결정 후 다른 프로세스가 파일을 만든 경우에도 덮어쓰지 않는다.
      const handle = await fs.open(file, "wx");
      try {
        try {
          await handle.writeFile(output, "utf8");
        } finally {
          await handle.close();
        }
      } catch (error) {
        await fs.unlink(file).catch(() => {});
        throw error;
      }
    });
  } catch (error) {
    if (error instanceof SourceError) throw error;
    if ((error as NodeJS.ErrnoException).code === "EEXIST") throw new SourceError("source-changed");
    throw new SourceError("source-write-failed");
  }
}

/** 검증한 원본만 교체한다. 앱 저장 중 문제가 생기면 준비한 임시 파일만 정리한다. */
export async function saveFolderJson(
  root: string,
  source: FolderJson,
  configuration: string,
  normalizeLegacy: (raw: string) => string,
  allowJson5Conversion: boolean,
  save: SaveWithSource,
): Promise<void> {
  let output = serializeFolderJson(configuration);
  const file = await checkOriginal(root, source.relativePath).catch(() => {
    throw new SourceError("source-unavailable");
  });
  const stat = await fs.stat(file).catch(() => {
    throw new SourceError("source-unavailable");
  });
  if (stat.size > MAX_IMPORT_JSON_BYTES || stat.nlink !== 1) throw new SourceError("source-changed");
  const raw = await fs.readFile(file, "utf8").catch(() => {
    throw new SourceError("source-unavailable");
  });
  try {
    if (folderJson(source.relativePath, source.normalized ? normalizeLegacy(raw) : raw).hash !== source.hash) throw new Error();
  } catch {
    throw new SourceError("source-changed");
  }
  if (!allowJson5Conversion) {
    try {
      JSON.parse(raw.replace(/^\uFEFF/, ""));
    } catch {
      throw new SourceError("source-confirm-json5");
    }
  }
  if (raw.startsWith("\uFEFF")) output = "\uFEFF" + output;
  if (raw.endsWith("\n")) output += "\n";
  if (raw.includes("\r\n")) output = output.replaceAll("\n", "\r\n");
  if (Buffer.byteLength(output) > MAX_IMPORT_JSON_BYTES) throw new SourceError("source-invalid-json");

  const temporary = join(dirname(file), `.dummybridge-${randomUUID()}.tmp`);
  try {
    await fs.access(file, constants.W_OK);
    await fs.writeFile(temporary, output, { flag: "wx", mode: stat.mode & 0o777 });
    await save(folderJson(source.relativePath, output), async () => {
      // 앱 파일 저장과 원본 교체 사이에 외부에서 수정되거나 이동한 경우도 중단한다.
      await checkOriginal(root, source.relativePath);
      const current = await fs.stat(file);
      if (current.ino !== stat.ino || current.size !== stat.size || current.nlink !== 1 || (await fs.readFile(file, "utf8")) !== raw) {
        throw new SourceError("source-changed");
      }
      await fs.rename(temporary, file);
    });
  } catch (error) {
    if (error instanceof SourceError) throw error;
    throw new SourceError("source-write-failed");
  } finally {
    await fs.rm(temporary, { force: true }).catch(() => {});
  }
}
