import { ipcMain, type WebContents } from "electron";

let trusted: { contents: WebContents; document: string } | undefined;

function documentUrl(value: string): string {
  const url = new URL(value);
  url.hash = "";
  return url.href;
}

export function trustRenderer(contents: WebContents, url: string): void {
  trusted = { contents, document: documentUrl(url) };
  contents.once("destroyed", () => {
    if (trusted?.contents === contents) trusted = undefined;
  });
}

export function handle(channel: string, listener: Parameters<typeof ipcMain.handle>[1]): void {
  ipcMain.handle(channel, (event, ...args) => {
    const frame = event.senderFrame;
    if (!trusted || event.sender !== trusted.contents || !frame || frame !== event.sender.mainFrame || documentUrl(frame.url) !== trusted.document) {
      throw new Error("앱의 기본 창에서만 사용할 수 있습니다.");
    }
    return listener(event, ...args);
  });
}
