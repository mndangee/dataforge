import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { channel } from "node:diagnostics_channel";
import { once } from "node:events";
import { promises as fs } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { Agent, createServer as createHttpServer, request as httpRequest } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const prefix = "dummybridge-api-navigation-";
const tranId = "DEMO.SHARED";
const stamp = "2025-01-01T00:00:00.000Z";

async function seedFolder(profile, slug, name, extra = []) {
  const root = join(profile, "DummyBridge-projects", slug);
  await mkdir(join(root, "apis"), { recursive: true });
  const api = {
    method: "POST",
    name: "sharedApi",
    tran: tranId,
    description: `${name} description`,
    ...(slug === "alpha" ? { id: "alpha-api" } : {}), // Beta는 ID가 없는 구버전 인덱스
    createdAt: stamp,
    updatedAt: stamp,
  };
  const row = {
    id: "copied-row",
    value: "copied-row",
    label: `${name} response`,
    editorType: "default",
    configuration: JSON.stringify({ owner: name }),
    createdAt: stamp,
    updatedAt: stamp,
  };
  const byApiName = { sharedApi: [row], "DEMO.LEGACY": [{ ...row, configuration: JSON.stringify({ owner: name + " legacy" }) }] };
  if (slug === "alpha") byApiName.soloApi = [{ ...row, configuration: JSON.stringify({ owner: "Solo" }) }];
  if (slug === "beta") {
    byApiName.conditionApi = [
      { ...row, id: "condition-default", value: "condition-default", label: "Condition default" },
      {
        ...row, id: "saved-import", value: "saved-import", editorType: "test", label: "Imported option",
        description: "가져온 파일: DEMO.CONDITION/mode/show.json", folderCondition: true, queryParams: { mode: "show" },
        configuration: JSON.stringify({ owner: "Imported" }),
      },
      {
        ...row, id: "saved-user", value: "saved-user", editorType: "test", label: "Manual option",
        description: "직접 추가", queryParams: { mode: "manual" }, configuration: JSON.stringify({ owner: "User" }),
      },
    ];
    byApiName.detailApi = [
      { ...row, label: "Detail default", configuration: JSON.stringify({ owner: "Detail default" }) },
      { ...row, id: "detail-test", value: "detail-test", editorType: "test", label: "Detail test", configuration: JSON.stringify({ owner: "Detail test" }) },
      ...Array.from({ length: 25 }, (_, n) => ({
        ...row,
        id: `example-${n}`,
        value: `example-${n}`,
        editorType: "test",
        label: `Example ${n}`,
        description: n === 24 ? "마지막 항목" : "",
        queryParams: { mode: n === 24 ? "예약" : String(n) },
      })),
    ];
  }
  const files = [
    ["project.json", { version: 1, id: slug, name, folderName: slug, createdAt: stamp, updatedAt: stamp, apiMetadataSources: [join(profile, "interfaces.js")] }],
    ["apis/index.json", [api, ...extra]],
    ["apis/responses-store.json", { version: 1, byApiName }],
  ];
  for (const [file, value] of files) await writeFile(join(root, file), JSON.stringify(value));
}

async function getPorts() {
  const servers = Array.from({ length: 3 }, () => createServer());
  try {
    await Promise.all(
      servers.map(
        (server) =>
          new Promise((resolve, reject) => {
            server.once("error", reject).listen(0, "127.0.0.1", resolve);
          }),
      ),
    );
    return servers.map((server) => server.address().port);
  } finally {
    await Promise.all(servers.filter((server) => server.listening).map((server) => new Promise((resolve) => server.close(resolve))));
  }
}

function checkRestoredTypes(history) {
  assert.ok(!history.some((row) => row.id === "expired"), "7일이 지난 요청 제외");
  assert.equal(history.find((row) => row.id === "previous-import")?.editorType, "default", "구버전 폴더의 조건 응답");
  assert.equal(history.find((row) => row.id === "previous-user")?.editorType, "test", "직접 만든 테스트 응답 유지");
}

async function verifyBrowserNavigation(call, clientPort) {
  const { BrowserWindow } = await import("electron");
  const browser = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } });
  const run = (script) => browser.webContents.executeJavaScript(script);
  const request = async () => {
    const previous = (await call("getRecentProxyRequests"))[0].id;
    const status = await run(`fetch("/api", { method: "POST", headers: { "x-tran-id": "DEMO.SOLO" } })
      .then(async (response) => { await response.text(); return response.status; })`);
    assert.equal(status, 200);
    const [record] = await call("getRecentProxyRequests");
    assert.notEqual(record.id, previous);
    assert.equal(record.tranId, "DEMO.SOLO");
    assert.ok(record.pageGroup);
    return record.pageGroup;
  };
  try {
    await browser.loadURL(`http://127.0.0.1:${clientPort}/screen?state=Start`);
    const before = await request();
    assert.equal(await request(), before, "연속 호출은 한 묶음");
    await run('fetch("/screen?part=1").then(response => response.text())');
    assert.equal(await request(), before, "HTML을 fetch로 받아도 화면 전환 아님");
    const loaded = once(browser.webContents, "did-finish-load");
    browser.reload();
    await loaded;
    const after = await request();
    assert.notEqual(before, after, "같은 주소에서 새로고침");
    assert.equal(await request(), after, "새로고침 이후 첫 요청만 구분");
    await run("history.pushState({}, '', '?state=Detail')");
    assert.notEqual(await request(), after, "문서를 다시 받지 않는 화면 전환");
    console.log("Chromium 연속 호출·HTML 요청·새로고침·화면 전환 검증 통과");
  } finally {
    browser.destroy();
  }
}

async function verifyRequestTranIds(call, clientPort, mockPort, upstreamPort) {
  const other = "DEMO.SOLO";
  const header = (id) => JSON.stringify({ tranId: id });
  const body = (id) => JSON.stringify({ header: { tranId: id } });
  const upstream = createHttpServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    if (req.url.startsWith("/screen?")) {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
      res.end("<!doctype html><title>History</title>");
      return;
    }
    res.end(JSON.stringify({ body: Buffer.concat(chunks).toString(), header: req.headers.header }));
  });
  const update = async (config) => assert.ok((await call("setAppProxyConfig", config)).ok);
  const post = async (name, options, query = {}) => {
    const path = "/api?" + new URLSearchParams({ check: name, ...query });
    const previous = (await call("getRecentProxyRequests"))[0]?.id;
    const response = await fetch(`http://127.0.0.1:${clientPort}${path}`, { method: "POST", ...options });
    const text = await response.text();
    for (const key of ["tran-id", "mock-failure", "division", "history-folder"]) {
      assert.equal(response.headers.has("x-dummybridge-" + key), false, name);
    }
    const [record] = await call("getRecentProxyRequests");
    assert.notEqual(record?.id, previous, name);
    assert.equal(record.path, "/api", name);
    return { record, text, status: response.status };
  };

  upstream.listen(upstreamPort, "127.0.0.1");
  await once(upstream, "listening");
  try {
    const multipart = new FormData();
    multipart.set("header", JSON.stringify({ tranId: other, pageId: "" }, null, 2));
    const cases = [
      ["http-header", { headers: { header: header(tranId) } }, tranId],
      ["body", { body: body(other) }, other],
      ["conflict", { headers: { header: header(tranId) }, body: body(other) }, tranId, { tranId: other }],
      ["direct-headers", { headers: { "x-tran-id": other, tranid: tranId, header: header(tranId) } }, other],
      ["tranid-header", { headers: { tranid: other } }, other],
      ["query", { body: body(tranId) }, other, { tranId: other }],
      ["bad-header", { headers: { header: "{" }, body: JSON.stringify({ requestMessage: { header: header(other) } }) }, other],
      ["form", { body: new URLSearchParams({ body: "{}", header: header(tranId) }) }, tranId],
      ["multipart", { body: multipart }, other],
    ];
    for (const [name, options, expected, query] of cases) {
      const { record, text, status } = await post(name, options, query);
      assert.equal(record.result, "mock", name);
      assert.equal(status, 200, name);
      const message = JSON.parse(text).responseMessage;
      assert.equal(message.header.tranId, expected, name);
      assert.equal(message.body.owner, expected === tranId ? "Beta active" : "Solo", name);
      assert.equal(record.tranId, expected, name);
    }

    checkRestoredTypes(await call("getRecentProxyRequests"));
    // 이전 버전이 저장한 폴더 조건은 재가져오기 없이 요청 본문을 사용한다.
    for (const [payload, query, owner, type] of [
      [{ mode: "show" }, {}, "Imported", "default"],
      [{ body: { mode: "show" } }, { mode: "other" }, "Imported", "default"],
      [{ requestMessage: { body: { mode: "show" } } }, {}, "Imported", "default"],
      [{}, { mode: "show" }, "Beta", "default"],
      [{ mode: "manual" }, {}, "Beta", "default"],
      [{}, { mode: "manual" }, "User", "test"],
    ]) {
      const { record, text } = await post(
        "response-source",
        {
          headers: { header: header("DEMO.CONDITION"), "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        },
        query,
      );
      assert.equal(JSON.parse(text).responseMessage.body.owner, owner);
      assert.equal(record.editorType, type, owner);
    }

    const fromPage = async (route, tran = other) => {
      const { record } = await post("page", {
        headers: { referer: "http://localhost/" + route },
        body: JSON.stringify({ requestMessage: { header: { tranId: tran, pageId: "" }, body: { __divisionName: "not-in-history" } } }),
      });
      assert.ok(record.pageGroup);
      assert.equal(record.result, "mock");
      assert.ok(!JSON.stringify(record).includes("not-in-history"));
      return record.pageGroup;
    };
    const first = await fromPage("sample/?state=Start&debug=1");
    assert.equal(await fromPage("sample/index.html?debug=0&state=Start", tranId), first, "같은 페이지에서 여러 트랜 호출");
    const second = await fromPage("sample/?state=Detail");
    const third = await fromPage("sample/?state=Detail&product=not-in-history");
    const fourth = await fromPage("other/?state=Detail&product=not-in-history");
    const back = await fromPage("sample/?state=Start");
    assert.equal(new Set([first, second, third, fourth, back]).size, 5, "화면, 상품, 경로 변경과 이전 화면 재방문 구분");
    const firstId = JSON.stringify({ tranId: other, pageId: "not-in-history-1" });
    const nextId = JSON.stringify({ tranId: other, pageId: "not-in-history-2" });
    const sameScreen = await post("screen-header", { headers: { header: firstId } });
    const changedScreen = await post("screen-form", { body: new URLSearchParams({ header: nextId }) });
    const repeated = await post("screen-body", { body: JSON.stringify({ requestMessage: { header: nextId } }) });
    assert.equal(sameScreen.record.pageGroup, back);
    assert.notEqual(changedScreen.record.pageGroup, back, "주소가 그대로여도 요청 헤더에서 화면 ID가 변경되면 구분");
    assert.equal(repeated.record.pageGroup, changedScreen.record.pageGroup, "같은 화면에서 구분선 반복 방지");
    assert.ok(!JSON.stringify(changedScreen.record).includes("not-in-history"));
    const empty = await post("empty", { headers: { header: header("DEMO.JSON") } });
    assert.equal(empty.record.mockFailure, "no-response");
    for (const [id, failure] of [
      ["DEMO.BODYONLY", "missing-default"],
      ["DEMO.QUERYONLY", "conditions"],
    ]) {
      const missed = await post("no-fallback", {
        headers: { header: header(id), "Content-Type": "application/json" },
        body: JSON.stringify({ requestMessage: { body: { mode: "not-in-history" } } }),
      });
      assert.equal(missed.record.result, "upstream");
      assert.equal(missed.record.mockFailure, failure);
      assert.ok(!JSON.stringify(missed.record).includes("not-in-history"));
    }
    const badJson = await post("invalid-json", { headers: { header: header("DEMO.INVALID") } });
    assert.equal(badJson.status, 500);
    assert.equal(badJson.record.result, "error");
    assert.equal(badJson.record.mockFailure, "invalid-json");
    const intentionalError = await post("error-response", { headers: { header: header("DEMO.ERROR") } });
    assert.equal(intentionalError.record.result, "mock");
    assert.equal(intentionalError.record.editorType, "error");
    assert.equal(intentionalError.record.mockFailure, undefined);
    const miss = await post("unknown", { headers: { header: header("DEMO.UNKNOWN") }, body: body(other) });
    assert.equal(miss.record.result, "upstream");
    assert.equal(miss.record.mockFailure, "unknown-tran");
    assert.equal(miss.record.tranId, "DEMO.UNKNOWN");
    assert.deepEqual(JSON.parse(miss.text), { body: body(other), header: header("DEMO.UNKNOWN") });
    const invalid = await post("invalid", { headers: { header: "{", referer: `http://localhost/page?tranId=${tranId}` }, body: "{broken" });
    assert.equal(invalid.record.result, "upstream");
    assert.equal(invalid.record.mockFailure, "missing-key");
    assert.equal(invalid.record.tranId, undefined);
    assert.equal(JSON.parse(invalid.text).body, "{broken");
    await verifyBrowserNavigation(call, clientPort);

    for (const [port, path, method = "POST"] of [
      [clientPort, "/api"],
      [clientPort, "/api/"],
      [clientPort, "/api/api?verify=not-in-history"],
      [clientPort, "/api/DEMO.SOLO.do"],
      [clientPort, "/vd/data/DEMO.SOLO.do"],
      [clientPort, "/vd/data/DEMO.SOLO.do?view=not-in-history", "GET"],
      [mockPort, "/vd/data/DEMO.SOLO.do", "GET"],
      [mockPort, "/api"],
    ]) {
      const before = await call("getRecentProxyRequests");
      const byPath = path.includes(".do");
      const response = await fetch(`http://localhost:${port}${path}`, { method, headers: byPath ? {} : { header: header(other) } });
      assert.equal((await response.json()).responseMessage.body.owner, "Solo", path);
      const after = await call("getRecentProxyRequests");
      assert.equal(after.length, before.length + 1, path + " 요청 한 건당 기록 한 개");
      assert.equal(after[0].tranId, other);
      assert.equal(after[0].apiSource.apiId, "solo-id");
      assert.equal(after[0].folderPath, "Alpha");
      assert.equal(response.headers.has("x-dummybridge-history-folder"), false, "내부 포트 직접 호출도 폴더 정보는 비공개");
      assert.equal(after[0].editorType, "default");
      assert.equal(after[0].method, method);
      assert.equal(after[0].path, byPath ? path.split("?")[0] : "/api");
      assert.ok(!JSON.stringify(after[0]).includes("not-in-history"));
    }
    const missDirect = await fetch(`http://127.0.0.1:${mockPort}/api`, { method: "POST", headers: { header: header("DEMO.NOTFOUND") } });
    assert.equal(missDirect.status, 404);
    await missDirect.text();
    const [failedDirect] = await call("getRecentProxyRequests");
    assert.equal(failedDirect.tranId, "DEMO.NOTFOUND");
    assert.equal(failedDirect.mockFailure, "unknown-tran");
    const unregistered = await fetch(`http://127.0.0.1:${clientPort}/vd/data/DEMO.ABSENT.do`);
    await unregistered.text();
    const [absent] = await call("getRecentProxyRequests");
    assert.equal(absent.tranId, "DEMO.ABSENT");
    assert.equal(absent.result, "upstream");
    assert.equal(absent.mockFailure, "unknown-tran");
    const preflight = await fetch(`http://127.0.0.1:${clientPort}/api`, { method: "OPTIONS", headers: { "Access-Control-Request-Headers": "header,x-tran-id" } });
    assert.equal(preflight.status, 204);
    const allowed = preflight.headers.get("access-control-allow-headers").toLowerCase().split(/,\s*/);
    assert.ok(["header", "x-tran-id", "tranid"].every((key) => allowed.includes(key)));

    const unrelated = await fetch(`http://127.0.0.1:${clientPort}/api/tools`, { method: "POST" });
    await unrelated.text();
    for (const path of ["/api", "/vd/data/icon.svg", "/assets/other.do"]) {
      await (await fetch(`http://127.0.0.1:${clientPort}${path}`)).text();
    }
    assert.equal((await call("getRecentProxyRequests"))[0].id, absent.id, "정적 파일·OPTIONS·관리 요청은 미기록");
    console.log("일반·개발 서버·트랜 경로와 내부 포트 직접 호출의 기록 누락 및 중복 검증 통과");

    await update({ proxyServer: { servingFolderName: null }, mockTranFolderSelections: {} });
    const unindexed = await post("legacy-duplicate", { headers: { header: header("DEMO.LEGACY") } });
    assert.equal(unindexed.record.selectionRequired, true);
    assert.deepEqual(unindexed.record.candidateFolders.map((folder) => folder.folderName).sort(), ["alpha", "beta"]);
    const duplicate = await post("duplicate", { headers: { header: header(tranId) }, body: body(other) });
    assert.equal(duplicate.record.result, "upstream");
    assert.equal(duplicate.record.tranId, tranId);
    assert.equal(duplicate.record.selectionRequired, true);
    assert.equal(duplicate.record.mockFailure, "multiple-folders");
    assert.equal(duplicate.record.folderPath, undefined, "복수 폴더 후보에서 임의로 표시하지 않음");
    assert.deepEqual(duplicate.record.candidateFolders.map((folder) => folder.folderName).sort(), ["alpha", "beta"]);
    await update({ mockTranFolderSelections: { [tranId]: "beta" } });
    const selected = await post("selected", { headers: { header: header(tranId) }, body: body(other) });
    assert.equal(selected.record.apiSource.projectId, "beta");
    assert.equal(selected.record.folderPath, "Beta");
    assert.equal(selected.record.tranId, tranId);
    assert.equal(JSON.parse(selected.text).responseMessage.body.owner, "Beta active");

    await update({ mockProfile: "generic-json" });
    for (const [path, headers] of [
      ["/assets/example.json?mockKey=soloApi", {}],
      ["/assets/example.json", { "x-mock-key": "soloApi" }],
      ["/assets/example.json", { referer: "http://localhost/page?key=soloApi" }],
      ["/assets/example.json", { header: header(other) }],
    ]) {
      const response = await fetch(`http://127.0.0.1:${clientPort}${path}`, { headers });
      assert.deepEqual(await response.json(), { owner: "Solo" }, "정적 파일처럼 보이는 URL에도 지정한 더미 적용");
    }
    const rest = await post("generic", { headers: { header: header(other) }, body: body(tranId) });
    assert.deepEqual(JSON.parse(rest.text), { owner: "Solo" });
    assert.equal(rest.record.tranId, other);
    const explicit = await post("generic-key", { headers: { "x-mock-key": "soloApi", header: header(tranId) } });
    assert.deepEqual(JSON.parse(explicit.text), { owner: "Solo" });
    assert.equal(explicit.record.tranId, other);
    const bodyKey = await post("generic-body-key", { headers: { header: header(tranId) }, body: JSON.stringify({ mockKey: "soloApi", tranId }) });
    assert.deepEqual(JSON.parse(bodyKey.text), { owner: "Solo" });
    assert.equal(bodyKey.record.tranId, other);

    await update({ mockProfile: "legacy-tran-envelope", proxyServer: { enabled: false } });
    const bypass = await post("disabled", { body: body(other) });
    assert.equal(bypass.record.result, "upstream");
    assert.equal(bypass.record.tranId, other);
    assert.equal(bypass.record.mockFailure, "disabled");
  } finally {
    await new Promise((resolve) => upstream.close(resolve));
  }
  const failed = await post("unavailable", { headers: { header: header(other) } });
  assert.equal(failed.status, 502);
  assert.equal(failed.record.result, "error");
  assert.equal(failed.record.tranId, other);
  await update({ proxyServer: { enabled: true, servingFolderName: "beta" }, mockTranFolderSelections: {} });
  console.log("HTTP 헤더·URL·본문 트랜 ID, 실제 더미 응답, 폴더 선택, 실제 서버 전달 및 최근 요청 일치 검증 통과");
}

async function verifyResponseTiming(call, clientPort, upstreamPort) {
  const mockPath = "/api?check=timed-mock";
  const upstreamPath = "/api?check=timed-upstream";
  const interruptedPath = "/api?check=interrupted";
  const mockBody = Promise.withResolvers();
  const upstreamBody = Promise.withResolvers();
  const interrupt = Promise.withResolvers();
  const requests = channel("http.server.request.start");
  // 작은 더미도 실제 클라이언트에 헤더만 먼저 보내고 마지막 쓰기를 보류한다.
  const holdMockBody = ({ request, response }) => {
    if (request.socket.localPort !== clientPort || request.url !== mockPath) return;
    const end = response.end.bind(response);
    response.end = (...args) => {
      response.flushHeaders();
      mockBody.promise.then(() => end(...args));
      return response;
    };
  };
  const upstream = createHttpServer((req, res) => {
    res.write('{"done":');
    if (req.url === interruptedPath) interrupt.promise.then(() => res.destroy());
    else upstreamBody.promise.then(() => res.end("true}"));
  });
  const start = (path, tran) =>
    fetch(`http://127.0.0.1:${clientPort}${path}`, {
      method: "POST",
      headers: { "x-tran-id": tran },
      signal: AbortSignal.timeout(5000),
    });
  const previousIds = new Set((await call("getRecentProxyRequests")).map((row) => row.id));
  const history = async (tran) => (await call("getRecentProxyRequests")).filter((row) => !previousIds.has(row.id) && row.tranId === tran);
  const timed = [];
  upstream.listen(upstreamPort, "127.0.0.1");
  await once(upstream, "listening");
  requests.subscribe(holdMockBody);
  try {
    for (const [result, path, tran, gate] of [
      ["upstream", upstreamPath, "DEMO.TIMING", upstreamBody],
      ["mock", mockPath, "DEMO.DETAIL", mockBody],
    ]) {
      const response = await start(path, tran);
      assert.equal(response.status, 200);
      assert.equal((await history(tran)).length, 0, `${result} 본문 전송 중에 완료 기록이 없어야 함`);
      await delay(300);
      gate.resolve();
      const payload = await response.json();
      if (result === "mock") assert.equal(payload.responseMessage.body.owner, "Detail default");
      else assert.deepEqual(payload, { done: true });
      const records = await history(tran);
      assert.equal(records.length, 1, `${result} 전송 완료 기록 수`);
      const [row] = records;
      assert.equal(row.result, result);
      assert.equal(row.tranId, tran);
      assert.ok(row.durationMs >= 300, `${result} 본문 지연 300ms, 기록 ${row.durationMs}ms`);
      timed.push(row);
    }

    const partial = await start(interruptedPath, "DEMO.INTERRUPTED");
    assert.equal(partial.status, 200);
    interrupt.resolve();
    await assert.rejects(partial.text());
    const interrupted = await history("DEMO.INTERRUPTED");
    assert.equal(interrupted.length, 1);
    assert.equal(interrupted[0].result, "error");
    assert.equal(interrupted[0].tranId, "DEMO.INTERRUPTED");
    console.log(`본문 300ms 지연 후 전송 완료 기록 검증 통과 (실제 서버 ${timed[0].durationMs}ms, 더미 ${timed[1].durationMs}ms), 중단된 응답 실패 기록 1건`);
    return timed;
  } finally {
    requests.unsubscribe(holdMockBody);
    mockBody.resolve();
    upstreamBody.resolve();
    interrupt.resolve();
    await new Promise((resolve) => upstream.close(resolve));
  }
}

async function verifyFileReuse(call, profile, clientPort) {
  const directory = join(profile, "DummyBridge-projects");
  const betaStore = join(directory, "beta", "apis", "responses-store.json");
  const readFile = fs.readFile;
  const reads = [];
  fs.readFile = (file, ...args) => {
    if (typeof file === "string" && file.startsWith(directory) && ["project.json", "index.json", "responses-store.json"].includes(basename(file))) reads.push(file);
    return readFile(file, ...args);
  };
  const request = async (tran) => {
    const response = await fetch(`http://127.0.0.1:${clientPort}/api`, { method: "POST", headers: { header: JSON.stringify({ tranId: tran }) } });
    assert.equal(response.status, 200);
    return (await response.json()).responseMessage.body.owner;
  };
  try {
    assert.ok((await call("setAppProxyConfig", { proxyServer: { enabled: true } })).ok);
    assert.equal(await request("DEMO.DETAIL"), "Detail default");
    assert.deepEqual(
      reads.filter((file) => basename(file) === "responses-store.json"),
      [betaStore],
      "요청한 폴더의 응답 파일만 읽기",
    );
    reads.length = 0;
    await delay(650);
    assert.equal(await request("DEMO.DETAIL"), "Detail default");
    assert.deepEqual(reads, [], "시간이 지난 뒤에도 변경 없는 파일 재사용");

    // 앱을 거치지 않은 파일 교체도 감지하며 등록 목록에 없는 구버전 키도 찾는다.
    const store = JSON.parse(await readFile(betaStore, "utf8"));
    store.byApiName["DEMO.DISK"] = [{ ...store.byApiName.detailApi[0], configuration: JSON.stringify({ owner: "Disk" }) }];
    store.byApiName["DEMO.ERROR"] = [{ ...store.byApiName.detailApi[0], editorType: "error", label: "Expected error" }];
    store.byApiName["DEMO.BODYONLY"] = [store.byApiName.conditionApi[1]];
    store.byApiName["DEMO.QUERYONLY"] = [store.byApiName.conditionApi[2]];
    store.byApiName["DEMO.INVALID"] = [{ ...store.byApiName.detailApi[0], configuration: "{broken" }];
    await writeFile(betaStore + ".new", JSON.stringify(store));
    await fs.rename(betaStore + ".new", betaStore);
    await delay(650);
    assert.equal(await request("DEMO.DISK"), "Disk");
    assert.deepEqual(
      reads.filter((file) => basename(file) === "responses-store.json"),
      [betaStore],
    );

    const indexPath = join(directory, "beta", "apis", "index.json");
    const index = JSON.parse(await readFile(indexPath, "utf8"));
    index.push({ id: "disk-id", name: "DEMO.DISK", tran: "DEMO.NEWID" });
    await writeFile(indexPath, JSON.stringify(index));
    const manifestPath = join(directory, "alpha", "project.json");
    const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
    const origin = "https://project.example";
    manifest.linkedClients = [{ id: "browser", label: "Browser", allowedOrigins: [origin] }];
    await writeFile(manifestPath, JSON.stringify(manifest));
    await delay(650);
    assert.equal(await request("DEMO.NEWID"), "Disk");
    const cors = await fetch(`http://127.0.0.1:${clientPort}/api`, { method: "OPTIONS", headers: { origin } });
    assert.equal(cors.status, 204);
    assert.equal(cors.headers.get("access-control-allow-origin"), origin);
  } finally {
    fs.readFile = readFile;
  }
  console.log("요청한 폴더만 읽기, 파일 재사용 및 외부 파일 변경 감지 검증 통과");
}

// 이전 요청의 디스크 읽기를 저장과 겹치게 해 완료 순서가 뒤집히는 경우를 검증한다.
async function verifyOverlappingRead(profile, mockPort, saveEdit) {
  const responseFile = join(profile, "DummyBridge-projects", "beta", "apis", "responses-store.json");
  const readFile = fs.readFile;
  const captured = Promise.withResolvers();
  const release = Promise.withResolvers();
  let hold = true;
  fs.readFile = async (file, ...args) => {
    const contents = await readFile(file, ...args);
    if (hold && file === responseFile) {
      hold = false;
      captured.resolve();
      await release.promise;
    }
    return contents;
  };
  const read = async () => {
    const response = await fetch(`http://127.0.0.1:${mockPort}/mock/detailApi`, { signal: AbortSignal.timeout(5000) });
    assert.equal(response.status, 200);
    return (await response.json()).owner;
  };
  const inFlight = read();
  try {
    await Promise.race([captured.promise, inFlight, delay(3000, null, { ref: false })]);
    assert.equal(hold, false, "이전 요청의 디스크 읽기 시작");
    await saveEdit();
    assert.equal(await read(), "Saved JSON", "저장 후 요청은 이전 디스크 읽기를 기다리지 않음");
    release.resolve();
    assert.equal(await inFlight, "Detail test", "먼저 시작한 요청 완료");
    assert.equal(await read(), "Saved JSON", "늦게 완료된 읽기가 새 응답을 덮어쓰지 않음");
  } finally {
    fs.readFile = readFile;
    release.resolve();
    await inFlight.catch(() => {});
  }
}

async function verifyLiveResponseChange(call, profile, clientPort, mockPort, apply) {
  const workdir = join(profile, "test-upstream");
  await mkdir(workdir);
  await writeFile(
    join(workdir, "dummy.server.js"),
    'require("node:http").createServer((req, res) => res.end(JSON.stringify({ pid: process.pid }))).listen(Number(process.env.PORT), "127.0.0.1");',
  );
  const started = await call("setAppProxyConfig", {
    proxyServer: { upstreamNodePath: process.env.DUMMYBRIDGE_TEST_NODE },
    interceptGateway: { autoStartUpstream: true, upstreamWorkdir: workdir },
  });
  assert.ok(started.ok);
  const readPid = async () => {
    const response = await fetch(`http://127.0.0.1:${clientPort}/test-upstream-pid`);
    const text = await response.text();
    return response.ok ? JSON.parse(text).pid : null;
  };
  let pid;
  for (let i = 0; i < 100 && !pid; i++) {
    pid = await readPid();
    if (!pid) await delay(40);
  }
  assert.ok(Number.isInteger(pid), "테스트 프로젝트 서버 시작");

  const agent = new Agent({ keepAlive: true, maxSockets: 1 });
  const sockets = new Map();
  const read = async (port, tran) => {
    const req = httpRequest({ hostname: "127.0.0.1", port, path: "/api", method: "POST", agent, headers: { header: JSON.stringify({ tranId: tran }) } });
    const incoming = once(req, "response");
    req.end();
    const [res] = await incoming;
    const socket = res.socket;
    const chunks = [];
    for await (const chunk of res) chunks.push(chunk);
    assert.equal(res.statusCode, 200, tran);
    assert.ok(!sockets.has(port) || socket === sockets.get(port), `기존 HTTP 연결 유지 (${port})`);
    sockets.set(port, socket);
    const envelope = JSON.parse(Buffer.concat(chunks).toString()).responseMessage;
    assert.equal(envelope?.header.tranId, tran);
    return envelope.body.owner;
  };
  const detail = "DEMO.DETAIL";
  const pair = () => Promise.all([read(clientPort, tranId), read(mockPort, detail)]);
  try {
    assert.deepEqual(await pair(), ["Alpha", "Detail default"]);
    const traffic = async () => {
      for (let i = 0; i < 8; i++) {
        const [listOwner, detailOwner] = await pair();
        assert.equal(listOwner, "Alpha");
        assert.ok(["Detail default", "Detail test"].includes(detailOwner));
      }
    };
    const results = await Promise.allSettled([apply(), traffic()]);
    for (const result of results) if (result.status === "rejected") throw result.reason;
    assert.equal(await read(clientPort, detail), "Detail test", "적용 완료 직후 첫 요청");
    assert.deepEqual(await pair(), ["Alpha", "Detail test"]);

    const row = (await call("getResponsesStore", "beta")).byApiName.detailApi.find((item) => item.value === "detail-test");
    const target = { projectId: "beta", apiId: "beta-detail" };
    const save = (data) => call("upsertApiResponse", "beta", "detailApi", data, target);
    assert.ok((await save(row)).ok);
    await verifyOverlappingRead(profile, mockPort, async () => {
      assert.ok((await save({ ...row, configuration: JSON.stringify({ owner: "Saved JSON" }) })).ok);
    });
    assert.equal(await read(clientPort, detail), "Saved JSON", "사용 중인 JSON 저장 직후 첫 요청");
    assert.ok((await save(row)).ok);
    assert.equal(await read(clientPort, detail), "Detail test");
    assert.equal(await readPid(), pid, "DummyBridge가 시작한 프로젝트 서버 프로세스 유지");
    console.log("두 API 반복 호출 중 응답 변경, HTTP 연결 유지, 저장 직후 응답 및 프로젝트 서버 PID 유지 검증 통과");
  } finally {
    agent.destroy();
  }
}

async function verify(contents, profile) {
  const js = (source) => contents.executeJavaScript(source);
  const call = (method, ...args) => js(`window.api.projects[${JSON.stringify(method)}](...${JSON.stringify(args)})`);
  const button = (label) => `Array.from(document.querySelectorAll('button')).find(b => b.getClientRects().length && b.innerText.trim() === ${JSON.stringify(label)})`;
  const waitFor = async (source, label) => {
    for (let i = 0; i < 100; i++) {
      const value = await js(source);
      if (value) return value;
      await delay(60);
    }
    assert.fail(`${label} (현재 주소 ${await js("location.hash")})`);
  };
  const click = (element, label) =>
    waitFor(
      `(() => {
    const target = ${element};
    if (!target || target.disabled) return false;
    target.click();
    return true;
  })()`,
      label,
    );
  const clickButton = (label) => click(button(label), label);
  const clickSelector = (selector) => click(`document.querySelector(${JSON.stringify(selector)})`, selector);
  const openResponseEditor = async (label) => {
    const action = `${label} 응답 편집`;
    const selector = `button[aria-label="${action}"]`;
    const edit = `document.querySelector(${JSON.stringify(selector)})`;
    await waitFor(`${edit}?.title === ${JSON.stringify(action)} && !!${edit}.querySelector("svg") && !${edit}.innerText.trim()`, action);
    await clickSelector(selector);
  };
  const navigate = (path) =>
    js(`(() => {
    const link = document.createElement('a');
    link.href = ${JSON.stringify(path)};
    document.body.append(link);
    link.click();
    link.remove();
  })()`);
  const routeParams = async () => new URLSearchParams((await js("location.hash")).split("?")[1]);
  const readRows = async (folder) => (await call("getResponsesStore", folder)).byApiName.sharedApi;
  const setEditorText = (text) =>
    js(`(() => {
    const textarea = document.querySelector('textarea');
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(textarea, ${JSON.stringify(text)});
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  const setJson = (value) => setEditorText(JSON.stringify(value));

  await call("getStartupRecoveryNotice");
  const alphaBefore = await readRows("alpha");
  const betaId = (await call("listApis", "beta")).find((api) => api.name === "sharedApi").id;

  await clickSelector('article[aria-label="Beta 더미 폴더 열기"]');
  await clickSelector('a[title="sharedApi"]');
  await waitFor("document.querySelector('#app-main')?.innerText.includes('Beta description')", "Beta 상세");
  assert.equal((await routeParams()).get("apiId"), betaId);
  const responseFilter = `document.querySelector('input[aria-label="응답 검색"]')`;
  await waitFor(`${responseFilter}?.getClientRects().length > 0`, "응답이 하나여도 검색창 표시");
  await openResponseEditor("Beta response");
  await waitFor("document.querySelector('textarea')?.value.includes('Beta')", "Beta 원본 JSON");
  assert.equal((await routeParams()).get("projectId"), "beta");
  const editorHash = await js("location.hash");
  const reloaded = once(contents, "did-finish-load");
  contents.reload();
  await reloaded;
  await waitFor("document.querySelector('textarea')?.value.includes('Beta')", "편집기 새로고침");
  assert.equal(await js("location.hash"), editorHash);

  const searchField = `document.querySelector('input[aria-label="JSON에서 찾기"]')`;
  const editor = `document.querySelector('textarea')`;
  const key = (name, modifiers = {}) =>
    js(`!document.activeElement.dispatchEvent(new KeyboardEvent("keydown", ${JSON.stringify({ key: name, ...modifiers, cancelable: true, bubbles: true })}))`);
  const search = (term, selector = searchField) =>
    js(`(() => {
      const field = ${selector};
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, ${JSON.stringify(term)});
      field.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
  const result = (label) => waitFor(`document.querySelector('[role="search"] [role="status"]')?.textContent === ${JSON.stringify(label)}`, label);
  const selection = () => js(`${editor}.value.slice(${editor}.selectionStart, ${editor}.selectionEnd)`);
  contents.focus();
  await waitFor(`(() => {
    const field = ${editor};
    const start = field.value.indexOf("Beta");
    field.focus();
    field.setSelectionRange(start, start + 4);
    return document.activeElement === field && field.value.slice(field.selectionStart, field.selectionEnd) === "Beta";
  })()`, "새로고침 후 편집기에서 문자열 선택");
  assert.equal(await key("f", { ctrlKey: true }), true);
  await waitFor(`${searchField}?.value === 'Beta' && document.activeElement === ${searchField}`, "Ctrl+F 선택 영역 검색");
  await result("1 / 1");
  await key("Escape");
  await waitFor(`!${searchField} && document.activeElement === ${editor}`, "Esc 편집기로 복귀");
  assert.equal(await selection(), "Beta");
  assert.ok(await js("document.querySelector('footer').innerText.includes('저장된 내용과 같습니다.')"));

  const draft = { label: "한글 [a.b] <&>", notes: "x".repeat(15000), other: "한글 [A.B] <&>" };
  await setJson(draft);
  assert.equal(await key("f", { metaKey: true }), true);
  await waitFor(`document.activeElement === ${searchField}`, "Command+F 검색");
  await search("한글 [a.b] <&>");
  await result("1 / 2");
  await key("Enter", { isComposing: true });
  await result("1 / 2");
  await key("Enter");
  await result("2 / 2");
  await waitFor(`(() => {
    const match = document.querySelector('mark[aria-current="true"]')?.getBoundingClientRect();
    const main = document.querySelector('#app-main main').getBoundingClientRect();
    const bar = document.querySelector('[role="search"]').getBoundingClientRect();
    const header = document.querySelector('#app-main header').getBoundingClientRect();
    return match && header.bottom <= main.top && bar.top >= main.top - 1 && match.top >= bar.bottom && match.bottom <= main.bottom;
  })()`, "긴 JSON에서 검색창과 현재 결과 표시");
  await key("Enter");
  await result("1 / 2");
  await key("Enter", { shiftKey: true });
  await result("2 / 2");
  await clickSelector('button[aria-label="이전 결과"]');
  await result("1 / 2");
  await search("검색 결과 없음");
  await result("결과 없음");
  await clickSelector('button[aria-label="검색 닫기"]');
  assert.equal(await js(`${editor}.value`), JSON.stringify(draft));

  const dialog = `document.querySelector('[aria-modal="true"]')`;
  const originalRows = await readRows("beta");
  const malformed = '{"owner": }';
  await setEditorText(malformed);
  await clickButton("저장");
  await waitFor(`${dialog}?.innerText.includes("형식 오류")`, "JSON 형식 오류 안내");
  await clickButton("확인");
  await waitFor(`!${dialog} && ${editor}?.value === ${JSON.stringify(malformed)}`, "형식 오류 시 편집 내용 유지");
  assert.deepEqual(await readRows("beta"), originalRows, "잘못된 JSON으로 기존 응답을 덮어쓰지 않음");
  const waitForSavedDetail = (action) =>
    waitFor(`!${dialog} && !${editor} && document.querySelector('#app-main')?.innerText.includes('Beta description')`, `${action} 성공 시 팝업 없이 상세 이동`);
  await setJson({ owner: "Beta edited" });
  await clickButton("저장");
  await waitForSavedDetail("저장");
  assert.equal(await key("f", { ctrlKey: true }), false, "편집기 밖에서 Ctrl+F 유지");
  assert.equal(JSON.parse((await readRows("beta"))[0].configuration).owner, "Beta edited");

  await clickSelector('button[aria-label="에러 응답 추가"]');
  await waitFor(`${dialog}?.innerText.includes("로컬 응답을 복사할까요?")`, "Default 복사 안내");
  assert.equal(await js(`${dialog}.innerText.includes("Beta response")`), false, "복사 확인창에서 응답 이름 생략");
  await clickButton("취소");
  await waitFor(`${editor}?.value === ""`, "취소를 누르면 빈 JSON으로 시작");
  assert.equal((await routeParams()).get("type"), "error");
  await clickButton("취소");
  await clickSelector('button[aria-label="로컬 응답 추가"]');
  await clickSelector('[aria-modal="true"] button[aria-label="닫기"]');
  await waitFor(`!${dialog} && !${editor}`, "닫기를 누르면 상세 화면 유지");

  await clickButton("새 응답 추가");
  await clickButton("확인");
  await waitFor(`${editor}?.value.includes("Beta edited")`, "기존 Default JSON 복사");
  assert.equal((await routeParams()).get("state"), "new");
  assert.equal((await routeParams()).has("responseValue"), false, "기존 응답 ID를 저장에 사용하지 않음");
  assert.equal((await readRows("beta")).length, 1, "복사만으로는 디스크에 저장하지 않음");
  await setJson({ owner: "Beta active" });
  await clickButton("저장하고 응답으로 사용");
  await waitForSavedDetail("저장하고 응답으로 사용");
  console.log("형식 오류 시 편집 내용·기존 응답 유지 및 저장·적용 성공 시 팝업 없는 상세 이동 검증 통과");
  const betaRows = await readRows("beta");
  assert.equal(betaRows.length, 2);
  assert.equal(betaRows[1].editorType, "test", "새 응답을 추가하면 테스트 응답으로 시작");
  assert.equal(JSON.parse(betaRows[0].configuration).owner, "Beta edited", "복사 후 저장해도 원본 보존");
  assert.notEqual(betaRows[0].value, betaRows[1].value);
  await clickSelector('button[aria-label="테스트 응답 추가"]');
  await clickButton("확인");
  await waitFor(`${editor}?.value.includes("Beta edited")`, "테스트 응답을 사용 중이어도 로컬 원본을 복사");
  assert.equal((await routeParams()).get("type"), "test", "복사해도 추가할 유형 유지");
  await clickButton("취소");
  await clickButton("나가기");
  await waitFor(`!${editor} && !!(${button("새 응답 추가")})`, "복사본 저장하지 않고 닫기");
  assert.deepEqual(await readRows("beta"), betaRows);
  console.log("Default 복사·빈 응답 추가·유형 유지·원본 보존 검증 통과");
  assert.deepEqual(await readRows("alpha"), alphaBefore);

  await js("document.querySelector('button[aria-label=\"네비게이션 펼치기\"]')?.click()");
  await clickSelector('a[title^="DEMO.JSON · json"]');
  await clickButton("첫 응답 추가하기");
  await waitFor(`!${dialog} && ${editor}?.value === ""`, "Default가 없으면 바로 빈 편집기 열기");
  assert.equal((await routeParams()).get("apiName"), "json");
  assert.equal((await routeParams()).get("projectId"), "beta");
  await clickButton("취소");
  await clickButton("← 더미 폴더로 돌아가기");
  await clickSelector('button[title^="전체 응답"]');
  await openResponseEditor("Beta response");
  await waitFor("document.querySelector('textarea')?.value.includes('Beta edited')", "폴더 목록에서 응답 바로 열기");
  await clickButton("취소");

  const [port, clientPort, upstreamPort] = await getPorts();
  const config = await call("setAppProxyConfig", {
    proxyServer: { enabled: true, port, servingFolderName: "beta", upstreamAutoStart: false },
    interceptGateway: { enabled: true, clientPort, upstreamPort, autoStartUpstream: false },
    mockProfile: "legacy-tran-envelope",
  });
  assert.ok(config.ok);
  try {
    await js("window.historyChanges = 0; window.stopHistory = window.api.projects.onRequestHistoryChanged(() => window.historyChanges++); true");
    const response = await fetch(`http://127.0.0.1:${clientPort}/api`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ header: { tranId } }),
    });
    assert.equal(response.status, 200);
    assert.match(await response.text(), /Beta active/);
    assert.equal(response.headers.has("x-dummybridge-api-source"), false);
    await waitFor("window.historyChanges > 0", "앱에 요청 완료 알림 전달");
    assert.equal(await js("window.stopHistory(); window.historyChanges"), 1, "서버 간 전달 시에도 알림은 한 번");
    const [request] = await call("getRecentProxyRequests");
    assert.deepEqual(request.apiSource, { projectId: "beta", apiId: betaId });
    assert.equal(request.apiName, "sharedApi");
    assert.equal(request.tranId, tranId);
    await verifyFileReuse(call, profile, clientPort);
    await verifyRequestTranIds(call, clientPort, port, upstreamPort);
    const timedRequests = await verifyResponseTiming(call, clientPort, upstreamPort);
    const requestOwner = async (tran) => {
      const result = await fetch(`http://127.0.0.1:${clientPort}/api`, {
        method: "POST",
        headers: { header: JSON.stringify({ tranId: tran }) },
      });
      assert.equal(result.status, 200);
      return (await result.json()).responseMessage.body.owner;
    };
    // 기존 전체 폴더가 Beta여도, 이 트랜에 저장한 Alpha를 먼저 사용한다.
    assert.ok((await call("setAppProxyConfig", { mockTranFolderSelections: { [tranId]: "alpha" } })).ok);
    assert.equal(await requestOwner(tranId), "Alpha", "트랜별 선택이 이전 버전의 전체 폴더보다 우선");
    const aliased = await fetch(`http://127.0.0.1:${port}/mock/sharedApi`);
    assert.deepEqual(await aliased.json(), { owner: "Alpha" });
    assert.ok((await call("setAppProxyConfig", { proxyServer: { servingFolderName: null } })).ok);
    await navigate("/api/detailApi?projectId=beta&apiId=beta-detail");
    const example = `document.querySelector('input[name="api-detail-response"][value="example-24"]')`;
    await waitFor(`${responseFilter} && !!${example}`, "긴 응답 목록");
    assert.doesNotMatch(await js(`${responseFilter}.parentElement.parentElement.innerText`), /\d+개/, "검색창 앞에 응답 개수 숨김");
    await openResponseEditor("Example 24");
    await waitFor(`!!${editor}`, "선택하지 않은 응답의 JSON 바로 열기");
    assert.equal((await routeParams()).get("responseValue"), "example-24");
    assert.equal((await routeParams()).get("type"), "test");
    await clickButton("취소");
    await waitFor(`!!${example}`, "긴 목록으로 복귀");
    await js(`${example}.closest('label').scrollIntoView({ block: 'center' })`);
    await click(example, "목록 끝의 응답 선택");
    await waitFor(`(() => {
      const apply = ${button("응답으로 사용")};
      const rect = apply?.getBoundingClientRect();
      const title = document.querySelector('#app-main header').getBoundingClientRect();
      const label = ${example}.closest("label").getBoundingClientRect();
      return title.bottom <= 0 && rect && rect.top >= label.bottom && rect.top - label.bottom < 16 && rect.bottom < innerHeight &&
        document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)?.closest('button') === apply;
    })()`, "아래로 스크롤해도 선택한 응답을 바로 적용 가능");
    assert.equal(await requestOwner("DEMO.DETAIL"), "Detail default", "선택만으로 응답은 바뀌지 않음");
    for (const term of ["마지막 항목", "mode=예약", "mode=%EC%98%88%EC%95%BD", "EXAMPLE 24"]) {
      await search(term, responseFilter);
      await waitFor(`document.querySelectorAll('input[name="api-detail-response"]').length === 1 && ${example}?.checked`, term);
    }
    await search("해당 없음", responseFilter);
    await waitFor(`!${example} && !(${button("응답으로 사용")})`, "검색에서 제외된 응답의 적용 버튼 숨김");
    await search("Detail test", responseFilter);
    await click("Array.from(document.querySelectorAll('#app-main .typo-body-1-normal')).find(el => el.textContent === 'Detail test')", "상세 테스트 응답 선택");
    await verifyLiveResponseChange(call, profile, clientPort, port, async () => {
      await waitFor("document.querySelector('#app-main [role=status] .typo-heading-2')?.textContent === '자동 선택'", "적용 전에는 자동 선택 유지");
      await clickButton("응답으로 사용");
      await waitFor("Array.from(document.querySelectorAll('#app-main .typo-heading-2')).some(el => el.textContent === 'Detail test' && el.nextElementSibling?.textContent === '사용 중')", "상세 테스트 응답 적용");
      assert.equal((await call("getAppProxyConfig")).mockResponseValuesByApi?.beta?.["beta-detail"], "detail-test", "UI에 표시한 응답 선택을 디스크에 저장");
    });
    assert.equal(await requestOwner("DEMO.DETAIL"), "Detail test");
    assert.equal(await requestOwner(tranId), "Alpha", "다른 트랜을 적용해도 공유 트랜은 Alpha 유지");
    const stored = await call("getAppProxyConfig");
    assert.equal(stored.proxyServer.servingFolderName, null);
    assert.equal(stored.mockTranFolderSelections[tranId], "alpha");
    assert.equal(stored.mockTranFolderSelections["DEMO.DETAIL"], "beta");
    assert.equal(stored.mockResponseValuesByApi.beta["beta-detail"], "detail-test");
    assert.equal(stored.mockResponseValuesByApi.beta[betaId], betaRows[1].value);

    // 동일한 트랜과 응답 ID를 가진 두 폴더를 번갈아 선택하고 각 폴더의 응답을 확인한다.
    await navigate("/");
    await clickSelector('article[aria-label="Alpha 더미 폴더 열기"]');
    await click(`document.querySelector('a[title="sharedApi"]')?.parentElement.parentElement.querySelector('button[aria-expanded]')`, "목록에서 공유 API 응답 펼치기");
    await clickButton("응답으로 사용");
    await waitFor("Array.from(document.querySelectorAll('span')).some(el => el.textContent === '사용 중')", "목록에서 Alpha 공유 응답 적용");
    await clickButton("선택 해제");
    await waitFor(`!${button("선택 해제")} && !!(${button("응답으로 사용")})`, "폴더 목록에서 자동 선택 복구");
    assert.equal((await call("getAppProxyConfig")).mockResponseValuesByApi.alpha["alpha-api"], null);
    await clickButton("응답으로 사용");
    await waitFor(`!!(${button("선택 해제")})`, "목록에서 수동 선택 복구");
    await navigate(`/api/sharedApi?projectId=beta&apiId=${betaId}`);
    await waitFor("document.querySelector('#app-main')?.innerText.includes('Beta description')", "Beta 공유 응답 상세");
    await click("Array.from(document.querySelectorAll('#app-main .typo-body-1-normal')).find(el => el.textContent === 'Beta response')", "같은 응답 ID 선택");
    await clickButton("응답으로 사용");
    await waitFor("document.querySelector('#app-main')?.innerText.includes('사용 중')", "Beta 공유 응답 적용");
    assert.equal(await requestOwner(tranId), "Beta edited");
    assert.equal(await requestOwner("DEMO.DETAIL"), "Detail test");
    const switched = await call("getAppProxyConfig");
    assert.equal(switched.mockResponseValuesByApi.alpha["alpha-api"], "copied-row");
    assert.equal(switched.mockResponseValuesByApi.beta[betaId], "copied-row");
    assert.equal(switched.mockTranFolderSelections[tranId], "beta");
    assert.ok((await call("setAppProxyConfig", { mockSelection: { kind: "folder", tran: tranId, folderName: "alpha" } })).ok);
    assert.equal(await requestOwner(tranId), "Alpha");
    console.log("트랜별 폴더·응답 격리, 기존 전체 폴더와의 우선순위, 같은 이름·응답 ID의 실제 반환값 검증 통과");
    await navigate("/");
    await clickSelector('button[aria-label="최근 요청 패널 열기"]');
    const popup = `document.getElementById("recent-requests-drawer")`;
    await waitFor(`${popup} && !${popup}.hasAttribute('aria-modal')`, "최근 요청 팝업 열기");
    const compactHeight = await js(`${popup}.clientHeight`);
    await clickButton("크게 보기");
    await waitFor(`${popup}.clientHeight > ${compactHeight} && ${popup}.getBoundingClientRect().top >= 0`, "화면 안에서 기록 목록 확대");
    await clickButton("기본 크기");
    await waitFor(`${popup}.clientHeight === ${compactHeight}`, "기록 목록 크기 복원");
    const historyButtons = "Array.from(document.querySelectorAll('#recent-requests-drawer section button'))";
    await click(`${historyButtons}.find(b => b.title === "사용할 더미 폴더 선택" && b.innerText.includes("DEMO.LEGACY"))`, "중복 트랜 폴더 선택 열기");
    const radios = "Array.from(document.querySelectorAll('input[name=dummy-folder-selection]'))";
    await waitFor(`${radios}.length === 2`, "공통 라디오 후보 두 개");
    assert.ok(await js(`(${button("이 폴더 사용")}).disabled`));
    const folderFilter = `document.querySelector('input[aria-label="사용할 더미 폴더 검색"]')`;
    await search("  bETA  ", folderFilter);
    await waitFor(`${radios}.length === 1 && ${radios}[0].value === "beta"`, "히스토리에서 폴더 이름 검색");
    await click(`${radios}[0]`, "검색한 폴더 선택");
    await waitFor(`!(${button("이 폴더 사용")}).disabled`, "선택한 폴더 적용 가능");
    await search("not-a-folder", folderFilter);
    await waitFor(`!${radios}.length && (${button("이 폴더 사용")}).disabled && ${dialog}.innerText.includes("검색과 일치하는 폴더가 없습니다")`, "숨겨진 폴더 오선택 방지");
    await search("", folderFilter);
    await waitFor(`${radios}.length === 2`, "더미 폴더 검색 초기화");
    const controlsFit = await js(`(() => {
      const save = ${button("이 폴더 사용")};
      const actions = save.parentElement;
      const [cancelBox, saveBox] = Array.from(actions.children, el => el.getBoundingClientRect());
      return Math.abs(cancelBox.width - saveBox.width) < 1 && saveBox.right <= actions.getBoundingClientRect().right + 1;
    })()`);
    assert.ok(controlsFit, "폴더 선택 팝업의 두 버튼이 같은 너비로 영역 안에 표시");
    await js(`${radios}[0].focus()`);
    contents.focus();
    contents.sendInputEvent({ type: "keyDown", keyCode: "Down" });
    contents.sendInputEvent({ type: "keyUp", keyCode: "Down" });
    await waitFor(`${radios}[1].checked`, "방향키로 다음 폴더 선택");
    const chosenFolder = await js(`${radios}[1].value`);
    await clickButton("이 폴더 사용");
    await waitFor(`${radios}.length === 0`, "선택 저장 후 팝업 닫기");
    assert.equal((await call("getAppProxyConfig")).mockTranFolderSelections["DEMO.LEGACY"], chosenFolder);
    console.log("중복 트랜 폴더 키보드 선택·저장 및 팝업 버튼 너비 검증 통과");
    await waitFor(`${historyButtons}.some(b => b.innerText.includes("DEMO.INTERRUPTED") && b.innerText.includes("연결 실패") && b.innerText.includes("연결이 끊겼습니다"))`, "실패한 요청 표시");
    for (const row of timedRequests) {
      const source = row.result === "mock" ? "로컬 응답" : "프로젝트 서버에서 응답";
      await waitFor(
        `${historyButtons}.some(b => b.innerText.includes(${JSON.stringify(row.tranId)}) && b.innerText.includes(${JSON.stringify(row.durationMs + "ms")}) && b.innerText.includes(${JSON.stringify(source)}))`,
        `${row.tranId} 전송 완료 시간 표시`,
      );
    }
    await waitFor(`${historyButtons}.some(b => !b.disabled && b.innerText.includes('Beta description'))`, "Beta 기록");
    assert.ok(await js(`${historyButtons}.some(b => b.disabled && b.innerText.includes('DEMO.SHARED'))`), "폴더를 구분할 수 없는 예전 기록");
    const historySearch = `${popup}.querySelector('input[aria-label="최근 API 요청 검색"]')`;
    // 렌더러는 주기적으로 기록을 갱신하므로 마지막 요청까지 반영된 후 검색을 시작한다.
    const list = `${popup}.querySelector("header").nextElementSibling`;
    const atBottom = `(${list}.scrollHeight - ${list}.clientHeight - ${list}.scrollTop < 2)`;
    await waitFor(
      `${historyButtons}.some(b => b.innerText.includes("DEMO.ABSENT") && b.innerText.includes("해당 폴더에 해당 더미데이터가 없습니다") && b.disabled)`,
      "경로로 호출한 미등록 트랜도 기록에 표시",
    );
    const initialCount = (await call("getRecentProxyRequests")).length;
    await waitFor(`${historyButtons}.length === ${initialCount} && ${list}.scrollTop > 0 && ${atBottom}`, "열면 가장 최근 요청까지 스크롤");
    assert.equal(await requestOwner("DEMO.SOLO"), "Solo");
    await waitFor(`${historyButtons}.at(-1).innerText.includes("DEMO.SOLO") && ${atBottom}`, "최신 요청을 맨 아래에 추가하고 따라가기");
    await js(`${list}.scrollTop = 0`);
    await waitFor(`${list}.scrollTop === 0`, "이전 기록 읽기");
    assert.equal(await requestOwner("DEMO.DETAIL"), "Detail test");
    await waitFor(`${historyButtons}.at(-1).innerText.includes("DEMO.DETAIL")`, "이전 기록 확인 중에도 새 기록은 맨 아래에 추가");
    assert.equal(await js(`${list}.scrollTop`), 0, "이전 기록을 보는 중에는 스크롤 유지");
    const historyCount = (await call("getRecentProxyRequests")).length;
    const dividers = `${popup}.querySelectorAll('[role="separator"][aria-label="페이지 전환"]')`;
    assert.equal(await js(`${dividers}.length`), 9, "화면 전환과 새로고침마다 헤더 한 개");
    assert.ok(await js(`${historyButtons}.some(b => b.innerText.includes("Imported option") && b.innerText.includes("로컬 응답"))`));
    assert.ok(await js(`${historyButtons}.some(b => b.innerText.includes("Manual option") && b.innerText.includes("테스트 응답"))`));
    assert.ok(await js(`Array.from(${dividers}).every(line =>
      line.textContent.includes("화면 전환") && line.offsetHeight >= 32 && line.querySelector("time")?.innerText.length === 8
      && line.querySelectorAll("span").length === 2 && Array.from(line.querySelectorAll("span")).every(bar => bar.offsetHeight >= 2 && bar.offsetWidth > 50)
      && line.nextElementSibling?.tagName === "BUTTON" && line.offsetWidth === line.nextElementSibling.offsetWidth
      && getComputedStyle(line).backgroundColor === "rgb(71, 85, 105)" && getComputedStyle(line).color === "rgb(255, 255, 255)")`),
      "짙은 화면 전환 헤더가 바로 아래 요청 카드 너비로 보여야 함",
    );
    assert.equal(await js(`${popup}.innerText.includes("디비전")`), false);
    assert.ok(
      await js(
        `${historyButtons}.some(b => b.innerText.includes("DEMO.TIMING") && b.innerText.includes("해당 폴더에 해당 더미데이터가 없습니다") && b.innerText.includes("연결 실패") && b.innerText.includes("트랜 ID가 이 폴더에 등록되어 있는지") && b.innerText.includes("프로젝트 서버에서 응답"))`,
      ),
    );
    assert.ok(await js(`${historyButtons}.some(b => b.innerText.includes("Detail test") && b.innerText.includes("테스트 응답"))`));
    assert.ok(
      await js(
        `${historyButtons}.some(b => b.innerText.includes("DEMO.ERROR") && b.innerText.includes("에러 응답") && !b.innerText.includes("연결 실패") && !b.innerText.includes("해당 폴더에 해당 더미데이터가 없습니다"))`,
      ),
    );
    assert.ok(
      await js(`(() => {
      const matchesBadge = (text, background, color) => {
        const el = Array.from(${popup}.querySelectorAll("section button span")).find(b => b.textContent === text);
        if (!el) return;
        const style = getComputedStyle(el);
        if (style.fontSize !== "11px" || el.offsetHeight !== 20 || parseFloat(style.borderTopLeftRadius) < 10) return;
        return style.backgroundColor === background && style.color === color;
      };
      return matchesBadge("로컬 응답", "rgb(232, 248, 241)", "rgb(9, 100, 71)")
        && matchesBadge("테스트 응답", "rgb(100, 65, 188)", "rgb(255, 255, 255)")
        && matchesBadge("에러 응답", "rgb(255, 240, 243)", "rgb(163, 29, 64)");
    })()`),
      "로컬·테스트·에러 응답 배지의 배경색과 글자색 구분",
    );
    assert.ok(
      await js(
        `${historyButtons}.some(b => b.innerText.includes("DEMO.JSON") && b.innerText.includes("해당 폴더에 해당 더미데이터가 없습니다") && b.innerText.includes("응답을 추가해 주세요") && b.disabled)`,
      ),
    );
    assert.ok(await js(`${historyButtons}.some(b => b.innerText.includes("DEMO.INVALID") && !b.innerText.includes("해당 폴더에 해당 더미데이터가 없습니다"))`));
    assert.ok(
      await js(`${historyButtons}.some(b => b.innerText.includes("이전 단일 API 기록") && b.innerText.includes("응답 폴더") && b.querySelector("bdi")?.textContent === "Alpha")`),
    );
    assert.ok(
      await js(`${historyButtons}.some(b => b.innerText.includes("DEMO.SHARED") && b.innerText.includes("Beta response") && b.querySelector("bdi")?.textContent === "Beta")`),
    );
    assert.ok(
      await js(`${historyButtons}.some(b => b.innerText.includes("DEMO.BODYONLY") && b.innerText.includes("조회 폴더") && b.querySelector("bdi")?.textContent === "Beta")`),
    );
    await search("bEtA", historySearch);
    await waitFor(
      `${historyButtons}.some(b => b.innerText.includes("Detail test") && b.innerText.includes("응답 폴더") && b.querySelector("bdi")?.textContent === "Beta")`,
      "폴더명만으로 응답 기록 검색",
    );
    await search("디폴트", historySearch);
    await waitFor(
      `${historyButtons}.length === 1 && ${historyButtons}[0].innerText.includes("DEMO.BODYONLY") && ${historyButtons}[0].innerText.includes("기본 응답이 없습니다")`,
      "본문 조건 불일치에만 기본 응답 없음 안내",
    );
    await search("missingByName", historySearch);
    await waitFor(
      `${historyButtons}.some(b => b.innerText.includes("DEMO.UNKNOWN") && b.innerText.includes("해당 폴더에 해당 더미데이터가 없습니다") && b.disabled)`,
      "API 정보 파일에서만 찾은 이름으로 미등록 트랜 검색",
    );
    await search("더미 없음", historySearch);
    await waitFor(
      `${historyButtons}.length && ${historyButtons}.every(b => b.innerText.includes("해당 폴더에 해당 더미데이터가 없습니다") && !b.innerText.includes("더미 없음"))`,
      "더미 없음은 설명으로만 안내하고 검색어는 유지",
    );
    for (const text of ["해당 폴더", "  demo.timing  ", "DETAILAPI", "Alpha response", "프로젝트 서버에서 응답", "연결 실패", "테스트 응답", "요청에서 트랜 ID", "200"]) {
      await search(text, historySearch);
      const keyword = JSON.stringify(text.trim().toLowerCase());
      await waitFor(
        `${historyButtons}.length > 0 && ${historyButtons}.length < ${historyCount} && ${historyButtons}.every(b => b.innerText.toLowerCase().includes(${keyword}))`,
        `최근 요청 검색: ${text}`,
      );
    }
    await search("없는-기록-12345", historySearch);
    await waitFor(`!${historyButtons}.length && ${popup}.innerText.includes("검색과 일치하는 요청이 없습니다.")`, "검색 결과 없음");
    assert.equal(await js(`${dividers}.length`), 0, "결과가 없으면 화면 전환 헤더도 숨김");
    assert.equal(await js(`${popup}.innerText.includes("기록 지우기")`), false, "검색 중에는 전체 삭제를 노출하지 않음");
    await clickButton("검색 초기화");
    await waitFor(`${historyButtons}.length === ${historyCount} && ${atBottom} && document.activeElement === ${historySearch}`, "전체 기록과 검색창 초점 복원");
    await search("demo.timing", historySearch);
    await clickButton("크게 보기");
    await waitFor(`${historySearch}.value === "demo.timing" && ${historyButtons}.length === 1`, "확대 후 검색 유지");
    await clickButton("기본 크기");
    await js(`${historySearch}.focus()`);
    await key("Escape");
    await waitFor(`${popup} && !${historySearch}.value && ${historyButtons}.length === ${historyCount}`, "Esc로 검색어만 비우기");
    await search("beta description", historySearch);
    await waitFor(`${historyButtons}.length > 0 && ${historyButtons}.every(b => b.innerText.includes('Beta description'))`, "설명으로 원본 요청 검색");
    console.log("최근 요청 검색, 확대, 결과 없음, 초기화와 Esc 검증 통과");
    const dragTran = async (tran) => {
      await search(tran, historySearch);
      await waitFor(`${historyButtons}.some(b => b.querySelector("p")?.textContent === "${tran}")`, "드래그할 트랜 찾기");
      const { x, y, end } = await js(`(() => {
        const node = ${historyButtons}.find(b => b.querySelector("p").textContent === "${tran}").querySelector("p");
        node.scrollIntoView({block:"center"});
        const range = document.createRange();
        range.selectNodeContents(node);
        const rect = range.getBoundingClientRect();
        return { x: Math.ceil(rect.left), y: Math.round(rect.top + rect.height / 2), end: Math.ceil(rect.right) + 2 };
      })()`);
      contents.focus();
      contents.sendInputEvent({ type: "mouseDown", x, y, button: "left", clickCount: 1 });
      for (const at of [x + 6, end]) {
        contents.sendInputEvent({ type: "mouseMove", x: at, y, button: "left", modifiers: ["leftButtonDown"] });
      }
      contents.sendInputEvent({ type: "mouseUp", x: end, y, button: "left", clickCount: 1 });
      await waitFor(`${popup} && getSelection().toString().trim() === "${tran}"`, "트랜 드래그 후 팝업과 선택 유지 " + tran);
      await js("getSelection().removeAllRanges()");
    };
    await dragTran("DEMO.BODYONLY");
    await dragTran("DEMO.DETAIL");
    await search("beta description", historySearch);
    await waitFor(`${historyButtons}.some(b => b.innerText.includes("Beta response"))`, "드래그 후 일반 클릭 준비");
    console.log("최근 요청의 성공·실패 트랜 드래그 선택과 기본 응답 누락 안내 검증 통과");
    const clickHistory = (label) => click(`${historyButtons}.find(b => !b.disabled && b.innerText.includes(${JSON.stringify(label)}))`, `기록 선택 · ${label}`);
    const reopenHistory = async () => {
      await waitFor(`!${popup}`, "이동 후 히스토리 자동 닫기");
      await clickSelector('button[aria-label="최근 요청 패널 열기"]');
      await waitFor(`${popup} && !${historySearch}.value && ${historyButtons}.length === ${historyCount}`, "다시 열면 전체 기록 표시");
    };
    const waitForResponseList = async (projectId, apiId) => {
      await waitFor(`!${popup} && !${editor} && ${responseFilter} && !!document.querySelector('input[name="api-detail-response"]')`, "히스토리가 닫히고 응답 목록 표시");
      const params = await routeParams();
      assert.equal(params.get("projectId"), projectId);
      assert.equal(params.get("apiId"), apiId);
      assert.equal(params.has("responseValue"), false);
      assert.equal(params.has("state"), false);
    };
    await clickHistory("Beta response");
    await waitForResponseList("beta", betaId);
    assert.equal(await js(`document.querySelectorAll('input[name="api-detail-response"]').length`), 2, "요청한 폴더의 응답을 모두 표시");
    assert.equal((await call("getAppProxyConfig")).mockTranFolderSelections[tranId], "alpha", "다른 폴더 기록을 열어도 사용 설정 유지");
    await reopenHistory();
    await clickHistory("Detail default");
    await waitForResponseList("beta", "beta-detail");
    await waitFor(`document.querySelector('input[name="api-detail-response"][value="detail-test"]')?.checked`, "이전 기록을 열어도 현재 사용 중인 응답 유지");
    await click(`document.querySelector('input[name="api-detail-response"][value="copied-row"]')`, "히스토리에서 열린 목록에서 다른 응답 선택");
    await waitFor(`!!(${button("응답으로 사용")})`, "선택한 응답의 사용 버튼 표시");
    assert.equal((await call("getAppProxyConfig")).mockResponseValuesByApi.beta["beta-detail"], "detail-test", "응답을 선택만 하면 적용되지 않음");
    await reopenHistory();
    await js("history.back()");
    await waitForResponseList("beta", betaId);
    await reopenHistory();
    await clickHistory("Detail test");
    await waitForResponseList("beta", "beta-detail");
    await reopenHistory();
    await clickHistory("이전 단일 API 기록");
    await waitForResponseList("alpha", "solo-id");
    await reopenHistory();
    await click(`${historyButtons}.find(b => !b.disabled && b.innerText.includes("DEMO.SHARED") && b.innerText.includes("Alpha response"))`, "Alpha 공유 트랜 선택");
    await waitForResponseList("alpha", "alpha-api");
    const tabBar = `document.querySelector('nav[aria-label="열린 트랜"]')`;
    const tabs = `Array.from(${tabBar}.querySelectorAll('button[title]'))`;
    const tab = (title) => `${tabs}.find(b => b.title.startsWith(${JSON.stringify(title)}))`;
    const closeTab = (title) => click(`${tab(title)}?.nextElementSibling`, title + " 탭 닫기");
    const betaTitle = "Beta · " + tranId;
    const alphaTitle = "Alpha · " + tranId;
    assert.equal(await js(`${tabs}.filter(b => b.title.includes("DEMO.SHARED")).length`), 2, "같은 트랜을 폴더별로 한 번씩 열기");
    assert.equal(await js(`${tabs}.filter(b => b.title.includes("DEMO.DETAIL")).length`), 1, "반복해서 열어도 탭은 한 개");
    const activeTab = `${tabBar}.querySelector('[aria-current="page"]').parentElement`;
    await waitFor(`${activeTab}.offsetWidth >= 208 && ${activeTab}.offsetHeight >= 60`, "탭의 가로 및 세로 클릭 영역 확보");
    await js(`${tabBar}.style.width = '560px'`);
    const leftArrow = `${tabBar}.querySelector('[aria-label="왼쪽 탭 보기"]')`;
    const rightArrow = `${tabBar}.querySelector('[aria-label="오른쪽 탭 보기"]')`;
    await waitFor(`!!${leftArrow} && !${leftArrow}.disabled && ${rightArrow}.disabled && ${activeTab}.getBoundingClientRect().right <= ${rightArrow}.getBoundingClientRect().left + 1`, "좁은 영역에서 활성 탭 표시");
    const alignedTabs = `(() => {
      const left = ${leftArrow}.getBoundingClientRect().right;
      const right = ${rightArrow}.getBoundingClientRect().left;
      const boxes = ${tabs}.map(b => b.parentElement.getBoundingClientRect()).filter(box => box.right > left + 1 && box.left < right - 1);
      return boxes.length === 2 && boxes.every(box => box.left >= left - 1 && box.right <= right + 1);
    })()`;
    await waitFor(alignedTabs, "폭 560px에서 탭 두 개를 잘림 없이 표시");
    await click(leftArrow, "왼쪽 탭 보기");
    await waitFor(`!${rightArrow}.disabled && ${alignedTabs}`, "화살표를 누른 뒤에도 두 탭 정렬");
    await js(`${tabBar}.style.removeProperty("width")`);
    await click(tab(betaTitle), "Beta 공유 탭 전환");
    await waitFor(`${tab(betaTitle)}?.matches('[aria-current="page"]')`, "현재 탭 표시");
    await waitForResponseList("beta", betaId);
    await closeTab("Alpha · DEMO.SOLO");
    await waitFor(`!${tab("Alpha · DEMO.SOLO")}`, "비활성 탭 닫기");
    await waitForResponseList("beta", betaId);
    await click(tab(alphaTitle), "Alpha 공유 탭 다시 열기");
    await waitFor(`${tab(alphaTitle)}?.matches('[aria-current="page"]')`, "Alpha 공유 탭 전환");
    await closeTab(alphaTitle);
    await waitFor(`!${tab(alphaTitle)} && !!${tabBar}?.querySelector('[aria-current="page"]')`, "현재 탭 닫고 이웃 탭으로 이동");
    assert.equal((await call("getAppProxyConfig")).mockTranFolderSelections[tranId], "alpha", "탭 전환과 닫기는 응답 설정을 변경하지 않음");
    await click(tab(betaTitle), "Beta 공유 탭으로 복귀");
    await waitFor(`${tab(betaTitle)}?.matches('[aria-current="page"]')`, "Beta 탭 전환 완료");
    await waitForResponseList("beta", betaId);
    console.log("트랜 탭 중복 방지, 같은 트랜의 폴더별 탭 전환과 닫기 검증 통과");
    await openResponseEditor("Beta response");
    await waitFor(`${editor}?.value.includes("Beta edited")`, "목록의 연필 아이콘으로 선택한 JSON 편집");
    await reopenHistory();
    console.log("히스토리에서 요청한 폴더의 응답 목록 열기, 기존 사용 설정 유지와 편집 검증 통과");
    await waitFor(`(() => {
      const action = (${button("저장하고 응답으로 사용")}).getBoundingClientRect();
      const toggle = document.querySelector('button[aria-controls="recent-requests-drawer"]').getBoundingClientRect();
      const panel = ${popup}.getBoundingClientRect();
      return toggle.right <= innerWidth && toggle.bottom <= innerHeight && panel.bottom < toggle.top &&
        action.right < toggle.left && action.top >= panel.bottom && panel.top > 0;
    })()`, "팝업과 아이콘이 저장 버튼을 가리지 않음");
    await setJson({ owner: "Unsaved" });
    await key("f", { ctrlKey: true });
    await waitFor(`document.activeElement === ${searchField}`, "최근 요청을 열고 JSON 검색");
    await key("Escape");
    await waitFor(`!${searchField} && !!${popup}`, "검색창만 닫기");
    await search("Detail test", historySearch);
    await clickHistory("Detail test");
    await clickButton("계속 수정");
    assert.ok(await js(`${editor}?.value.includes("Unsaved")`), "미저장 내용 유지");
    assert.ok(await js(`${popup} && ${historySearch}.value === "Detail test"`), "이동 취소 시 팝업과 검색어 유지");
    await clickHistory("Detail test");
    await clickButton("나가기");
    await waitForResponseList("beta", "beta-detail");
    await reopenHistory();
    await clickHistory("Imported option");
    await waitForResponseList("beta", "beta-condition");
    await waitFor("document.querySelector('#app-main').innerText.includes('요청 본문 · mode=show')", "가져온 조건의 출처");
    await waitFor("document.querySelector('#app-main').innerText.includes('?mode=manual')", "직접 등록한 쿼리 조건");
    const autoSelection = `document.querySelector('#app-main [role=status] .typo-heading-2')?.textContent === '자동 선택'`;
    const checkedResponse = `document.querySelector('input[name="api-detail-response"]:checked')`;
    await waitFor(`${autoSelection} && !${checkedResponse}`, "자동 선택일 때 첫 행을 체크하지 않음");
    await clickSelector('input[name="api-detail-response"][value="saved-import"]');
    await clickButton("응답으로 사용");
    await waitFor(`!!(${button("선택 해제")})`, "수동 지정 후 해제 버튼 표시");
    assert.equal((await call("getAppProxyConfig")).mockResponseValuesByApi.beta["beta-condition"], "saved-import");
    await search("Manual option", responseFilter);
    await waitFor(`!${checkedResponse} && !!(${button("선택 해제")})`, "검색으로 가려진 응답도 해제 가능");
    await clickButton("선택 해제");
    await waitFor(autoSelection, "해제 후 자동 선택 표시");
    await search("", responseFilter);
    await waitFor(`document.querySelectorAll('input[name="api-detail-response"]').length === 3 && !${checkedResponse}`, "해제 후 체크 없음");
    const restored = (await call("getAppProxyConfig")).mockResponseValuesByApi.beta;
    assert.equal(restored["beta-condition"], null);
    assert.equal(restored["beta-detail"], "detail-test", "다른 API의 수동 선택 유지");
    await openResponseEditor("Imported option");
    await waitFor(`${editor} && document.querySelector('#app-main').innerText.includes("요청 본문 조건")`, "본문 조건 편집");
    await clickButton("취소");
    await waitForResponseList("beta", "beta-condition");
    await waitFor(`${autoSelection} && !${checkedResponse}`, "상세 재진입 시에도 자동 선택 유지");
    await openResponseEditor("Manual option");
    await waitFor(`${editor} && document.querySelector('#app-main').innerText.includes("쿼리 조건")`, "쿼리 조건 편집");
    await reopenHistory();
    await clickHistory("Beta response");
    await waitForResponseList("beta", betaId);
    await openResponseEditor("Beta response");
    await waitFor(`${editor}?.value.includes("Beta edited")`, "미저장 내용 폐기 후 원래 응답 확인");
    await reopenHistory();
    await clickSelector('button[aria-label="최근 요청 패널 닫기"]');
    await waitFor(`!${popup}`, "아이콘으로 최근 요청 접기");
    await reopenHistory();
    await clickButton("취소");
    await waitFor(`!${popup} && document.querySelector('#app-main')?.innerText.includes('Beta description')`, "편집 취소 후 상세로 복귀하며 히스토리 닫기");
    console.log("화면 이동 시 히스토리 자동 닫기와 이동 취소 시 팝업·검색어 유지 검증 통과");
  } finally {
    await call("setAppProxyConfig", { proxyServer: { enabled: false }, interceptGateway: { enabled: false } });
  }

  // 다른 폴더가 같은 응답 ID를 쓰는 동안 Beta에서 삭제해도 Alpha의 응답과 사용 설정은 보존한다.
  const active = { responseValue: "copied-row", editorType: "default" };
  await call("setAppProxyConfig", { mockActiveApiResponses: { sharedApi: active, [tranId]: active } });
  await clickSelector('button[aria-label="Beta response 응답 삭제"]');
  await clickButton("삭제");
  await waitFor("!document.querySelector('button[aria-label=\"Beta response 응답 삭제\"]')", "Beta 응답 삭제");
  assert.deepEqual(
    (await readRows("beta")).map((row) => row.value),
    [betaRows[1].value],
  );
  assert.equal((await call("getAppProxyConfig")).mockActiveApiResponses.sharedApi.responseValue, "copied-row");
  assert.deepEqual(await readRows("alpha"), alphaBefore);

  await navigate("/");
  await clickSelector('button[aria-label="최근 요청 패널 열기"]');
  await click(
    `Array.from(document.querySelectorAll('#recent-requests-drawer section button')).find(b => b.innerText.includes("Beta response"))`,
    "삭제한 응답의 기록 열기",
  );
  await waitFor(`!${editor} && !!(${button("새 응답 추가")})`, "삭제한 응답은 다른 JSON 대신 API 상세로 이동");
  assert.equal((await routeParams()).get("apiId"), betaId);
  await waitFor('!document.getElementById("recent-requests-drawer")', "삭제된 응답의 상세 이동 후 히스토리 닫힘");

  for (const path of ["/api/sharedApi", "/api/json?state=edit&apiName=sharedApi&responseValue=copied-row", "/api/sharedApi?projectId=beta&apiId=alpha-api"]) {
    await navigate(path);
    await waitFor("document.body.innerText.includes('더미 폴더에서 API를 다시 열어')", path);
    assert.equal(await js("Boolean(document.querySelector('textarea'))"), false);
  }
  await navigate("/api/soloApi");
  await waitFor("location.hash.includes('apiId=solo-id')", "기존 단일 API 링크");
  assert.equal((await routeParams()).get("projectId"), "alpha");
  const homeSearch = `document.querySelector('input[aria-label="더미 폴더 검색"]')`;
  const betaFolder = `document.querySelector('article[aria-label="Beta 더미 폴더 열기"]')`;
  const findTran = async (query) => {
    await waitFor(`!!document.querySelector('a[aria-label="홈"]')`, "상세 홈 버튼");
    const firstHome = await js(`new Promise((resolve) => {
      const observer = new MutationObserver(() => {
        if (!document.body.textContent.includes("더미 폴더 관리")) return;
        observer.disconnect();
        clearTimeout(timer);
        resolve(Boolean(${homeSearch} && ${betaFolder} && ${betaFolder}.textContent.includes("API ")));
      });
      const timer = setTimeout(() => { observer.disconnect(); resolve(false); }, 3000);
      observer.observe(document.getElementById("root"), { childList: true, subtree: true });
      document.querySelector('a[aria-label="홈"]').click();
    })`);
    assert.ok(firstHome, "홈으로 돌아오는 첫 렌더링부터 검색창과 폴더가 표시되어야 함");
    await search(query, homeSearch);
    await waitFor(`${betaFolder}?.innerText.includes("DEMO.")`, "트랜 검색 결과 " + query);
    await click(betaFolder, "검색된 폴더 선택");
  };
  await findTran("  demo.shared  ");
  await waitFor(`!!${responseFilter} && location.hash.includes("projectId=beta")`, "전체 ID 검색 후 선택한 폴더의 API 상세 열기");
  assert.equal((await routeParams()).get("apiId"), betaId);
  await findTran("detai");
  await waitFor(`!!${responseFilter} && location.hash.includes("apiId=beta-detail")`, "일부 ID로 단일 트랜 직접 이동");
  await findTran("demo.");
  const choicesInFolder = `document.querySelector('ul[aria-label="Beta 트랜 검색 결과"]')`;
  await waitFor(`${choicesInFolder}?.querySelectorAll("button").length >= 3`, "일치하는 트랜이 여러 개면 홈에서 트랜 선택");
  assert.ok(await js(`(() => {
    const title = ${betaFolder}.querySelector('span[title="Beta"]');
    const range = document.createRange();
    range.selectNodeContents(title);
    const start = range.getBoundingClientRect().left;
    return Array.from(${choicesInFolder}.querySelectorAll("button[title]")).every((row) => {
      range.selectNodeContents(row);
      return Math.abs(range.getBoundingClientRect().left - start) < 1;
    });
  })()`), "펼친 트랜 ID와 폴더명의 텍스트 시작선 일치");
  await click(`Array.from(${choicesInFolder}.querySelectorAll("button")).find(b => b.innerText.includes("DEMO.DETAIL"))`, "목록에서 상세 선택");
  await waitFor(`!!${responseFilter} && location.hash.includes("apiId=beta-detail")`, "선택한 트랜의 응답 목록");
  const tabBar = `document.querySelector('nav[aria-label="열린 트랜"]')`;
  const inactive = `Array.from(${tabBar}.querySelectorAll('button[title]:not([aria-current])'))`;
  const count = await js(`${inactive}.length`);
  for (let i = count; i > 0; --i) {
    await click(`${inactive}[0].nextElementSibling`, "비활성 탭 닫기");
    await waitFor(`${inactive}.length === ${i - 1}`, "비활성 탭 제거");
  }
  await click(`${tabBar}.querySelector('[aria-current="page"]').nextElementSibling`, "마지막 탭 닫기");
  await waitFor(`!${tabBar} && !!document.querySelector('a[title="detailApi"]')`, "마지막 탭을 닫으면 해당 폴더 목록으로 복귀");
  console.log("홈 트랜 검색, 단일·복수 결과 상세 이동과 마지막 탭 닫기 검증 통과");

  await navigate("/");
  await clickButton("API 직접 등록");
  const folders = `${dialog}?.querySelector('[role="combobox"][aria-label="저장할 더미 폴더"]')`;
  await waitFor(`${folders}?.innerText.includes("더미 폴더를 선택")`, "홈에서 저장할 폴더 선택");
  assert.ok(await js(`(${button("등록")}).disabled`), "폴더 선택 전 등록 방지");
  await click(folders, "폴더 선택 열기");
  const folderSearch = `${folders}?.querySelector('input[type="search"]')`;
  const folderResults = `${folders}.querySelectorAll('[role="option"]')`;
  await waitFor(`${folderSearch} && document.activeElement === ${folderSearch}`, "드롭다운 열 때 폴더 검색에 포커스");
  await search("없는-더미-폴더", folderSearch);
  await waitFor(`${folders}.innerText.includes("검색과 일치하는 폴더가 없습니다") && !${folderResults}.length`, "폴더 검색 결과 없음");
  await search("ALpHA", folderSearch);
  await waitFor(`${folderResults}.length === 1 && ${folderResults}[0].innerText.includes("Alpha")`, "폴더 이름 필터");
  await key("ArrowDown");
  await key("Enter");
  await waitFor(`!${folderSearch} && ${folders}.innerText.includes("Alpha")`, "키보드로 검색한 폴더 선택");
  await click(folders, "폴더 재선택");
  await waitFor(`${folderSearch}?.value === "" && ${folderResults}.length >= 2`, "다시 열면 검색 초기화");
  await key("Escape");
  await waitFor(`!${folderSearch} && ${folders}.innerText.includes("Alpha")`, "Esc로 선택 유지");
  await click(folders, "다른 폴더 검색");
  await waitFor(`!!${folderSearch}`, "검색 필드 표시");
  await search(" beTa ", folderSearch);
  await waitFor(`${folderResults}.length === 1 && ${folderResults}[0].innerText.includes("Beta")`, "Beta 폴더 검색");
  await click(`${folderResults}[0]`, "Beta 폴더 지정");
  await waitFor(`!${folderSearch} && ${folders}.innerText.includes("Beta")`, "마우스로 폴더 지정");
  const methodField = `${dialog}.querySelector('[role="combobox"][aria-label="HTTP 메서드"]')`;
  const apiInput = `${dialog}.querySelector('input')`;
  await js(`${apiInput}.focus()`);
  await waitFor(`document.activeElement === ${apiInput} && getComputedStyle(${apiInput}.parentElement).outlineWidth === "2px"`, "입력 포커스");
  const outline = await js(`getComputedStyle(${apiInput}.parentElement).outlineColor`);
  await click(methodField, "HTTP 메서드 열기");
  await waitFor(
    `getComputedStyle(${methodField}.firstElementChild).outlineColor === ${JSON.stringify(outline)} && getComputedStyle(${methodField}.firstElementChild).outlineWidth === "2px"`,
    "입력과 드롭다운 포커스 색과 두께 일치",
  );
  await click(`Array.from(${methodField}.querySelectorAll('[role="option"]')).find(el => el.innerText === "POST")`, "HTTP 메서드 선택");
  await waitFor(`${methodField}.innerText === "POST"`, "기존 드롭다운 선택 유지");
  await search("findMissingPlan", `${dialog}.querySelectorAll("input")[0]`);
  await search("DEMO.ABSENT", `${dialog}.querySelectorAll("input")[1]`);
  await setEditorText("계획 조회");
  await clickButton("등록");
  await waitFor('location.hash.includes("findMissingPlan") && location.hash.includes("projectId=beta")', "선택한 폴더의 API 상세로 이동");
  assert.ok((await call("listApis", "beta")).some((item) => item.tran === "DEMO.ABSENT" && item.name === "findMissingPlan"));
  assert.ok(!(await call("listApis", "alpha")).some((item) => item.tran === "DEMO.ABSENT"));
  await clickSelector('button[aria-label="최근 요청 패널 열기"]');
  const drawer = 'document.getElementById("recent-requests-drawer")';
  await waitFor(`!!${drawer}?.querySelector("input")`, "히스토리 검색 열기");
  await search("FINDMISSINGPLAN", `${drawer}.querySelector("input")`);
  await waitFor(
    `${drawer}.innerText.includes("DEMO.ABSENT") && ${drawer}.innerText.includes("해당 폴더에 해당 더미데이터가 없습니다") && ${drawer}.querySelector("section button")?.disabled`,
    "응답이 없던 기록에서도 나중에 등록한 API 이름 검색",
  );
  await clickSelector('button[aria-label="최근 요청 패널 닫기"]');
  console.log("홈에서 폴더 선택, API 등록과 더미가 없던 요청의 API 이름 검색 검증 통과");

  await navigate("/");
  await waitFor(`!!${homeSearch}`, "홈으로 복귀");
  await search("", homeSearch);
  await clickSelector('button[aria-label="Beta 트랜 목록 펼치기"]');
  await clickSelector('button[aria-label="Beta DEMO.ABSENT 트랜 삭제"]');
  await waitFor(`${dialog}?.innerText.includes("DEMO.ABSENT") && ${dialog}.innerText.includes("원본 JSON")`, "트랜과 원본 보존 확인");
  await clickButton("취소");
  assert.ok((await call("listApis", "beta")).some((item) => item.tran === "DEMO.ABSENT"));
  await search("DEMO.ABSENT", homeSearch);
  await waitFor(`${betaFolder}?.innerText.includes("트랜 삭제") && !${betaFolder}.querySelector('[aria-label="더미 폴더 삭제"]')`, "단일 검색 결과의 트랜 삭제 버튼");
  await clickSelector('button[aria-label="Beta DEMO.ABSENT 트랜 삭제"]');
  await clickButton("삭제");
  await waitFor(`!${dialog} && !${betaFolder} && ${homeSearch}.value === "DEMO.ABSENT"`, "삭제 후 검색어 유지 및 목록 갱신");
  assert.ok(!(await call("listApis", "beta")).some((item) => item.tran === "DEMO.ABSENT"));
  await search("DEMO.", homeSearch);
  await click(betaFolder, "여러 트랜 펼치기");
  await clickSelector('button[aria-label="Beta DEMO.SHARED2 트랜 삭제"]');
  await clickButton("삭제");
  await waitFor(`!${dialog} && !document.querySelector('button[aria-label="Beta DEMO.SHARED2 트랜 삭제"]')`, "복수 트랜 목록에서 하나만 삭제");
  assert.ok((await call("listApis", "beta")).some((item) => item.tran === tranId));
  assert.ok(!(await call("listApis", "beta")).some((item) => item.tran === "DEMO.SHARED2"));
  console.log("홈 트랜 목록 펼치기 및 삭제 취소, 검색 결과 한 건·여러 건의 트랜 삭제 검증 통과");

  const stale = { projectId: "beta", apiId: "deleted-api" };
  assert.equal((await call("upsertApiResponse", "beta", "sharedApi", { ...betaRows[0], label: "wrong" }, stale)).error, "api-target-changed");
  assert.equal((await call("deleteApiResponse", "beta", "sharedApi", betaRows[0].value, stale)).error, "api-target-changed");
  assert.deepEqual(await readRows("beta"), [betaRows[1]]);
  assert.deepEqual(await readRows("alpha"), alphaBefore);
  const afterDelete = await call("getAppProxyConfig");
  assert.equal(afterDelete.mockResponseValuesByApi.beta[betaId], null);
  assert.equal(afterDelete.mockResponseValuesByApi.alpha["alpha-api"], "copied-row");
  assert.ok((await call("setAppProxyConfig", { mockTranFolderSelections: {} })).ok);
  const choices = [
    { kind: "folder", tran: tranId, folderName: "alpha" },
    { kind: "folder", tran: "DEMO.DETAIL", folderName: "beta" },
  ];
  const saved = await Promise.all(choices.map((mockSelection) => call("setAppProxyConfig", { mockSelection })));
  assert.ok(saved.every((result) => result.ok));
  assert.deepEqual((await call("getAppProxyConfig")).mockTranFolderSelections, { [tranId]: "alpha", "DEMO.DETAIL": "beta" });
  console.log("폴더별 상세·편집·저장·적용, 최근 요청의 원본 이동, 삭제와 동시 선택 저장 검증 통과");
}

async function seedProfile(profile) {
  await mkdir(profile, { recursive: true });
  await writeFile(join(profile, "interfaces.js"), "const interfaces = { missingByName: { tranId: 'DEMO.UNKNOWN', desc: 'Empty' } };");
  await seedFolder(profile, "alpha", "Alpha", [{ id: "solo-id", name: "soloApi", tran: "DEMO.SOLO" }]);
  await seedFolder(profile, "beta", "Beta", [
    { id: "beta-json", name: "json", tran: "DEMO.JSON" },
    { id: "beta-long", name: "longerApi", tran: "DEMO.SHARED2" },
    { id: "beta-detail", name: "detailApi", tran: "DEMO.DETAIL" },
    { id: "beta-condition", name: "conditionApi", tran: "DEMO.CONDITION" },
  ]);
  await writeFile(
    join(profile, "recent-proxy-requests.json"),
    JSON.stringify({
      version: 1,
      requests: [
        { id: "expired", timestamp: new Date(Date.now() - 8 * 86400000).toISOString(), method: "POST", path: "/api", result: "mock", statusCode: 200, durationMs: 1 },
        ...["import", "user"].map((suffix) => ({
          id: "previous-" + suffix, timestamp: new Date().toISOString(), method: "POST", path: "/api",
          result: "mock", statusCode: 200, durationMs: 1, tranId: "DEMO.CONDITION", apiName: "conditionApi",
          apiSource: { projectId: "beta", apiId: "beta-condition" }, responseValue: "saved-" + suffix, editorType: "test",
        })),
        {
          id: "legacy-solo",
          timestamp: new Date().toISOString(),
          method: "POST",
          path: "/api",
          result: "mock",
          statusCode: 200,
          durationMs: 1,
          tranId: "DEMO.SOLO",
          responseLabel: "이전 단일 API 기록",
        },
        {
          id: "legacy",
          timestamp: new Date().toISOString(),
          method: "POST",
          path: "/api",
          result: "mock",
          statusCode: 200,
          durationMs: 1,
          tranId,
        },
      ],
    }),
  );
}

async function verifyHistoryLimit(contents, port) {
  const js = (code) => contents.executeJavaScript(code);
  const call = (method, ...args) => js(`window.api.projects[${JSON.stringify(method)}](...${JSON.stringify(args)})`);
  const waitFor = async (code, label) => {
    for (let i = 0; i < 120; i++) {
      if (await js(`Boolean(${code})`)) return;
      await delay(50);
    }
    assert.fail(label);
  };
  const request = async (tran, state = "First") => {
    const response = await fetch(`http://127.0.0.1:${port}/vd/data/${tran}.do`, { headers: { referer: `http://127.0.0.1:${port}/?state=${state}` } });
    await response.text();
    assert.equal(response.status, tran === "DEMO.SOLO" ? 200 : 404);
  };
  await call("clearRecentProxyRequests");
  await request("DEMO.EVICTED");
  await request("DEMO.OLDEST");
  // 가장 오래된 두 기록 뒤에 동시 응답을 포함해 1,001건까지 채운다.
  for (let start = 2; start < 1000; start += 20) {
    const state = start >= 942 ? "Third" : start >= 842 ? "Second" : "First";
    await Promise.all(Array.from({ length: Math.min(20, 1000 - start) }, () => request("DEMO.SOLO", state)));
  }
  const first = await call("getRecentProxyRequests");
  assert.equal(first.length, 1000);
  assert.equal(first.at(-1).tranId, "DEMO.EVICTED");
  await request("DEMO.LATEST", "Third");
  const history = await call("getRecentProxyRequests");
  assert.equal(new Set(history.map((row) => row.id)).size, 1000);
  assert.equal(history.at(-1).tranId, "DEMO.OLDEST");
  assert.equal(history[0].tranId, "DEMO.LATEST");
  const updates = await call("getRequestHistoryUpdates", first[0].id);
  assert.equal(updates.total, 1000);
  assert.deepEqual(
    updates.requests.map((row) => row.id),
    [history[0].id],
  );
  assert.equal((await call("getRequestHistoryUpdates", first.at(-1).id)).requests.length, 1000);

  const popup = 'document.getElementById("recent-requests-drawer")';
  const list = `${popup}.querySelector("header").nextElementSibling`;
  const cards = `${popup}?.querySelectorAll("section button")`;
  const open = `document.querySelector('button[aria-label="최근 요청 패널 열기"]')`;
  await waitFor(open, "최근 요청 열기");
  await js(`${open}.click()`);
  await waitFor(`${cards}.length === 100 && ${cards}[99].innerText.includes("DEMO.LATEST") && ${list}.scrollTop > 0`, "최신 100건부터 표시");
  const headers = `${list}.querySelectorAll('[role="separator"]')`;
  const inView = (index) => `(${headers}[${index}].getBoundingClientRect().top >= ${list}.getBoundingClientRect().top &&
    ${headers}[${index}].getBoundingClientRect().bottom <= ${list}.getBoundingClientRect().bottom)`;
  assert.equal(new Set(history.slice(0, 100).map((row) => row.pageGroup)).size, 2, "마지막 100건에 두 화면이 포함됨");
  await waitFor(`${headers}.length === 1 && !${inView(0)}`, "화면 전환 구분선은 상단에 고정되지 않음");
  const showBoundary = (index) => js(`${list}.scrollTop += ${headers}[${index}].getBoundingClientRect().top - ${list}.getBoundingClientRect().top - 72`);
  await showBoundary(0);
  await waitFor(`${inView(0)} && getComputedStyle(${headers}[0]).position === "static"`, "빠르게 위로 이동하면 전환 지점에만 구분선 표시");
  await js(`${list}.scrollTop = ${list}.scrollHeight`);
  await waitFor(`!${inView(0)} && ${headers}[0].getBoundingClientRect().bottom < ${list}.getBoundingClientRect().top`, "아래로 지나가면 구분선도 함께 스크롤됨");
  await js(`${list}.scrollTop = 0`);
  await waitFor(`${cards}.length === 200 && ${list}.scrollTop > 0`, "이전 100건 불러오기");
  assert.ok(await js(`Math.abs(${cards}[100].getBoundingClientRect().top - ${list}.getBoundingClientRect().top) < 100`), "기존 첫 카드 위치 유지");
  await waitFor(`${headers}.length === 2`, "이전 100건 로딩 후 각 화면 전환마다 구분선 하나만 노출");
  await showBoundary(0);
  await waitFor(`${inView(0)} && !${inView(1)}`, "이전 구간으로 이동");
  await showBoundary(1);
  await waitFor(`!${inView(0)} && ${inView(1)}`, "다음 구간으로 이동");
  console.log("빠른 스크롤과 추가 로딩 시 화면 전환 구분선 위치 검증 통과");
  const search = async (value) =>
    js(`(() => {
    const input = ${popup}.querySelector("input");
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, ${JSON.stringify(value)});
    input.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
  await search("DEMO.OLDEST");
  await waitFor(`${cards}.length === 1 && ${cards}[0].innerText.includes("DEMO.OLDEST")`, "화면 밖 가장 오래된 기록 검색");
  await search("DEMO.SOLO");
  await waitFor(`${cards}.length === 100 && ${popup}.innerText.includes("검색 결과 998건")`, "전체 검색 건수와 표시 건수 분리");
  await search("");
  await waitFor(`${cards}.length === 100 && ${cards}[99].innerText.includes("DEMO.LATEST")`, "검색 초기화");
  await request("DEMO.BEFOREQUIT");
  console.log("실제 API 1,001건 보관 상한, 증분 조회, 스크롤 위치와 전체 검색 검증 통과");
}

async function verifyHistoryAfterQuit(contents, profile) {
  const read = async () => JSON.parse(await fs.readFile(join(profile, "recent-proxy-requests.json"), "utf8")).requests;
  const disk = await read();
  assert.equal(disk.length, 1000);
  assert.equal(disk[0].tranId, "DEMO.BEFOREQUIT");
  const restored = await contents.executeJavaScript("window.api.projects.getRecentProxyRequests()");
  assert.deepEqual(
    restored.map((entry) => entry.id),
    disk.map((entry) => entry.id),
  );
  await contents.executeJavaScript("window.api.projects.clearRecentProxyRequests()");
  assert.deepEqual(await read(), []);
  console.log("종료 직전 요청 저장과 재실행 시 1,000건 복원 및 기록 지우기 검증 통과");
}

async function verifyReopened(contents) {
  const call = (method, ...args) => contents.executeJavaScript(`window.api.projects[${JSON.stringify(method)}](...${JSON.stringify(args)})`);
  const history = await call("getRecentProxyRequests");
  checkRestoredTypes(history);
  assert.ok(history.some((row) => row.pageGroup));
  assert.ok(history.some((row) => row.method === "GET" && row.path === "/vd/data/DEMO.SOLO.do" && row.tranId === "DEMO.SOLO"));
  assert.ok(!JSON.stringify(history).includes("not-in-history"));
  assert.ok(history.some((row) => row.mockFailure === "missing-key"));
  assert.ok(
    history.some((row) => row.tranId === tranId && row.folderPath === "Beta" && row.apiSource?.projectId === "beta"),
    "재실행 후 응답 폴더 유지",
  );
  const config = await call("getAppProxyConfig");
  assert.equal(config.mockTranFolderSelections[tranId], "alpha");
  assert.equal(config.mockTranFolderSelections["DEMO.DETAIL"], "beta");
  const [port, newPort] = await getPorts();
  assert.ok((await call("setAppProxyConfig", { proxyServer: { enabled: true, port } })).ok);
  try {
    for (const [tran, owner] of [
      [tranId, "Alpha"],
      ["DEMO.DETAIL", "Detail test"],
    ]) {
      const response = await fetch(`http://127.0.0.1:${port}/api`, { method: "POST", headers: { header: JSON.stringify({ tranId: tran }) } });
      assert.equal(response.status, 200);
      assert.equal((await response.json()).responseMessage.body.owner, owner);
    }
    assert.ok((await call("setAppProxyConfig", { proxyServer: { port: newPort }, mockProfile: "generic-json" })).ok);
    assert.deepEqual(await (await fetch(`http://127.0.0.1:${newPort}/mock/detailApi`)).json(), { owner: "Detail test" });
    await assert.rejects(fetch(`http://127.0.0.1:${port}/mock/detailApi`));
    assert.ok((await call("setAppProxyConfig", { mockProfile: "legacy-tran-envelope" })).ok);
    await verifyHistoryLimit(contents, newPort);
  } finally {
    await call("setAppProxyConfig", { proxyServer: { enabled: false } });
  }
  console.log("앱 재실행 후 트랜별 응답 유지와 연결 포트 변경 검증 통과");
}

if (process.versions.electron) {
  const { app } = await import("electron");
  const directory = process.argv[2];
  assert.ok(directory && basename(directory).startsWith(prefix));
  const profile = join(directory, "DummyBridge");
  const reopen = process.argv.includes("--reopen");
  const historyReopen = process.argv.includes("--history-reopen");
  if (!reopen && !historyReopen) await seedProfile(profile);
  app.setPath("appData", directory);
  app.setPath("userData", profile);
  app.setPath("sessionData", profile);
  app.on("web-contents-created", (_event, contents) => {
    contents.once("did-finish-load", async () => {
      if (!contents.getURL().startsWith("file:")) return;
      try {
        if (historyReopen) await verifyHistoryAfterQuit(contents, profile);
        else if (reopen) await verifyReopened(contents);
        else await verify(contents, profile);
        if (reopen) app.quit();
        else app.exit(0);
      } catch (error) {
        console.error(error);
        app.exit(1);
      }
    });
  });
  await import("../out/main/index.js");
} else {
  const { default: electron } = await import("electron");
  const directory = await mkdtemp(join(tmpdir(), prefix));
  try {
    const env = { ...process.env, DUMMYBRIDGE_TEST_NODE: process.execPath };
    delete env.ELECTRON_RENDERER_URL;
    delete env.ELECTRON_RUN_AS_NODE;
    for (const flags of [[], ["--reopen"], ["--history-reopen"]]) {
      const run = spawnSync(electron, [fileURLToPath(import.meta.url), directory, ...flags], { env, stdio: "inherit", timeout: 75000 });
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
