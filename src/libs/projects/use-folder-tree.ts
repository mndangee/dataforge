import { useMemo, useState } from "react";
import type { Project } from "@/types";

export interface FolderNode {
  id: string;
  name: string;
  project?: Project;
  children: FolderNode[];
}

// 홈과 왼쪽 내비게이션은 같은 경로·순서를 사용한다. JSON이 없는 중간 폴더는 경로만 표시한다.
function buildFolderTree(projects: Project[]): FolderNode[] {
  const roots: FolderNode[] = [];
  const nodes = new Map<string, FolderNode>();
  function ensure(siblings: FolderNode[], id: string, name: string): FolderNode {
    const found = nodes.get(id);
    if (found) return found;
    const node: FolderNode = { id, name, children: [] };
    nodes.set(id, node);
    siblings.push(node);
    return node;
  }

  // 같은 가져오기의 첫 폴더가 최상위 묶음의 순서를 정한다.
  const ordered = [...projects].sort((a, b) => Number(b.isFavorite) - Number(a.isFavorite) || Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  for (const project of ordered) {
    const route = project.importRoute;
    if (!route) {
      ensure(roots, `project:${project.id}`, project.name).project = project;
      continue;
    }
    let node = ensure(roots, `collection:${route.collection}`, route.rootName || "가져온 폴더");
    for (const part of route.directory.split(/[\\/]/).filter(Boolean)) {
      node = ensure(node.children, `${node.id}/${part}`, part);
    }
    node.project = project;
    node.name = project.name;
  }
  const names = new Intl.Collator("ko", { numeric: true });
  for (const node of nodes.values()) {
    node.children.sort((a, b) => Number(!!b.project?.isFavorite) - Number(!!a.project?.isFavorite) || names.compare(a.name, b.name));
  }
  return roots;
}

interface FolderTree {
  roots: FolderNode[];
  isExpanded: (id: string) => boolean;
  toggleFolder: (id: string) => void;
}

export function useFolderTree(projects: Project[], expandAll: boolean): FolderTree {
  const roots = useMemo(() => buildFolderTree(projects), [projects]);
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const isExpanded = (id: string): boolean => expandAll || !collapsed.has(id);
  const toggleFolder = (id: string): void => {
    setCollapsed((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  return { roots, isExpanded, toggleFolder };
}
