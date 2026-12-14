import { randomUUID } from "node:crypto";
import { execFile, spawn } from "node:child_process";
import { promises as fs } from "node:fs";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { app } from "electron";

import { resolveUpstreamNodeExecutable } from "./upstream-node-bin";

const execFileAsync = promisify(execFile);

type ListenerInfo = { pid: number; started?: string; command?: string; cwd?: string };
type ActiveTakeover = { port: number; upstreamPort: number; workdir: string; command: string; stoppedPids?: number[]; managedUpstream?: ListenerInfo; createdAt?: string };

let pendingConsent: { token: string; identity: string; expires: number } | undefined;
let activeTakeover: ActiveTakeover | null = null;

function takeoverStatePath(): string { return resolve(app.getPath("userData"), "active-proxy-takeover.json"); }
async function saveTakeoverState(value: ActiveTakeover): Promise<void> {
  const temp = takeoverStatePath() + "." + randomUUID();
  try {
    await fs.writeFile(temp, JSON.stringify({ version: 1, ...value }, null, 2), { mode: 0o600 });
    await fs.rename(temp, takeoverStatePath());
  } finally {
    await fs.rm(temp, { force: true });
  }
}
async function clearTakeoverState(): Promise<void> {
  activeTakeover = null;
  await fs.rm(takeoverStatePath(), { force: true }).catch(() => {});
}
async function readTakeoverState(): Promise<ActiveTakeover | null> {
  try {
    const raw = JSON.parse(await fs.readFile(takeoverStatePath(), "utf-8")) as Partial<ActiveTakeover>;
    if (!raw.port || !raw.upstreamPort || !raw.workdir?.trim() || !raw.command?.trim()) return null;
    return { port: raw.port, upstreamPort: raw.upstreamPort, workdir: raw.workdir, command: raw.command, stoppedPids: raw.stoppedPids, managedUpstream: raw.managedUpstream, createdAt: raw.createdAt };
  } catch { return null; }
}

function quoteShellArgument(value: string): string {
  return process.platform === "win32" ? `"${value.replace(/"/g, '""')}"` : `'${value.replace(/'/g, `'"'"'`)}'`;
}

export function hasActiveProxyTakeover(): boolean {
  return activeTakeover != null;
}

async function run(file: string, args: string[]): Promise<string> {
  try {
    const { stdout } = await execFileAsync(file, args, { windowsHide: true, timeout: 5_000 });
    return String(stdout ?? "");
  } catch {
    return "";
  }
}

async function listenerPids(port: number): Promise<number[]> {
  if (process.platform === "win32") {
    const output = await run("netstat", ["-ano", "-p", "tcp"]);
    const pids = output
      .split(/\r?\n/)
      .filter((line) => /\bLISTENING\b/i.test(line))
      .flatMap((line) => {
        const columns = line.trim().split(/\s+/);
        const localAddress = columns[1] ?? "";
        const pid = Number.parseInt(columns.at(-1) ?? "", 10);
        return localAddress.endsWith(`:${port}`) && Number.isInteger(pid) ? [pid] : [];
      });
    return [...new Set(pids)].filter((pid) => pid > 1 && pid !== process.pid);
  }

  const output = await run("lsof", ["-nP", "-t", `-iTCP:${port}`, "-sTCP:LISTEN"]);
  return [...new Set(output.split(/\s+/).map((value) => Number.parseInt(value, 10)))]
    .filter((pid) => Number.isInteger(pid) && pid > 1 && pid !== process.pid);
}

async function describeListener(pid: number): Promise<ListenerInfo> {
  if (process.platform === "win32") {
    const script = `Get-CimInstance Win32_Process -Filter "ProcessId = ${pid}" | Select-Object CommandLine,ExecutablePath,@{n='Started';e={$_.CreationDate.ToUniversalTime().Ticks.ToString()}} | ConvertTo-Json -Compress`;
    const raw = await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script]);
    try {
      const value = JSON.parse(raw) as { CommandLine?: string; ExecutablePath?: string; Started?: string };
      return { pid, started: value.Started, command: value.CommandLine || value.ExecutablePath };
    } catch {
      return { pid };
    }
  }

  const [command, cwdRaw, started] = await Promise.all([
    run("ps", ["-p", String(pid), "-o", "command="]),
    run("lsof", ["-a", "-p", String(pid), "-d", "cwd", "-Fn"]),
    run("ps", ["-p", String(pid), "-o", "lstart="]),
  ]);
  const cwd = cwdRaw.split(/\r?\n/).find((line) => line.startsWith("n"))?.slice(1).trim();
  return { pid, started: started.trim() || undefined, command: command.trim() || undefined, cwd: cwd || undefined };
}

export type PrepareProxyTakeoverResult =
  | { ok: true; stopped: number[] }
  | { ok: false; error: "confirmation-required"; port: number; detail: string; token: string }
  | { ok: false; error: "terminate-failed" | "port-still-in-use"; detail?: string };

export async function prepareProxyPortTakeover(
  port: number,
  upstreamPort: number,
  configuredWorkdir: string,
  configuredCommand: string,
  token?: string,
): Promise<PrepareProxyTakeoverResult> {
  const consent = pendingConsent;
  pendingConsent = undefined;
  const pids = (await listenerPids(port)).sort((a, b) => a - b);
  if (pids.length === 0) return { ok: true, stopped: [] };

  const listeners = await Promise.all(pids.map(describeListener));
  const details = listeners.map((item) => [
    `PID ${item.pid}`,
    item.cwd ? `폴더: ${item.cwd}` : "폴더: 확인할 수 없음",
    item.command ? `명령: ${item.command}` : "명령: 확인할 수 없음",
  ].join("\n")).join("\n\n");
  const detail = `${details}\n\n설정한 실제 서버 폴더: ${configuredWorkdir}\n\n종료 후 DummyBridge가 이 서버를 실제 서버 포트에서 다시 실행합니다. 저장하지 않은 서버 작업이 있다면 취소하세요.`;
  if (listeners.some((listener) => !listener.started || !listener.command)) {
    return { ok: false, error: "terminate-failed", detail: "실행 중인 서버의 정보를 확인할 수 없습니다. 서버를 직접 종료한 뒤 다시 연결해 주세요." };
  }
  const identity = JSON.stringify([port, upstreamPort, configuredWorkdir, configuredCommand, listeners]);
  if (!consent || consent.token !== token || consent.expires <= Date.now() || consent.identity !== identity) {
    pendingConsent = { token: randomUUID(), identity, expires: Date.now() + 60_000 };
    return { ok: false, error: "confirmation-required", port, detail, token: pendingConsent.token };
  }

  try {
    for (const pid of pids) process.kill(pid, "SIGTERM");
  } catch (error) {
    return { ok: false, error: "terminate-failed", detail: error instanceof Error ? error.message : String(error) };
  }

  for (let attempt = 0; attempt < 20; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 250));
    if ((await listenerPids(port)).length === 0) {
      activeTakeover = { port, upstreamPort, workdir: configuredWorkdir, command: configuredCommand, stoppedPids: pids, createdAt: new Date().toISOString() };
      await saveTakeoverState(activeTakeover);
      return { ok: true, stopped: pids };
    }
  }
  return { ok: false, error: "port-still-in-use" };
}

export async function restoreServerAfterFailedTakeover(
  port: number,
  configuredWorkdir: string,
  configuredCommand: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!activeTakeover || activeTakeover.port !== port || activeTakeover.workdir !== configuredWorkdir || activeTakeover.command !== configuredCommand) {
    return { ok: false, error: "이 앱이 전환한 서버의 복구 정보가 일치하지 않습니다." };
  }
  const current = await Promise.all((await listenerPids(port)).map(describeListener));
  if (current.length > 0) {
    if (!current.every((info) => matchesManagedServer(info, configuredWorkdir, configuredCommand))) return { ok: false, error: "원래 서버 포트를 다른 프로그램이 사용 중입니다." };
    await clearTakeoverState();
    return { ok: true };
  }
  const nodeForShell = quoteShellArgument(resolveUpstreamNodeExecutable(null, configuredWorkdir));
  let command = configuredCommand
    .replace(/\{\{\s*port\s*\}\}/gi, String(port))
    .replace(/\{\{\s*node\s*\}\}/gi, nodeForShell);
  command = command.replace(/^\s*node(?=\s+dummy\.server\.js\b)/i, nodeForShell);
  if (!command.trim()) return { ok: false, error: "empty-command" };

  try {
    const child = process.platform === "win32"
      ? spawn(process.env.ComSpec?.trim() || "cmd.exe", ["/d", "/s", "/c", command], {
          cwd: configuredWorkdir,
          detached: true,
          env: { ...process.env, PORT: String(port) },
          stdio: "ignore",
          windowsHide: true,
        })
      : spawn("sh", ["-lc", command], {
          cwd: configuredWorkdir,
          detached: true,
          env: { ...process.env, PORT: String(port) },
          stdio: "ignore",
        });
    await new Promise<void>((resolve, reject) => {
      child.once("spawn", resolve);
      child.once("error", reject);
    });
    child.unref();
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }

  for (let attempt = 0; attempt < 32; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 250));
    if ((await listenerPids(port)).length > 0) {
      if (activeTakeover?.port === port) await clearTakeoverState();
      return { ok: true };
    }
  }
  return { ok: false, error: `포트 ${port}에서 복구된 서버를 확인하지 못했습니다.` };
}

function sameWorkdir(actual: string | undefined, expected: string): boolean {
  return Boolean(actual) && resolve(actual!) === resolve(expected);
}

function normalizedProcessText(value: string): string {
  return value.replace(/\\/g, "/").toLowerCase();
}

function managedServerScriptNames(command: string): string[] {
  return [...command.matchAll(/(?:^|[\\/\s"'])([^\\/\s"']+\.(?:c?js|mjs))(?=$|\s|["'])/gi)]
    .map((match) => match[1]?.trim().toLowerCase())
    .filter((value): value is string => Boolean(value));
}

/** Windows는 Win32_Process에서 cwd를 제공하지 않으므로 저장된 폴더·서버 스크립트명도 함께 비교합니다. */
function matchesManagedServer(info: ListenerInfo, workdir: string, command: string): boolean {
  if (sameWorkdir(info.cwd, workdir)) return true;
  if (process.platform !== "win32" || !info.command?.trim()) return false;
  const actualCommand = normalizedProcessText(info.command);
  const normalizedWorkdir = normalizedProcessText(resolve(workdir));
  if (actualCommand.includes(normalizedWorkdir)) return true;
  return managedServerScriptNames(command).some((scriptName) => actualCommand.includes(`/${scriptName}`) || actualCommand.includes(` ${scriptName}`));
}

export async function rememberManagedUpstream(pid: number, port: number): Promise<void> {
  const takeover = activeTakeover;
  if (!takeover || takeover.upstreamPort !== port) return;
  const info = await describeListener(pid);
  if (!info.started || !info.command || activeTakeover !== takeover) return;
  takeover.managedUpstream = info;
  await saveTakeoverState(takeover);
}

async function stopRecordedUpstream(takeover: ActiveTakeover): Promise<boolean> {
  const pids = await listenerPids(takeover.upstreamPort);
  if (!pids.length) return true;
  const saved = takeover.managedUpstream;
  if (pids.length !== 1 || !saved?.started || pids[0] !== saved.pid) return false;
  const current = await describeListener(saved.pid);
  if (current.started !== saved.started || current.command !== saved.command) return false;
  try { process.kill(saved.pid, "SIGTERM"); } catch { return false; }
  for (let attempt = 0; attempt < 20; attempt += 1) {
    if (!(await listenerPids(takeover.upstreamPort)).length) return true;
    await new Promise((done) => setTimeout(done, 250));
  }
  return false;
}

export async function restorePendingProxyTakeoverOnStartup(): Promise<
  { ok: true; restored: boolean } | { ok: false; error: string }
> {
  const takeover = await readTakeoverState();
  if (!takeover) return { ok: true, restored: false };
  activeTakeover = takeover;
  const current = await Promise.all((await listenerPids(takeover.port)).map(describeListener));
  if (current.length && current.every((info) => matchesManagedServer(info, takeover.workdir, takeover.command))) {
    await clearTakeoverState();
    return { ok: true, restored: true };
  }
  if (current.length > 0) return { ok: false, error: `포트 ${takeover.port}을 다른 프로그램이 사용 중이어서 자동 복구하지 않았습니다.` };
  if (!(await stopRecordedUpstream(takeover))) return { ok: false, error: "이 앱이 실행한 서버인지 확인할 수 없습니다. 실제 서버 포트를 확인한 뒤 복구해 주세요." };
  const restored = await restoreServerAfterFailedTakeover(takeover.port, takeover.workdir, takeover.command);
  return restored.ok ? { ok: true, restored: true } : restored;
}

export async function restoreActiveProxyTakeover(): Promise<
  { ok: true; restored: boolean } | { ok: false; error: string }
> {
  const takeover = activeTakeover;
  if (!takeover) return { ok: true, restored: false };
  const restored = await restoreServerAfterFailedTakeover(takeover.port, takeover.workdir, takeover.command);
  return restored.ok ? { ok: true, restored: true } : restored;
}
