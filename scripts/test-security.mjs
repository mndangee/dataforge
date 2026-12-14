import assert from "node:assert/strict";
import { mkdtemp, mkdir, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import test from "node:test";
import { classifyRequest, MAX_REQUEST_BYTES, readRequestBody } from "../src/electron/main/local-http.ts";
import { checkProjectLayout, copyImportTree, importJournal, isSafeProjectFolderName, parseImportJournal } from "../src/electron/main/project-paths.ts";

test("imports copy data files and exclude private state and links", async () => {
  const tmp = await mkdtemp(join(tmpdir(), "dummybridge-import-policy-"));
  try {
    const source = join(tmp, "source");
    const copy = join(tmp, "folder");
    await mkdir(join(source, ".dataforge-api-import-stage"), { recursive: true });
    await writeFile(join(source, importJournal), "{}");
    await writeFile(join(source, "project.json"), "{}");
    if (process.platform !== "win32") await symlink("project.json", join(source, "alias.json"));
    await copyImportTree(source, copy);
    assert.deepEqual(await readdir(copy), ["project.json"]);
    await checkProjectLayout(tmp, copy);
    for (const name of [".", "..", "parent/child", "C:", "sample."]) assert.equal(isSafeProjectFolderName(name), false);
    assert.equal(isSafeProjectFolderName("예약 조회"), true);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

test("recovery accepts only the three files created by the transaction writer", () => {
  const directory = ".dataforge-api-import-12238ade-6b2d-4219-9e65-9b017d3e3830";
  const files = [
    { relativePath: join("apis", "index.json"), backupName: "index.backup.json", existed: true },
    { relativePath: join("apis", "responses-store.json"), backupName: "responses.backup.json", existed: false },
    { relativePath: "project.json", backupName: "project.backup.json", existed: true },
  ];
  assert.deepEqual(parseImportJournal({ directory, files }), { directory, files });
  assert.equal(parseImportJournal({ directory: "documents", files }), null);
  assert.equal(parseImportJournal({ directory, files: files.slice(1) }), null);
});

test("local host and browser origins are classified independently", () => {
  const classify = (headers) => classifyRequest({ headers, socket: { localPort: 7777 } });
  for (const host of ["localhost:7777", "127.0.0.1:7777", "[::1]:7777"]) assert.equal(classify({ host }), "local");
  assert.equal(classify({ host: "localhost:7777", origin: "https://project.example" }), "linked");
  assert.equal(classify({ host: "localhost:7777", origin: "null" }), "denied");
  assert.equal(classify({ host: "project.example" }), "denied");
});

test("both declared and streamed request bodies enforce the same limit", async () => {
  const read = async (headers, chunks) => {
    const req = Object.assign(Readable.from(chunks), { headers });
    const res = { status: 200, writeHead(status) { this.status = status; }, end() { this.finished = true; } };
    const body = await readRequestBody(req, res);
    if (body === null) assert.equal(res.finished, true);
    return [res.status, body?.length];
  };
  const full = Buffer.alloc(MAX_REQUEST_BYTES);
  assert.deepEqual(await read({ "content-length": String(full.length) }, [full]), [200, full.length]);
  assert.deepEqual(await read({ "content-length": String(full.length + 1) }, []), [413, undefined]);
  assert.deepEqual(await read({ "transfer-encoding": "chunked" }, [full, Buffer.alloc(1)]), [413, undefined]);
});
