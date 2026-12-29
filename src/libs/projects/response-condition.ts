/** 기존 저장 형식에서는 폴더에서 읽은 본문 조건도 queryParams에 저장한다. */
export interface ResponseCondition {
  queryParams?: Record<string, string>;
  folderCondition?: boolean;
}

/** 키와 값이 같더라도 요청 본문과 URL 쿼리는 별도의 조건이다. */
export function responseConditionSignature({ queryParams, folderCondition }: ResponseCondition): string | null {
  const entries = Object.entries(queryParams ?? {}).sort(([a], [b]) => a.localeCompare(b));
  return entries.length ? JSON.stringify([folderCondition === true ? "body" : "query", entries]) : null;
}

export function conditionCount(row: ResponseCondition): number {
  if (!row.queryParams || typeof row.queryParams !== "object" || Array.isArray(row.queryParams)) return 0;
  return Object.entries(row.queryParams).filter(([key, value]) => key.trim() && typeof value === "string").length;
}

export type ResponseConditions = {
  query: URLSearchParams;
  page: URLSearchParams;
  body: Record<string, unknown>;
};

export function rowMatchesConditions(row: ResponseCondition, conditions: ResponseConditions): boolean {
  if (!row.queryParams || typeof row.queryParams !== "object" || Array.isArray(row.queryParams)) return false;
  const entries = Object.entries(row.queryParams).filter(([key, value]) => key.trim() && typeof value === "string");
  return (
    entries.length > 0 &&
    entries.every(([rawKey, value]) => {
      const key = rawKey.trim();
      // 트랜/키/값.json은 요청 본문의 직접 필드만 비교한다. URL 값으로 대체하지 않는다.
      if (!row.folderCondition) return conditions.query.getAll(key).includes(value);
      if (!Object.hasOwn(conditions.body, key)) return false;
      const field = conditions.body[key];
      return (typeof field === "string" || typeof field === "number" || typeof field === "boolean") && String(field) === value;
    })
  );
}

/** 자동 선택 시 본문 조건을 URL 쿼리보다 먼저 확인한다. 같은 종류라면 더 구체적인 조건이 우선이다. */
export function compareResponseConditions(a: ResponseCondition, b: ResponseCondition): number {
  return Number(Boolean(b.folderCondition)) - Number(Boolean(a.folderCondition)) || conditionCount(b) - conditionCount(a);
}

type ResponseOption = ResponseCondition & { value: string; editorType: string; folderVariant?: boolean };

/** 수동 지정과 자동 탐색은 별도 단계다. 사라진 지정값은 호출자가 자동 탐색으로 다시 처리한다. */
export function responseCandidates<T extends ResponseOption>(rows: T[], responseValue: string | undefined, conditions: ResponseConditions): T[] {
  if (responseValue) {
    const chosen = rows.find((row) => row.value?.trim() === responseValue);
    return chosen ? [chosen] : [];
  }

  const matched: T[] = [];
  let fallback: T | undefined;
  for (const row of rows) {
    if (conditionCount(row)) {
      if (rowMatchesConditions(row, conditions)) matched.push(row);
    } else if (!row.folderVariant && (!fallback || (fallback.editorType !== "default" && row.editorType === "default"))) {
      fallback = row;
    }
  }
  matched.sort(compareResponseConditions);
  if (fallback) matched.push(fallback);
  return matched;
}
