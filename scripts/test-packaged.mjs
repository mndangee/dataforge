import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

// Windows 실행 파일과 Mac 앱 모두 임시 프로필에서 실제 요청과 기록 파일을 함께 검증한다.
async function prepareHistoryTest(root) {
  const sockets = [createServer(), createServer(), createServer()];
  try {
    for (const socket of sockets) {
      socket.listen(0, "127.0.0.1");
      await once(socket, "listening");
    }
    const [clientPort, port, upstreamPort] = sockets.map((socket) => socket.address().port);
    const project = join(root, "DummyBridge-projects", "sample");
    await mkdir(join(project, "apis"), { recursive: true });
    const stamp = new Date().toISOString();
    await writeFile(join(project, "project.json"), JSON.stringify({ version: 1, id: "sample", name: "Sample", folderName: "sample", createdAt: stamp, updatedAt: stamp }));
    await writeFile(join(project, "apis", "index.json"), JSON.stringify([{ id: "item", name: "item", method: "POST", tran: "DEMO.ITEM" }]));
    const row = { id: "sample", value: "sample", label: "Sample", editorType: "default", configuration: '{"ok":true}', createdAt: stamp, updatedAt: stamp };
    await writeFile(join(project, "apis", "responses-store.json"), JSON.stringify({ version: 1, byApiName: { item: [row] } }));
    await writeFile(join(root, "proxy-app-config.json"), JSON.stringify({
      version: 2,
      proxyServer: { enabled: true, port, upstreamAutoStart: false },
      interceptGateway: { enabled: true, clientPort, upstreamPort, autoStartUpstream: false },
    }));
    return clientPort;
  } finally {
    await Promise.all(sockets.filter((socket) => socket.listening).map((socket) => new Promise((resolve) => socket.close(resolve))));
  }
}

async function verifyHistory(root, port) {
  const transaction = "/vd/data/DEMO.ITEM.do";
  const cases = [
    ["POST", "/api"], ["POST", "/api/"], ["POST", "/api/api?view=hidden"],
    ["GET", transaction + "?view=hidden"], ["POST", transaction],
  ];
  for (const [method, path] of cases) {
    const response = await fetch(`http://localhost:${port}${path}`, {
      method, headers: path.startsWith(transaction) ? {} : { header: JSON.stringify({ tranId: "DEMO.ITEM" }) },
      signal: AbortSignal.timeout(5000),
    });
    assert.equal(response.status, 200);
    assert.equal(response.headers.has("x-dummybridge-history-folder"), false);
    assert.equal((await response.json()).responseMessage.body.ok, true);
  }
  for (let i = 0; i < 100; i++) {
    const raw = await readFile(join(root, "recent-proxy-requests.json"), "utf8").catch(() => "");
    if (raw) {
      const { requests } = JSON.parse(raw);
      if (requests.length >= cases.length) {
        assert.ok(requests.every((row) => row.tranId === "DEMO.ITEM" && row.result === "mock"));
        assert.ok(
          requests.every((row) => row.folderPath === "Sample"),
          "배포 파일의 응답 폴더 기록",
        );
        assert.deepEqual(
          requests.map(({ method, path }) => [method, path]).reverse(),
          cases.map(([method, path]) => [method, path.startsWith(transaction) ? transaction : "/api"]),
        );
        assert.ok(!raw.includes("view=hidden"));
        console.log("배포 파일에서 연속 API 호출과 히스토리 저장 확인");
        return;
      }
    }
    await delay(100);
  }
  assert.fail("배포 파일에서 최근 요청이 정상적으로 누적되지 않았습니다.");
}

const binary = resolve(process.argv[2]);
const profile = await mkdtemp(join(tmpdir(), "dummybridge-package-test-"));
// Packaging checks always use a new profile and skip migration from any real profile.
await writeFile(join(profile, ".legacy-data-migrated-to-dummybridge-v2"), new Date().toISOString());
const clientPort = await prepareHistoryTest(profile);
const child = spawn(binary, [`--user-data-dir=${profile}`, "--remote-debugging-address=127.0.0.1", "--remote-debugging-port=0"], { stdio: "inherit" });
try {
  let ready = false;
  for (let i = 0; i < 240 && child.exitCode === null; i++) {
    try {
      const port = Number((await readFile(join(profile, "DevToolsActivePort"), "utf8")).split(/\r?\n/)[0]);
      const response = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(1000) });
      const pages = await response.json();
      ready = pages.some((page) => page.type === "page" && page.url.startsWith("file:") && page.url.includes("/app.asar/out/renderer/index.html") && /DummyBridge/i.test(page.title));
      if (ready) break;
    } catch { /* The packaged application is still starting. */ }
    await delay(250);
  }
  assert.ok(ready, "배포 파일에서 DummyBridge 기본 화면이 열려야 합니다.");
  console.log("배포 파일에서 기본 화면 실행 확인");
  for (let i = 0; i < 100; i++) {
    const ready = await fetch(`http://127.0.0.1:${clientPort}/api`, { method: "OPTIONS", signal: AbortSignal.timeout(1000) }).catch(() => null);
    if (ready?.status === 204) break;
    await delay(100);
  }
  await verifyHistory(profile, clientPort);
} finally {
  if (child.pid && child.exitCode === null) {
    if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(child.pid), "/t", "/f"], { stdio: "ignore" });
    else child.kill("SIGTERM");
    if (child.exitCode === null && child.signalCode === null) {
      await Promise.race([new Promise((done) => child.once("exit", done)), delay(5000, null, { ref: false })]);
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    }
  }
  await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 });
}
