"use client";

import Btn from "@/components/common/Btn";
import Input from "@/components/common/Input";

export interface ApiResponseLatencyFieldProps {
  value: string;
  onValueChange: (value: string) => void;
  onApply: () => void;
  applyBusy?: boolean;
  appliedHint?: string | null;
}

export default function ApiResponseLatencyField({ value, onValueChange, onApply, applyBusy, appliedHint }: ApiResponseLatencyFieldProps): React.JSX.Element {
  return (
    <div className="w-[256px] max-w-full">
      <div className="typo-caption-1 text-label-assistant mb-2 flex flex-wrap items-center gap-3">
        <label htmlFor="api-response-latency">응답 지연</label>
        {appliedHint ? <span role="status" className="text-label-primary">{appliedHint}</span> : null}
      </div>
      <div className="flex items-center gap-3">
        <Input
          id="api-response-latency"
          className="min-w-0"
          size="small"
          suffix="초"
          value={value}
          placeholder="0"
          disabled={applyBusy}
          onChange={(e) => onValueChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") onApply();
          }}
        />
        <Btn category="primary" size="small" width={88} disabled={applyBusy} onClick={onApply}>
          사용
        </Btn>
      </div>
    </div>
  );
}
