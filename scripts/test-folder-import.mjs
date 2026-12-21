import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const testFile = fileURLToPath(import.meta.url);
const profilePrefix = "dummybridge-folder-test-";

// 임시 프로필의 홈에서 실제 버튼으로 삭제하고, 다음 가져오기까지 확인한다.
async function verifyFolderDialogs(json5Editor) {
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

  if (json5Editor) {
    await waitFor(() => document.querySelector("article"), "폴더 목록 로드");
    window.dispatchEvent(new CustomEvent("dataforge-navigate", { detail: { path: json5Editor } }));
    const editor = await waitFor(() => document.querySelector("textarea"), "가져온 JSON 편집");
    await waitFor(() => document.querySelector("#app-main")?.innerText.includes("원본 파일에도 저장됩니다"), "원본 경로 표시");
    const value = '{"root":"edited"}';
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(editor, value);
    editor.dispatchEvent(new Event("input", { bubbles: true }));
    await clickButton("저장");
    const confirm = () => dialogWith("원본을 표준 JSON으로 저장할까요?");
    await clickButton("취소", await confirm());
    await waitFor(() => !openDialogs().length && JSON.parse(editor.value).root === "edited", "취소해도 편집 내용 유지");
    await clickButton("저장하고 응답으로 사용");
    await clickButton("변환 후 저장", await confirm());
    await waitFor(() => !document.querySelector("textarea") && document.querySelector("#app-main")?.innerText.includes("사용 중"), "변환 및 적용 후 상세 복귀");
    window.dispatchEvent(new CustomEvent("dataforge-navigate", { detail: { path: "/" } }));
    await waitFor(() => document.querySelector("article"), "홈으로 복귀");
    return;
  }

  let search = await waitFor(() => document.querySelector('input[type="search"][aria-label="더미 폴더 검색"]'), "홈 검색창");
  const typeQuery = (value) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(search, value);
    search.dispatchEvent(new Event("input", { bubbles: true }));
  };
  typeQuery("leaf");
  await clickButton("모든 더미 폴더에서 검색");
  await waitFor(() => document.querySelectorAll('article[role="button"]').length === 1 && document.querySelector('article[aria-label="leaf 더미 폴더 열기"]'), "전체 폴더 검색");
  typeQuery("");
  await waitFor(() => document.querySelectorAll('article[role="button"]').length === 4, "가져온 폴더와 기존 폴더");
  const toggle = await waitFor(() => document.querySelector('button[aria-label="bundle 하위 폴더 접기"]'), "가져온 폴더 트리");
  const findLeaf = () => document.querySelector('article[aria-label="leaf 더미 폴더 열기"]');
  toggle.click();
  await waitFor(() => toggle.getAttribute("aria-expanded") === "false" && !findLeaf(), "하위 폴더 숨기기");
  typeQuery(" RoWs ");
  await waitFor(() => findLeaf() && document.querySelectorAll("article").length === 1, "접힌 하위 폴더의 API 검색");
  await clickButton("더미 폴더 일괄 삭제");
  await clickButton("검색 결과 전체 선택");
  await waitFor(() => document.querySelectorAll('article[aria-checked="true"]').length === 1, "검색 결과만 선택");
  typeQuery("no-such-folder-or-api");
  await waitFor(() => document.body.innerText.includes("검색과 일치하는 더미 폴더가 없습니다.") && document.body.innerText.includes("0개 더미 폴더 선택"), "숨은 선택 해제");
  await clickButton("취소");
  await clickButton("검색어 지우기");
  const restored = await waitFor(() => document.querySelector('button[aria-label="bundle 하위 폴더 펼치기"]'), "검색 전 접힌 상태 복원");
  restored.click();
  await waitFor(() => restored.getAttribute("aria-expanded") === "true" && findLeaf(), "하위 폴더 다시 표시");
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
  const rowCounts = [];
  let showedLoader = false;
  const observeList = () => {
    rowCounts.push(document.querySelectorAll("article").length);
    if (document.querySelector(".loader")) showedLoader = true;
  };
  const observer = new MutationObserver(observeList);
  observer.observe(document.body, { childList: true, subtree: true });
  try {
    observeList();
    await clickButton("삭제", await dialogWith("복구할 수 없습니다"));
    await waitFor(empty, "전체 삭제 후 빈 목록");
    observeList();
    if (showedLoader || rowCounts.some((count) => count !== 4 && count !== 0)) {
      throw new Error(`일괄 삭제 도중 중간 화면이 표시됐습니다: ${rowCounts.join(", ")}`);
    }
  } finally {
    observer.disconnect();
  }
  await clickButton("확인", await dialogWith("4개 더미 폴더를 삭제했습니다."));

  await clickButton("더미 데이터 가져오기");
  const imported = await dialogWith("더미 데이터 가져오기 완료");
  if (openDialogs().length !== 1) throw new Error("다음 가져오기에 이전 팝업이 남아 있습니다.");
  await clickButton("닫기", imported);
  search = await waitFor(() => document.querySelector('input[aria-label="더미 폴더 검색"]'), "가져오기 직후 검색창");
  typeQuery("rows");
  await waitFor(() => findLeaf()?.innerText.includes("rows") && findLeaf().innerText.includes("API 1개"), "가져오기 직후 API 검색 및 개수");
  typeQuery("");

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

async function verifyImportedFolderRoutes(call, directory, selectDirectory) {
  const shared = "DEMO.PLAN";
  const cases = [
    [shared + ".json", "common"],
    ["DEMO.FALLBACK.json", "root-default"],
    ["DEMO.FALLBACK/mode/preview.json", "root-preview"],
    ["alpha/" + shared + ".json", "alpha-default"],
    ["alpha/" + shared + "/mode/detail.json", "alpha-detail"],
    ["alpha/" + shared + "/mode/brief.json", "alpha-brief"],
    ["alpha/DEMO.FALLBACK/mode/local.json", "alpha-local"],
    ["alpha/DEMO.OVERRIDE.json", "local-default"],
    ["DEMO.OVERRIDE/mode/preview.json", "common-preview"],
    ["alpha/DEMO.ORDER.json", "direct"],
    ["alpha/DEMO.ORDER/DEMO.ORDER.json", "nested"],
    ["alpha/DEMO.ORDER/DEMO.ORDER_test.json", "variant"],
    ["alpha/DEMO.ORDER/mode/local.json", "local"],
    ["DEMO.ORDER/mode/common.json", "conditional"],
    ["alpha/DEMO.ALTERNATE/custom.json", "manual-only"],
    ["DEMO.ALTERNATE.json", "common-default"],
    ["beta/" + shared + ".json", "beta-default"],
    ["beta/DEMO.BETA.json", "beta-only"],
  ];
  for (const [path, owner] of cases) {
    const file = join(directory, path);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, JSON.stringify({ owner }));
  }
  selectDirectory(directory);
  const preview = await call("analyzeImport");
  assert.ok(preview.ok);
  const result = await call("executeImport", preview.analysis.sessionId);
  assert.ok(result.ok);
  assert.deepEqual(result.projects.map((p) => p.name).sort(), ["alpha", "beta", basename(directory)].sort());
  assert.equal(preview.analysis.responseCount, cases.length);
  assert.equal(result.summary.responseCount, cases.length);
  assert.equal(preview.analysis.testCount, result.summary.testCount);
  assert.equal(result.summary.testCount, 0);
  assert.equal(result.summary.errorCount, 0);
  assert.equal(result.summary.defaultCount, cases.length);
  assert.equal(preview.analysis.defaultCount, cases.length);
  const alpha = result.projects.find((p) => p.name === "alpha");
  const api = (await call("listApis", alpha.folderName)).find((row) => row.tran === shared);
  const responses = (await call("getResponsesStore", alpha.folderName)).byApiName[api.name];
  assert.deepEqual(
    responses
      .filter((row) => row.queryParams)
      .map((row) => row.queryParams.mode)
      .sort(),
    ["brief", "detail"],
  );

  const upstream = createServer((_req, res) => res.end(JSON.stringify({ owner: "upstream" })));
  const temporary = [createServer(), createServer()];
  try {
    for (const server of [upstream, ...temporary]) {
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
    }
    const [entry, internal] = temporary.map((server) => server.address().port);
    await Promise.all(temporary.map((server) => new Promise((resolve) => server.close(resolve))));
    const base = "http://127.0.0.1:" + entry;
    const settings = await call("setAppProxyConfig", {
      proxyServer: { enabled: true, port: internal, servingFolderName: "beta" },
      interceptGateway: { enabled: true, clientPort: entry, upstreamPort: upstream.address().port, autoStartUpstream: false },
    });
    assert.ok(settings.ok);
    const post = async (page, body, expected, tran = shared) => {
      const response = await fetch(base + "/api", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded", ...(page ? { referer: base + page } : {}) },
        body: new URLSearchParams({ header: JSON.stringify({ tranId: tran }), body: JSON.stringify(body) }),
      });
      const data = await response.json();
      assert.equal((data.responseMessage?.body ?? data).owner, expected, page + " " + tran);
    };
    await post("/product/alpha/?mode=detail", { __divisionName: "alpha", mode: "brief" }, "alpha-detail");
    await post("/product/factory/?state=Front&product=beta", { __divisionName: "alpha" }, "beta-default");
    await post("/product/alpha/index.html?x=1&mode=brief", {}, "alpha-brief");
    await post(null, { __divisionName: "alpha", mode: "detail" }, "alpha-detail");
    await post("/product/alpha/?mode=unknown", { mode: "brief" }, "alpha-default");
    await post("/product/alpha/?mode=local", {}, "alpha-local", "DEMO.FALLBACK");
    await post("/product/alpha/?mode=preview", {}, "root-preview", "DEMO.FALLBACK");
    await post("/product/alpha/", {}, "root-default", "DEMO.FALLBACK");
    await post("/product/alpha/", { mode: "preview" }, "common-preview", "DEMO.OVERRIDE");
    await post("/product/alpha/", { mode: "other" }, "local-default", "DEMO.OVERRIDE");
    await post("/product/alpha/", {}, "nested", "DEMO.ORDER");
    await post("/product/alpha/?mode=local", {}, "local", "DEMO.ORDER");
    await post("/product/alpha/?mode=common", {}, "conditional", "DEMO.ORDER");
    await post("/product/alpha/?mode=missing", {}, "nested", "DEMO.ORDER");
    await post("/product/alpha/", {}, "common-default", "DEMO.ALTERNATE");
    await post("/product/unknown/", {}, "common");
    await post("/product/unknown", {}, "common");
    await post("/product/factory/?product=unknown", {}, "common");
    await post("/product/alpha/", {}, "upstream", "DEMO.BETA");
    const rows = async () => (await call("getResponsesStore", alpha.folderName)).byApiName[api.name];
    const save = (row, owner, overrides = {}) =>
      call("upsertApiResponse", alpha.folderName, api.name,
        { ...row, expectedUpdatedAt: row.updatedAt, configuration: JSON.stringify({ owner }, null, 2), ...overrides },
        { projectId: alpha.id, apiId: api.id });
    const current = () => rows().then((list) => list.find((item) => item.queryParams?.mode === "detail"));
    const read = async (name) => JSON.parse(await readFile(join(directory, name), "utf8")).owner;
    const local = responses.find((item) => !item.queryParams);
    const file = "alpha/DEMO.PLAN/mode/detail.json";
    assert.equal((await current()).folderFile.relativePath, file);
    assert.ok((await save(await current(), "updated")).ok);
    assert.equal(await read(file), "updated");
    await post("/product/alpha/?mode=detail", {}, "updated");
    assert.ok((await save(await current(), "updated-again", { description: "renamed" })).ok);
    assert.equal(await read(file), "updated-again");
    assert.equal(await read("alpha/DEMO.PLAN/mode/brief.json"), "alpha-brief");
    assert.ok((await save(local, "edited-default", { folderFile: { relativePath: "beta/DEMO.PLAN.json" } })).ok);
    assert.equal(await read("alpha/DEMO.PLAN.json"), "edited-default");
    assert.equal(await read("beta/DEMO.PLAN.json"), "beta-default");
    assert.equal(await read("DEMO.PLAN.json"), "common");
    await post("/product/alpha/", {}, "edited-default");
    assert.equal((await save(local, "stale")).error, "response-conflict");
    const copy = await save(local, "test-copy", { editorType: "test", value: null });
    assert.ok(copy.ok);
    assert.ok(!(await rows()).find((item) => item.value === copy.value).folderFile);
    assert.equal(await read("alpha/DEMO.PLAN.json"), "edited-default");

    const before = await current();
    await writeFile(join(directory, file), '{"owner":"external"}');
    assert.equal((await save(before, "conflicting")).error, "source-changed");
    assert.equal(await read(file), "external");
    assert.deepEqual(await current(), before);
    await rm(join(directory, file));
    assert.equal((await save(before, "missing")).error, "source-unavailable");
    assert.deepEqual(await current(), before);
    if (process.platform !== "win32") {
      await symlink(join(directory, "beta/DEMO.PLAN.json"), join(directory, file));
      assert.equal((await save(before, "linked")).error, "source-unavailable");
      assert.equal(await read("beta/DEMO.PLAN.json"), "beta-default");
    }
    console.log("조건부·일반 응답의 원본 동기화, 앱 전용 복사, 외부 수정·삭제와 경로 검증 통과");

    const use = await call("setAppProxyConfig", {
      mockSelection: {
        kind: "response",
        projectId: alpha.id,
        apiId: api.id,
        apiName: api.name,
        tran: shared,
        folderName: alpha.folderName,
        responseValue: responses.find((row) => !row.queryParams).value,
      },
    });
    assert.ok(use.ok);
    await post("/product/alpha/?mode=detail", {}, "edited-default");
    await post("/product/factory/?product=beta", {}, "beta-default");
  } finally {
    await call("setAppProxyConfig", { proxyServer: { enabled: false }, interceptGateway: { enabled: false } });
    for (const server of [upstream, ...temporary]) {
      if (server.listening) {
        server.closeAllConnections();
        await new Promise((resolve) => server.close(resolve));
      }
    }
  }
}

async function verifyLegacySource(call, profile, source, projects) {
  // 예전 앱은 첫 폴더만 등록하고 하위 파일 경로를 응답 설명에 남겼다.
  const registryPath = join(profile, "import-source-registry.json");
  const registry = JSON.parse(await readFile(registryPath, "utf8"));
  const record = Object.values(registry.sources)[0];
  delete record.folderIds;
  delete record.root;
  await writeFile(registryPath, JSON.stringify(registry));
  const leaf = projects.find((item) => item.name === "leaf");
  const [api] = await call("listApis", leaf.folderName);
  const target = { projectId: leaf.id, apiId: api.id };
  const storePath = join(await call("getRootPath"), leaf.folderName, "apis", "responses-store.json");
  const store = JSON.parse(await readFile(storePath, "utf8"));
  const [original] = store.byApiName[api.name];
  delete original.folderFile;
  store.byApiName[api.name].push({ ...original, value: "saved-manual", id: "saved-manual", editorType: "test", description: "사용자 테스트" });
  await writeFile(storePath, JSON.stringify(store));
  const [row, test] = (await call("getResponsesStore", leaf.folderName)).byApiName[api.name];
  assert.equal(row.folderFile.relativePath, "child/leaf/rows.json");
  assert.equal(test.editorType, "test");
  assert.ok(!test.folderFile);
  const save = (body) => call("upsertApiResponse", leaf.folderName, api.name, { ...row, configuration: JSON.stringify(body), expectedUpdatedAt: row.updatedAt }, target);
  assert.equal((await save([1])).error, "source-invalid-json");
  assert.ok((await save([{ id: 7 }])).ok);
  assert.deepEqual(JSON.parse(await readFile(join(source, "child/leaf/rows.json"), "utf8")), [{ id: 7 }]);
}

async function verifyDumpSource(call, folder) {
  await mkdir(folder, { recursive: true });
  const names = ["DEMO_GROUP_1_Test.json", "DEMO_GROUP_2_Error.json", "DEMO_GROUP_3_Default.json"];
  for (const name of names) await writeFile(join(folder, name), JSON.stringify({ name }));
  const preview = await call("analyzeImport");
  assert.equal(preview.analysis.defaultCount, 3);
  const result = await call("executeImport", preview.analysis.sessionId);
  assert.equal(result.summary.defaultCount, 3);
  const { folderName, id } = result.project;
  const [api] = await call("listApis", folderName);
  const { byApiName } = await call("getResponsesStore", folderName);
  const rows = byApiName[api.name];
  assert.ok(rows.every((row) => row.editorType === "default"));
  assert.equal(rows[0].source.id, "3");
  const row = rows.find((item) => item.source.id === "1");
  const saved = await call("upsertApiResponse", folderName, api.name, { ...row, configuration: '{"name":"edited"}' }, { projectId: id, apiId: api.id });
  assert.ok(saved.ok);
  assert.equal(JSON.parse(await readFile(join(folder, names[0]), "utf8")).name, "edited");
  assert.equal(JSON.parse(await readFile(join(folder, names[2]), "utf8")).name, names[2]);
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
    [join(source, "mirror.json"), '{"direct":true}'],
    [join(source, "root", "root.json"), "{ /* comment */ root: true, }"],
    [join(source, "mirror", "mirror.json"), '[{"id":1}]'],
    [join(source, "child", "one.json"), '{"id":2}'],
    [join(source, "child", "leaf", "rows.json"), '[{"id":3}]'],
    [join(source, "broken", "bad.json"), "{"],
    [join(invalid, "child", "empty.json"), ""],
    [join(invalid, "child", "expression.json"), "{value: Math.random()}"],
    [join(invalid, "child", "infinite.json"), "{value: Infinity}"],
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
        await contents.executeJavaScript("window.progressLog = []; window.stopProgress = window.api.projects.onImportProgress(p => window.progressLog.push(p)); true");
        const analyzed = await call("analyzeImport");
        assert.ok(analyzed.ok);
        assert.equal(analyzed.analysis.projectName, "bundle");
        assert.equal(analyzed.analysis.skippedFileCount, 1);
        const saved = await call("executeImport", analyzed.analysis.sessionId);
        assert.ok(saved.ok);
        const log = await contents.executeJavaScript("window.stopProgress(); window.progressLog");
        assert.equal(log.at(-1).percent, 100);
        assert.ok(log.every(({ percent }, i) => !i || percent >= log[i - 1].percent));
        assert.equal(log.filter(({ label }) => label.includes(" / 7개")).length, 14);
        assert.deepEqual(saved.projects.map((folder) => folder.name).sort(), ["bundle", "child", "leaf"]);
        assert.equal(saved.summary.responseCount, 6);
        assert.equal(saved.summary.apiCount, 4);
        assert.equal(saved.summary.defaultCount, 6);
        assert.equal(saved.summary.testCount, 0);
        assert.equal(analyzed.analysis.apiCount, saved.summary.apiCount);
        assert.equal(analyzed.analysis.responseCount, saved.summary.responseCount);
        const results = saved.summary.fileResults;
        assert.deepEqual(
          results
            .filter((file) => file.status === "imported")
            .map((file) => file.fileName)
            .sort(),
          ["child/leaf/rows.json", "child/one.json", "mirror.json", "mirror/mirror.json", "root.json", "root/root.json"],
        );
        const rejected = results.filter((file) => file.status === "failed");
        assert.equal(rejected.length, 1);
        assert.equal(rejected[0].fileName, "broken/bad.json");
        assert.ok(rejected[0].reason);

        const folder = saved.projects.find((item) => item.name === "bundle");
        const { byApiName } = await call("getResponsesStore", folder.folderName);
        assert.deepEqual(byApiName.mirror.map((row) => JSON.parse(row.configuration)), [{ direct: true }, [{ id: 1 }]]);
        assert.deepEqual(byApiName.root.map((row) => JSON.parse(row.configuration)), [{ root: true }, { root: true }]);
        for (const name of ["mirror", "root"]) {
          const rows = byApiName[name];
          assert.deepEqual(rows.map((row) => row.editorType), ["default", "default"]);
          assert.notEqual(rows[0].value, rows[1].value);
          assert.equal(rows[1].label, `${name}/${name}.json`);
        }
        assert.equal((await call("analyzeImport")).error, "duplicate-source-folder");
        selection = invalid;
        const invalidResult = await call("analyzeImport");
        assert.equal(invalidResult.error, "no-json-files");
        for (const file of ["empty", "expression", "infinite"]) {
          assert.ok(invalidResult.validationIssues.some((issue) => issue.includes(`child/${file}.json`)));
        }
        selection = null;
        assert.equal((await call("analyzeImport")).error, "cancelled");
        assert.equal((await call("list")).length, 4);
        console.log("기존 폴더와 설정 이전, 폴더 구조, 객체 배열, 파일별 결과, 중복 및 취소 검증 통과");

        await verifyLegacySource(call, profile, source, saved.projects);
        selection = join(source, "child", "leaf");
        const reloaded = once(contents, "did-finish-load");
        contents.reload();
        await reloaded;
        const rootApi = (await call("listApis", folder.folderName)).find((row) => row.name === "root");
        const editorParams = new URLSearchParams({
          projectId: folder.id, apiId: rootApi.id, apiName: rootApi.name, state: "edit", type: "default", responseValue: byApiName.root[1].value,
        });
        await contents.executeJavaScript(`(${verifyFolderDialogs.toString()})(${JSON.stringify("/api/json?" + editorParams)})`);
        assert.deepEqual(JSON.parse(await readFile(join(source, "root/root.json"), "utf8")), { root: "edited" });
        assert.equal(await readFile(join(source, "root.json"), "utf8"), '{"root":true}');
        console.log("JSON5 원본 저장 확인·취소와 저장 후 적용 검증 통과");
        await contents.executeJavaScript(`(${verifyFolderDialogs.toString()})()`);
        assert.deepEqual(await call("list"), []);
        console.log("전체·개별 삭제 직후 결과 표시, 삭제 취소 및 다음 가져오기 검증 통과");
        await verifyImportedFolderRoutes(call, join(appData, "catalog"), (path) => {
          selection = path;
        });
        console.log("상품별 폴더 및 조건·기본·공통 응답 자동 선택 검증 통과");
        selection = join(appData, "dump");
        await verifyDumpSource(call, selection);
        console.log("이전 경로 복구와 서버 덤프 전체 로컬 분류 검증 통과");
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
