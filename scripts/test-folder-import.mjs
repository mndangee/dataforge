import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { mkdir, mkdtemp, readdir, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const testFile = fileURLToPath(import.meta.url);
const profilePrefix = "dummybridge-folder-test-";

// 임시 프로필의 홈에서 실제 버튼으로 삭제하고, 다음 가져오기까지 확인한다.
async function verifyFolderDialogs(json5Editor, partialDelete = false) {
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

  if (partialDelete) {
    await clickButton("더미 폴더 일괄 삭제");
    await clickButton("전체 선택");
    await clickButton("선택 삭제");
    await clickButton("삭제", await dialogWith("복구할 수 없습니다"));
    const notice = await dialogWith("1개 더미 폴더를 삭제했습니다.");
    for (const text of ["이미 삭제된 폴더 1개", "같은 위치에 다른 폴더", "연결 설정을 정리하지 못했습니다"]) {
      if (!notice.innerText.includes(text)) throw new Error("삭제 결과 누락 " + text);
    }
    await clickButton("확인", notice);
    await waitFor(() => document.querySelectorAll("article").length === 1 &&
      document.querySelector('article[aria-label="Replacement 더미 폴더 열기"]'), "재생성된 폴더만 표시");
    return;
  }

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
    const create = new URL(json5Editor, "http://localhost");
    create.searchParams.set("state", "new");
    create.searchParams.set("copyFrom", create.searchParams.get("responseValue"));
    create.searchParams.delete("responseValue");
    window.dispatchEvent(new CustomEvent("dataforge-navigate", { detail: { path: create.pathname + create.search } }));
    await waitFor(() => document.querySelector("#app-main")?.innerText.includes("새 JSON 파일"), "로컬 응답 파일 생성 안내");
    const copied = await waitFor(() => document.querySelector("textarea"), "로컬 응답 복사");
    if (JSON.parse(copied.value).root !== "edited") throw new Error("복사한 본문이 다릅니다");
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(copied, '{"root":"copy"}');
    copied.dispatchEvent(new Event("input", { bubbles: true }));
    await clickButton("저장하고 응답으로 사용");
    await waitFor(() => !document.querySelector("textarea"), "새 로컬 응답 저장 및 적용");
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
  await clickButton("API 직접 등록");
  await clickButton("빈 더미 폴더 만들기", await dialogWith("API를 저장할 더미 폴더가 없습니다"));
  await clickButton("취소", await dialogWith("더미 폴더 이름"));
  await waitFor(() => !openDialogs().length, "빈 폴더 생성 취소");

  await clickButton("더미 데이터 가져오기");
  const imported = await dialogWith("더미 데이터 가져오기 완료");
  if (openDialogs().length !== 1) throw new Error("다음 가져오기에 이전 팝업이 남아 있습니다.");
  await clickButton("닫기", imported);
  search = await waitFor(() => document.querySelector('input[aria-label="더미 폴더 검색"]'), "가져오기 직후 검색창");
  typeQuery("rows");
  await waitFor(() => findLeaf()?.innerText.includes("rows") && findLeaf().innerText.includes("API 1개"), "가져오기 직후 API 검색 및 개수");
  typeQuery("");

  await clickButton("더미 데이터 가져오기");
  const unchanged = await dialogWith("변경된 파일이 없습니다");
  await clickButton("닫기", unchanged);
  await waitFor(() => openDialogs().length === 0 && document.querySelectorAll("article").length === 1, "재가져오기 후 중복 없는 폴더 목록");
  await clickButton("API 직접 등록");
  const registration = await dialogWith("저장할 더미 폴더");
  if (!registration.innerText.includes("leaf") || registration.innerText.includes("폴더를 선택해 주세요")) throw new Error("단일 폴더 자동 선택 실패");
  await clickButton("취소", registration);
  await waitFor(() => !openDialogs().length, "등록 취소 후 폴더 유지");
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
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, "interfaces.js"), "const api = { getMissing: { tranId: 'DEMO.NOFILE', desc: 'no file' } };");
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
    ["alpha/DEMO.FILTER/mode/special.json", "filtered"],
    ["alpha/DEMO.VARIANT/manual.json", "manual-only"],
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
      .filter((row) => row.folderCondition)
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
    const post = async (page, body, expected, tran = shared, path = "/api") => {
      const response = await fetch(base + path, {
        method: "POST",
        headers: page ? { referer: base + page } : {},
        body: new URLSearchParams({ header: JSON.stringify({ tranId: tran }), body: JSON.stringify(body) }),
      });
      const data = await response.json();
      assert.equal((data.responseMessage?.body ?? data).owner, expected, page + " " + tran);
      const [request] = await call("getRecentProxyRequests");
      assert.equal("divisionName" in request, false);
      assert.equal(response.headers.has("x-dummybridge-division"), false);
      assert.equal(response.headers.has("x-dummybridge-history-folder"), false);
      if (expected !== "upstream") assert.equal(request.mockFailure, undefined);
      return request;
    };
    // 상품은 URL에서 찾되 트랜/키/값.json은 요청 본문만 비교한다.
    await post("/product/alpha/?mode=detail", { __divisionName: "alpha", mode: "brief" }, "alpha-brief");
    await post("/product/alpha/?mode=brief", { mode: "detail" }, "alpha-detail", shared, "/api?mode=brief");
    await post("/product/alpha/", {}, "alpha-default", shared, "/api?mode=detail");
    await post("/product/alpha/", { mode: "brief" }, "alpha-brief", shared, "/vd/data/DEMO.PLAN.do?mode=detail");
    await post("/product/alpha/?mode=brief", { mode: "missing" }, "alpha-default");
    await post("/product/alpha/", { nested: { mode: "detail" } }, "alpha-default");
    await post("/product/alpha/", { mode: ["detail"] }, "alpha-default");
    await post("/product/factory/?product=alpha", { mode: "detail" }, "alpha-detail");
    await post("/product/factory/?state=Front&product=beta", { __divisionName: "alpha" }, "beta-default");
    await post("/product/alpha/index.html?x=1&mode=brief", {}, "alpha-default");
    const pageA = await post(null, { __divisionName: "alpha", mode: "detail" }, "alpha-detail");
    const pageB = await post(null, { __divisionName: "beta" }, "beta-default");
    assert.equal(pageA.folderPath, basename(directory) + "/alpha");
    assert.equal(pageB.folderPath, basename(directory) + "/beta");
    assert.notEqual(pageA.pageGroup, pageB.pageGroup, "출처 주소와 화면 ID가 없을 때도 상품 전환 구분");
    assert.equal((await post(null, { __divisionName: "beta" }, "beta-default")).pageGroup, pageB.pageGroup);
    assert.equal("__divisionName" in pageB, false);
    await post("/product/alpha/?mode=unknown", { mode: "brief" }, "alpha-brief");
    await post("/product/alpha/", { mode: "local" }, "alpha-local", "DEMO.FALLBACK");
    await post("/product/alpha/", { mode: "preview" }, "root-preview", "DEMO.FALLBACK");
    await post("/product/alpha/", {}, "root-default", "DEMO.FALLBACK");
    const commonMatch = await post("/product/alpha/", { mode: "preview" }, "common-preview", "DEMO.OVERRIDE");
    assert.equal(commonMatch.folderPath, basename(directory), "요청한 상품 대신 실제 응답을 제공한 공통 폴더 표시");
    await post("/product/alpha/", { mode: "other" }, "local-default", "DEMO.OVERRIDE");
    await post("/product/alpha/", {}, "nested", "DEMO.ORDER");
    await post("/product/alpha/", { mode: "local" }, "local", "DEMO.ORDER");
    await post("/product/alpha/", { mode: "common" }, "conditional", "DEMO.ORDER");
    await post("/product/alpha/", { mode: "missing" }, "nested", "DEMO.ORDER");
    await post("/product/alpha/", {}, "common-default", "DEMO.ALTERNATE");
    await post("/product/unknown/", {}, "common");
    await post("/product/unknown", {}, "common");
    await post("/product/factory/?product=unknown", {}, "common");
    assert.equal((await post("/product/alpha/", {}, "upstream", "DEMO.BETA")).mockFailure, "folder-mismatch");
    assert.equal((await post("/product/alpha/", {}, "upstream", "DEMO.NOFILE")).mockFailure, "unknown-tran");
    assert.ok(
      (await call("getHistoryApiNames")).some(([tran, name]) => tran === "DEMO.NOFILE" && name === "getMissing"),
      "JSON 없이 API 정보 파일에만 있는 트랜의 검색 이름",
    );
    await post("/product/alpha/", { mode: "special" }, "filtered", "DEMO.FILTER");
    const missingDefault = await post("/product/alpha/", { mode: "never-log-this-value" }, "upstream", "DEMO.FILTER");
    assert.equal(missingDefault.mockFailure, "missing-default");
    assert.equal(missingDefault.folderPath, basename(directory) + "/alpha");
    assert.ok(!JSON.stringify(missingDefault).includes("never-log-this-value"));
    assert.equal((await post("/product/alpha/?mode=other", { __divisionName: "alpha" }, "upstream", "DEMO.FILTER")).mockFailure, "conditions");
    assert.equal((await post("/product/alpha/", {}, "upstream", "DEMO.VARIANT")).mockFailure, "variant-only");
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
    await post("/product/alpha/", { mode: "detail" }, "updated");
    await post("/product/alpha/?mode=detail", {}, "alpha-default");
    const manual = { value: null, editorType: "test", queryParams: { mode: "detail" } };
    assert.ok((await save(local, "manual-query", manual)).ok, "본문과 같은 키·값의 URL 조건 허용");
    assert.match((await save(local, "duplicate", manual)).error, /^duplicate-query-condition:/);
    await post("/product/alpha/?mode=detail", {}, "manual-query");
    await post("/product/alpha/", { mode: "detail" }, "updated");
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

    const choose = async (kind, responseValue) => {
      const result = await call("setAppProxyConfig", {
        mockSelection: { kind, projectId: alpha.id, apiId: api.id, apiName: api.name, tran: shared, folderName: alpha.folderName, responseValue },
      });
      assert.ok(result.ok);
    };
    await choose("response", local.value);
    await post("/product/alpha/?mode=detail", { mode: "brief" }, "edited-default");
    const detail = await current();
    await choose("response", detail.value);
    await post("/product/alpha/", { mode: "brief" }, "updated-again");
    await post("/product/alpha/", {}, "updated-again");
    await choose("clear", detail.value);
    const cleared = await call("getAppProxyConfig");
    assert.equal(cleared.mockResponseValuesByApi[alpha.id][api.id], null);
    assert.equal(cleared.mockTranFolderSelections[shared], alpha.folderName);
    await post("/product/alpha/?mode=detail", { mode: "brief" }, "alpha-brief");
    await post("/product/alpha/", { mode: "detail" }, "updated-again", shared, "/vd/data/DEMO.PLAN.do");
    await post("/product/alpha/?mode=detail", {}, "manual-query");
    await post("/product/alpha/", {}, "edited-default");
    await post("/product/factory/?product=beta", {}, "beta-default");
    await choose("response", local.value);
    assert.ok((await call("deleteApi", alpha.folderName, api.id)).ok);
    assert.ok(!Object.hasOwn((await call("getResponsesStore", alpha.folderName)).byApiName, api.name));
    const afterDelete = await call("getAppProxyConfig");
    assert.equal(afterDelete.mockResponseValuesByApi[alpha.id]?.[api.id], undefined);
    assert.equal(afterDelete.mockTranFolderSelections[shared], undefined);
    assert.equal(await read("alpha/DEMO.PLAN.json"), "edited-default");
    await post("/product/alpha/", {}, "common");
    await post("/product/factory/?product=beta", {}, "beta-default");
    const earlier = (await call("getRecentProxyRequests")).find((request) => request.id === pageA.id);
    assert.equal(earlier.folderPath, basename(directory) + "/alpha", "트랜 삭제 후에도 당시 응답 폴더 유지");
    console.log("트랜 삭제 후 사용 설정 정리, 원본 보존, 공통 응답과 다른 폴더 유지 검증 통과");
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

async function importAgain(call) {
  const preview = await call("analyzeImport");
  assert.ok(preview.ok, preview.error);
  const result = await call("executeImport", preview.analysis.sessionId);
  assert.ok(result.ok, result.error);
  return result;
}

// 실제 디스크에서 가져온 중간 경로, 즐겨찾기, 검색·접기 상태와 폴더 이동을 작은 창에서 확인한다.
async function verifyFolderNavigation(contents, call, directory) {
  for (const path of ["", "group/item10", "group/item2", "group/item2/very-long-folder-name-that-should-truncate", "group/saved"]) {
    await mkdir(join(directory, path), { recursive: true });
    await writeFile(join(directory, path, "DEMO.TREE.json"), "{}");
  }
  const { projects } = await importAgain(call);
  const saved = projects.find((item) => item.name === "saved");
  assert.ok((await call("updateFavorite", { folderName: saved.folderName, isFavorite: true })).ok);
  const ready = once(contents, "did-finish-load");
  contents.reload();
  await ready;
  const js = (code) => contents.executeJavaScript(code);
  const waitFor = async (code, label) => {
    for (let i = 0; i < 120; i++) {
      if (await js(`Boolean(${code})`)) return;
      await new Promise((resolve) => setTimeout(resolve, 40));
    }
    assert.fail(label);
  };
  await waitFor(`document.querySelector('article[aria-label="saved 더미 폴더 열기"]')`, "즐겨찾기 불러오기");
  await js(`document.querySelector('article[aria-label="saved 더미 폴더 열기"]').click()`);
  const nav = `document.querySelector('nav[aria-label="더미 폴더 탐색"]')`;
  const current = `${nav}?.querySelector('a[aria-current="page"]')?.innerText`;
  const toggle = `${nav}.querySelector('button[aria-label^="group 하위 폴더"]')`;
  const names = `Array.from(${toggle}.closest("li").querySelectorAll("ul > li > div > a")).map(a => a.innerText)`;
  const search = `document.querySelector('input[aria-label="내비게이션 폴더 검색"]')`;
  const type = (value) =>
    js(`(() => {
    const field = ${search};
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(field, ${JSON.stringify(value)});
    field.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
  const open = `document.querySelector('button[aria-label="네비게이션 펼치기"]')`;
  await waitFor(open, "작은 창에서 내비게이션 접기");
  await js(`${open}.click()`);
  await waitFor(`${current} === "saved"`, "현재 폴더 표시");
  assert.deepEqual(await js(names), ["saved"]);
  await js(`document.querySelector('button[aria-label="즐겨찾기 더미 폴더만 보기"]').click()`);
  await waitFor(`${names}.length === 4`, "전체 폴더 표시");
  assert.deepEqual(await js(names), ["saved", "item2", "very-long-folder-name-that-should-truncate", "item10"]);
  await waitFor(`${nav}.clientWidth > 230 && ${nav}.scrollWidth <= ${nav}.clientWidth`, "긴 이름 가로 넘침 방지");
  const geometry = await js(`(() => {
    const button = ${toggle};
    const arrow = button.querySelector("svg").getBoundingClientRect();
    const branch = button.closest("li").querySelector("ul");
    const indent = branch.querySelector("a").getBoundingClientRect().left - button.lastElementChild.getBoundingClientRect().left;
    return [arrow.width, arrow.height, indent, getComputedStyle(branch).borderLeftColor];
  })()`);
  assert.ok(geometry[0] > 0 && geometry[0] <= 12 && geometry[1] <= 8, "화살표는 폴더명보다 작게 표시");
  assert.ok(geometry[2] >= 12 && geometry[2] <= 24, "하위 폴더 들여쓰기");
  assert.notEqual(geometry[3], "rgb(0, 0, 0)", "어두운 내비게이션에 검은 구분선 방지");
  await js(`${toggle}.click()`);
  await waitFor(`${toggle}.ariaExpanded === "false" && !${current}`, "중간 경로 접기");
  await type("GROUP/item2");
  await waitFor(`${names}.length === 2`, "접힌 경로 검색");
  await type("does-not-exist");
  await waitFor(`${nav}.innerText.includes("검색과 일치하는 폴더가 없습니다")`, "검색 결과 없음");
  await type("");
  await waitFor(`${toggle}?.ariaExpanded === "false"`, "검색 전 상태 복원");
  await js(`${toggle}.click()`);
  await waitFor(`${current} === "saved"`, "다시 펼치기");
  const parent = `${nav}.querySelector('a[title="tree / group / item2"]')`;
  await js(`${parent}.click()`);
  await waitFor(`${current} === "item2"`, "하위 경로가 있는 폴더 이름을 누르면 해당 폴더로 이동");
  const parentToggle = `${nav}.querySelector('button[aria-label^="item2 하위 폴더"]')`;
  await js(`${parentToggle}.click()`);
  await waitFor(`${names}.length === 3 && ${current} === "item2"`, "화살표를 누르면 이동 없이 하위만 접기");
  console.log("내비게이션의 즐겨찾기, 폴더 트리 정렬·검색·접기 및 링크 동작 검증 통과");
}

async function verifyFolderRefresh(call, directory, select) {
  const put = async (file, body) => {
    await mkdir(dirname(join(directory, file)), { recursive: true });
    await writeFile(join(directory, file), body);
  };
  await put("DEMO.MAIN.json", '{"n":1}');
  await put("DEMO.KEEP.json", '{"keep":true}');
  select(directory);
  const first = await importAgain(call);
  const { id, folderName } = first.project;
  const api = (await call("listApis", folderName)).find((row) => row.tran === "DEMO.MAIN");
  const target = { projectId: id, apiId: api.id };
  const rows = async () => (await call("getResponsesStore", folderName)).byApiName[api.name];
  const [local] = await rows();
  const manual = await call("upsertApiResponse", folderName, api.name, { value: null, label: "Manual", editorType: "test", configuration: '{"test":1}' }, target);
  assert.ok(manual.ok);
  const chosen = { ...target, kind: "response", apiName: api.name, tran: api.tran, folderName, responseValue: manual.value };
  assert.ok((await call("setAppProxyConfig", { mockSelection: chosen })).ok);
  assert.ok((await call("updateFavorite", { folderName, isFavorite: true })).ok);
  const before = await rows();
  const snapshot = await importAgain(call);
  assert.deepEqual(snapshot.summary.refresh, { added: 0, updated: 0, unchanged: 2 });
  assert.deepEqual(await rows(), before);

  await put("DEMO.MAIN.json", '{"n":2}');
  await put("DEMO.MAIN/mode/full.json", '{"detail":true}');
  await put("DEMO.NEW.json", '{"new":true}');
  await put("child/DEMO.MAIN.json", '{"child":1}');
  await put("mirror/mirror.json", '{"same":1}');
  await rm(join(directory, "DEMO.KEEP.json"));
  const next = await importAgain(call);
  assert.deepEqual(next.summary.refresh, { added: 4, updated: 1, unchanged: 0 });
  assert.equal(next.projects.length, 2);
  const root = next.projects.find((folder) => folder.id === id);
  const child = next.projects.find((folder) => folder.name === "child");
  assert.ok(root.isFavorite && root.importRoute.collection === child.importRoute.collection);
  assert.equal((await call("listApis", folderName)).find((item) => item.name === api.name).id, api.id);
  const current = await rows();
  assert.equal(current.length, 3);
  assert.deepEqual(current.find((row) => row.value === manual.value), before[1]);
  assert.deepEqual(JSON.parse(current.find((row) => row.value === local.value).configuration), { n: 2 });
  assert.ok(current.some((row) => row.queryParams?.mode === "full"));
  assert.equal((await call("getAppProxyConfig")).mockResponseValuesByApi[id][api.id], manual.value);
  assert.ok((await call("getResponsesStore", folderName)).byApiName["DEMO.KEEP"]);
  assert.equal(await readFile(join(directory, "DEMO.MAIN.json"), "utf8"), '{"n":2}');

  await put("mirror/extra.json", '{"extra":1}');
  await put("DEMO.MAIN.json", "{broken");
  await put("child/DEMO.MAIN.json", '{"child":2}');
  const partial = await importAgain(call);
  assert.deepEqual(partial.summary.refresh, { added: 1, updated: 1, unchanged: 3 });
  assert.ok(partial.summary.fileResults.some((item) => item.fileName === "DEMO.MAIN.json" && item.status === "failed"));
  assert.deepEqual(await rows(), current);
  const childRow = (await call("getResponsesStore", child.folderName)).byApiName["DEMO.MAIN"][0];
  assert.equal(JSON.parse(childRow.configuration).child, 2);
  const mirror = partial.projects.find((project) => project.name === "mirror");
  assert.deepEqual(Object.keys((await call("getResponsesStore", mirror.folderName)).byApiName), ["extra"]);
  await rm(join(directory, "child"), { recursive: true });
  await put("DEMO.MAIN.json", '{"n":3}');
  const again = await importAgain(call);
  assert.deepEqual(again.summary.refresh, { added: 0, updated: 1, unchanged: 4 });
  assert.ok(again.projects.some((item) => item.id === child.id));
  assert.deepEqual((await call("getResponsesStore", child.folderName)).byApiName["DEMO.MAIN"][0], childRow);
  const updated = (await rows()).find((row) => row.value === local.value);
  assert.ok((await call("upsertApiResponse", folderName, api.name, { ...updated, expectedUpdatedAt: updated.updatedAt, configuration: '{"n":4}' }, target)).ok);
  assert.equal(JSON.parse(await readFile(join(directory, "DEMO.MAIN.json"), "utf8")).n, 4);
  assert.deepEqual((await importAgain(call)).summary.refresh, { added: 0, updated: 0, unchanged: 5 });
  console.log("같은 폴더 재가져오기, 변경·추가·삭제·손상 파일, 하위 폴더, 테스트 응답·선택·즐겨찾기 및 원본 연결 유지 검증 통과");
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
  await writeFile(join(folder, names[1]), '{"name":"outside"}');
  const again = await importAgain(call);
  assert.deepEqual(again.summary.refresh, { added: 0, updated: 1, unchanged: 2 });
  const updated = (await call("getResponsesStore", folderName)).byApiName[api.name];
  assert.deepEqual(updated.map((item) => item.value), rows.map((item) => item.value));
  assert.equal(JSON.parse(updated.find((item) => item.source.id === "2").configuration).name, "outside");
  const extra = await call("upsertApiResponse", folderName, api.name, { value: null, editorType: "default", configuration: '{"extra":true}' }, { projectId: id, apiId: api.id });
  assert.ok(extra.ok, extra.error);
  assert.deepEqual(JSON.parse(await readFile(join(folder, "DEMO_GROUP_4_Local.json"), "utf8")), { extra: true });
  assert.deepEqual((await importAgain(call)).summary.refresh, { added: 0, updated: 0, unchanged: 4 });
}

async function verifyNewLocalFiles(call, directory) {
  const child = join(directory, "group", "product");
  const nested = join(child, "DEMO.PLAN");
  await mkdir(join(nested, "mode"), { recursive: true });
  await writeFile(join(nested, "mode", "detail.json"), '{"mode":"detail"}');
  await writeFile(join(child, "DEMO.BASE.json"), "{}");
  const first = await importAgain(call);
  const project = first.projects.find((item) => item.name === "product");
  const { folderName, id } = project;
  const add = async (name, tran) => (await call("addApi", folderName, { name, tran, description: name, method: "POST" })).api;
  const api = await add("newApi", "DEMO.NEW");
  const store = () => call("getResponsesStore", folderName);
  const save = (endpoint, options = {}) =>
    call(
      "upsertApiResponse",
      folderName,
      endpoint.name,
      {
        value: null,
        editorType: "default",
        label: "../../other",
        configuration: '[{"item":1}]',
        folderFile: { relativePath: "elsewhere.json" },
        ...options,
      },
      { projectId: id, apiId: endpoint.id },
    );
  assert.equal((await store()).hasFolderSource, true);
  for (const editorType of ["test", "error"]) assert.ok((await save(api, { editorType })).ok);
  assert.deepEqual((await readdir(child)).sort(), ["DEMO.BASE.json", "DEMO.PLAN"]);
  const invalid = await add("unsafe", "../unsafe");
  assert.equal((await save(invalid)).error, "source-invalid-name");
  assert.equal((await save(api, { configuration: "[1]" })).error, "source-invalid-json");
  assert.equal((await store()).byApiName.newApi.length, 2);
  const created = await save(api);
  assert.ok(created.ok, created.error);
  const file = join(child, "DEMO.NEW.json");
  assert.deepEqual(JSON.parse(await readFile(file, "utf8")), [{ item: 1 }]);
  const readRow = async (value) => (await store()).byApiName.newApi.find((row) => row.value === value);
  const saved = await readRow(created.value);
  assert.equal(saved.folderFile.relativePath, "group/product/DEMO.NEW.json");
  assert.ok((await save(api, { value: created.value, expectedUpdatedAt: saved.updatedAt, configuration: '{"edited":true}' })).ok);
  assert.deepEqual(JSON.parse(await readFile(file, "utf8")), { edited: true });
  const extra = await save(api);
  assert.ok(extra.ok, extra.error);
  assert.equal((await readRow(extra.value)).folderFile.relativePath, "group/product/DEMO.NEW.local-2.json");
  assert.deepEqual(JSON.parse(await readFile(file, "utf8")), { edited: true });
  const plan = (await call("listApis", folderName)).find((item) => item.tran === "DEMO.PLAN");
  assert.ok((await save(plan)).ok);
  assert.deepEqual(JSON.parse(await readFile(join(nested, "DEMO.PLAN.json"), "utf8")), [{ item: 1 }]);
  assert.equal(await readFile(join(nested, "mode", "detail.json"), "utf8"), '{"mode":"detail"}');
  assert.deepEqual((await importAgain(call)).summary.refresh, { added: 0, updated: 0, unchanged: 5 });
  assert.equal((await store()).byApiName.newApi.length, 4);
  await writeFile(file, '{"fromDisk":true}');
  assert.deepEqual((await importAgain(call)).summary.refresh, { added: 0, updated: 1, unchanged: 4 });
  assert.deepEqual(JSON.parse((await readRow(created.value)).configuration), { fromDisk: true });
  await rm(file);
  const third = await save(api);
  assert.equal((await readRow(third.value)).folderFile.relativePath, "group/product/DEMO.NEW.local-3.json");
  const before = await store();
  await rename(child, child + "-moved");
  assert.equal((await save(api)).error, "source-unavailable");
  if (process.platform !== "win32") {
    await symlink(child + "-moved", child);
    assert.equal((await save(api)).error, "source-unavailable");
  }
  assert.deepEqual(await store(), before);
  console.log("새 로컬 응답 파일 생성, 중복 방지, 재가져오기, 본문 조건과 잘못된 경로 검증 통과");
}

async function verifyPartialDeletion(contents, call, profile) {
  const root = join(profile, "DummyBridge-projects");
  const config = join(profile, "proxy-app-config.json");
  const folders = [];
  for (const name of ["Gone", "Old", "Delete"]) {
    const result = await call("create", { name, isFavorite: false, description: "" });
    assert.ok(result.ok);
    folders.push(result.project);
  }
  const [gone, old] = folders;
  const loaded = once(contents, "did-finish-load");
  contents.reload();
  await loaded;
  for (let i = 0; i < 100 && await contents.executeJavaScript("document.querySelectorAll('article').length !== 3"); i++) {
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
  assert.equal(await contents.executeJavaScript("document.querySelectorAll('article').length"), 3);
  // 목록이 열린 뒤 한 폴더는 사라지고 다른 폴더는 같은 이름으로 다시 만들어진 상황.
  await rm(join(root, gone.folderName), { recursive: true });
  await writeFile(join(root, old.folderName, "project.json"), JSON.stringify({ ...old, id: "replacement", name: "Replacement" }));
  // 임시 프로필에서만 설정 저장을 실패시킨다. 폴더 삭제 성공과 구분해야 한다.
  const backedUp = await rename(config, config + ".bak").then(() => true, (error) => {
    if (error.code === "ENOENT") return false;
    throw error;
  });
  await mkdir(config);
  try {
    await contents.executeJavaScript(`(${verifyFolderDialogs.toString()})(null, true)`);
    assert.deepEqual((await call("list")).map((project) => project.id), ["replacement"]);
  } finally {
    await rm(config, { recursive: true });
    if (backedUp) await rename(config + ".bak", config);
  }
  assert.ok((await call("deleteFolder", old.folderName)).ok);
  console.log("이미 없는 폴더, 같은 경로의 다른 폴더 보호, 설정 저장 실패 후 화면과 디스크 일치 검증 통과");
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
        const same = await importAgain(call);
        assert.deepEqual(same.summary.refresh, { added: 0, updated: 0, unchanged: 6 });
        assert.equal(same.summary.fileResults.filter((file) => file.status === "failed").length, 1);
        assert.deepEqual((await call("getResponsesStore", folder.folderName)).byApiName, byApiName);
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
        assert.deepEqual(JSON.parse(await readFile(join(source, "root.local-2.json"), "utf8")), { root: "copy" });
        console.log("JSON5 원본 저장 확인·취소와 새 로컬 응답 복사 및 저장 후 적용 검증 통과");
        await contents.executeJavaScript(`(${verifyFolderDialogs.toString()})()`);
        assert.deepEqual(await call("list"), []);
        console.log("전체·개별 삭제 직후 결과 표시, 삭제 취소 및 다음 가져오기 검증 통과");
        await verifyPartialDeletion(contents, call, profile);
        await verifyImportedFolderRoutes(call, join(appData, "catalog"), (path) => {
          selection = path;
        });
        console.log("상품별 폴더 및 조건·기본·공통 응답 자동 선택 검증 통과");
        selection = join(appData, "dump");
        await verifyDumpSource(call, selection);
        console.log("이전 경로 복구와 서버 덤프 전체 로컬 분류 검증 통과");
        await verifyFolderRefresh(call, join(appData, "refresh"), (path) => { selection = path; });
        selection = join(appData, "tree");
        BrowserWindow.fromWebContents(contents).setContentSize(1080, 740);
        await verifyFolderNavigation(contents, call, selection);
        selection = join(appData, "new-local");
        await verifyNewLocalFiles(call, selection);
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
