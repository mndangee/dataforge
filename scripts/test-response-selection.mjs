import assert from "node:assert/strict";
import test from "node:test";
import { readFolderRequestBody } from "../src/electron/main/request-tran-id.ts";
import { activeResponseForDisplay, applyMockSelectionChange, coerceResponseValues } from "../src/libs/projects/mock-selection.ts";
import { responseCandidates } from "../src/libs/projects/response-condition.ts";

const api = {
  project: { id: "alpha", folderName: "alpha", importRoute: { directory: "alpha", collection: "root" } },
  endpoint: { id: "plan", name: "planApi", tran: "DEMO.PLAN" },
};
const rows = [
  { value: "query", editorType: "test", queryParams: { mode: "detail", user: "1" } },
  { value: "short", editorType: "test", queryParams: { mode: "detail" } },
  { value: "basic", editorType: "default" },
  { value: "brief", editorType: "default", folderCondition: true, queryParams: { mode: "brief" } },
  { value: "detail", editorType: "default", folderCondition: true, queryParams: { mode: "detail" } },
  { value: "error", editorType: "error" },
];
const conditions = (body, query = "") => ({ body, query: new URLSearchParams(query), page: new URLSearchParams() });
const select = (kind, responseValue, folderName = "alpha") => ({
  kind,
  responseValue,
  folderName,
  projectId: folderName,
  apiId: "plan",
  apiName: "planApi",
  tran: "DEMO.PLAN",
});

test("직접 지정한 응답은 요청 본문과 URL 조건이 다르거나 없어도 우선한다", () => {
  const request = conditions({ mode: "brief" }, "mode=detail&user=1");
  for (const row of rows) {
    assert.deepEqual(responseCandidates(rows, row.value, request), [row]);
    assert.deepEqual(responseCandidates(rows, row.value, conditions({})), [row]);
  }
  assert.deepEqual(responseCandidates(rows, "removed", request), []);
});

test("자동 선택은 본문, URL 쿼리, 기본 응답 순으로 찾는다", () => {
  const form = new URLSearchParams({ body: JSON.stringify({ mode: "brief" }) });
  const body = readFolderRequestBody(form.toString(), "application/x-www-form-urlencoded");
  const auto = (body, query) => responseCandidates(rows, undefined, conditions(body, query))[0].value;
  assert.equal(auto(body, "mode=detail&user=1"), "brief");
  assert.equal(auto({ mode: "detail" }, "mode=brief"), "detail");
  assert.equal(auto({}, "mode=detail&user=1"), "query");
  assert.equal(auto({ mode: "missing" }, "mode=detail"), "short");
  assert.equal(auto({ nested: { mode: "brief" } }, "mode=brief"), "basic");
  assert.equal(auto({ Mode: "brief" }), "basic");
  assert.equal(auto({}), "basic");
  assert.deepEqual(responseCandidates([{ ...rows[2], folderVariant: true }, rows[3]], undefined, conditions({})), []);
});

test("선택 해제는 같은 폴더의 해당 API에만 적용되며 저장 후 구버전 선택을 복구하지 않는다", () => {
  const config = {
    proxyServer: {},
    mockActiveApiResponses: { "DEMO.PLAN": { responseValue: "error" } },
    mockResponseValuesByApi: { alpha: { other: "basic" } },
  };
  applyMockSelectionChange(config, select("response", "detail"));
  applyMockSelectionChange(config, select("response", "brief", "beta"));
  assert.equal(activeResponseForDisplay(config, api), "detail");
  applyMockSelectionChange(config, select("clear", "basic"));
  assert.equal(activeResponseForDisplay(config, api), "detail", "늦게 도착한 해제 요청은 새 선택을 지우지 않음");
  applyMockSelectionChange(config, select("clear", "detail"));
  const saved = coerceResponseValues(JSON.parse(JSON.stringify(config.mockResponseValuesByApi)));
  assert.deepEqual(saved, { alpha: { other: "basic", plan: null }, beta: { plan: "brief" } });
  assert.equal(config.mockTranFolderSelections["DEMO.PLAN"], "beta");
  applyMockSelectionChange(config, { kind: "folder", folderName: "alpha", tran: "DEMO.PLAN" });
  const value = activeResponseForDisplay({ ...config, mockResponseValuesByApi: saved }, api);
  assert.equal(value, undefined);
  assert.equal(responseCandidates(rows, value, conditions({ mode: "brief" }))[0].value, "brief");
});
