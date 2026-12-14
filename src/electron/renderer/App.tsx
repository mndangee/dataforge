import { useCallback, useEffect, useState, type ReactNode } from "react";
import RootLayout from '../../app/layout'
import HomePage from '../../app/page'
import LicensesPage from '../../app/licenses/page'
import ProjectPage from '../../app/project/page'
import ProjectApiPage from '../../app/api/page'
import ApiJsonPage from '../../app/api/json/page'

import { getAppSearchParams, navigateApp } from "../../libs/app-navigation";
import {
  getSavedApiResponsesForProjectApi,
  hydrateProjects,
  PROJECT_APIS_CHANGED_EVENT,
  PROJECT_API_RESPONSES_CHANGED_EVENT,
  PROJECTS_CHANGED_EVENT,
} from "../../libs/projects/store";
import { getApiDetailHref, resolveProjectApi } from "../../libs/projects/api-route";

const useHashFallback = typeof window !== 'undefined' && window.location?.protocol === 'file:'

function pathnameToRoute(pathname: string): string {
  let pathOnly = pathname.split('?')[0].split('#')[0]
  try {
    pathOnly = new URL(pathname, 'http://route.local').pathname
  } catch {
    // keep pathOnly from split
  }
  const p = pathOnly.replace(/^\//, '').trim()
  return p || 'home'
}

function getRouteFromLocation(): string {
  if (useHashFallback) {
    const hash = window.location.hash.slice(1).trim()
    return pathnameToRoute(`/${hash.split('?')[0].split('#')[0]}`)
  }
  return pathnameToRoute(window.location.pathname)
}

/** pathname+search(또는 hash 전체) — 같은 route라도 쿼리가 바뀌면 리렌더·리마운트용 */
function getLocationKey(): string {
  if (typeof window === 'undefined') return 'home'
  if (useHashFallback) {
    return window.location.hash.slice(1).trim() || 'home'
  }
  return `${window.location.pathname}${window.location.search}`
}

function App(): React.JSX.Element {
  const [route, setRoute] = useState(getRouteFromLocation)
  const [locationKey, setLocationKey] = useState(getLocationKey)
  const [apiLoadState, setApiLoadState] = useState<"loading" | "ready" | "failed">("loading");
  const [, setProjectsRevision] = useState(0);

  useEffect(() => {
    const refreshProjectRoutes = (): void => setProjectsRevision((revision) => revision + 1);
    let mounted = true;
    const events = [PROJECTS_CHANGED_EVENT, PROJECT_APIS_CHANGED_EVENT, PROJECT_API_RESPONSES_CHANGED_EVENT];
    events.forEach((event) => window.addEventListener(event, refreshProjectRoutes));
    void hydrateProjects().then(
      () => {
        if (mounted) setApiLoadState("ready");
      },
      (error) => {
        console.error("[startup] failed to hydrate projects:", error);
        if (mounted) setApiLoadState("failed");
      },
    );
    return () => {
      mounted = false;
      events.forEach((event) => window.removeEventListener(event, refreshProjectRoutes));
    };
  }, []);

  const navigate = useCallback((path: string) => {
    navigateApp(path)
  }, [])

  // path 모드: 초기 로드 시 #home, #licenses 등 해시가 있으면 path로 치환해 URL 정리
  useEffect(() => {
    if (!useHashFallback && window.location.hash) {
      const hashPath = window.location.hash.slice(1).trim() || 'home'
      const path = hashPath === 'home' ? '/' : `/${hashPath}`
      window.history.replaceState(null, '', path)
      setRoute(hashPath === 'home' ? 'home' : pathnameToRoute(path))
      setLocationKey(getLocationKey())
    }
  }, [])

  useEffect(() => {
    const onAppNavigate = (event: Event): void => {
      const rawPath = event instanceof CustomEvent && typeof event.detail?.path === 'string' ? event.detail.path : '/'
      const normalized = rawPath.startsWith('/') ? rawPath : `/${rawPath}`
      if (useHashFallback) {
        const hashPath = normalized === '/' ? 'home' : normalized.slice(1)
        window.history.pushState(null, '', `#${hashPath}`)
      } else {
        window.history.pushState(null, '', normalized)
      }
      setRoute(pathnameToRoute(normalized))
      setLocationKey(useHashFallback ? window.location.hash.slice(1).trim() || 'home' : normalized)
    }
    window.addEventListener('dataforge-navigate', onAppNavigate)
    return () => window.removeEventListener('dataforge-navigate', onAppNavigate)
  }, [])

  useEffect(() => {
    const onPopState = (): void => {
      setRoute(getRouteFromLocation())
      setLocationKey(getLocationKey())
    }
    window.addEventListener('popstate', onPopState)
    return () => window.removeEventListener('popstate', onPopState)
  }, [])

  useEffect(() => {
    const onClick = (e: MouseEvent): void => {
      const a = (e.target as HTMLElement).closest('a[href^="/"]') as HTMLAnchorElement | null
      if (!a || a.target === '_blank' || a.getAttribute('rel') === 'external') return
      const href = a.getAttribute('href')
      if (!href || href === '#') return
      e.preventDefault()
      navigate(href)
    }
    document.addEventListener('click', onClick)
    return () => document.removeEventListener('click', onClick)
  }, [navigate])

  const projectMatch = /^project(?:\/([^/]+))?$/.exec(route)
  const projectSlug = projectMatch ? (projectMatch[1] ?? null) : null

  const apiMatch = /^api\/([^/]+)$/.exec(route)
  const params = getAppSearchParams()
  const isEditor = route === "api/json" && (params.has("state") || params.has("apiName"));
  let apiName = isEditor ? params.get("apiName") : apiMatch?.[1];
  if (!isEditor && apiName) {
    try {
      apiName = decodeURIComponent(apiName);
    } catch {
      apiName = null;
    }
  }
  const api =
    apiMatch && apiLoadState === "ready"
      ? resolveProjectApi({
          projectId: params.get("projectId"),
          apiId: params.get("apiId"),
          apiName,
        })
      : null;
  const projectId = api?.project.id;
  const apiId = api?.endpoint.id;

  // 이름만 있는 이전 주소도 처음 확인한 폴더와 API에 고정한다.
  useEffect(() => {
    if (!projectId || !apiId) return;
    const query = getAppSearchParams();
    if (query.has("projectId") || query.has("apiId")) return;
    query.set("projectId", projectId);
    query.set("apiId", apiId);
    const path = `${route}?${query}`;
    window.history.replaceState(null, "", useHashFallback ? `#${path}` : `/${path}`);
  }, [route, locationKey, projectId, apiId]);

  let page: ReactNode;
  if (apiMatch) {
    if (apiLoadState === "loading") {
      page = <p className="p-8">API를 불러오는 중…</p>;
    } else if (!api) {
      page = (
        <div className="p-8">
          <p>이 링크로 API를 확인할 수 없습니다. 더미 폴더에서 API를 다시 열어 주세요.</p>
          <a className="mt-3 inline-block underline" href="/">
            더미 폴더 목록으로
          </a>
        </div>
      );
    } else if (isEditor) {
      const value = params.get("responseValue");
      const missingResponse =
        params.get("state") !== "new" && value !== null && !getSavedApiResponsesForProjectApi(api.project.id, api.endpoint.name).some((row) => row.value === value);
      page = missingResponse ? (
        <div className="p-8">
          <p>이 응답을 찾을 수 없습니다. API 상세에서 사용할 응답을 다시 선택해 주세요.</p>
          <a className="mt-3 inline-block underline" href={getApiDetailHref(api.project.id, api.endpoint)}>
            API 상세로
          </a>
        </div>
      ) : (
        <ApiJsonPage key={locationKey} api={api} />
      );
    } else {
      page = <ProjectApiPage key={JSON.stringify([api.project.id, api.endpoint.id])} api={api} />;
    }
  } else if (route === "licenses") {
    page = <LicensesPage />;
  } else if (projectMatch) {
    page = <ProjectPage projectSlug={projectSlug} />;
  } else {
    page = <HomePage key={locationKey} />;
  }
  return <RootLayout>{page}</RootLayout>;
}

export default App
