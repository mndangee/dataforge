/**
 * Electron 패키지(`file:`)에서는 SPA 경로가 `location.hash`에만 있음.
 * `window.location.href = "/api/..."` 는 `file:///api/...` 로 빠져 빈 화면이 됨.
 */

export function usesHashRouting(): boolean {
  return typeof window !== "undefined" && window.location?.protocol === "file:";
}

/** `file:` 일 때는 해시의 `?` 뒤, 그 외에는 `location.search` */
export function getAppSearchParams(): URLSearchParams {
  if (typeof window === "undefined") return new URLSearchParams();
  if (usesHashRouting()) {
    const raw = window.location.hash.slice(1).trim();
    const qi = raw.indexOf("?");
    const qs = qi >= 0 ? raw.slice(qi + 1) : "";
    return new URLSearchParams(qs);
  }
  return new URLSearchParams(window.location.search);
}

/**
 * `file:` 일 때는 해시의 경로 세그먼트를 브라우저 pathname처럼 반환 (예: `/api/json`, `/project/foo`).
 * 그 외에는 `location.pathname`.
 */
export function getAppPathname(): string {
  if (typeof window === "undefined") return "/";
  if (usesHashRouting()) {
    const raw = window.location.hash.slice(1).trim();
    const pathOnly = raw.split("?")[0].split("#")[0] || "home";
    if (!pathOnly || pathOnly === "home") return "/";
    return pathOnly.startsWith("/") ? pathOnly : `/${pathOnly}`;
  }
  return window.location.pathname || "/";
}

/** 변경 사항이 있는 편집기에서는 확인 후에만 원래 목적지로 이동한다. */
export function navigateApp(path: string): void {
  if (typeof window === "undefined") return;
  const normalized = path.startsWith("/") ? path : `/${path}`;
  const proceed = (): void => {
    // Windows에서 이전 화면이 다시 나타나지 않도록 App 라우터에서만 URL과 화면을 갱신한다.
    window.dispatchEvent(new CustomEvent("dataforge-navigate", { detail: { path: normalized } }));
  };
  const beforeNavigate = new CustomEvent("dataforge-before-navigate", { cancelable: true, detail: { path: normalized, proceed } });
  if (window.dispatchEvent(beforeNavigate)) proceed();
}
