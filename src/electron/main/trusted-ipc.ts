import { ipcMain, type WebContents } from "electron";

let trusted: { contents: WebContents; url: URL } | undefined;

function matchesRenderer(target: string, expected: URL): boolean {
  const current = URL.parse(target);
  if (!current) return false;
  // In development the SPA uses history paths on the configured dev server.
  if (expected.protocol === "http:" || expected.protocol === "https:") return current.origin === expected.origin;
  current.hash = "";
  return current.href === expected.href;
}

export function trustRenderer(contents: WebContents, url: string): void {
  trusted = { contents, url: new URL(url) };
  contents.once("destroyed", () => {
    if (trusted?.contents === contents) trusted = undefined;
  });
}

export function handle(channel: string, listener: Parameters<typeof ipcMain.handle>[1]): void {
  ipcMain.handle(channel, (event, ...args) => {
    const frame = event.senderFrame;
    if (!trusted || event.sender !== trusted.contents || !frame || frame !== event.sender.mainFrame || !matchesRenderer(frame.url, trusted.url)) {
      throw new Error("앱의 기본 창에서만 사용할 수 있습니다.");
    }
    return listener(event, ...args);
  });
}

/** 기록 내용은 기존의 검증된 조회 채널에서만 읽는다. */
export function notifyRequestHistoryChanged(): void {
  if (!trusted || trusted.contents.isDestroyed() || !matchesRenderer(trusted.contents.getURL(), trusted.url)) return;
  trusted.contents.send("mock-proxy:history-changed");
}
