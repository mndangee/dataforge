import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const testFile = fileURLToPath(import.meta.url);
const profilePrefix = "dummybridge-folder-test-";

// 임시 프로필의 홈에서 실제 버튼으로 삭제하고, 다음 가져오기까지 확인한다.
async function verifyFolderDialogs() {
  const waitFor = async (read, label) => {
    const deadline = Date.now() + 5000;
    do {
      const result = read();
      if (result) return result;
      await new Promise((resolve) => setTimeout(resolve, 30));
    } while (Date.now() < deadline);
    throw new Error(`화면에서 확인할 수 없음: ${label}`);
  };
  const openDialogs = () => Array.from(document.querySelectorAll('[role="dialog"]:not([aria-hidden="true"])')).filter((el) => el.getClientRects().length);
  const dialogWith = (text) => waitFor(() => openDialogs().find((el) => el.innerText.includes(text)), text);
  const clickButton = async (label, scope = document) => {
    const button = await waitFor(
      () => Array.from(scope.querySelectorAll("button")).find((el) => el.getClientRects().length && !el.disabled && el.innerText.trim() === label),
      label,
    );
    button.click();
  };
  const empty = () => document.body.innerText.includes("더미 폴더가 없습니다");

  await clickButton("모든 더미 폴더");
  await waitFor(() => document.querySelectorAll('article[role="button"]').length === 4, "가져온 폴더와 기존 폴더");
  await clickButton("더미 폴더 일괄 삭제");
  const row = await waitFor(() => document.querySelector('article[role="checkbox"]'), "폴더 체크박스");
  const icon = await waitFor(() => row.querySelector("svg"), "공통 체크박스 아이콘");
  icon.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  const selectedIcons = () => document.querySelectorAll('article[role="checkbox"] svg path[stroke="white"]').length;
  await waitFor(() => row.getAttribute("aria-checked") === "true" && selectedIcons() === 1, "체크박스를 눌러 한 폴더 선택");
  row.click();
  await waitFor(() => row.getAttribute("aria-checked") === "false" && selectedIcons() === 0, "행을 눌러 선택 해제");
  row.dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true }));
  await waitFor(() => row.getAttribute("aria-checked") === "true" && selectedIcons() === 1, "키보드로 폴더 선택");
  await clickButton("전체 선택");
  await waitFor(() => selectedIcons() === 4, "전체 폴더 선택 표시");
  await clickButton("전체 해제");
  await waitFor(() => selectedIcons() === 0, "전체 폴더 선택 해제");
  await clickButton("전체 선택");
  await clickButton("선택 삭제");
  await clickButton("삭제", await dialogWith("복구할 수 없습니다"));
  await waitFor(empty, "전체 삭제 후 빈 목록");
  await clickButton("확인", await dialogWith("4개 더미 폴더를 삭제했습니다."));

  await clickButton("더미 데이터 가져오기");
  const imported = await dialogWith("더미 데이터 가져오기 완료");
  if (openDialogs().length !== 1) throw new Error("다음 가져오기에 이전 팝업이 남아 있습니다.");
  await clickButton("닫기", imported);

  const trash = () => document.querySelector('article[aria-label="leaf 더미 폴더 열기"] button[aria-label="더미 폴더 삭제"]');
  (await waitFor(trash, "다시 가져온 폴더의 삭제 버튼")).click();
  await clickButton("취소", await dialogWith("복구할 수 없습니다"));
  await waitFor(() => openDialogs().length === 0 && trash(), "삭제 취소 후 폴더 유지");
  trash().click();
  await clickButton("삭제", await dialogWith("복구할 수 없습니다"));
  await waitFor(empty, "개별 삭제 후 빈 목록");
  await clickButton("확인", await dialogWith("1개 더미 폴더를 삭제했습니다."));
  await waitFor(() => openDialogs().length === 0, "삭제 결과 닫기");

  await clickButton("더미 응답 연결");
  const settings = await dialogWith("추가 설정");
  await clickButton("추가 설정", settings);
  const autoStart = await waitFor(() => settings.querySelector('input[type="checkbox"]'), "자동 연결 체크박스");
  if (autoStart.checked) autoStart.click();
  await waitFor(() => !settings.querySelector("#server-workdir"), "자동 연결 해제");
  autoStart.click();
  await clickButton("폴더 선택", settings);
  await waitFor(() => settings.querySelector("#server-workdir")?.value.endsWith("leaf"), "선택한 서버 코드 폴더 경로 표시");
  settings.querySelector('header button[aria-label="닫기"]').click();
}

async function runInElectron(appData, mode) {
  assert.ok(appData && basename(appData).startsWith(profilePrefix), "테스트용 임시 폴더가 필요합니다.");
  const { app, BrowserWindow, dialog } = await import("electron");
  const profile = join(appData, mode === "seed-legacy" ? "DataForge" : "DummyBridge");
  await mkdir(profile);
  app.setPath("appData", appData);
  app.setPath("userData", profile);
  app.setPath("sessionData", profile);

  if (mode === "seed-legacy") {
    app
      .whenReady()
      .then(async () => {
        const window = new BrowserWindow({ show: false });
        await window.loadFile(fileURLToPath(new URL("../out/renderer/index.html", import.meta.url)));
        await window.webContents.executeJavaScript("localStorage.setItem('dummybridge-test-setting', 'original')");
        window.webContents.session.flushStorageData();
        app.quit();
      })
      .catch((error) => {
        console.error(error);
        app.exit(1);
      });
    return;
  }

  const source = join(appData, "fixtures", "nested", "input", "bundle");
  const invalid = join(dirname(source), "invalid");
  const files = [
    [
      join(appData, "DataForge", "DataForge-projects", "legacy", "project.json"),
      JSON.stringify({ version: 1, id: "legacy-id", name: "Legacy", folderName: "legacy", isFavorite: true }),
    ],
    [join(source, "root.json"), '{"root":true}'],
    [join(source, "mirror", "mirror.json"), '[{"id":1}]'],
    [join(source, "child", "one.json"), '{"id":2}'],
    [join(source, "child", "leaf", "rows.json"), '[{"id":3}]'],
    [join(source, "broken", "bad.json"), "{"],
    [join(invalid, "child", "empty.json"), ""],
  ];
  for (const [path, contents] of files) {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, contents);
  }

  let selection = source;
  dialog.showOpenDialog = async (...args) => {
    const selected = args.at(-1).properties.includes("openDirectory") && selection;
    return selected ? { canceled: false, filePaths: [selected] } : { canceled: true, filePaths: [] };
  };
  app.on("web-contents-created", (_event, contents) => {
    contents.once("did-finish-load", async () => {
      if (!contents.getURL().startsWith("file:")) return;
      // 실제 렌더러의 preload와 IPC를 거쳐 디스크에 저장된 결과를 읽습니다.
      const call = (method, ...args) => contents.executeJavaScript(`window.api.projects[${JSON.stringify(method)}](...${JSON.stringify(args)})`);
      try {
        assert.equal(await contents.executeJavaScript("localStorage.getItem('dummybridge-test-setting')"), "original");
        const [legacy] = await call("list");
        assert.equal(legacy.id, "legacy-id");
        assert.ok(legacy.isFavorite);
        const analyzed = await call("analyzeImport");
        assert.ok(analyzed.ok);
        assert.equal(analyzed.analysis.projectName, "bundle");
        assert.equal(analyzed.analysis.skippedFileCount, 1);
        const saved = await call("executeImport", analyzed.analysis.sessionId);
        assert.ok(saved.ok);
        assert.deepEqual(saved.projects.map((folder) => folder.name).sort(), ["bundle", "child", "leaf"]);
        assert.equal(saved.summary.responseCount, 4);
        const results = saved.summary.fileResults;
        assert.deepEqual(
          results
            .filter((file) => file.status === "imported")
            .map((file) => file.fileName)
            .sort(),
          ["child/leaf/rows.json", "child/one.json", "mirror/mirror.json", "root.json"],
        );
        const rejected = results.filter((file) => file.status === "failed");
        assert.equal(rejected.length, 1);
        assert.equal(rejected[0].fileName, "broken/bad.json");
        assert.ok(rejected[0].reason);

        const folder = saved.projects.find((item) => item.name === "bundle");
        const { byApiName } = await call("getResponsesStore", folder.folderName);
        assert.deepEqual(JSON.parse(byApiName.mirror[0].configuration), [{ id: 1 }]);
        assert.deepEqual(JSON.parse(byApiName.root[0].configuration), { root: true });
        assert.equal((await call("analyzeImport")).error, "duplicate-source-folder");
        selection = invalid;
        const invalidResult = await call("analyzeImport");
        assert.equal(invalidResult.error, "no-json-files");
        assert.ok(invalidResult.validationIssues.some((issue) => issue.includes("child/empty.json")));
        selection = null;
        assert.equal((await call("analyzeImport")).error, "cancelled");
        assert.equal((await call("list")).length, 4);
        console.log("기존 폴더와 설정 이전, 폴더 구조, 객체 배열, 파일별 결과, 중복 및 취소 검증 통과");

        selection = join(source, "child", "leaf");
        const reloaded = once(contents, "did-finish-load");
        contents.reload();
        await reloaded;
        await contents.executeJavaScript(`(${verifyFolderDialogs.toString()})()`);
        assert.deepEqual(await call("list"), []);
        console.log("전체·개별 삭제 직후 결과 표시, 삭제 취소 및 다음 가져오기 검증 통과");
        app.exit(0);
      } catch (error) {
        console.error(error);
        app.exit(1);
      }
    });
  });
  await import("../out/main/index.js");
}

if (process.versions.electron) {
  await runInElectron(process.argv[2], process.argv[3]);
} else {
  const { default: electron } = await import("electron");
  const directory = await mkdtemp(join(tmpdir(), profilePrefix));
  try {
    const env = { ...process.env };
    delete env.ELECTRON_RENDERER_URL;
    delete env.ELECTRON_RUN_AS_NODE;
    for (const mode of ["seed-legacy", "verify"]) {
      const run = spawnSync(electron, [testFile, directory, mode], { env, stdio: "inherit", timeout: 60_000 });
      if (run.error) throw run.error;
      if (run.status !== 0) {
        process.exitCode = run.status ?? 1;
        break;
      }
    }
  } finally {
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}
