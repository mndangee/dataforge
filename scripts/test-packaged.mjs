import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const binary = resolve(process.argv[2]);
const profile = await mkdtemp(join(tmpdir(), "dummybridge-package-test-"));
// Packaging checks always use a new profile and skip migration from any real profile.
await writeFile(join(profile, ".legacy-data-migrated-to-dummybridge-v2"), new Date().toISOString());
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
