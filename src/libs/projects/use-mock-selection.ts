import { useEffect, useState } from "react";
import type { AppProxyConfig } from "../../types";
import { getAppProxyConfig, MOCK_SELECTION_CHANGED_EVENT } from "./store";

export function useMockSelectionConfig(): AppProxyConfig | null {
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
