"use client";

import { useLayoutEffect, useRef, useState } from "react";
import ExpandArrowIcon from "@/assets/svg/ExpandArrowIcon";
import CloseIcon from "@/assets/svg/CloseIcon";
import Btn from "@/components/common/Btn";
import { navigateApp } from "@/libs/app-navigation";
import type { ApiIdentity, ProjectApi } from "@/libs/projects/api-identity";
import { getApiDetailHref, resolveProjectApi } from "@/libs/projects/api-route";
import { getProjectHref } from "@/libs/projects/store";

// 상세 페이지는 API마다 다시 마운트된다. 창을 닫을 때까지 식별자만 기억한다.
let openTabs: ApiIdentity[] = [];
const MIN_TAB_WIDTH = 208;

function sameApi(a: ProjectApi, b: ProjectApi): boolean {
  return a.project.id === b.project.id && a.endpoint.id === b.endpoint.id;
}

function rememberTabs(tabs: ProjectApi[]): void {
  openTabs = tabs.map(({ project, endpoint }) => ({ projectId: project.id, apiId: endpoint.id }));
}

function detailHref({ project, endpoint }: ProjectApi): string {
  return getApiDetailHref(project.id, endpoint);
}

export default function ApiTabs({ api }: { api: ProjectApi }): React.JSX.Element {
  const bar = useRef<HTMLDivElement>(null);
  const [arrows, setArrows] = useState({ left: false, right: false });
  const [tabs, setTabs] = useState(() => {
    const valid = openTabs.map(resolveProjectApi).filter((tab) => tab !== null);
    return valid.some((tab) => sameApi(tab, api)) ? valid : [...valid, api];
  });

  useLayoutEffect(() => {
    rememberTabs(tabs);
    const list = bar.current;
    const row = list?.parentElement;
    if (!list || !row) return;
    const gap = Number.parseFloat(getComputedStyle(list).columnGap) || 0;
    // 화살표가 차지하는 폭에 따라 탭이 넘쳤다 사라지는 일을 막기 위해 전체 행으로 판단한다.
    const needsArrows = (): boolean => tabs.length * (MIN_TAB_WIDTH + gap) > row.clientWidth + gap;
    const updateArrows = (): void => {
      const overflow = needsArrows();
      const left = overflow && list.scrollLeft > 1;
      const right = overflow && list.scrollLeft + list.clientWidth < list.scrollWidth - 1;
      setArrows((prev) => prev.left === left && prev.right === right ? prev : { left, right });
    };
    const revealActive = (): void => {
      const visible = Math.max(1, Math.min(tabs.length, Math.floor((list.clientWidth + gap) / (MIN_TAB_WIDTH + gap))));
      const width = (list.clientWidth + gap) / visible - gap;
      list.style.setProperty("--tab-width", `${needsArrows() ? width : Math.min(244, width)}px`);
      list.querySelector('[aria-current="page"]')?.parentElement?.scrollIntoView({ block: "nearest", inline: "nearest" });
      updateArrows();
    };
    revealActive();
    const observer = new ResizeObserver(revealActive);
    observer.observe(list);
    observer.observe(row);
    list.addEventListener("scroll", updateArrows);
    return () => {
      observer.disconnect();
      list.removeEventListener("scroll", updateArrows);
    };
  }, [tabs]);

  const scrollTabs = (direction: number): void => {
    const list = bar.current;
    if (!list || list.children.length < 2) return;
    const step = list.children[1].getBoundingClientRect().left - list.children[0].getBoundingClientRect().left;
    list.scrollBy({ left: direction * step, behavior: "smooth" });
  };

  const close = (index: number): void => {
    const remaining = tabs.filter((_, i) => i !== index);
    if (!sameApi(tabs[index], api)) {
      setTabs(remaining);
      return;
    }
    rememberTabs(remaining);
    const next = remaining[index] ?? remaining[index - 1];
    navigateApp(next ? detailHref(next) : getProjectHref(api.project));
  };

  return (
    <nav aria-label="열린 트랜" className="border-border-enabled min-w-0 shrink-0 border-b bg-gray-50 px-3 pt-2">
      <div className="flex min-w-0 items-center">
        {(arrows.left || arrows.right) && (
          <Btn appearance="icon" className="text-label-neutral h-10 w-[36px] rounded hover:bg-gray-100 disabled:opacity-30" aria-label="왼쪽 탭 보기" disabled={!arrows.left} onClick={() => scrollTabs(-1)}>
            <ExpandArrowIcon className="h-[10px] w-[14px] rotate-90" />
          </Btn>
        )}
        <div ref={bar} className="ds-scrollbar-none flex min-w-0 flex-1 snap-x snap-mandatory gap-2 overflow-x-auto overscroll-x-contain">
          {tabs.map((tab, index) => {
            const { project, endpoint } = tab;
            const active = sameApi(tab, api);
            const label = endpoint.tran.trim() || endpoint.name;
            const title = [project.name, label, endpoint.name !== label && endpoint.name].filter(Boolean).join(" · ");
            return (
              <div
                key={detailHref(tab)}
                style={{ width: `var(--tab-width, ${MIN_TAB_WIDTH}px)` }}
                className={`flex min-h-[60px] max-w-full shrink-0 snap-start items-center gap-2 rounded-t-lg border-b-2 pr-2 ${active ? "border-border-primary bg-background-white text-label-primary" : "text-label-neutral border-transparent hover:bg-gray-100"}`}
              >
                <Btn
                  appearance="text"
                  aria-current={active ? "page" : undefined}
                  title={title}
                  className="min-w-0 flex-1 self-stretch py-2 pl-4 text-left"
                  onClick={() => { if (!active) navigateApp(detailHref(tab)); }}
                >
                  <span className="typo-body-1-normal block truncate font-semibold">{label}</span>
                  <span className="typo-caption-1 text-label-neutral mt-1 block truncate">{project.name}</span>
                </Btn>
                <Btn
                  appearance="icon"
                  aria-label={`${title} 탭 닫기`}
                  className="text-label-neutral hover:text-label-normal h-8 w-8 rounded-full hover:bg-gray-200"
                  onClick={() => close(index)}
                >
                  <CloseIcon className="h-5 w-5" />
                </Btn>
              </div>
            );
          })}
        </div>
        {(arrows.left || arrows.right) && (
          <Btn appearance="icon" className="text-label-neutral h-10 w-[36px] rounded hover:bg-gray-100 disabled:opacity-30" aria-label="오른쪽 탭 보기" disabled={!arrows.right} onClick={() => scrollTabs(1)}>
            <ExpandArrowIcon className="h-[10px] w-[14px] -rotate-90" />
          </Btn>
        )}
      </div>
    </nav>
  );
}
