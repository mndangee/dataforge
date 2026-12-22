import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const prefix = "dummybridge-migration-test-";
const completed = ".legacy-data-migrated-to-dummybridge-v2";
const v1 = ".legacy-data-migrated-to-dummybridge";
const currentRoot = "DummyBridge-projects";
const oldRoot = "DataForge-projects";
const listKey = "proxy-app-projects-v1";
const stamp = "2025-01-01T00:00:00.000Z";

async function json(path, value) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, JSON.stringify(value));
}

async function folder(root, folderName, id, name = "공통 폴더") {
  const dir = join(root, folderName);
  await json(join(dir, "project.json"), { version: 1, id, name, folderName, isFavorite: true, createdAt: stamp, updatedAt: stamp, extra: "유지" });
  await json(join(dir, "apis", "index.json"), [{ id: "api-id", name: "getItem", tran: "DEMO.ITEM" }]);
  await json(join(dir, "apis", "responses-store.json"), { version: 1, byApiName: { getItem: [{ value: id, configuration: JSON.stringify({ id }), editorType: "test" }] } });
  await json(join(dir, `${id}.json`), id);
}

async function populate(dir, scenario) {
  const old = join(dir, "DataForge");
  const current = join(dir, "DummyBridge");
  if (scenario === "native") {
    await folder(join(current, currentRoot), "shared", "current");
    await folder(join(old, oldRoot), "shared", "legacy");
    await folder(join(old, oldRoot), "older-name", "current");
    await json(join(old, oldRoot, "older-name", "retired.json"), true);
    await folder(join(dir, "proxy", oldRoot), "deleted-in-dataforge", "deleted");
    await json(join(old, ".legacy-proxy-data-migrated"), stamp);
    await json(join(old, "proxy-app-config.json"), {
      version: 2,
      proxyServer: { enabled: false, servingFolderName: "shared" },
      mockTranFolderSelections: { "DEMO.ITEM": "shared", "DEMO.DELETED": "shared-2" },
    });
    await json(join(old, "recent-proxy-requests.json"), {
      version: 1,
      requests: [
        {
          id: "request",
          timestamp: new Date().toISOString(),
          method: "POST",
          path: "/api?view=sample",
          result: "upstream",
          durationMs: 1,
          statusCode: 200,
          candidateFolders: [
            { folderName: "shared", name: "공통 폴더" },
            { folderName: "older-name", name: "공통 폴더" },
          ],
        },
      ],
    });
  } else if (scenario === "old-empty" || scenario === "old-local") {
    await json(join(current, v1), stamp);
    await folder(join(old, oldRoot), "deleted", "deleted");
    await folder(join(current, oldRoot), "snapshot", "local");
    if (scenario === "old-empty") await mkdir(join(current, currentRoot));
    await json(join(old, "import-interface-source.json"), { old: true });
  } else if (scenario === "planning-error") {
    await folder(join(current, currentRoot), "live", "removed-before-retry");
    await folder(join(old, oldRoot), "live", "removed-before-retry");
    await mkdir(join(old, oldRoot, "broken"), { recursive: true });
    await writeFile(join(old, oldRoot, "broken", "project.json"), "{");
  } else if (scenario === "retry" || scenario === "reset") {
    await folder(join(old, oldRoot), "first", "first");
    // 디렉터리를 설정 파일로 복사할 수 없게 만들어 폴더 게시 후 실패시킨다.
    await mkdir(join(old, "import-interface-source.json"));
  }
}

async function seedBrowser(app, BrowserWindow) {
  await app.whenReady();
  const win = new BrowserWindow({ show: false });
  await win.loadFile(fileURLToPath(new URL("../out/renderer/index.html", import.meta.url)));
  const row = { id: "browser", name: "브라우저 폴더" };
  const data = {
    [listKey]: [row],
    "proxy-app-project-apis-v1": { browser: [{ id: "old-api", name: "getItem", tran: "DEMO.ITEM" }] },
    "proxy-app-api-responses-v1": {
      browser: {
        getItem: [{ value: "saved-value", label: "원본", editorType: "test", configuration: "[1,2]", queryParams: { mode: "test" }, updatedAt: stamp, createdAt: stamp }],
      },
    },
  };
  await win.webContents.executeJavaScript(`Object.entries(${JSON.stringify(data)}).forEach(([k,v]) => localStorage.setItem(k,JSON.stringify(v)))`);
  win.webContents.session.flushStorageData();
  app.quit();
}

async function check(contents, dir, phase) {
  const profile = join(dir, "DummyBridge");
  const call = (name, ...args) => contents.executeJavaScript(`window.api.projects[${JSON.stringify(name)}](...${JSON.stringify(args)})`);
  const notice = await call("getStartupRecoveryNotice");
  const folders = () => call("list");
  if (phase === "native") {
    const projects = await folders();
    assert.deepEqual(projects.map((p) => p.id).sort(), ["current", "legacy"]);
    const migrated = projects.find((p) => p.id === "legacy");
    assert.equal(migrated.folderName, "shared-2");
    assert.equal(migrated.name, "공통 폴더-2");
    assert.equal(migrated.isFavorite, true);
    const root = join(profile, currentRoot);
    assert.equal(JSON.parse(await readFile(join(root, "shared-2", "project.json"))).extra, "유지");
    for (const [name, id] of [
      ["shared", "current"],
      ["shared-2", "legacy"],
    ]) {
      assert.equal(JSON.parse((await call("getResponsesStore", name)).byApiName.getItem[0].configuration).id, id);
    }
    assert.equal(existsSync(join(root, "shared", "legacy.json")), false);
    assert.equal(existsSync(join(root, "shared", "retired.json")), false);
    const config = await call("getAppProxyConfig");
    assert.equal(config.proxyServer.servingFolderName, "shared-2");
    assert.equal(config.mockTranFolderSelections["DEMO.ITEM"], "shared-2");
    assert.equal(config.mockTranFolderSelections["DEMO.DELETED"], undefined);
    assert.deepEqual(
      (await call("getRecentProxyRequests"))[0].candidateFolders.map((p) => p.folderName),
      ["shared-2", "shared"],
    );
    assert.equal((await call("getRecentProxyRequests"))[0].path, "/api");
    assert.equal(JSON.parse(await readFile(join(dir, "DummyBridge", "recent-proxy-requests.json"))).requests[0].path, "/api");
    assert.equal(JSON.parse(await readFile(join(dir, "DataForge", oldRoot, "shared", "project.json"))).folderName, "shared");
    for (const project of projects) assert.ok((await call("deleteFolder", project.folderName)).ok);
    // 디스크에서 모두 지운 뒤 브라우저의 옛 목록까지 남은 상황.
    await contents.executeJavaScript(`localStorage.setItem('${listKey}', '[{"id":"stale","name":"Deleted"}]')`);
    contents.session.flushStorageData();
  } else if (phase === "browser" || phase === "restart") {
    let consumed = false;
    for (let i = 0; i < 150; i++) {
      consumed = await contents.executeJavaScript(`localStorage.getItem('${listKey}') === null`);
      if (consumed) break;
      await delay(40);
    }
    assert.ok(consumed, "이전 폴더 목록 처리 완료");
    if (phase === "restart") assert.deepEqual(await folders(), []);
    else {
      const projects = await folders();
      assert.deepEqual(
        projects.map((p) => p.id),
        ["browser"],
      );
      const slug = projects[0].folderName;
      assert.equal((await call("listApis", slug))[0].id, "old-api");
      const rows = (await call("getResponsesStore", slug)).byApiName.getItem;
      assert.deepEqual(
        rows.map((r) => [r.value, r.configuration, r.queryParams]),
        [["saved-value", "[1,2]", { mode: "test" }]],
      );
      assert.ok((await call("deleteFolder", slug)).ok);
    }
  } else if (phase === "old-empty" || phase === "old-local") {
    assert.deepEqual(
      (await folders()).map((p) => p.id),
      phase === "old-empty" ? [] : ["local"],
    );
    assert.equal(existsSync(join(profile, "import-interface-source.json")), false);
  } else if (phase === "delete-while-pending") {
    assert.equal(existsSync(join(profile, completed)), false);
    assert.ok((await call("deleteFolder", "live")).ok);
  } else if (phase === "recover-plan") {
    assert.ok(existsSync(join(profile, completed)));
    assert.deepEqual(
      (await folders()).map((p) => p.id),
      ["repaired"],
    );
  } else if (phase === "interrupted" || phase === "reset") {
    assert.equal(existsSync(join(profile, completed)), false);
    const message = notice?.message ?? (await contents.executeJavaScript("document.body.innerText"));
    assert.match(message, /기존 데이터 이전/);
    assert.deepEqual(
      (await folders()).map((p) => p.id),
      ["first"],
    );
    if (phase === "reset") {
      assert.ok((await call("resetAllUserData")).ok);
      assert.ok(existsSync(join(profile, completed)));
    } else {
      assert.ok((await call("deleteFolder", "first")).ok);
    }
  } else if (phase === "resumed") {
    assert.ok(existsSync(join(profile, completed)));
    assert.deepEqual(await folders(), []);
    assert.deepEqual(JSON.parse(await readFile(join(profile, "import-interface-source.json"))), { repaired: true });
  }
}

if (process.versions.electron) {
  const { app, BrowserWindow } = await import("electron");
  const [dir, phase] = process.argv.slice(2);
  assert.ok(dir && basename(dirname(dir)).startsWith(prefix));
  const profile = join(dir, phase === "seed" ? "DataForge" : "DummyBridge");
  await mkdir(profile, { recursive: true });
  app.setPath("appData", dir);
  app.setPath("userData", profile);
  app.setPath("sessionData", profile);
  if (phase === "seed") {
    // Electron ESM은 진입 모듈 평가가 끝나야 ready 이벤트를 보낸다.
    void seedBrowser(app, BrowserWindow).catch((error) => {
      console.error(error);
      app.exit(1);
    });
  } else {
    app.on("web-contents-created", (_event, contents) => {
      contents.once("did-finish-load", async () => {
        if (!contents.getURL().startsWith("file:")) return;
        try {
          // Windows에서는 did-finish-load 뒤에도 시작 창에서 메인 창으로 전환 중일 수 있다.
          // 창 표시와 테스트 종료가 겹치지 않게 하고, 다음 실행 전에 저장 대기 중인 변경을 디스크에 반영한다.
          const win = BrowserWindow.fromWebContents(contents);
          assert.ok(win, "마이그레이션 테스트 창");
          if (!win.isVisible()) await once(win, "show");
          await check(contents, dir, phase);
          contents.session.flushStorageData();
          console.log(`CHECKED ${basename(dir)} / ${phase}`);
          app.quit();
        } catch (error) {
          console.error(phase, error);
          app.exit(1);
        }
      });
    });
    await import("../out/main/index.js");
  }
} else {
  const { default: electron } = await import("electron");
  const root = await mkdtemp(join(tmpdir(), prefix));
  const env = { ...process.env };
  delete env.ELECTRON_RENDERER_URL;
  delete env.ELECTRON_RUN_AS_NODE;
  try {
    for (const [scenario, phases] of [
      ["native", ["native", "restart"]],
      ["old-empty", ["old-empty"]],
      ["old-local", ["old-local"]],
      ["browser-only", ["seed", "browser", "restart"]],
      ["planning-error", ["delete-while-pending", "recover-plan"]],
      ["retry", ["interrupted", "resumed"]],
      ["reset", ["reset", "restart"]],
    ]) {
      const dir = join(root, scenario);
      await mkdir(dir);
      await populate(dir, scenario);
      for (const phase of phases) {
        if (phase === "recover-plan") await folder(join(dir, "DataForge", oldRoot), "broken", "repaired");
        if (phase === "resumed") {
          const source = join(dir, "DataForge", "import-interface-source.json");
          await rm(source, { recursive: true });
          await json(source, { repaired: true });
        }
        const run = spawnSync(electron, [fileURLToPath(import.meta.url), dir, phase], { env, stdio: "inherit", timeout: 45_000 });
        if (run.error) throw run.error;
        assert.equal(run.status, 0, `${scenario} / ${phase}`);
        console.log(`PASS ${scenario} / ${phase}`);
      }
    }
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}
