import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const testFile = fileURLToPath(import.meta.url);
const profilePrefix = "dummybridge-folder-test-";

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
