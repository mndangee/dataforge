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
    byApiName.detailApi = [
      { ...row, label: "Detail default", configuration: JSON.stringify({ owner: "Detail default" }) },
      { ...row, id: "detail-test", value: "detail-test", editorType: "test", label: "Detail test", configuration: JSON.stringify({ owner: "Detail test" }) },
    ];
  }
  const files = [
    ["project.json", { version: 1, id: slug, name, folderName: slug, createdAt: stamp, updatedAt: stamp }],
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

async function verifyRequestTranIds(call, clientPort, mockPort, upstreamPort) {
  const other = "DEMO.SOLO";
  const header = (id) => JSON.stringify({ tranId: id });
  const body = (id) => JSON.stringify({ header: { tranId: id } });
  const upstream = createHttpServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    res.end(JSON.stringify({ body: Buffer.concat(chunks).toString(), header: req.headers.header }));
  });
  const update = async (config) => assert.ok((await call("setAppProxyConfig", config)).ok);
  const post = async (name, options, query = {}) => {
    const path = "/api?" + new URLSearchParams({ check: name, ...query });
    const previous = (await call("getRecentProxyRequests"))[0]?.id;
    const response = await fetch(`http://127.0.0.1:${clientPort}${path}`, { method: "POST", ...options });
    const text = await response.text();
    assert.equal(response.headers.has("x-dummybridge-tran-id"), false, name);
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

    const miss = await post("unknown", { headers: { header: header("DEMO.UNKNOWN") }, body: body(other) });
    assert.equal(miss.record.result, "upstream");
    assert.equal(miss.record.tranId, "DEMO.UNKNOWN");
    assert.deepEqual(JSON.parse(miss.text), { body: body(other), header: header("DEMO.UNKNOWN") });
    const invalid = await post("invalid", { headers: { header: "{", referer: `http://localhost/page?tranId=${tranId}` }, body: "{broken" });
    assert.equal(invalid.record.result, "upstream");
    assert.equal(invalid.record.tranId, undefined);
    assert.equal(JSON.parse(invalid.text).body, "{broken");

    const direct = await fetch(`http://127.0.0.1:${mockPort}/api`, { method: "POST", headers: { header: header(other) } });
    assert.equal((await direct.json()).responseMessage.body.owner, "Solo");
    const legacyPath = await fetch(`http://127.0.0.1:${clientPort}/vd/data/${other}.do`);
    assert.equal((await legacyPath.json()).responseMessage.header.tranId, other);
    const preflight = await fetch(`http://127.0.0.1:${clientPort}/api`, { method: "OPTIONS", headers: { "Access-Control-Request-Headers": "header,x-tran-id" } });
    assert.equal(preflight.status, 204);
    const allowed = preflight.headers.get("access-control-allow-headers").toLowerCase().split(/,\s*/);
    assert.ok(["header", "x-tran-id", "tranid"].every((key) => allowed.includes(key)));

    await update({ proxyServer: { servingFolderName: null }, mockTranFolderSelections: {} });
    const unindexed = await post("legacy-duplicate", { headers: { header: header("DEMO.LEGACY") } });
    assert.equal(unindexed.record.selectionRequired, true);
    assert.deepEqual(unindexed.record.candidateFolders.map((folder) => folder.folderName).sort(), ["alpha", "beta"]);
    const duplicate = await post("duplicate", { headers: { header: header(tranId) }, body: body(other) });
    assert.equal(duplicate.record.result, "upstream");
    assert.equal(duplicate.record.tranId, tranId);
    assert.equal(duplicate.record.selectionRequired, true);
    assert.deepEqual(duplicate.record.candidateFolders.map((folder) => folder.folderName).sort(), ["alpha", "beta"]);
    await update({ mockTranFolderSelections: { [tranId]: "beta" } });
    const selected = await post("selected", { headers: { header: header(tranId) }, body: body(other) });
    assert.equal(selected.record.apiSource.projectId, "beta");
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
  const setJson = (value) =>
    js(`(() => {
    const textarea = document.querySelector('textarea');
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(textarea, ${JSON.stringify(JSON.stringify(value))});
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);

  await call("getStartupRecoveryNotice");
  const alphaBefore = await readRows("alpha");
  const betaId = (await call("listApis", "beta")).find((api) => api.name === "sharedApi").id;

  await clickSelector('article[aria-label="Beta 더미 폴더 열기"]');
  await clickSelector('a[title="sharedApi"]');
  await waitFor("document.querySelector('#app-main')?.innerText.includes('Beta description')", "Beta 상세");
  assert.equal((await routeParams()).get("apiId"), betaId);
  await clickButton("더미 설정");
  await waitFor("document.querySelector('textarea')?.value.includes('Beta')", "Beta 원본 JSON");
  assert.equal((await routeParams()).get("projectId"), "beta");
  const editorHash = await js("location.hash");
  const reloaded = once(contents, "did-finish-load");
  contents.reload();
  await reloaded;
  await waitFor("document.querySelector('textarea')?.value.includes('Beta')", "편집기 새로고침");
  assert.equal(await js("location.hash"), editorHash);
  await setJson({ owner: "Beta edited" });
  await clickButton("저장");
  await clickButton("확인");
  await waitFor("document.querySelector('#app-main')?.innerText.includes('Beta description')", "저장 후 Beta 상세");
  assert.equal(JSON.parse((await readRows("beta"))[0].configuration).owner, "Beta edited");

  await clickButton("새 응답 추가");
  await waitFor("Boolean(document.querySelector('textarea'))", "신규 응답 편집기");
  await setJson({ owner: "Beta active" });
  await clickButton("저장하고 응답으로 사용");
  await waitFor("document.querySelector('#app-main')?.innerText.includes('Beta description')", "저장·적용 후 Beta 상세");
  const betaRows = await readRows("beta");
  assert.equal(betaRows.length, 2);
  assert.deepEqual(await readRows("alpha"), alphaBefore);

  await js("document.querySelector('button[aria-label=\"네비게이션 펼치기\"]')?.click()");
  await clickSelector('a[title^="DEMO.JSON · json"]');
  await clickButton("첫 응답 추가하기");
  assert.equal((await routeParams()).get("apiName"), "json");
  assert.equal((await routeParams()).get("projectId"), "beta");
  await clickButton("취소");
  await clickButton("← 더미 폴더로 돌아가기");
  await clickSelector('button[title^="전체 응답"]');
  await clickButton("상세 보기");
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
    const response = await fetch(`http://127.0.0.1:${clientPort}/api`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ header: { tranId } }),
    });
    assert.equal(response.status, 200);
    assert.match(await response.text(), /Beta active/);
    assert.equal(response.headers.has("x-dummybridge-api-source"), false);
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
    await click("Array.from(document.querySelectorAll('#app-main .typo-body-1-normal')).find(el => el.textContent === 'Detail test')", "상세 테스트 응답 선택");
    await verifyLiveResponseChange(call, profile, clientPort, port, async () => {
      await waitFor("Array.from(document.querySelectorAll('#app-main .typo-heading-2')).some(el => el.textContent === 'Detail test')", "적용할 테스트 응답 제목");
      await clickButton("응답으로 사용");
      await waitFor("Array.from(document.querySelectorAll('#app-main .typo-heading-2')).some(el => el.textContent === 'Detail test' && el.nextElementSibling?.textContent === '사용중')", "상세 테스트 응답 적용");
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
    await navigate(`/api/sharedApi?projectId=beta&apiId=${betaId}`);
    await waitFor("document.querySelector('#app-main')?.innerText.includes('Beta description')", "Beta 공유 응답 상세");
    await click("Array.from(document.querySelectorAll('#app-main .typo-body-1-normal')).find(el => el.textContent === 'Beta response')", "같은 응답 ID 선택");
    await clickButton("응답으로 사용");
    await waitFor("document.querySelector('#app-main')?.innerText.includes('사용중')", "Beta 공유 응답 적용");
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
    const historyButtons = "Array.from(document.querySelectorAll('#recent-requests-drawer section button'))";
    await click(`${historyButtons}.find(b => b.title === "사용할 더미 폴더 선택" && b.innerText.includes("DEMO.LEGACY"))`, "중복 트랜 폴더 선택 열기");
    const radios = "Array.from(document.querySelectorAll('input[name=dummy-folder-selection]'))";
    await waitFor(`${radios}.length === 2`, "공통 라디오 후보 두 개");
    assert.ok(await js(`(${button("이 폴더 사용")}).disabled`));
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
    for (const row of timedRequests) {
      await waitFor(
        `${historyButtons}.some(b => b.innerText.includes(${JSON.stringify(row.tranId)}) && b.innerText.includes(${JSON.stringify(row.durationMs + "ms")}))`,
        `${row.tranId} 전송 완료 시간 표시`,
      );
    }
    await waitFor(`${historyButtons}.some(b => !b.disabled && b.innerText.includes('Beta description'))`, "Beta 기록");
    assert.ok(await js(`${historyButtons}.some(b => b.disabled && b.innerText.includes('DEMO.SHARED'))`), "폴더를 구분할 수 없는 예전 기록");
    await click(`${historyButtons}.find(b => !b.disabled && b.innerText.includes('Beta description'))`, "기록에서 Beta API 열기");
    await waitFor("document.querySelector('#app-main')?.innerText.includes('Beta description')", "최근 요청의 원래 폴더");
    assert.equal((await routeParams()).get("projectId"), "beta");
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

  for (const path of ["/api/sharedApi", "/api/json?state=edit&apiName=sharedApi&responseValue=copied-row", "/api/sharedApi?projectId=beta&apiId=alpha-api"]) {
    await navigate(path);
    await waitFor("document.body.innerText.includes('더미 폴더에서 API를 다시 열어')", path);
    assert.equal(await js("Boolean(document.querySelector('textarea'))"), false);
  }
  await navigate("/api/soloApi");
  await waitFor("location.hash.includes('apiId=solo-id')", "기존 단일 API 링크");
  assert.equal((await routeParams()).get("projectId"), "alpha");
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
  await seedFolder(profile, "alpha", "Alpha", [{ id: "solo-id", name: "soloApi", tran: "DEMO.SOLO" }]);
  await seedFolder(profile, "beta", "Beta", [
    { id: "beta-json", name: "json", tran: "DEMO.JSON" },
    { id: "beta-detail", name: "detailApi", tran: "DEMO.DETAIL" },
  ]);
  await writeFile(
    join(profile, "recent-proxy-requests.json"),
    JSON.stringify({
      version: 1,
      requests: [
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

async function verifyReopened(contents) {
  const call = (method, ...args) => contents.executeJavaScript(`window.api.projects[${JSON.stringify(method)}](...${JSON.stringify(args)})`);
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
  if (!reopen) await seedProfile(profile);
  app.setPath("appData", directory);
  app.setPath("userData", profile);
  app.setPath("sessionData", profile);
  app.on("web-contents-created", (_event, contents) => {
    contents.once("did-finish-load", async () => {
      if (!contents.getURL().startsWith("file:")) return;
      try {
        if (reopen) await verifyReopened(contents);
        else await verify(contents, profile);
        app.exit(0);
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
    for (const flags of [[], ["--reopen"]]) {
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
