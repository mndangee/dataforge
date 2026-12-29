import { useEffect, useRef, useState } from "react";
import type { AppProxyConfig } from "../../types";
import type { ProjectApi } from "./api-identity";
import { clearMockActiveApiResponseIfMatches, getAppProxyConfig, MOCK_SELECTION_CHANGED_EVENT, persistMockActiveApiResponse } from "./store";

function useMockSelectionConfig(): AppProxyConfig | null {
  const [config, setConfig] = useState<AppProxyConfig | null>(null);
  useEffect(() => {
    let initialRead = true;
    const onChange = (event: Event): void => {
      initialRead = false;
      setConfig((event as CustomEvent<AppProxyConfig>).detail);
    };
    window.addEventListener(MOCK_SELECTION_CHANGED_EVENT, onChange);
    void getAppProxyConfig().then((initial) => {
      if (initialRead) setConfig(initial);
    });
    return () => {
      initialRead = false;
      window.removeEventListener(MOCK_SELECTION_CHANGED_EVENT, onChange);
    };
  }, []);
  return config;
}

/** API 상세와 폴더 목록에서 같은 설정을 읽고, 서버가 저장한 결과만 화면에 반영한다. */
export function useMockResponseSelection(onError: (message: string) => void): {
  config: AppProxyConfig | null;
  saving: boolean;
  updateSelection: (api: ProjectApi, value: string, action: "response" | "clear") => Promise<boolean>;
} {
  const config = useMockSelectionConfig();
  const [saving, setSaving] = useState(false);
  const inFlight = useRef(false);

  const updateSelection = async (api: ProjectApi, value: string, action: "response" | "clear"): Promise<boolean> => {
    if (inFlight.current || !config) return false;
    inFlight.current = true;
    setSaving(true);
    try {
      const clear = action === "clear";
      const result = clear ? await clearMockActiveApiResponseIfMatches(api, value) : await persistMockActiveApiResponse(api, value);
      if (!result.ok) {
        onError(`${clear ? "응답 선택을 해제하지" : "응답을 적용하지"} 못했습니다. (${result.error})`);
      }
      return result.ok;
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  };

  return { config, saving, updateSelection };
}
