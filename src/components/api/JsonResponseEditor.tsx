import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import CloseIcon from "@/assets/svg/CloseIcon";
import ExpandArrowIcon from "@/assets/svg/ExpandArrowIcon";
import SearchIcon from "@/assets/svg/SearchIcon";
import Btn from "@/components/common/Btn";
import Input from "@/components/common/Input";

function escapeHtml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function highlightJson(value: string): string {
  const escaped = escapeHtml(value);

  return escaped.replace(/("(?:\\.|[^"\\])*")(\s*:)?|\b(true|false|null)\b|(-?\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b)/g, (match, stringToken, keySuffix, keywordToken, numberToken) => {
    if (stringToken) {
      if (keySuffix) {
        return `<span class="text-blue-600">${stringToken}</span>${keySuffix}`;
      }
      return `<span class="text-green-600">${stringToken}</span>`;
    }
    if (keywordToken) {
      return `<span class="text-orange-500">${keywordToken}</span>`;
    }
    if (numberToken) {
      return `<span class="text-purple-600">${numberToken}</span>`;
    }
    return match;
  });
}

function findMatches(text: string, query: string): number[] {
  if (!query) return [];
  const literal = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "giu");
  const offsets: number[] = [];
  for (const match of text.matchAll(literal)) offsets.push(match.index);
  return offsets;
}

const textLayout = "typo-body-2-normal min-h-[420px] w-full p-5 font-mono leading-[20px] whitespace-pre-wrap [overflow-wrap:anywhere]";
const findButton = "text-label-neutral hover:bg-background-gray h-8 w-8 rounded-3";

export default function JsonResponseEditor({ value, onChange }: { value: string; onChange: (nextValue: string) => void }): React.JSX.Element {
  const editor = useRef<HTMLTextAreaElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const currentMark = useRef<HTMLElement>(null);
  const [query, setQuery] = useState<string | null>(null);
  const [index, setIndex] = useState(0);
  const open = query !== null;

  const lines = useMemo(() => value.split("\n"), [value]);
  const syntax = useMemo(() => ({ __html: highlightJson(value) + "\n" }), [value]);
  const matches = useMemo(() => findMatches(value, query ?? ""), [value, query]);
  const active = Math.min(index, matches.length - 1);
  const offset = matches[active];

  useEffect(() => {
    const handleFind = (event: KeyboardEvent): void => {
      if (!(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey || event.isComposing || event.defaultPrevented) return;
      if (event.code !== "KeyF" && event.key.toLowerCase() !== "f") return;
      if (document.querySelector('[aria-modal="true"]:not([aria-hidden="true"])')) return;
      event.preventDefault();

      const field = editor.current;
      const selected = field && document.activeElement === field ? field.value.slice(field.selectionStart, field.selectionEnd) : "";
      if (field && selected && !/[\r\n]/.test(selected)) {
        setQuery(selected);
        setIndex(Math.max(0, findMatches(field.value, selected).indexOf(field.selectionStart)));
      } else {
        setQuery((previous) => previous ?? "");
      }
      // The field already exists when Find is pressed a second time.
      searchInput.current?.focus();
      searchInput.current?.select();
    };
    window.addEventListener("keydown", handleFind);
    return () => window.removeEventListener("keydown", handleFind);
  }, []);

  useLayoutEffect(() => {
    if (open) {
      searchInput.current?.focus({ preventScroll: true });
      searchInput.current?.select();
      searchInput.current?.scrollIntoView({ block: "nearest" });
    }
  }, [open]);

  useLayoutEffect(() => {
    if (document.activeElement !== editor.current) currentMark.current?.scrollIntoView({ block: "center", inline: "nearest" });
  }, [offset, query]);

  function move(step: number): void {
    if (!matches.length) return;
    setIndex((active + step + matches.length) % matches.length);
    searchInput.current?.focus({ preventScroll: true });
  }

  function close(): void {
    const field = editor.current;
    if (field && document.activeElement !== field) {
      field.focus({ preventScroll: true });
      if (query && offset !== undefined) field.setSelectionRange(offset, offset + query.length);
    }
    setQuery(null);
    setIndex(0);
  }

  // Draw matches behind the syntax layer, using raw text offsets even across JSON tokens.
  function renderMatches(): React.ReactNode {
    if (!query || offset === undefined) return null;
    // A common single character can match hundreds of thousands of times.
    const visible = matches.length > 1000 ? [offset] : matches;
    let last = 0;
    const parts: React.ReactNode[] = [];
    for (const start of visible) {
      const current = start === offset;
      const end = start + query.length;
      parts.push(
        value.slice(last, start),
        <mark
          key={start}
          ref={current ? currentMark : null}
          aria-current={current || undefined}
          className={current ? "rounded-sm bg-[#FFCA61] text-transparent outline outline-1 outline-[#C27405]" : "bg-[#FFF1AD] text-transparent"}
        >
          {value.slice(start, end)}
        </mark>,
      );
      last = end;
    }
    return (
      <pre aria-hidden className={`${textLayout} pointer-events-none absolute inset-0 text-transparent`}>
        {parts}
        {value.slice(last)}
      </pre>
    );
  }

  return (
    <div
      onKeyDown={(event) => {
        if (open && event.key === "Escape" && !event.nativeEvent.isComposing) {
          event.preventDefault();
          close();
        }
      }}
    >
      {open && (
        <div role="search" aria-label="JSON 응답 검색" className="bg-background-white sticky top-0 z-10 flex items-center justify-end gap-1 py-2">
          <SearchIcon className="text-label-neutral mr-2 shrink-0" width={18} height={18} />
          <Input
            type="search"
            inputRef={searchInput}
            size="small"
            className="max-w-[320px] min-w-0"
            aria-label="JSON에서 찾기"
            placeholder="JSON에서 찾기"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setIndex(0);
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                event.preventDefault();
                move(event.shiftKey ? -1 : 1);
              }
            }}
          />
          <span role="status" className="typo-body-2-normal text-label-neutral mx-2 min-w-[54px] shrink-0 text-center whitespace-nowrap tabular-nums">
            {!query ? "" : matches.length ? `${active + 1} / ${matches.length}` : "결과 없음"}
          </span>
          <Btn appearance="icon" className={findButton} title="이전 결과 (Shift+Enter)" aria-label="이전 결과" disabled={!matches.length} onClick={() => move(-1)}>
            <ExpandArrowIcon className="h-2 w-3 rotate-180" />
          </Btn>
          <Btn appearance="icon" className={findButton} title="다음 결과 (Enter)" aria-label="다음 결과" disabled={!matches.length} onClick={() => move(1)}>
            <ExpandArrowIcon className="h-2 w-3" />
          </Btn>
          <Btn appearance="icon" className={findButton} title="검색 닫기 (Esc)" aria-label="검색 닫기" onClick={close}>
            <CloseIcon className="h-5 w-5" />
          </Btn>
        </div>
      )}
      <div className="rounded-4 border-border-week bg-background-white overflow-hidden border">
        <div className="grid grid-cols-[56px_minmax(0,1fr)]">
          <div aria-hidden className="bg-background-secondary-weak border-border-week typo-caption-1 text-label-assistant border-r px-4 py-5 text-right leading-[20px]">
            {lines.map((_, index) => (
              <div key={index}>{index + 1}</div>
            ))}
          </div>
          <div className="relative min-h-[420px] min-w-0">
            {renderMatches()}
            <pre aria-hidden className={`${textLayout} pointer-events-none relative`} dangerouslySetInnerHTML={syntax} />
            <textarea
              ref={editor}
              aria-label="JSON 응답"
              className={`${textLayout} caret-label-normal absolute inset-0 resize-none bg-transparent text-transparent outline-none`}
              value={value}
              onChange={(event) => onChange(event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== "Tab") return;

                event.preventDefault();

                const target = event.currentTarget;
                const start = target.selectionStart;
                const end = target.selectionEnd;

                if (event.shiftKey) {
                  const removableStart = Math.max(0, start - 4);
                  const removableText = value.slice(removableStart, start);

                  if (removableText === "    ") {
                    const nextValue = `${value.slice(0, removableStart)}${value.slice(end)}`;

                    onChange(nextValue);

                    requestAnimationFrame(() => {
                      target.selectionStart = removableStart;
                      target.selectionEnd = removableStart;
                    });
                  }

                  return;
                }

                const nextValue = `${value.slice(0, start)}    ${value.slice(end)}`;

                onChange(nextValue);

                requestAnimationFrame(() => {
                  target.selectionStart = start + 4;
                  target.selectionEnd = start + 4;
                });
              }}
              spellCheck={false}
            />
          </div>
        </div>
      </div>
    </div>
  );
}
